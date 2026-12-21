#include "dualsense_core.hpp"

#include "ds_math.hpp"

// Flat C ABI consumed by the browser (wasm32) and by tools/parity.ts. All buffers are static,
// so the module needs no allocator and no C library.

#if defined(__wasm__)
#define DS_EXPORT(name) extern "C" __attribute__((export_name(#name), used))
#else
#define DS_EXPORT(name) extern "C"
#endif

namespace {

constexpr uint32_t kInputCapacity = 4096;
constexpr uint32_t kResultCapacity = 65536;

uint8_t g_input[kInputCapacity];
char g_result[kResultCapacity];
dualsense::OutputRequest g_request;
double g_options[23];
uint8_t g_output[dualsense::kOutputLength];
float g_audio[dualsense::kAudioCapacity];
uint32_t g_result_length = 0;

const char* finish(dualsense::Writer& w) {
  g_result_length = static_cast<uint32_t>(w.size());
  return g_result;
}

dualsense::TriggerRequest trigger_from(int32_t mode, double a, double b, double c) {
  dualsense::TriggerRequest t;
  t.mode = mode < 0 ? -1 : mode;
  t.a = a;
  t.b = b;
  t.c = c;
  return t;
}

}  // namespace

DS_EXPORT(ds_abi_version) uint32_t ds_abi_version() { return dualsense::kAbiVersion; }

DS_EXPORT(ds_core_version) const char* ds_core_version() { return dualsense::kVersion; }

DS_EXPORT(ds_input_buffer) uint8_t* ds_input_buffer() { return g_input; }

DS_EXPORT(ds_input_capacity) uint32_t ds_input_capacity() { return kInputCapacity; }

DS_EXPORT(ds_result_length) uint32_t ds_result_length() { return g_result_length; }

// Stateless parse of the report in the input buffer (payload without the report ID).
DS_EXPORT(ds_parse_json_buffer) const char* ds_parse_json_buffer(uint32_t report_id, uint32_t length, double timestamp_ms) {
  dualsense::Writer w(g_result, kResultCapacity);
  // The payload is only read for exactly 63-byte USB reports, which always fit the input buffer.
  dualsense::write_parse_result_json(w, static_cast<uint8_t>(report_id), g_input, length, timestamp_ms);
  return finish(w);
}

DS_EXPORT(ds_session_reset) void ds_session_reset() { dualsense::session_reset(); }

// Parses and stores the buffered report. Returns 0 when the session is full.
DS_EXPORT(ds_session_push) uint32_t ds_session_push(uint32_t report_id, uint32_t length, double timestamp_ms) {
  return dualsense::session_push(static_cast<uint8_t>(report_id), g_input, length, timestamp_ms) ? 1u : 0u;
}

DS_EXPORT(ds_session_set_buttons_start) void ds_session_set_buttons_start(uint32_t present, double timestamp_ms) {
  dualsense::session_set_buttons_start(present != 0, timestamp_ms);
}

DS_EXPORT(ds_session_clear_outputs) void ds_session_clear_outputs() { dualsense::session_clear_outputs(); }

// `error_length` bytes of UTF-8 error text are read from the input buffer; 0xffffffff means no error text.
DS_EXPORT(ds_session_record_output) void ds_session_record_output(uint32_t accepted, uint32_t transport, uint32_t error_length) {
  const bool has_error = error_length != 0xffffffffu;
  const uint32_t length = has_error && error_length < kInputCapacity ? error_length : (has_error ? kInputCapacity : 0);
  dualsense::session_record_output(accepted != 0, static_cast<dualsense::Transport>(transport > 2 ? 0 : transport),
                                   has_error ? reinterpret_cast<const char*>(g_input) : nullptr, length);
}

DS_EXPORT(ds_session_report_count) uint32_t ds_session_report_count() { return dualsense::session_report_count(); }

DS_EXPORT(ds_diagnostics_json) const char* ds_diagnostics_json() {
  dualsense::Writer w(g_result, kResultCapacity);
  dualsense::write_diagnostics_json(w);
  return finish(w);
}

// Output builder: fill ds_output_options() (23 doubles), then call ds_build_output().
// [0] rumbleLeft [1] rumbleRight [2] hasLightbar [3..5] r g b [6] hasPlayerLeds [7] playerLeds
// [8] micLed (-1 none, 0 off, 1 on, 2 pulse) [9] leftMode [10..12] left a b c [13] rightMode [14..16] right a b c
// [17] hasAudio [18] speakerRoute [19] speakerVolume [20] preampGain [21] hasMicVolume [22] micVolume
DS_EXPORT(ds_output_options) double* ds_output_options() { return g_options; }

DS_EXPORT(ds_output_length) uint32_t ds_output_length() { return dualsense::kOutputLength; }

DS_EXPORT(ds_build_output) const uint8_t* ds_build_output() {
  g_request.rumble_left = g_options[0];
  g_request.rumble_right = g_options[1];
  g_request.has_lightbar = g_options[2] != 0;
  g_request.lightbar_r = g_options[3];
  g_request.lightbar_g = g_options[4];
  g_request.lightbar_b = g_options[5];
  g_request.has_player_leds = g_options[6] != 0;
  g_request.player_leds = g_options[7];
  g_request.mic_led = static_cast<int32_t>(g_options[8]);
  g_request.left = trigger_from(static_cast<int32_t>(g_options[9]), g_options[10], g_options[11], g_options[12]);
  g_request.right = trigger_from(static_cast<int32_t>(g_options[13]), g_options[14], g_options[15], g_options[16]);
  g_request.has_audio = g_options[17] != 0;
  g_request.speaker_route = g_options[18] != 0;
  g_request.speaker_volume = g_options[19];
  g_request.preamp_gain = g_options[20];
  g_request.has_mic_volume = g_options[21] != 0;
  g_request.mic_volume = g_options[22];
  dualsense::build_output_report(g_request, g_output);
  return g_output;
}

// Test hook for tools/parity.ts: exposes the freestanding math and number formatting.
// 0 cos(x), 1 atan2(x, y), 2 log10(x), 3 hypot(x, y), 4 Number(x.toFixed(digits)),
// 5 writes String(x) to the result buffer and returns the buffer address (length: ds_result_length).
DS_EXPORT(ds_probe) double ds_probe(uint32_t operation, double x, double y, uint32_t digits) {
  switch (operation) {
    case 0: return dualsense::math::cos(x);
    case 1: return dualsense::math::atan2(x, y);
    case 2: return dualsense::math::log10(x);
    case 3: return dualsense::math::hypot2(x, y);
    case 6: return dualsense::math::hypot3(x, y, static_cast<double>(digits));
    case 4: return dualsense::math::round_digits(x, static_cast<int>(digits < 8 ? digits : 8));
    default: {
      dualsense::Writer w(g_result, kResultCapacity);
      w.js_number(x);
      finish(w);
      return static_cast<double>(reinterpret_cast<uintptr_t>(g_result));
    }
  }
}

DS_EXPORT(ds_audio_buffer) float* ds_audio_buffer() { return g_audio; }

DS_EXPORT(ds_audio_capacity) uint32_t ds_audio_capacity() { return dualsense::kAudioCapacity; }

// Returns an empty string when the recording is longer than the buffer or the sample rate is invalid.
DS_EXPORT(ds_audio_analyze_json) const char* ds_audio_analyze_json(uint32_t count, double sample_rate, uint32_t device_source) {
  dualsense::Writer w(g_result, kResultCapacity);
  if (count > dualsense::kAudioCapacity ||
      !dualsense::analyze_sweep_json(w, g_audio, count, sample_rate,
                                     device_source != 0 ? dualsense::AudioSource::Device : dualsense::AudioSource::Generated)) {
    w.clear();
  }
  return finish(w);
}

#if defined(__wasm__)
// Freestanding wasm has no C library; the compiler may still emit calls to these.
extern "C" {
void* memset(void* destination, int value, size_t length) {
  unsigned char* d = static_cast<unsigned char*>(destination);
  for (size_t i = 0; i < length; ++i) d[i] = static_cast<unsigned char>(value);
  return destination;
}

void* memcpy(void* destination, const void* source, size_t length) {
  unsigned char* d = static_cast<unsigned char*>(destination);
  const unsigned char* s = static_cast<const unsigned char*>(source);
  for (size_t i = 0; i < length; ++i) d[i] = s[i];
  return destination;
}

void* memmove(void* destination, const void* source, size_t length) {
  unsigned char* d = static_cast<unsigned char*>(destination);
  const unsigned char* s = static_cast<const unsigned char*>(source);
  if (d < s) {
    for (size_t i = 0; i < length; ++i) d[i] = s[i];
  } else {
    for (size_t i = length; i > 0; --i) d[i - 1] = s[i - 1];
  }
  return destination;
}
}
#endif
