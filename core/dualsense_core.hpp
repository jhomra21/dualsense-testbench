#pragma once

// DualSense test bench shared core (C++20, no exceptions, no RTTI, no heap).
//
// One implementation serves three consumers: the browser (freestanding wasm32 built with
// clang, no libc), the native Windows CLI, and the TypeScript parity checks.
//
// PROVISIONAL: every byte offset, bit mask, battery code and output flag below comes from
// community documentation (Linux hid-playstation and reverse-engineering notes) and has not
// been verified on a physical controller. src/protocol/constants.ts is the canonical copy.

#include <stddef.h>
#include <stdint.h>

#include "ds_text.hpp"

namespace dualsense {

inline constexpr const char* kVersion = "1.0.0";
inline constexpr uint32_t kAbiVersion = 2;
// Matches MAX_FRAMES in src/io/session.ts.
inline constexpr uint32_t kMaxReports = 200000;
inline constexpr uint32_t kAudioCapacity = 1u << 20;

inline constexpr size_t kUsbInputLength = 64;
inline constexpr size_t kOutputLength = 48;
inline constexpr int kButtonCount = 19;

enum class ParseFailure : uint8_t { None, Bluetooth, UnsupportedId, WrongLength };
enum class BatteryState : uint8_t { Discharging, Charging, Full, Error, Unknown };
enum class Status : uint8_t { Pass, Warn, Fail };
enum class Transport : uint8_t { WebHid, NodeHid, Win32Hid };
enum class AudioSource : uint8_t { Generated, Device };

struct Vec3 {
  int16_t x;
  int16_t y;
  int16_t z;
};

struct TouchPoint {
  bool active;
  uint8_t id;
  uint16_t x;
  uint16_t y;
};

struct Battery {
  uint8_t nibble;
  uint8_t charge_code;
  int8_t percent;  // -1 means null
  BatteryState state;
};

struct Report {
  double t;
  uint8_t seq;
  uint8_t lx, ly, rx, ry, l2, r2;
  uint8_t dpad;      // 0 = N ... 7 = NW, 8 = none
  uint32_t buttons;  // bit i = button i of kButtonNames
  Vec3 gyro;
  Vec3 accel;
  uint32_t sensor_timestamp;
  TouchPoint touch[2];
  Battery battery;
  uint8_t status1;  // bit 0 headphones plugged, bit 1 microphone plugged, bit 2 mic muted
};

extern const char* const kButtonNames[kButtonCount];
extern const char* const kButtonLabels[kButtonCount];

// `payload` excludes the report ID, like WebHID's HIDInputReportEvent.data. When parsing fails,
// the human-readable reason is appended to `message` (if given).
ParseFailure parse_input_report(uint8_t report_id, const uint8_t* payload, size_t payload_length,
                                double t, Report& out, Writer* message);
const char* failure_name(ParseFailure failure);
void write_report_json(Writer& out, const Report& report);
// Writes {"ok":true,"report":{...}} or {"ok":false,"reason":...,"message":...}.
void write_parse_result_json(Writer& out, uint8_t report_id, const uint8_t* payload,
                             size_t payload_length, double t);

// mode: -1 = leave untouched, 0 = off, 1 = continuous(start, force), 2 = section(start, end, force),
// 3 = vibration(frequency, amplitude, start).
struct TriggerRequest {
  int32_t mode = -1;
  double a = 0;
  double b = 0;
  double c = 0;
};

struct OutputRequest {
  double rumble_left = 0;
  double rumble_right = 0;
  bool has_lightbar = false;
  double lightbar_r = 0;
  double lightbar_g = 0;
  double lightbar_b = 0;
  bool has_player_leds = false;
  double player_leds = 0;
  int32_t mic_led = -1;  // -1 untouched, 0 off, 1 on, 2 pulse
  TriggerRequest left;
  TriggerRequest right;
  // Audio (Linux hid-playstation.c layout). speaker_route: true = speaker (path 3), false = headphones (path 0).
  bool has_audio = false;
  bool speaker_route = false;
  double speaker_volume = 0;
  double preamp_gain = 0;
  bool has_mic_volume = false;
  double mic_volume = 0;
};

// Writes the 48-byte USB output report (byte 0 = report ID 0x02).
void build_output_report(const OutputRequest& request, uint8_t out[kOutputLength]);

// Diagnostics session (single global session, fixed capacity).
void session_reset();
// Parses and stores one raw report. Returns false when the session is full.
bool session_push(uint8_t report_id, const uint8_t* payload, size_t payload_length, double t);
void session_set_buttons_start(bool present, double t);
// Forgets recorded output attempts (frames stay) so callers can replay the current list.
void session_clear_outputs();
// `error` may be null (no error text).
void session_record_output(bool accepted, Transport transport, const char* error, size_t error_length);
uint32_t session_report_count();
uint32_t session_rejected_count();
Status write_diagnostics_json(Writer& out);
const char* status_name(Status status);

// Sweep analysis of a recording (250 Hz to 4 kHz plan from src/audio/analysis.ts). Returns false for
// a null buffer or an invalid sample rate.
bool analyze_sweep_json(Writer& out, const float* samples, uint32_t count, double sample_rate, AudioSource source);

}  // namespace dualsense
