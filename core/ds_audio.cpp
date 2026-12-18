#include "dualsense_core.hpp"

#include "ds_math.hpp"

// Port of src/audio/analysis.ts (Goertzel level, in-window residual noise, SNR, classification).

namespace dualsense {

namespace {

constexpr double kLeadMs = 500, kSlotMs = 1000, kWindowStartMs = 300, kWindowEndMs = 600;
constexpr double kNoiseStartMs = 100, kNoiseEndMs = 450;
constexpr double kPassLevelDbfs = -45, kPassSnrDb = 20, kWarnLevelDbfs = -60, kWarnSnrDb = 10;
constexpr double kDbFloor = -120;
constexpr double kSqrt2 = 1.4142135623730951;
constexpr int kToneCount = 5;
constexpr double kSweepHz[kToneCount] = {250, 500, 1000, 2000, 4000};

double db(double linear) {
  const double clamped = linear > 1e-12 ? linear : 1e-12;
  const double value = 20 * math::log10(clamped);
  return value > kDbFloor ? value : kDbFloor;
}

double goertzel_amplitude(const float* samples, uint32_t start, uint32_t end, double sample_rate, double target_hz) {
  if (end <= start) return 0.0;
  const double n = static_cast<double>(end - start);
  const double coeff = 2 * math::cos((2 * math::kPi * target_hz) / sample_rate);
  double q1 = 0, q2 = 0;
  for (uint32_t i = start; i < end; ++i) {
    const double q0 = coeff * q1 - q2 + samples[i];
    q2 = q1;
    q1 = q0;
  }
  const double power = q1 * q1 + q2 * q2 - coeff * q1 * q2;
  return (2 * math::sqrt(power > 0 ? power : 0.0)) / n;
}

double mean_square(const float* samples, uint32_t start, uint32_t end) {
  double sum = 0;
  for (uint32_t i = start; i < end; ++i) sum += static_cast<double>(samples[i]) * samples[i];
  return end > start ? sum / static_cast<double>(end - start) : 0.0;
}

Status classify(double level, double snr) {
  if (level >= kPassLevelDbfs && snr >= kPassSnrDb) return Status::Pass;
  if (level >= kWarnLevelDbfs && snr >= kWarnSnrDb) return Status::Warn;
  return Status::Fail;
}

uint32_t to_samples(double ms, double sample_rate) {
  const double v = math::js_round((ms / 1000) * sample_rate);
  return v < 0 ? 0u : static_cast<uint32_t>(v);
}

}  // namespace

bool analyze_sweep_json(Writer& out, const float* samples, uint32_t count, double sample_rate, AudioSource source) {
  if (samples == nullptr || !(sample_rate > 0)) return false;
  const uint32_t noise_start = to_samples(kNoiseStartMs, sample_rate);
  const uint32_t noise_end_raw = to_samples(kNoiseEndMs, sample_rate);
  const uint32_t noise_end = count < noise_end_raw ? count : noise_end_raw;
  const double noise_floor = db(math::sqrt(mean_square(samples, noise_start, noise_end)));

  out.begin_object();
  out.field("source", source == AudioSource::Generated ? "generated" : "device");
  out.field("sampleRate", sample_rate);
  out.field("durationMs", math::js_round((static_cast<double>(count) / sample_rate) * 1000));
  out.field("noiseFloorDbfs", math::round_digits(noise_floor, 1));
  out.key("tones");
  out.begin_array();
  Status overall = Status::Pass;
  for (int k = 0; k < kToneCount; ++k) {
    const uint32_t start = to_samples(kLeadMs + k * kSlotMs + kWindowStartMs, sample_rate);
    const uint32_t end = to_samples(kLeadMs + k * kSlotMs + kWindowEndMs, sample_rate);
    out.begin_object();
    out.field("hz", kSweepHz[k]);
    if (end > count) {
      out.field("levelDbfs", kDbFloor);
      out.field("noiseDbfs", kDbFloor);
      out.field("snrDb", 0.0);
      out.field("status", "fail");
      out.field("note", "Recording ended before this tone window.");
      overall = Status::Fail;
    } else {
      const double amp = goertzel_amplitude(samples, start, end, sample_rate, kSweepHz[k]);
      const double residual = mean_square(samples, start, end) - (amp * amp) / 2;
      const double level = db(amp);
      const double noise = db(math::sqrt(residual > 0 ? residual : 0.0));
      const double snr_raw = db(amp / kSqrt2) - noise;
      const double snr = snr_raw > 0 ? snr_raw : 0.0;
      const Status status = classify(level, snr);
      out.field("levelDbfs", math::round_digits(level, 1));
      out.field("noiseDbfs", math::round_digits(noise, 1));
      out.field("snrDb", math::round_digits(snr, 1));
      out.field("status", status_name(status));
      if (status > overall) overall = status;
    }
    out.end_object();
  }
  out.end_array();
  out.field("overall", status_name(overall));
  out.key("thresholds");
  out.begin_object();
  out.field("passLevelDbfs", kPassLevelDbfs);
  out.field("passSnrDb", kPassSnrDb);
  out.field("warnLevelDbfs", kWarnLevelDbfs);
  out.field("warnSnrDb", kWarnSnrDb);
  out.end_object();
  out.end_object();
  return true;
}

}  // namespace dualsense
