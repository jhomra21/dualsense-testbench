#pragma once

#include "win32_hid.hpp"

#include <cstdint>
#include <functional>
#include <string>
#include <vector>

// Local WebSocket bridge (RFC 6455, Winsock) between a browser page and one DualSense HID device.
// Browsers without WebHID (Firefox) talk to the controller through it. Binds 127.0.0.1 only.
namespace bridge {

// The fields of a client JSON text message the bridge understands; anything else is left unset.
struct ClientMessage {
  std::string type;
  bool has_id = false;
  double id = 0;
  std::string hex;
  bool has_report_id = false;
  double report_id = 0;
};

struct Options {
  unsigned port = 8765;
  // Origins accepted in addition to http://127.0.0.1:<port> and http://localhost:<port>.
  std::vector<std::string> allow_origins;
  std::function<bool(hid::DeviceInfo&, std::string&)> pick_device;
  std::function<bool(const std::string&, ClientMessage&)> parse_message;
  std::function<bool(const std::string&, std::vector<std::uint8_t>&)> parse_hex;
};

// Serves clients one at a time until Ctrl+C. Returns false when the server could not start
// (and always on non-Windows builds, which have no Winsock backend).
bool run(const Options& options);

}  // namespace bridge
