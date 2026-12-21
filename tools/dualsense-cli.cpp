// dualsense-cli: native Windows command line front end for the shared C++ core.
//
//   dualsense-cli list
//   dualsense-cli stream [--seconds N] [--path P] [--every N] [--json]
//   dualsense-cli check [--seconds N] [--path P] [--json] [--send-test]
//   dualsense-cli replay <capture.json> [--json]
//   dualsense-cli lightbar <r> <g> <b> [--path P]
//   dualsense-cli rumble <left> <right> [--ms N] [--path P]
//   dualsense-cli bridge [--port N] [--path P] [--allow-origin ORIGIN]...
//   dualsense-cli version
//   dualsense-cli parity            (line protocol on stdin; used by tools/parity.ts)
//
// Hardware commands use Win32 SetupAPI + HID (list, stream, check, lightbar, rumble and bridge).
// `bridge` serves one controller to a local web page over a loopback WebSocket (tools/ws_bridge.cpp),
// for browsers without WebHID. `replay` and `parity` need no hardware and run on any platform.
// Exit codes: 0 pass, 1 warn, 2 fail (check/replay); 3 device or I/O error; 64 usage error.

#include "../core/dualsense_core.hpp"
#include "win32_hid.hpp"
#include "ws_bridge.hpp"

#include <cctype>
#include <chrono>
#include <cmath>
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <cstring>
#include <fstream>
#include <iostream>
#include <iterator>
#include <sstream>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#if defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif

namespace {

constexpr int kExitPass = 0, kExitWarn = 1, kExitFail = 2, kExitDevice = 3, kExitUsage = 64;

// ---------------------------------------------------------------------------------------------
// Minimal JSON reader (captures and diagnostics output only).
struct Json {
  enum class Kind { Null, Bool, Number, String, Array, Object } kind = Kind::Null;
  bool boolean = false;
  double number = 0;
  std::string string;
  std::vector<Json> array;
  std::vector<std::pair<std::string, Json>> object;

  const Json* find(const std::string& name) const {
    for (const auto& entry : object) {
      if (entry.first == name) return &entry.second;
    }
    return nullptr;
  }
};

class JsonParser {
 public:
  explicit JsonParser(const std::string& text) : text_(text) {}

  bool parse(Json& out, std::string& error) {
    skip();
    if (!value(out, 0)) {
      error = error_.empty() ? "invalid JSON" : error_;
      return false;
    }
    skip();
    if (pos_ != text_.size()) {
      error = "trailing characters after JSON value";
      return false;
    }
    return true;
  }

 private:
  void skip() {
    while (pos_ < text_.size() && std::isspace(static_cast<unsigned char>(text_[pos_]))) ++pos_;
  }

  bool fail(const char* message) {
    error_ = message;
    return false;
  }

  bool literal(const char* word) {
    const std::size_t n = std::strlen(word);
    if (text_.compare(pos_, n, word) != 0) return fail("invalid literal");
    pos_ += n;
    return true;
  }

  bool string_value(std::string& out) {
    ++pos_;
    while (pos_ < text_.size() && text_[pos_] != '"') {
      char c = text_[pos_++];
      if (c == '\\' && pos_ < text_.size()) {
        const char escape = text_[pos_++];
        switch (escape) {
          case 'n': c = '\n'; break;
          case 't': c = '\t'; break;
          case 'r': c = '\r'; break;
          case 'b': c = '\b'; break;
          case 'f': c = '\f'; break;
          case 'u': {
            if (pos_ + 4 > text_.size()) return fail("bad unicode escape");
            const unsigned code = static_cast<unsigned>(std::strtoul(text_.substr(pos_, 4).c_str(), nullptr, 16));
            pos_ += 4;
            if (code < 0x80) {
              c = static_cast<char>(code);
            } else if (code < 0x800) {
              out += static_cast<char>(0xc0 | (code >> 6));
              c = static_cast<char>(0x80 | (code & 0x3f));
            } else {
              out += static_cast<char>(0xe0 | (code >> 12));
              out += static_cast<char>(0x80 | ((code >> 6) & 0x3f));
              c = static_cast<char>(0x80 | (code & 0x3f));
            }
            break;
          }
          default: c = escape;
        }
      }
      out += c;
    }
    if (pos_ >= text_.size()) return fail("unterminated string");
    ++pos_;
    return true;
  }

  bool value(Json& out, int depth) {
    if (depth > 32) return fail("JSON nested too deeply");
    skip();
    if (pos_ >= text_.size()) return fail("unexpected end of JSON");
    const char c = text_[pos_];
    if (c == '{') return object(out, depth);
    if (c == '[') return array(out, depth);
    if (c == '"') {
      out.kind = Json::Kind::String;
      return string_value(out.string);
    }
    if (c == 't') { out.kind = Json::Kind::Bool; out.boolean = true; return literal("true"); }
    if (c == 'f') { out.kind = Json::Kind::Bool; out.boolean = false; return literal("false"); }
    if (c == 'n') { out.kind = Json::Kind::Null; return literal("null"); }
    char* end = nullptr;
    out.number = std::strtod(text_.c_str() + pos_, &end);
    if (end == text_.c_str() + pos_) return fail("invalid JSON value");
    out.kind = Json::Kind::Number;
    pos_ = static_cast<std::size_t>(end - text_.c_str());
    return true;
  }

  bool object(Json& out, int depth) {
    out.kind = Json::Kind::Object;
    ++pos_;
    skip();
    if (pos_ < text_.size() && text_[pos_] == '}') {
      ++pos_;
      return true;
    }
    for (;;) {
      skip();
      if (pos_ >= text_.size() || text_[pos_] != '"') return fail("expected object key");
      std::string key;
      if (!string_value(key)) return false;
      skip();
      if (pos_ >= text_.size() || text_[pos_] != ':') return fail("expected ':'");
      ++pos_;
      Json member;
      if (!value(member, depth + 1)) return false;
      out.object.emplace_back(std::move(key), std::move(member));
      skip();
      if (pos_ < text_.size() && text_[pos_] == ',') { ++pos_; continue; }
      if (pos_ < text_.size() && text_[pos_] == '}') { ++pos_; return true; }
      return fail("expected ',' or '}'");
    }
  }

  bool array(Json& out, int depth) {
    out.kind = Json::Kind::Array;
    ++pos_;
    skip();
    if (pos_ < text_.size() && text_[pos_] == ']') {
      ++pos_;
      return true;
    }
    for (;;) {
      Json element;
      if (!value(element, depth + 1)) return false;
      out.array.push_back(std::move(element));
      skip();
      if (pos_ < text_.size() && text_[pos_] == ',') { ++pos_; continue; }
      if (pos_ < text_.size() && text_[pos_] == ']') { ++pos_; return true; }
      return fail("expected ',' or ']'");
    }
  }

  const std::string& text_;
  std::size_t pos_ = 0;
  std::string error_;
};

bool read_file(const std::string& path, std::string& out) {
  std::ifstream file(path, std::ios::binary);
  if (!file) return false;
  out.assign(std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>());
  return true;
}

// ---------------------------------------------------------------------------------------------
bool parse_hex(const std::string& hex, std::vector<std::uint8_t>& out) {
  if (hex.size() % 2 != 0) return false;
  out.clear();
  for (std::size_t i = 0; i < hex.size(); i += 2) {
    if (!std::isxdigit(static_cast<unsigned char>(hex[i])) || !std::isxdigit(static_cast<unsigned char>(hex[i + 1]))) return false;
    out.push_back(static_cast<std::uint8_t>(std::strtoul(hex.substr(i, 2).c_str(), nullptr, 16)));
  }
  return !out.empty();
}

std::string to_hex(const std::uint8_t* bytes, std::size_t length) {
  constexpr char digits[] = "0123456789abcdef";
  std::string out;
  for (std::size_t i = 0; i < length; ++i) {
    out += digits[bytes[i] >> 4];
    out += digits[bytes[i] & 0x0f];
  }
  return out;
}

std::string diagnostics_json(dualsense::Status& overall) {
  static char buffer[65536];
  dualsense::Writer writer(buffer, sizeof(buffer));
  overall = dualsense::write_diagnostics_json(writer);
  return std::string(writer.c_str(), writer.size());
}

dualsense::Status status_from_name(const std::string& name) {
  if (name == "pass") return dualsense::Status::Pass;
  return name == "warn" ? dualsense::Status::Warn : dualsense::Status::Fail;
}

int exit_code(dualsense::Status status) {
  switch (status) {
    case dualsense::Status::Pass: return kExitPass;
    case dualsense::Status::Warn: return kExitWarn;
    default: return kExitFail;
  }
}

void append_quoted(std::string& out, const std::string& value) {
  out += '"';
  for (const unsigned char c : value) {
    if (c == '"' || c == '\\') {
      out += '\\';
      out += static_cast<char>(c);
    } else if (c == '\n') {
      out += "\\n";
    } else if (c == '\r') {
      out += "\\r";
    } else if (c == '\t') {
      out += "\\t";
    } else if (c < 0x20) {
      char escaped[7];
      std::snprintf(escaped, sizeof(escaped), "\\u%04x", c);
      out += escaped;
    } else {
      out += static_cast<char>(c);
    }
  }
  out += '"';
}

void append_json(std::string& out, const Json& value) {
  switch (value.kind) {
    case Json::Kind::Null: out += "null"; break;
    case Json::Kind::Bool: out += value.boolean ? "true" : "false"; break;
    case Json::Kind::Number: {
      char number[64];
      std::snprintf(number, sizeof(number), "%.17g", value.number);
      out += number;
      break;
    }
    case Json::Kind::String: append_quoted(out, value.string); break;
    case Json::Kind::Array:
      out += '[';
      for (std::size_t i = 0; i < value.array.size(); ++i) {
        if (i != 0) out += ',';
        append_json(out, value.array[i]);
      }
      out += ']';
      break;
    case Json::Kind::Object:
      out += '{';
      for (std::size_t i = 0; i < value.object.size(); ++i) {
        if (i != 0) out += ',';
        append_quoted(out, value.object[i].first);
        out += ':';
        append_json(out, value.object[i].second);
      }
      out += '}';
      break;
  }
}

int print_diagnostics(const std::string& source, bool as_json) {
  dualsense::Status ignored = dualsense::Status::Pass;
  const std::string json = diagnostics_json(ignored);
  Json root;
  std::string error;
  if (!JsonParser(json).parse(root, error)) {
    std::fprintf(stderr, "internal error: diagnostics JSON is invalid (%s)\n", error.c_str());
    return kExitDevice;
  }
  const Json* overall = root.find("overall");
  const Json* checks = root.find("checks");
  const Json* count = root.find("reportCount");
  const Json* duration = root.find("durationMs");
  if (overall == nullptr || checks == nullptr || count == nullptr || duration == nullptr) return kExitDevice;
  if (as_json) {
    const std::time_t now = std::time(nullptr);
    std::tm utc_value{};
    const std::tm* utc = nullptr;
#ifdef _WIN32
    if (gmtime_s(&utc_value, &now) == 0) utc = &utc_value;
#else
    if (gmtime_r(&now, &utc_value) != nullptr) utc = &utc_value;
#endif
    char generated_at[32] = "1970-01-01T00:00:00Z";
    if (utc != nullptr) std::strftime(generated_at, sizeof(generated_at), "%Y-%m-%dT%H:%M:%SZ", utc);
    const std::uint32_t rejected = dualsense::session_rejected_count();
    std::string report =
        "{\"tool\":\"dualsense-testbench\",\"version\":\"0.2.0\",\"generatedAt\":\"" +
        std::string(generated_at) +
        "\",\"environment\":\"native-cli\",\"protocolStatus\":\"provisional\","
        "\"core\":{\"engine\":\"native-c++\",\"version\":\"" +
        std::string(dualsense::kVersion) +
        "\",\"sha256\":null,\"bytes\":null,\"fallbackReason\":null},"
        "\"disclaimers\":[],\"source\":{\"kind\":\"native-cli\",\"name\":";
    append_quoted(report, source);
    report += ",\"syntheticCapture\":";
    report += source.rfind("fixture ", 0) == 0 ? "true" : "false";
    report += ",\"startedAt\":null},\"device\":null,\"firmware\":null,"
              "\"firmwareError\":null,\"capture\":{\"frames\":";
    report += std::to_string(static_cast<std::uint32_t>(count->number) + rejected);
    report += ",\"parsedReports\":";
    append_json(report, *count);
    report += ",\"rejectedReports\":";
    report += std::to_string(rejected);
    report += ",\"durationMs\":";
    append_json(report, *duration);
    report += ",\"truncated\":false,\"buttonsStartMs\":null,\"firstRejection\":null},"
              "\"thresholds\":{},\"overall\":";
    append_json(report, *overall);
    report += ",\"diagnostics\":";
    append_json(report, *checks);
    report += ",\"lastReport\":null,\"outputs\":[],\"audio\":null}";
    std::puts(report.c_str());
  }
  if (!as_json) {
    std::printf("\nSource: %s · %.0f reports · %.0f ms · protocol PROVISIONAL (not verified on hardware)\n", source.c_str(),
                count->number, duration->number);
    for (const Json& check : checks->array) {
      std::string status = check.find("status")->string;
      for (char& c : status) c = static_cast<char>(std::toupper(static_cast<unsigned char>(c)));
      std::printf("  %-4s  %-28s %s\n", status.c_str(), check.find("label")->string.c_str(), check.find("summary")->string.c_str());
    }
    std::string label = overall->string;
    for (char& c : label) c = static_cast<char>(std::toupper(static_cast<unsigned char>(c)));
    std::printf("Overall: %s\n", label.c_str());
  }
  return exit_code(status_from_name(overall->string));
}

// ---------------------------------------------------------------------------------------------
struct Args {
  std::vector<std::string> positional;
  std::vector<std::pair<std::string, std::string>> options;

  bool has(const std::string& name) const {
    for (const auto& option : options) {
      if (option.first == name) return true;
    }
    return false;
  }

  std::string value(const std::string& name, const std::string& fallback) const {
    for (const auto& option : options) {
      if (option.first == name) return option.second;
    }
    return fallback;
  }
};

bool is_flag(const std::string& name) { return name == "--json" || name == "--send-test"; }

Args parse_args(int argc, char** argv, int first) {
  Args args;
  for (int i = first; i < argc; ++i) {
    const std::string token = argv[i];
    if (token.rfind("--", 0) != 0) {
      args.positional.push_back(token);
    } else if (is_flag(token) || i + 1 >= argc) {
      args.options.emplace_back(token, "1");
    } else {
      args.options.emplace_back(token, argv[++i]);
    }
  }
  return args;
}

bool parse_number(const std::string& text, double min, double max, double& out) {
  char* end = nullptr;
  errno = 0;
  out = std::strtod(text.c_str(), &end);
  return end != text.c_str() && *end == '\0' && errno == 0 && out >= min && out <= max;
}

int usage(const char* message) {
  if (message != nullptr) std::fprintf(stderr, "error: %s\n\n", message);
  std::fputs(
      "dualsense-cli (DualSense test bench core, PROVISIONAL protocol)\n"
      "  list                              list connected DualSense / DualSense Edge HID interfaces\n"
      "  stream [--seconds N] [--every N] [--json] [--path P]\n"
      "                                    print decoded input reports (default 10 s)\n"
      "  check [--seconds N] [--json] [--send-test] [--path P]\n"
      "                                    capture, run diagnostics (default 20 s); exit 0 pass, 1 warn, 2 fail\n"
      "  replay <capture.json> [--json]    run diagnostics on a recorded capture (no hardware)\n"
      "  lightbar <r> <g> <b> [--path P]   set the lightbar (0-255 each)\n"
      "  rumble <left> <right> [--ms N] [--path P]\n"
      "                                    rumble motors (0-255) for N ms (default 500), then stop\n"
      "  bridge [--port N] [--path P] [--allow-origin ORIGIN]...\n"
      "                                    serve the controller to a local web page over a WebSocket on\n"
      "                                    127.0.0.1 (default port 8765; one client at a time)\n"
      "  version                           print the core version\n"
      "Hardware commands use Win32 SetupAPI + HID and need a USB-connected controller.\n",
      stderr);
  return kExitUsage;
}

// ---------------------------------------------------------------------------------------------
bool pick_device(const Args& args, hid::DeviceInfo& chosen, std::string& error) {
  std::vector<hid::DeviceInfo> devices;
  if (!hid::list_devices(devices, error)) return false;
  const std::string wanted = args.value("--path", "");
  for (const auto& device : devices) {
    if (wanted.empty() || device.path == wanted) {
      chosen = device;
      return true;
    }
  }
  error = wanted.empty() ? "No DualSense / DualSense Edge found. Connect it with a USB cable."
                         : "No DualSense interface matches --path.";
  return false;
}

int command_list() {
  std::vector<hid::DeviceInfo> devices;
  std::string error;
  if (!hid::list_devices(devices, error)) {
    std::fprintf(stderr, "error: %s\n", error.c_str());
    return kExitDevice;
  }
  if (devices.empty()) {
    std::puts("No DualSense / DualSense Edge HID interfaces found.");
    return kExitPass;
  }
  for (const auto& d : devices) {
    std::printf("0x%04x:0x%04x %s%s input=%u output=%u feature=%u\n  %s\n", d.vendor_id, d.product_id,
                d.product_id == hid::kDualSenseEdgePid ? "DualSense Edge" : "DualSense",
                d.product.empty() ? "" : (" (" + d.product + ")").c_str(), d.input_report_bytes, d.output_report_bytes,
                d.feature_report_bytes, d.path.c_str());
  }
  return kExitPass;
}

void print_report_line(const dualsense::Report& r, std::uint32_t index) {
  std::string pressed;
  for (int i = 0; i < dualsense::kButtonCount; ++i) {
    if (((r.buttons >> i) & 1u) == 0) continue;
    if (!pressed.empty()) pressed += ',';
    pressed += dualsense::kButtonNames[i];
  }
  std::printf("#%u t=%.1fms seq=%u L=(%u,%u) R=(%u,%u) L2=%u R2=%u battery=%d%% buttons=[%s]\n", index, r.t, r.seq, r.lx,
              r.ly, r.rx, r.ry, r.l2, r.r2, r.battery.percent, pressed.c_str());
}

// Reads from the device for `seconds`, feeding every report to `on_report(report_id, payload, t)`.
template <typename Handler>
int capture(hid::Device& device, double seconds, Handler on_report) {
  const double start = hid::now_ms();
  double first_t = -1;
  std::vector<std::uint8_t> report;
  std::string error;
  while (hid::now_ms() - start < seconds * 1000.0) {
    const int status = device.read(report, 100, error);
    if (status < 0) {
      std::fprintf(stderr, "error: %s\n", error.c_str());
      return kExitDevice;
    }
    if (status == 0 || report.empty()) continue;
    const double now = hid::now_ms();
    if (first_t < 0) first_t = now;
    on_report(report[0], report.data() + 1, report.size() - 1, now - first_t);
  }
  return kExitPass;
}

int command_stream(const Args& args) {
  double seconds = 10, every = 1;
  if (!parse_number(args.value("--seconds", "10"), 0.1, 3600, seconds)) return usage("--seconds must be 0.1-3600");
  if (!parse_number(args.value("--every", "1"), 1, 1e6, every)) return usage("--every must be a positive integer");
  hid::DeviceInfo info;
  std::string error;
  if (!pick_device(args, info, error)) {
    std::fprintf(stderr, "error: %s\n", error.c_str());
    return kExitDevice;
  }
  hid::Device device;
  if (!device.open(info, error)) {
    std::fprintf(stderr, "error: %s\n", error.c_str());
    return kExitDevice;
  }
  const bool as_json = args.has("--json");
  std::uint32_t index = 0;
  static char buffer[8192];
  const int code = capture(device, seconds, [&](std::uint8_t id, const std::uint8_t* payload, std::size_t length, double t) {
    ++index;
    if (index % static_cast<std::uint32_t>(every) != 0) return;
    dualsense::Writer writer(buffer, sizeof(buffer));
    dualsense::write_parse_result_json(writer, id, payload, length, t);
    if (as_json) {
      std::puts(writer.c_str());
      return;
    }
    dualsense::Report report;
    dualsense::Writer message(buffer + 4096, 256);
    if (dualsense::parse_input_report(id, payload, length, t, report, &message) == dualsense::ParseFailure::None) {
      print_report_line(report, index);
    } else {
      std::printf("#%u rejected: %s\n", index, message.c_str());
    }
  });
  return code;
}

bool send_output(hid::Device& device, const dualsense::OutputRequest& request, std::string& error) {
  std::uint8_t bytes[dualsense::kOutputLength];
  dualsense::build_output_report(request, bytes);
  return device.write(std::vector<std::uint8_t>(bytes, bytes + sizeof(bytes)), error);
}

int command_check(const Args& args) {
  double seconds = 20;
  if (!parse_number(args.value("--seconds", "20"), 0.1, 3600, seconds)) return usage("--seconds must be 0.1-3600");
  hid::DeviceInfo info;
  std::string error;
  if (!pick_device(args, info, error)) {
    std::fprintf(stderr, "error: %s\n", error.c_str());
    return kExitDevice;
  }
  hid::Device device;
  if (!device.open(info, error)) {
    std::fprintf(stderr, "error: %s\n", error.c_str());
    return kExitDevice;
  }
  dualsense::session_reset();
  if (args.has("--send-test")) {
    dualsense::OutputRequest request;
    request.has_lightbar = true;
    request.lightbar_b = 255;
    request.lightbar_g = 80;
    std::string write_error;
    const bool ok = send_output(device, request, write_error);
    dualsense::session_record_output(ok, dualsense::Transport::Win32Hid, ok ? nullptr : write_error.c_str(), write_error.size());
  }
  std::fprintf(stderr, "Capturing %.0f s from %s. Rest the sticks for 1 s, rotate both, press both triggers. Button prompts are not run in the CLI.\n",
               seconds, info.product_id == hid::kDualSenseEdgePid ? "DualSense Edge" : "DualSense");
  const int code = capture(device, seconds, [](std::uint8_t id, const std::uint8_t* payload, std::size_t length, double t) {
    dualsense::session_push(id, payload, length, t);
  });
  if (code != kExitPass) return code;
  return print_diagnostics("win32-hid live capture", args.has("--json"));
}

int command_replay(const Args& args) {
  if (args.positional.size() != 1) return usage("replay needs exactly one capture file");
  std::string text, error;
  if (!read_file(args.positional[0], text)) {
    std::fprintf(stderr, "error: cannot read %s\n", args.positional[0].c_str());
    return kExitDevice;
  }
  Json capture;
  if (!JsonParser(text).parse(capture, error)) {
    std::fprintf(stderr, "error: %s is not valid JSON (%s)\n", args.positional[0].c_str(), error.c_str());
    return kExitDevice;
  }
  const Json* format = capture.find("format");
  const Json* reports = capture.find("reports");
  if (format == nullptr || format->string != "dualsense-testbench-capture" || reports == nullptr || reports->array.empty()) {
    std::fputs("error: not a dualsense-testbench capture with reports\n", stderr);
    return kExitDevice;
  }
  dualsense::session_reset();
  const Json* phases = capture.find("phases");
  const Json* buttons = phases != nullptr ? phases->find("buttonsStartMs") : nullptr;
  dualsense::session_set_buttons_start(buttons != nullptr && buttons->kind == Json::Kind::Number, buttons != nullptr ? buttons->number : 0);
  double first_t = 0;
  bool first = true;
  std::vector<std::uint8_t> bytes;
  for (const Json& entry : reports->array) {
    const Json* t = entry.find("t");
    const Json* hex = entry.find("hex");
    if (t == nullptr || hex == nullptr || !parse_hex(hex->string, bytes)) {
      std::fputs("error: malformed report in capture\n", stderr);
      return kExitDevice;
    }
    if (first) first_t = t->number;
    first = false;
    dualsense::session_push(bytes[0], bytes.data() + 1, bytes.size() - 1, t->number - first_t);
  }
  const Json* name = capture.find("name");
  return print_diagnostics("fixture " + (name != nullptr ? name->string : std::string("capture")), args.has("--json"));
}

int command_lightbar(const Args& args) {
  double rgb[3] = {0, 0, 0};
  if (args.positional.size() != 3) return usage("lightbar needs <r> <g> <b>");
  for (int i = 0; i < 3; ++i) {
    if (!parse_number(args.positional[static_cast<std::size_t>(i)], 0, 255, rgb[i])) return usage("lightbar values must be 0-255");
  }
  hid::DeviceInfo info;
  std::string error;
  hid::Device device;
  if (!pick_device(args, info, error) || !device.open(info, error)) {
    std::fprintf(stderr, "error: %s\n", error.c_str());
    return kExitDevice;
  }
  dualsense::OutputRequest request;
  request.has_lightbar = true;
  request.lightbar_r = rgb[0];
  request.lightbar_g = rgb[1];
  request.lightbar_b = rgb[2];
  if (!send_output(device, request, error)) {
    std::fprintf(stderr, "error: %s\n", error.c_str());
    return kExitDevice;
  }
  std::puts("Lightbar command accepted by the write call. The physical effect is not verified by this tool.");
  return kExitPass;
}

int command_rumble(const Args& args) {
  double left = 0, right = 0, ms = 500;
  if (args.positional.size() != 2) return usage("rumble needs <left> <right>");
  if (!parse_number(args.positional[0], 0, 255, left) || !parse_number(args.positional[1], 0, 255, right)) return usage("rumble values must be 0-255");
  if (!parse_number(args.value("--ms", "500"), 1, 10000, ms)) return usage("--ms must be 1-10000");
  hid::DeviceInfo info;
  std::string error;
  hid::Device device;
  if (!pick_device(args, info, error) || !device.open(info, error)) {
    std::fprintf(stderr, "error: %s\n", error.c_str());
    return kExitDevice;
  }
  dualsense::OutputRequest request;
  request.rumble_left = left;
  request.rumble_right = right;
  if (!send_output(device, request, error)) {
    std::fprintf(stderr, "error: %s\n", error.c_str());
    return kExitDevice;
  }
  std::this_thread::sleep_for(std::chrono::milliseconds(static_cast<long long>(ms)));
  dualsense::OutputRequest stop;
  if (!send_output(device, stop, error)) {
    std::fprintf(stderr, "error: motors may still be running: %s\n", error.c_str());
    return kExitDevice;
  }
  std::puts("Rumble commands accepted by the write calls. The physical effect is not verified by this tool.");
  return kExitPass;
}

bool parse_client_message(const std::string& text, bridge::ClientMessage& out) {
  Json root;
  std::string error;
  if (!JsonParser(text).parse(root, error) || root.kind != Json::Kind::Object) return false;
  const Json* type = root.find("type");
  if (type == nullptr || type->kind != Json::Kind::String) return false;
  out = bridge::ClientMessage{};
  out.type = type->string;
  const Json* id = root.find("id");
  const Json* hex = root.find("hex");
  const Json* report_id = root.find("reportId");
  constexpr double kMaxSafeInteger = 9007199254740991.0;
  out.has_id = id != nullptr && id->kind == Json::Kind::Number && std::isfinite(id->number) && id->number >= 0 &&
               id->number <= kMaxSafeInteger && id->number == std::floor(id->number);
  out.id = out.has_id ? id->number : 0;
  if (hex != nullptr && hex->kind == Json::Kind::String) out.hex = hex->string;
  out.has_report_id = report_id != nullptr && report_id->kind == Json::Kind::Number;
  out.report_id = out.has_report_id ? report_id->number : 0;
  return true;
}

int command_bridge(const Args& args) {
  double port = 8765;
  if (!parse_number(args.value("--port", "8765"), 1, 65535, port) || port != std::floor(port)) {
    return usage("--port must be an integer 1-65535");
  }
  bridge::Options options;
  options.port = static_cast<unsigned>(port);
  for (const auto& option : args.options) {
    if (option.first == "--allow-origin") options.allow_origins.push_back(option.second);
  }
  options.pick_device = [&args](hid::DeviceInfo& info, std::string& error) { return pick_device(args, info, error); };
  options.parse_message = parse_client_message;
  options.parse_hex = parse_hex;
  return bridge::run(options) ? kExitPass : kExitDevice;
}

// ---------------------------------------------------------------------------------------------
// Line protocol for tools/parity.ts. One command per line, one reply line per command that prints.
std::vector<std::string> split(const std::string& line) {
  std::istringstream stream(line);
  std::vector<std::string> out;
  std::string word;
  while (stream >> word) out.push_back(word);
  return out;
}

double to_number(const std::string& text) {
  if (text == "NaN") return std::nan("");
  if (text == "Infinity") return HUGE_VAL;
  if (text == "-Infinity") return -HUGE_VAL;
  return std::strtod(text.c_str(), nullptr);
}

bool parity_float_file(const std::string& path, std::vector<float>& samples) {
  std::string raw;
  if (!read_file(path, raw) || raw.size() % sizeof(float) != 0) return false;
  samples.resize(raw.size() / sizeof(float));
  if (!samples.empty()) std::memcpy(samples.data(), raw.data(), raw.size());
  return true;
}

std::string parity_command(const std::vector<std::string>& w, const std::string& line) {
  static char buffer[65536];
  std::vector<std::uint8_t> bytes;
  const std::string& cmd = w[0];
  if (cmd == "reset") {
    dualsense::session_reset();
  } else if ((cmd == "push" || cmd == "parse") && w.size() == 3 && parse_hex(w[2], bytes)) {
    const double t = to_number(w[1]);
    if (cmd == "push") {
      dualsense::session_push(bytes[0], bytes.data() + 1, bytes.size() - 1, t);
      return {};
    }
    dualsense::Writer writer(buffer, sizeof(buffer));
    dualsense::write_parse_result_json(writer, bytes[0], bytes.data() + 1, bytes.size() - 1, t);
    return std::string(writer.c_str(), writer.size());
  } else if (cmd == "buttons" && w.size() == 2) {
    dualsense::session_set_buttons_start(w[1] != "none", w[1] == "none" ? 0 : to_number(w[1]));
  } else if (cmd == "output" && w.size() >= 3) {
    const bool accepted = w[1] == "accepted";
    // Error text follows the transport as " E<text>"; no marker means no error text.
    const std::size_t marker = line.find(w[2] + " E");
    const bool has_error = marker != std::string::npos;
    const std::string error = has_error ? line.substr(marker + w[2].size() + 2) : std::string();
    dualsense::session_record_output(accepted, static_cast<dualsense::Transport>(std::atoi(w[2].c_str())),
                                     has_error ? error.c_str() : nullptr, error.size());
  } else if (cmd == "diagnostics") {
    dualsense::Status ignored = dualsense::Status::Pass;
    return diagnostics_json(ignored);
  } else if (cmd == "build-output" && w.size() == 24) {
    dualsense::OutputRequest request;
    double v[23];
    for (int i = 0; i < 23; ++i) v[i] = to_number(w[static_cast<std::size_t>(i) + 1]);
    request.rumble_left = v[0];
    request.rumble_right = v[1];
    request.has_lightbar = v[2] != 0;
    request.lightbar_r = v[3]; request.lightbar_g = v[4]; request.lightbar_b = v[5];
    request.has_player_leds = v[6] != 0;
    request.player_leds = v[7];
    request.mic_led = static_cast<std::int32_t>(v[8]);
    request.left = {static_cast<std::int32_t>(v[9]), v[10], v[11], v[12]};
    request.right = {static_cast<std::int32_t>(v[13]), v[14], v[15], v[16]};
    request.has_audio = v[17] != 0;
    request.speaker_route = v[18] != 0;
    request.speaker_volume = v[19];
    request.preamp_gain = v[20];
    request.has_mic_volume = v[21] != 0;
    request.mic_volume = v[22];
    std::uint8_t out[dualsense::kOutputLength];
    dualsense::build_output_report(request, out);
    return to_hex(out, sizeof(out));
  } else if (cmd == "audio" && w.size() == 4) {
    static std::vector<float> samples;
    if (!parity_float_file(w[3], samples)) return "error: cannot read samples";
    dualsense::Writer writer(buffer, sizeof(buffer));
    dualsense::analyze_sweep_json(writer, samples.data(), static_cast<std::uint32_t>(samples.size()), to_number(w[1]),
                                  w[2] == "device" ? dualsense::AudioSource::Device : dualsense::AudioSource::Generated);
    return std::string(writer.c_str(), writer.size());
  } else {
    return "error: bad command: " + line;
  }
  return {};
}

int command_parity() {
  std::string line;
  while (std::getline(std::cin, line)) {
    if (!line.empty() && line.back() == '\r') line.pop_back();
    const std::vector<std::string> words = split(line);
    if (words.empty()) continue;
    const std::string reply = parity_command(words, line);
    const bool prints = words[0] == "parse" || words[0] == "diagnostics" || words[0] == "build-output" || words[0] == "audio";
    if (prints) std::printf("%s\n", reply.c_str());
    else if (!reply.empty()) std::printf("%s\n", reply.c_str());
  }
  return kExitPass;
}

}  // namespace

int main(int argc, char** argv) {
#if defined(_WIN32)
  SetConsoleOutputCP(CP_UTF8);
#endif
  if (argc < 2) return usage(nullptr);
  const std::string command = argv[1];
  const Args args = parse_args(argc, argv, 2);
  if (command == "list") return command_list();
  if (command == "stream") return command_stream(args);
  if (command == "check") return command_check(args);
  if (command == "replay") return command_replay(args);
  if (command == "lightbar") return command_lightbar(args);
  if (command == "rumble") return command_rumble(args);
  if (command == "bridge") return command_bridge(args);
  if (command == "parity") return command_parity();
  if (command == "version") {
    std::printf("%s (abi %u)\n", dualsense::kVersion, dualsense::kAbiVersion);
    return kExitPass;
  }
  return usage("unknown command");
}
