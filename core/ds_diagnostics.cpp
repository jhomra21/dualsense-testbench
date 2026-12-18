#include "dualsense_core.hpp"

#include "ds_math.hpp"

// Port of src/diagnostics/diagnostics.ts. Thresholds and wording must stay identical;
// tools/parity.ts compares both implementations on every fixture.

namespace dualsense {

namespace {

constexpr double kRestWindowMs = 1000;
constexpr uint32_t kRestMinSamples = 30;
constexpr double kRestOffsetPass = 8, kRestOffsetWarn = 16, kRestNoisePass = 6, kRestNoiseWarn = 12;
constexpr double kRangeLowPass = 15, kRangeHighPass = 240, kRangeLowWarn = 40, kRangeHighWarn = 215;
constexpr double kRangeExercisedSpan = 60;
constexpr int kCoverageBins = 36;
constexpr double kCoverageMinRadius = 0.5;
constexpr uint32_t kCoverageMinSamples = 20;
constexpr int kCoverageBinsPass = 32, kCoverageBinsWarn = 24;
constexpr double kRoundnessPass = 0.12, kRoundnessWarn = 0.2, kPeakPass = 0.9, kPeakWarn = 0.75;
constexpr int kTriggerLowMax = 8, kTriggerHighMin = 245, kTriggerBackstep = 3, kTriggerExercisedTravel = 20;
constexpr double kButtonTimeoutMs = 2000;
constexpr uint32_t kRateMinReports = 50;
constexpr double kRateP50MaxMs = 10, kRateP99WarnMs = 25, kDropFailRatio = 0.02;
constexpr int kBatteryLowPercent = 10;

constexpr size_t kErrorCapacity = 256;
constexpr size_t kMessageCapacity = 256;

Report g_reports[kMaxReports];
double g_scratch[kMaxReports];

struct SessionState {
  uint32_t count = 0;
  uint32_t rejected = 0;
  char first_rejection[kMessageCapacity] = {};
  bool buttons_present = false;
  double buttons_start = 0;
  uint32_t output_attempts = 0;
  uint32_t output_accepted = 0;
  bool last_accepted = false;
  Transport last_transport = Transport::WebHid;
  bool last_has_error = false;
  char last_error[kErrorCapacity] = {};
};

SessionState g_session;

char g_checks[32768];
char g_measured[4096];
char g_summary[1024];
char g_note_a[256];
char g_note_b[256];

Status worst(Status a, Status b) { return b > a ? b : a; }

double pct(const double* sorted, uint32_t n, double p) {
  if (n == 0) return math::nan_value();
  const double pos = static_cast<double>(n - 1) * p;
  const double lo = math::floor(pos);
  const double hi = pos > lo ? lo + 1.0 : lo;
  const double a = sorted[static_cast<uint32_t>(lo)];
  const double b = sorted[static_cast<uint32_t>(hi)];
  return a + (b - a) * (pos - lo);
}

void sift_down(double* a, uint32_t root, uint32_t end) {
  for (;;) {
    uint32_t child = root * 2 + 1;
    if (child >= end) return;
    if (child + 1 < end && a[child] < a[child + 1]) ++child;
    if (!(a[root] < a[child])) return;
    const double t = a[root];
    a[root] = a[child];
    a[child] = t;
    root = child;
  }
}

void heap_sort(double* a, uint32_t n) {
  for (uint32_t i = n / 2; i-- > 0;) sift_down(a, i, n);
  for (uint32_t end = n; end > 1;) {
    --end;
    const double t = a[0];
    a[0] = a[end];
    a[end] = t;
    sift_down(a, 0, end);
  }
}

double rnd(double v, int digits) { return math::round_digits(v, digits); }

uint8_t axis(const Report& r, int index) {
  switch (index) {
    case 0: return r.lx;
    case 1: return r.ly;
    case 2: return r.rx;
    default: return r.ry;
  }
}

const char* const kAxisNames[4] = {"lx", "ly", "rx", "ry"};

double first_time() { return g_session.count != 0 ? g_reports[0].t : 0.0; }

// Appends `prefix` + `suffix` as a measured key.
void put(Writer& m, const char* prefix, const char* suffix, double value) {
  char k[40];
  Writer w(k, sizeof(k));
  w.raw(prefix);
  w.raw(suffix);
  m.field(w.c_str(), value);
}

struct CheckWriter {
  Writer& out;
  Status overall = Status::Pass;

  void emit(const char* id, const char* label, Status status, const char* summary,
            const char* measured, const char* thresholds, const char* note1 = nullptr,
            const char* note2 = nullptr) {
    overall = worst(overall, status);
    out.begin_object();
    out.field("id", id);
    out.field("label", label);
    out.field("status", status_name(status));
    out.field("summary", summary);
    out.key("measured");
    out.json(measured);
    out.key("thresholds");
    out.json(thresholds);
    out.key("notes");
    out.begin_array();
    if (note1 != nullptr) out.string(note1);
    if (note2 != nullptr) out.string(note2);
    out.end_array();
    out.end_object();
  }
};

void check_signature(CheckWriter& cw) {
  const uint32_t ok = g_session.count;
  const uint32_t bad = g_session.rejected;
  const Status status = bad == 0 ? (ok != 0 ? Status::Pass : Status::Warn) : (ok == 0 ? Status::Fail : Status::Warn);
  const char* summary = bad == 0 ? (ok != 0 ? "All reports match the USB input signature (ID 0x01, 64 bytes)." : "No reports received.")
                                 : g_session.first_rejection;
  Writer m(g_measured, sizeof(g_measured));
  m.begin_object();
  m.field("accepted", ok);
  m.field("rejected", bad);
  m.end_object();
  cw.emit("signature", "Report signature", status, summary, m.c_str(), R"J({"rejected":"0"})J",
          "Bluetooth reports use a different layout and are not decoded; use a USB cable.");
}

constexpr const char* kRestThresholds =
    R"J({"offset":"|mean-128| ≤ 8 (warn ≤ 16)","noise":"peak-to-peak ≤ 6 (warn ≤ 12)","window":"first 1000 ms, ≥ 30 reports"})J";

struct RestAxis {
  double mean;
  double stddev;
  double peak;
};

RestAxis measure_rest_axis(int a, double t0, uint32_t samples) {
  double sum = 0;
  int lo = 255, hi = 0;
  for (uint32_t i = 0; i < g_session.count; ++i) {
    if (!(g_reports[i].t - t0 < kRestWindowMs)) continue;
    const int v = axis(g_reports[i], a);
    sum += v;
    lo = v < lo ? v : lo;
    hi = v > hi ? v : hi;
  }
  const double average = sum / samples;
  double sq = 0;
  for (uint32_t i = 0; i < g_session.count; ++i) {
    if (!(g_reports[i].t - t0 < kRestWindowMs)) continue;
    const double dv = axis(g_reports[i], a) - average;
    sq += dv * dv;
  }
  return {average, samples < 2 ? 0.0 : math::sqrt(sq / (samples - 1)), static_cast<double>(hi - lo)};
}

void check_rest(CheckWriter& cw) {
  const double t0 = first_time();
  uint32_t samples = 0;
  for (uint32_t i = 0; i < g_session.count; ++i) {
    if (g_reports[i].t - t0 < kRestWindowMs) ++samples;
  }
  Writer m(g_measured, sizeof(g_measured));
  Writer s(g_summary, sizeof(g_summary));
  m.begin_object();
  m.field("samples", samples);
  if (samples < kRestMinSamples) {
    m.end_object();
    s.raw("Not enough data yet. ");
    s.uint(samples);
    s.raw(" rest samples.");
    cw.emit("rest", "Stick rest / drift", Status::Warn, s.c_str(), m.c_str(), kRestThresholds);
    return;
  }

  Status status = Status::Pass;
  double worst_offset = 0;
  const char* worst_axis = "";
  for (int a = 0; a < 4; ++a) {
    const RestAxis r = measure_rest_axis(a, t0, samples);
    put(m, kAxisNames[a], "Mean", rnd(r.mean, 2));
    put(m, kAxisNames[a], "Std", rnd(r.stddev, 2));
    put(m, kAxisNames[a], "PeakToPeak", r.peak);
    const double offset = r.mean - 128;
    const double abs_offset = math::abs(offset);
    status = worst(status, abs_offset <= kRestOffsetPass ? Status::Pass : (abs_offset <= kRestOffsetWarn ? Status::Warn : Status::Fail));
    status = worst(status, r.peak <= kRestNoisePass ? Status::Pass : (r.peak <= kRestNoiseWarn ? Status::Warn : Status::Fail));
    if (abs_offset > math::abs(worst_offset)) {
      worst_offset = offset;
      worst_axis = kAxisNames[a];
    }
  }
  m.end_object();
  s.raw(status == Status::Pass ? "Sticks rest near center (worst offset " : "Rest offset ");
  s.js_number(rnd(worst_offset, 1));
  s.raw(status == Status::Pass ? " on " : " counts on ");
  s.raw(worst_axis);
  s.raw(status == Status::Pass ? ")." : " or noisy rest signal.");
  cw.emit("rest", "Stick rest / drift", status, s.c_str(), m.c_str(), kRestThresholds);
}

struct Geometry {
  uint32_t samples;
  int min_x, max_x, min_y, max_y;
  int bins;
  double roundness;
  double peak;
};

Geometry measure_geometry(int kx, int ky) {
  const double t0 = first_time();
  double bin_max[kCoverageBins] = {};
  Geometry g = {0, 255, 0, 255, 0, 0, 0.0, 0.0};
  for (uint32_t i = 0; i < g_session.count; ++i) {
    const Report& r = g_reports[i];
    if (!(r.t - t0 >= kRestWindowMs)) continue;
    const int x = axis(r, kx), y = axis(r, ky);
    g.min_x = x < g.min_x ? x : g.min_x;
    g.max_x = x > g.max_x ? x : g.max_x;
    g.min_y = y < g.min_y ? y : g.min_y;
    g.max_y = y > g.max_y ? y : g.max_y;
    const double dx = (x - 127.5) / 127.5, dy = (y - 127.5) / 127.5;
    const double radius = math::hypot2(dx, dy);
    if (radius < kCoverageMinRadius) continue;
    ++g.samples;
    g.peak = radius > g.peak ? radius : g.peak;
    double bin = math::floor(((math::atan2(dy, dx) + math::kPi) / (2 * math::kPi)) * kCoverageBins);
    if (bin > kCoverageBins - 1) bin = kCoverageBins - 1;
    const int b = static_cast<int>(bin);
    bin_max[b] = radius > bin_max[b] ? radius : bin_max[b];
  }
  double sum = 0, lo = 0, hi = 0;
  int covered = 0;
  for (int i = 0; i < kCoverageBins; ++i) {
    if (!(bin_max[i] > 0)) continue;
    if (covered == 0) lo = hi = bin_max[i];
    lo = bin_max[i] < lo ? bin_max[i] : lo;
    hi = bin_max[i] > hi ? bin_max[i] : hi;
    sum += bin_max[i];
    ++covered;
  }
  g.bins = covered;
  g.roundness = covered != 0 ? (hi - lo) / (sum / covered) : math::nan_value();
  return g;
}

Status range_status(int low, int high) {
  if (low <= kRangeLowPass && high >= kRangeHighPass) return Status::Pass;
  return low <= kRangeLowWarn && high >= kRangeHighWarn ? Status::Warn : Status::Fail;
}

Status ladder(double value, double pass, double warn, bool higher_is_better) {
  if (higher_is_better) return value >= pass ? Status::Pass : (value >= warn ? Status::Warn : Status::Fail);
  return value <= pass ? Status::Pass : (value <= warn ? Status::Warn : Status::Fail);
}

Status evaluate_stick(const Geometry& g) {
  Status status = range_status(g.min_x, g.max_x);
  status = worst(status, range_status(g.min_y, g.max_y));
  status = worst(status, g.bins >= kCoverageBinsPass ? Status::Pass : (g.bins >= kCoverageBinsWarn ? Status::Warn : Status::Fail));
  status = worst(status, ladder(g.roundness, kRoundnessPass, kRoundnessWarn, false));
  return worst(status, ladder(g.peak, kPeakPass, kPeakWarn, true));
}

void check_sticks(CheckWriter& cw) {
  Writer m(g_measured, sizeof(g_measured));
  Writer s(g_summary, sizeof(g_summary));
  m.begin_object();
  Status status = Status::Pass;
  const char* notes[2] = {nullptr, nullptr};
  char* const note_buffers[2] = {g_note_a, g_note_b};
  int note_count = 0;
  for (int side = 0; side < 2; ++side) {
    const char* name = side == 0 ? "left" : "right";
    const Geometry g = measure_geometry(side * 2, side * 2 + 1);
    put(m, name, "MinX", g.min_x);
    put(m, name, "MaxX", g.max_x);
    put(m, name, "MinY", g.min_y);
    put(m, name, "MaxY", g.max_y);
    put(m, name, "Bins", g.bins);
    put(m, name, "Roundness", rnd(g.roundness, 3));
    put(m, name, "PeakRadius", rnd(g.peak, 3));
    if (g.samples < kCoverageMinSamples || g.max_x - g.min_x < kRangeExercisedSpan) {
      status = worst(status, Status::Warn);
      Writer n(note_buffers[note_count], 256);
      n.raw(name);
      n.raw(" stick was not rotated through its range (or does not respond).");
      notes[note_count] = note_buffers[note_count];
      ++note_count;
    } else {
      status = worst(status, evaluate_stick(g));
    }
  }
  m.end_object();
  s.raw(status == Status::Pass ? "Both sticks cover the full range with a round gate."
                               : (note_count > 0 ? notes[0] : "Range, coverage or circularity outside limits."));
  cw.emit("sticks", "Stick range & circularity", status, s.c_str(), m.c_str(),
          R"J({"range":"min ≤ 15 and max ≥ 240 per axis (warn ≤ 40 / ≥ 215)","coverage":"≥ 32/36 angle bins (warn ≥ 24)","circularity":"radius spread ≤ 0.12 (warn ≤ 0.2)","peak":"peak radius ≥ 0.9 (warn ≥ 0.75)"})J",
          notes[0], notes[1]);
}

uint8_t trigger_value(uint32_t index, int key) { return key == 0 ? g_reports[index].l2 : g_reports[index].r2; }

// Returns the status of one trigger; fills notes when it was not pressed.
Status analyze_trigger(int key, Writer& m, char* note, bool& has_note) {
  const char* lower = key == 0 ? "l2" : "r2";
  const uint32_t n = g_session.count;
  int low = 255, high = 0;
  for (uint32_t i = 0; i < n; ++i) {
    const int v = trigger_value(i, key);
    low = v < low ? v : low;
    high = v > high ? v : high;
  }
  put(m, lower, "Min", low);
  put(m, lower, "Max", high);
  put(m, lower, "Travel", high - low);
  if (high - low < kTriggerExercisedTravel) {
    char k[16];
    Writer w(k, sizeof(k));
    w.raw(lower);
    w.raw("Backsteps");
    m.field_null(w.c_str());
    Writer text(note, 256);
    text.raw(key == 0 ? "L2" : "R2");
    text.raw(" was not pressed.");
    has_note = true;
    return Status::Warn;
  }
  // First sample at or above 98% of the maximum, then walk back to the start of that ramp.
  uint32_t first_high = 0;
  while (first_high < n && !(trigger_value(first_high, key) >= high * 0.98)) ++first_high;
  uint32_t ramp_start = first_high;
  while (ramp_start > 0 && trigger_value(ramp_start - 1, key) > low + 2) --ramp_start;
  uint32_t backsteps = 0;
  for (uint32_t i = ramp_start + 1; i <= first_high; ++i) {
    if (trigger_value(i, key) < trigger_value(i - 1, key) - kTriggerBackstep) ++backsteps;
  }
  put(m, lower, "Backsteps", backsteps);
  Status status = low <= kTriggerLowMax && high >= kTriggerHighMin ? Status::Pass : Status::Fail;
  return worst(status, backsteps == 0 ? Status::Pass : (backsteps <= 2 ? Status::Warn : Status::Fail));
}

void check_triggers(CheckWriter& cw) {
  Writer m(g_measured, sizeof(g_measured));
  Writer s(g_summary, sizeof(g_summary));
  m.begin_object();
  Status status = g_session.count == 0 ? Status::Warn : Status::Pass;
  const char* notes[2] = {nullptr, nullptr};
  char* const note_buffers[2] = {g_note_a, g_note_b};
  int note_count = 0;
  for (int key = 0; key < 2 && g_session.count != 0; ++key) {
    bool has_note = false;
    status = worst(status, analyze_trigger(key, m, note_buffers[note_count], has_note));
    if (has_note) {
      notes[note_count] = note_buffers[note_count];
      ++note_count;
    }
  }
  m.end_object();
  s.raw(status == Status::Pass ? "Both triggers reach rest and full-press endpoints with monotonic travel."
                               : (note_count > 0 ? notes[0] : "Trigger endpoint or monotonicity outside limits."));
  cw.emit("triggers", "Trigger travel", status, s.c_str(), m.c_str(),
          R"J({"endpoints":"rest ≤ 8, full press ≥ 245","monotonic":"no backward step > 3 counts on the first press ramp"})J",
          notes[0], notes[1]);
}

enum class StepStatus : uint8_t { Pass, Fail, Pending };

struct ButtonStep {
  StepStatus status;
  double prompted_at;
  double pressed_at;
};

bool pressed(uint32_t index, int id) { return ((g_reports[index].buttons >> id) & 1u) != 0; }

// Rising edge of button `id` at or after `start` and not later than `deadline`.
bool find_press(int id, uint32_t start, double deadline, double& pressed_at, uint32_t& next_cursor) {
  for (uint32_t index = start; index < g_session.count; ++index) {
    if (g_reports[index].t > deadline) break;
    if (pressed(index, id) && !(index > 0 && pressed(index - 1, id))) {
      pressed_at = g_reports[index].t;
      next_cursor = index + 1;
      return true;
    }
  }
  return false;
}

void evaluate_buttons(double start_ms, ButtonStep steps[kButtonCount]) {
  const uint32_t n = g_session.count;
  const double last_t = n != 0 ? g_reports[n - 1].t : start_ms;
  double prompt_start = start_ms;
  uint32_t cursor = n;
  for (uint32_t i = 0; i < n; ++i) {
    if (g_reports[i].t >= start_ms) {
      cursor = i;
      break;
    }
  }
  bool prior_pending = false;
  for (int id = 0; id < kButtonCount; ++id) {
    ButtonStep& step = steps[id];
    step.prompted_at = prompt_start;
    step.pressed_at = 0;
    step.status = StepStatus::Pending;
    if (!prior_pending) {
      const double deadline = prompt_start + kButtonTimeoutMs;
      double pressed_at = 0;
      uint32_t next_cursor = cursor;
      if (find_press(id, cursor, deadline, pressed_at, next_cursor)) {
        step.status = StepStatus::Pass;
        step.pressed_at = pressed_at;
        cursor = next_cursor;
        prompt_start = pressed_at;
      } else if (last_t > deadline) {
        step.status = StepStatus::Fail;
        prompt_start = deadline;
        while (cursor < n && g_reports[cursor].t < prompt_start) ++cursor;
      }
    }
    prior_pending = step.status == StepStatus::Pending;
  }
}

void write_button_measured(Writer& m, const ButtonStep* steps, int passed, int failed, int pending, const char* list) {
  m.begin_object();
  m.field("passed", passed);
  m.field("failed", failed);
  m.field("pending", pending);
  if (failed != 0) m.field("failedControls", list); else m.field_null("failedControls");
  for (int i = 0; i < kButtonCount; ++i) {
    if (steps[i].status == StepStatus::Pass) {
      char v[48];
      Writer w(v, sizeof(v));
      w.js_number(rnd(steps[i].pressed_at - steps[i].prompted_at, 0));
      w.raw(" ms");
      m.field(kButtonNames[i], w.c_str());
    } else {
      m.field(kButtonNames[i], steps[i].status == StepStatus::Fail ? "fail" : "pending");
    }
  }
  m.end_object();
}

void check_buttons(CheckWriter& cw) {
  constexpr const char* thresholds =
      R"J({"timeout":"2000 ms per prompted control","detection":"rising edge of the decoded bit"})J";
  Writer m(g_measured, sizeof(g_measured));
  Writer s(g_summary, sizeof(g_summary));
  if (!g_session.buttons_present) {
    m.begin_object();
    m.field_bool("started", false);
    m.end_object();
    cw.emit("buttons", "Guided button sequence", Status::Warn, "Guided button prompts have not been started.", m.c_str(), thresholds);
    return;
  }
  ButtonStep steps[kButtonCount];
  evaluate_buttons(g_session.buttons_start, steps);
  int failed = 0, pending = 0, first_pending = -1;
  char joined[512];
  Writer list(joined, sizeof(joined));
  for (int i = 0; i < kButtonCount; ++i) {
    if (steps[i].status == StepStatus::Fail) {
      if (failed++ != 0) list.raw(", ");
      list.raw(kButtonLabels[i]);
    }
    if (steps[i].status == StepStatus::Pending && pending++ == 0) first_pending = i;
  }
  const int passed = kButtonCount - failed - pending;
  const Status status = failed != 0 ? Status::Fail : (pending != 0 ? Status::Warn : Status::Pass);
  write_button_measured(m, steps, passed, failed, pending, list.c_str());
  if (failed != 0) {
    s.raw("No press seen within the timeout: ");
    s.raw(list.c_str());
    s.raw(".");
  } else if (pending != 0) {
    s.raw("Waiting for ");
    s.raw(kButtonLabels[first_pending]);
    s.raw(" (");
    s.uint(static_cast<uint64_t>(passed));
    s.raw("/");
    s.uint(kButtonCount);
    s.raw(" done).");
  } else {
    s.raw("All ");
    s.uint(kButtonCount);
    s.raw(" controls pressed in sequence.");
  }
  cw.emit("buttons", "Guided button sequence", status, s.c_str(), m.c_str(), thresholds);
}

struct RateStats {
  double dropped;
  uint32_t duplicates;
  uint32_t non_monotonic;
  double p50, p95, p99, max, mean_hz, drop_ratio;
};

RateStats measure_rate() {
  const uint32_t n = g_session.count;
  uint32_t intervals = 0;
  RateStats r = {};
  for (uint32_t i = 1; i < n; ++i) {
    const Report& cur = g_reports[i];
    const Report& prev = g_reports[i - 1];
    if (cur.t < prev.t) ++r.non_monotonic; else g_scratch[intervals++] = cur.t - prev.t;
    const uint32_t gap = static_cast<uint8_t>(cur.seq - prev.seq);
    if (gap == 0) ++r.duplicates; else r.dropped += gap - 1;
  }
  heap_sort(g_scratch, intervals);
  r.p50 = pct(g_scratch, intervals, 0.5);
  r.p95 = pct(g_scratch, intervals, 0.95);
  r.p99 = pct(g_scratch, intervals, 0.99);
  r.max = intervals != 0 ? g_scratch[intervals - 1] : 0.0;
  const double span = g_reports[n - 1].t - g_reports[0].t;
  r.mean_hz = span > 0 ? (static_cast<double>(n - 1) / span) * 1000 : 0.0;
  r.drop_ratio = r.dropped / (r.dropped + n - 1);
  return r;
}

void check_rate(CheckWriter& cw) {
  constexpr const char* thresholds =
      R"J({"interval":"p50 ≤ 10 ms (≥ 100 Hz); p99 ≤ 25 ms or warn","sequence":"0 sequence gaps to pass; fail above 2% missing","sample":"≥ 50 reports"})J";
  const uint32_t n = g_session.count;
  Writer m(g_measured, sizeof(g_measured));
  Writer s(g_summary, sizeof(g_summary));
  if (n < kRateMinReports) {
    m.begin_object();
    m.field("reports", n);
    m.end_object();
    s.raw("Not enough data yet. ");
    s.uint(n);
    s.raw(" reports.");
    cw.emit("rate", "Report rate & drops", Status::Warn, s.c_str(), m.c_str(), thresholds);
    return;
  }
  const RateStats r = measure_rate();
  const Status status = (r.p50 > kRateP50MaxMs || r.drop_ratio > kDropFailRatio) ? Status::Fail
      : (r.dropped > 0 || r.p99 > kRateP99WarnMs || r.duplicates > 0 || r.non_monotonic > 0) ? Status::Warn : Status::Pass;

  m.begin_object();
  m.field("reports", n);
  m.field("meanHz", rnd(r.mean_hz, 1));
  m.field("p50Ms", rnd(r.p50, 2));
  m.field("p95Ms", rnd(r.p95, 2));
  m.field("p99Ms", rnd(r.p99, 2));
  m.field("maxMs", rnd(r.max, 2));
  m.field("sequenceGaps", r.dropped);
  m.field("dropRatioPct", rnd(r.drop_ratio * 100, 2));
  m.field("duplicateSeq", r.duplicates);
  m.field("nonMonotonicTimestamps", r.non_monotonic);
  m.end_object();
  s.js_number(rnd(r.mean_hz, 1));
  s.raw(" Hz, p50 ");
  s.js_number(rnd(r.p50, 2));
  s.raw(" / p95 ");
  s.js_number(rnd(r.p95, 2));
  s.raw(" / p99 ");
  s.js_number(rnd(r.p99, 2));
  s.raw(" ms, ");
  s.js_number(r.dropped);
  s.raw(" missing by sequence counter.");
  cw.emit("rate", "Report rate & drops", status, s.c_str(), m.c_str(), thresholds,
          "Sequence counter is byte 7 of the USB report (provisional); it is assumed to increment by one per report.");
}

constexpr const char* kBatteryNames[5] = {"discharging", "charging", "full", "error", "unknown"};

void check_battery(CheckWriter& cw) {
  constexpr const char* thresholds = R"J({"state":"discharging / charging / full","low":"warn at ≤ 10%"})J";
  Writer m(g_measured, sizeof(g_measured));
  Writer s(g_summary, sizeof(g_summary));
  if (g_session.count == 0) {
    m.begin_object();
    m.end_object();
    cw.emit("battery", "Battery readout", Status::Warn, "No reports yet.", m.c_str(), thresholds);
    return;
  }
  const Battery& b = g_reports[g_session.count - 1].battery;
  const char* state = kBatteryNames[static_cast<int>(b.state)];
  m.begin_object();
  m.field("state", state);
  if (b.percent < 0) m.field_null("percent"); else m.field("percent", b.percent);
  m.field("levelNibble", b.nibble);
  m.field("chargeCode", b.charge_code);
  m.end_object();
  const Status status = b.state == BatteryState::Error ? Status::Fail
      : (b.state == BatteryState::Unknown || b.percent < 0) ? Status::Warn
      : (b.state == BatteryState::Discharging && b.percent <= kBatteryLowPercent) ? Status::Warn : Status::Pass;
  if (b.percent < 0) {
    constexpr char digits[] = "0123456789abcdef";
    s.raw("Battery state ");
    s.raw(state);
    s.raw(" (code 0x");
    s.ch(digits[b.charge_code]);
    s.raw(").");
  } else {
    s.uint(static_cast<uint64_t>(b.percent));
    s.raw("% · ");
    s.raw(state);
  }
  cw.emit("battery", "Battery readout", status, s.c_str(), m.c_str(), thresholds,
          "Decoded from status byte 53 per the Linux driver (nibble×10+5); percent is coarse and unverified.");
}

double gyro_magnitude(const Report& r) { return math::hypot3(r.gyro.x, r.gyro.y, r.gyro.z); }

void check_motion(CheckWriter& cw) {
  constexpr const char* thresholds = R"J({"sensors":"non-zero accelerometer data present","touch":"informational"})J";
  Writer m(g_measured, sizeof(g_measured));
  const uint32_t n = g_session.count;
  if (n == 0) {
    m.begin_object();
    m.end_object();
    cw.emit("motion", "Motion, touch & mute", Status::Warn, "No reports yet.", m.c_str(), thresholds);
    return;
  }
  double mag_sum = 0, gyro_sum = 0;
  bool live = false, monotonic = true, mute = false;
  uint32_t touch_reports = 0;
  for (uint32_t i = 0; i < n; ++i) {
    const Report& r = g_reports[i];
    const double mag = math::hypot3(r.accel.x, r.accel.y, r.accel.z);
    mag_sum += mag;
    gyro_sum += gyro_magnitude(r);
    live = live || mag > 0;
    if (r.touch[0].active || r.touch[1].active) ++touch_reports;
    if (((r.buttons >> 18) & 1u) != 0) mute = true;
    if (i > 0 && static_cast<uint32_t>(r.sensor_timestamp - g_reports[i - 1].sensor_timestamp) >= 0x80000000u) monotonic = false;
  }
  const double gyro_mean = gyro_sum / n;
  double sq = 0;
  for (uint32_t i = 0; i < n; ++i) {
    const double dv = gyro_magnitude(g_reports[i]) - gyro_mean;
    sq += dv * dv;
  }
  m.begin_object();
  m.field("accelMeanMagnitude", rnd(mag_sum / n, 0));
  m.field("gyroMagnitudeStd", rnd(n < 2 ? 0.0 : math::sqrt(sq / (n - 1)), 1));
  m.field("reportsWithTouch", touch_reports);
  m.field_bool("sensorTimestampMonotonic", monotonic);
  m.field_bool("muteSeen", mute);
  m.end_object();
  cw.emit("motion", "Motion, touch & mute", live ? Status::Pass : Status::Warn,
          live ? "Accelerometer data is non-zero." : "Accelerometer reads all zero: sensor stream missing or layout wrong.",
          m.c_str(), thresholds);
}

void check_output(CheckWriter& cw) {
  constexpr const char* thresholds =
      R"J({"accepted":"sendReport/write resolved without error","effect":"not measurable by this bench"})J";
  Writer m(g_measured, sizeof(g_measured));
  Writer s(g_summary, sizeof(g_summary));
  if (g_session.output_attempts == 0) {
    m.begin_object();
    m.field("attempts", 0.0);
    m.end_object();
    cw.emit("output", "Output command", Status::Warn, "No output command sent.", m.c_str(), thresholds);
    return;
  }
  constexpr const char* transports[3] = {"webhid", "node-hid", "win32-hid"};
  m.begin_object();
  m.field("attempts", g_session.output_attempts);
  m.field("accepted", g_session.output_accepted);
  m.field("lastResult", g_session.last_accepted ? "accepted" : "rejected");
  m.field("lastTransport", transports[static_cast<int>(g_session.last_transport)]);
  m.end_object();
  if (!g_session.last_accepted) {
    s.raw("Command rejected: ");
    s.raw(g_session.last_has_error ? g_session.last_error : "unknown error");
    cw.emit("output", "Output command", Status::Fail, s.c_str(), m.c_str(), thresholds);
    return;
  }
  cw.emit("output", "Output command", Status::Pass,
          "Command accepted by the transport. Physical effect and report layout are not verified.", m.c_str(), thresholds,
          "Accepted means the write call did not throw. Confirm lightbar/rumble/trigger behavior by eye and hand.");
}

}  // namespace

const char* status_name(Status status) {
  switch (status) {
    case Status::Pass: return "pass";
    case Status::Warn: return "warn";
    default: return "fail";
  }
}

void session_reset() { g_session = SessionState{}; }

bool session_push(uint8_t report_id, const uint8_t* payload, size_t payload_length, double t) {
  char text[kMessageCapacity];
  Writer message(text, sizeof(text));
  Report report;
  const ParseFailure failure = parse_input_report(report_id, payload, payload_length, t, report, &message);
  if (failure != ParseFailure::None) {
    if (g_session.rejected == 0) c_copy(g_session.first_rejection, sizeof(g_session.first_rejection), message.c_str());
    ++g_session.rejected;
    return true;
  }
  if (g_session.count >= kMaxReports) return false;
  g_reports[g_session.count++] = report;
  return true;
}

void session_set_buttons_start(bool present, double t) {
  g_session.buttons_present = present;
  g_session.buttons_start = t;
}

void session_record_output(bool accepted, Transport transport, const char* error, size_t error_length) {
  ++g_session.output_attempts;
  if (accepted) ++g_session.output_accepted;
  g_session.last_accepted = accepted;
  g_session.last_transport = transport;
  g_session.last_has_error = error != nullptr;
  g_session.last_error[0] = '\0';
  if (error == nullptr) return;
  size_t i = 0;
  for (; i < error_length && i + 1 < sizeof(g_session.last_error); ++i) g_session.last_error[i] = error[i];
  g_session.last_error[i] = '\0';
}

void session_clear_outputs() {
  g_session.output_attempts = 0;
  g_session.output_accepted = 0;
  g_session.last_accepted = false;
  g_session.last_transport = Transport::WebHid;
  g_session.last_has_error = false;
  g_session.last_error[0] = '\0';
}

uint32_t session_report_count() { return g_session.count; }
uint32_t session_rejected_count() { return g_session.rejected; }

Status write_diagnostics_json(Writer& out) {
  Writer checks(g_checks, sizeof(g_checks));
  checks.begin_array();
  CheckWriter cw{checks};
  check_signature(cw);
  check_rest(cw);
  check_sticks(cw);
  check_triggers(cw);
  check_buttons(cw);
  check_rate(cw);
  check_battery(cw);
  check_motion(cw);
  check_output(cw);
  checks.end_array();

  const uint32_t n = g_session.count;
  out.begin_object();
  out.field("overall", status_name(cw.overall));
  out.key("checks");
  out.json(checks.c_str());
  out.field("reportCount", n);
  out.field("durationMs", n != 0 ? g_reports[n - 1].t - g_reports[0].t : 0.0);
  out.end_object();
  return checks.overflowed() ? Status::Fail : cw.overall;
}

}  // namespace dualsense
