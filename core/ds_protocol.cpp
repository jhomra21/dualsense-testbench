#include "dualsense_core.hpp"

#include "ds_math.hpp"

namespace dualsense {

namespace {

// Offsets index a buffer whose byte 0 is the report ID (see src/protocol/constants.ts).
constexpr uint8_t kUsbReportId = 0x01;
constexpr uint8_t kBluetoothFullReportId = 0x31;
constexpr size_t kBluetoothSimpleLength = 10;

constexpr size_t kLeftX = 1, kLeftY = 2, kRightX = 3, kRightY = 4, kL2 = 5, kR2 = 6, kSeq = 7;
constexpr size_t kButtons0 = 8, kButtons1 = 9, kButtons2 = 10;
constexpr size_t kGyro = 16, kAccel = 22, kSensorTimestamp = 28, kTouch0 = 33, kTouch1 = 37, kStatus = 53, kStatus1 = 54;

struct ButtonBit {
  size_t offset;
  uint8_t mask;
};

// Button indices 4..18; indices 0..3 (d-pad) come from the hat switch.
constexpr ButtonBit kBitButtons[15] = {
    {kButtons0, 0x10}, {kButtons0, 0x20}, {kButtons0, 0x40}, {kButtons0, 0x80},
    {kButtons1, 0x01}, {kButtons1, 0x02}, {kButtons1, 0x04}, {kButtons1, 0x08},
    {kButtons1, 0x10}, {kButtons1, 0x20}, {kButtons1, 0x40}, {kButtons1, 0x80},
    {kButtons2, 0x01}, {kButtons2, 0x02}, {kButtons2, 0x04}};

constexpr const char* kDpadNames[9] = {"N", "NE", "E", "SE", "S", "SW", "W", "NW", "none"};
constexpr const char* kBatteryNames[5] = {"discharging", "charging", "full", "error", "unknown"};
constexpr const char* kHint = "Connect the controller with a USB cable; this bench decodes USB reports only.";

constexpr uint32_t kUp = 1u << 0, kDown = 1u << 1, kLeft = 1u << 2, kRight = 1u << 3;

int16_t read_i16(const uint8_t* b, size_t o) {
  return static_cast<int16_t>(static_cast<uint16_t>(b[o] | (b[o + 1] << 8)));
}

uint32_t read_u32(const uint8_t* b, size_t o) {
  return static_cast<uint32_t>(b[o]) | (static_cast<uint32_t>(b[o + 1]) << 8) |
         (static_cast<uint32_t>(b[o + 2]) << 16) | (static_cast<uint32_t>(b[o + 3]) << 24);
}

uint32_t dpad_buttons(uint8_t hat) {
  switch (hat) {
    case 0: return kUp;
    case 1: return kUp | kRight;
    case 2: return kRight;
    case 3: return kDown | kRight;
    case 4: return kDown;
    case 5: return kDown | kLeft;
    case 6: return kLeft;
    case 7: return kUp | kLeft;
    default: return 0;
  }
}

TouchPoint decode_touch(const uint8_t* b, size_t o) {
  TouchPoint p;
  p.active = (b[o] & 0x80) == 0;
  p.id = b[o] & 0x7f;
  p.x = static_cast<uint16_t>(b[o + 1] | ((b[o + 2] & 0x0f) << 8));
  p.y = static_cast<uint16_t>((b[o + 2] >> 4) | (b[o + 3] << 4));
  return p;
}

Battery decode_battery(uint8_t status) {
  Battery b;
  b.nibble = status & 0x0f;
  b.charge_code = status >> 4;
  const int level = b.nibble * 10 + 5 > 100 ? 100 : b.nibble * 10 + 5;
  switch (b.charge_code) {
    case 0x0: b.percent = static_cast<int8_t>(level); b.state = BatteryState::Discharging; break;
    case 0x1: b.percent = static_cast<int8_t>(level); b.state = BatteryState::Charging; break;
    case 0x2: b.percent = 100; b.state = BatteryState::Full; break;
    case 0xa:
    case 0xb:
    case 0xf: b.percent = -1; b.state = BatteryState::Error; break;
    default: b.percent = -1; b.state = BatteryState::Unknown; break;
  }
  return b;
}

void write_message(Writer* message, const char* head, uint8_t id, const char* mid, size_t length, const char* tail) {
  if (message == nullptr) return;
  message->raw(head);
  message->raw("0x");
  message->hex_byte(id);
  message->raw(mid);
  if (tail != nullptr) {
    message->uint(length);
    message->raw(tail);
  }
  message->raw(kHint);
}

void write_vec(Writer& out, const char* name, const Vec3& v) {
  out.key(name);
  out.begin_object();
  out.field("x", v.x);
  out.field("y", v.y);
  out.field("z", v.z);
  out.end_object();
}

void write_touch(Writer& out, const TouchPoint& p) {
  out.begin_object();
  out.field_bool("active", p.active);
  out.field("id", p.id);
  out.field("x", p.x);
  out.field("y", p.y);
  out.end_object();
}

// ECMAScript byte(): clamp(round(finite ? v : 0), 0, 255).
uint8_t clamp_byte(double v) {
  const double r = math::js_round(math::is_finite(v) ? v : 0.0);
  return static_cast<uint8_t>(r < 0.0 ? 0.0 : (r > 255.0 ? 255.0 : r));
}

size_t encode_trigger(const TriggerRequest& t, uint8_t* out) {
  switch (t.mode) {
    case 1: out[0] = 0x01; out[1] = clamp_byte(t.a); out[2] = clamp_byte(t.b); return 3;
    case 2: out[0] = 0x02; out[1] = clamp_byte(t.a); out[2] = clamp_byte(t.b); out[3] = clamp_byte(t.c); return 4;
    case 3: out[0] = 0x06; out[1] = clamp_byte(t.a); out[2] = clamp_byte(t.b); out[3] = clamp_byte(t.c); return 4;
    default: out[0] = 0x00; return 1;
  }
}

}  // namespace

const char* const kButtonNames[kButtonCount] = {
    "up", "down", "left", "right", "square", "cross", "circle", "triangle", "l1", "r1",
    "l2", "r2", "create", "options", "l3", "r3", "ps", "touchpad", "mute"};

const char* const kButtonLabels[kButtonCount] = {
    "D-pad Up", "D-pad Down", "D-pad Left", "D-pad Right", "Square", "Cross", "Circle", "Triangle",
    "L1", "R1", "L2 (digital)", "R2 (digital)", "Create", "Options", "L3", "R3", "PS", "Touchpad click",
    "Mic mute"};

const char* failure_name(ParseFailure failure) {
  switch (failure) {
    case ParseFailure::Bluetooth: return "bluetooth";
    case ParseFailure::UnsupportedId: return "unsupported-id";
    case ParseFailure::WrongLength: return "wrong-length";
    default: return "";
  }
}

ParseFailure parse_input_report(uint8_t report_id, const uint8_t* payload, size_t payload_length,
                                double t, Report& out, Writer* message) {
  const size_t length = payload_length + 1;
  if (report_id == kBluetoothFullReportId || (report_id == kUsbReportId && length == kBluetoothSimpleLength)) {
    write_message(message, "Bluetooth-format report (ID ", report_id, ", ", length, " bytes) received. ");
    return ParseFailure::Bluetooth;
  }
  if (report_id != kUsbReportId) {
    write_message(message, "Unsupported input report ID ", report_id, ". ", 0, nullptr);
    return ParseFailure::UnsupportedId;
  }
  if (length != kUsbInputLength) {
    if (message != nullptr) {
      message->raw("USB input report should be 64 bytes including ID but was ");
      message->uint(length);
      message->raw(". ");
      message->raw(kHint);
    }
    return ParseFailure::WrongLength;
  }

  uint8_t b[kUsbInputLength];
  b[0] = report_id;
  for (size_t i = 0; i < payload_length; ++i) b[i + 1] = payload[i];

  const uint8_t hat = b[kButtons0] & 0x0f;
  out.t = t;
  out.seq = b[kSeq];
  out.lx = b[kLeftX]; out.ly = b[kLeftY]; out.rx = b[kRightX]; out.ry = b[kRightY];
  out.l2 = b[kL2]; out.r2 = b[kR2];
  out.dpad = hat >= 8 ? 8 : hat;
  out.buttons = dpad_buttons(out.dpad);
  for (int i = 0; i < 15; ++i) {
    if ((b[kBitButtons[i].offset] & kBitButtons[i].mask) != 0) out.buttons |= 1u << (i + 4);
  }
  out.gyro = {read_i16(b, kGyro), read_i16(b, kGyro + 2), read_i16(b, kGyro + 4)};
  out.accel = {read_i16(b, kAccel), read_i16(b, kAccel + 2), read_i16(b, kAccel + 4)};
  out.sensor_timestamp = read_u32(b, kSensorTimestamp);
  out.touch[0] = decode_touch(b, kTouch0);
  out.touch[1] = decode_touch(b, kTouch1);
  out.battery = decode_battery(b[kStatus]);
  out.status1 = b[kStatus1];
  return ParseFailure::None;
}

void write_report_json(Writer& out, const Report& r) {
  out.begin_object();
  out.field("t", r.t);
  out.field("seq", r.seq);
  out.field("lx", r.lx); out.field("ly", r.ly); out.field("rx", r.rx); out.field("ry", r.ry);
  out.field("l2", r.l2); out.field("r2", r.r2);
  out.field("dpad", kDpadNames[r.dpad]);
  out.key("buttons");
  out.begin_object();
  for (int i = 0; i < kButtonCount; ++i) out.field_bool(kButtonNames[i], (r.buttons >> i) & 1u);
  out.end_object();
  write_vec(out, "gyro", r.gyro);
  write_vec(out, "accel", r.accel);
  out.field("sensorTimestamp", r.sensor_timestamp);
  out.key("touch");
  out.begin_array();
  write_touch(out, r.touch[0]);
  write_touch(out, r.touch[1]);
  out.end_array();
  out.key("battery");
  out.begin_object();
  out.field("nibble", r.battery.nibble);
  out.field("chargeCode", r.battery.charge_code);
  if (r.battery.percent < 0) out.field_null("percent"); else out.field("percent", r.battery.percent);
  out.field("state", kBatteryNames[static_cast<int>(r.battery.state)]);
  out.end_object();
  out.key("jack");
  out.begin_object();
  out.field_bool("headphones", (r.status1 & 0x01) != 0);
  out.field_bool("microphone", (r.status1 & 0x02) != 0);
  out.field_bool("micMuted", (r.status1 & 0x04) != 0);
  out.end_object();
  out.end_object();
}

void write_parse_result_json(Writer& out, uint8_t report_id, const uint8_t* payload,
                             size_t payload_length, double t) {
  Report report;
  char text[256];
  Writer message(text, sizeof(text));
  const ParseFailure failure = parse_input_report(report_id, payload, payload_length, t, report, &message);
  out.begin_object();
  if (failure == ParseFailure::None) {
    out.field_bool("ok", true);
    out.key("report");
    write_report_json(out, report);
  } else {
    out.field_bool("ok", false);
    out.field("reason", failure_name(failure));
    out.key("message");
    out.string(message.c_str(), message.size());
  }
  out.end_object();
}

void build_output_report(const OutputRequest& q, uint8_t out[kOutputLength]) {
  for (size_t i = 0; i < kOutputLength; ++i) out[i] = 0;
  out[0] = 0x02;
  out[1] = 0x01 | 0x02;  // compatible vibration + haptics select
  out[3] = clamp_byte(q.rumble_right);
  out[4] = clamp_byte(q.rumble_left);
  if (q.mic_led >= 0) {
    out[2] |= 0x01;
    out[9] = static_cast<uint8_t>(q.mic_led);
  }
  if (q.right.mode >= 0) {
    out[1] |= 0x04;
    encode_trigger(q.right, out + 11);
  }
  if (q.left.mode >= 0) {
    out[1] |= 0x08;
    encode_trigger(q.left, out + 22);
  }
  if (q.has_lightbar) {
    out[2] |= 0x04;
    out[39] |= 0x02;
    out[42] = 0x02;
    out[45] = clamp_byte(q.lightbar_r);
    out[46] = clamp_byte(q.lightbar_g);
    out[47] = clamp_byte(q.lightbar_b);
  }
  if (q.has_audio) {
    out[1] |= 0x80 | 0x20;  // audio control + speaker volume
    out[8] = q.speaker_route ? 0x30 : 0x00;
    out[6] = clamp_byte(q.speaker_volume);
    out[2] |= 0x80;  // audio control 2
    out[38] = static_cast<uint8_t>(math::js_to_int32(q.preamp_gain) & 0x07);
    if (q.has_mic_volume) {
      out[1] |= 0x40;
      const uint8_t mic = clamp_byte(q.mic_volume);
      out[7] = mic > 0x40 ? 0x40 : mic;
    }
  }
  if (q.has_player_leds) {
    out[2] |= 0x10;
    out[44] = static_cast<uint8_t>(math::js_to_int32(q.player_leds) & 0x1f);
  }
}

}  // namespace dualsense
