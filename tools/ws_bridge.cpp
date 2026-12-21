#include "ws_bridge.hpp"

#include "../core/dualsense_core.hpp"

#include <array>
#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <list>
#include <memory>
#include <mutex>
#include <thread>
#include <utility>

#if defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>

namespace bridge {
namespace {

constexpr std::size_t kMaxHead = 8192;
constexpr std::size_t kMaxPayload = 4096;
constexpr double kHandshakeMs = 2000;
constexpr double kFrameMs = 5000;
constexpr double kPingMs = 10000;
constexpr double kIdleMs = 30000;
constexpr DWORD kStopWaitMs = 4000;
constexpr int kMaxPendingHandshakes = 4;
constexpr int kEnded = -1;
constexpr int kClientClosed = -2;
constexpr std::uint8_t kFeatureFirmware = 0x20;

std::atomic<bool> g_stop{false};
// Signalled by run() on every exit path, after the stop report was written and the device closed.
HANDLE g_done = nullptr;

BOOL WINAPI on_console_event(DWORD type) {
  if (type != CTRL_C_EVENT && type != CTRL_BREAK_EVENT && type != CTRL_CLOSE_EVENT) return FALSE;
  g_stop = true;
  // Windows ends the process when this handler returns, so wait for the worker to stop rumble first.
  if (g_done != nullptr) WaitForSingleObject(g_done, kStopWaitMs);
  return TRUE;
}

struct DoneSignal {
  DoneSignal() {
    if (g_done == nullptr) {
      g_done = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    } else {
      ResetEvent(g_done);
    }
  }
  ~DoneSignal() {
    if (g_done != nullptr) SetEvent(g_done);
  }
};

enum class Recv { Ok, Closed, Stopped, Timeout };

// Keeps untrusted header text printable and short before it reaches the log.
std::string printable(const std::string& text) {
  std::string out;
  for (const char c : text) {
    if (out.size() >= 200) break;
    out += (c >= 0x20 && c < 0x7f) ? c : '?';
  }
  return out;
}

void log_line(const std::string& message) {
  std::fprintf(stderr, "bridge: %s\n", message.c_str());
  std::fflush(stderr);
}

std::string quote(const std::string& value) {
  std::string out = "\"";
  for (const unsigned char c : value) {
    if (c == '"' || c == '\\') {
      out += '\\';
      out += static_cast<char>(c);
    } else if (c < 0x20) {
      char escaped[7];
      std::snprintf(escaped, sizeof(escaped), "\\u%04x", c);
      out += escaped;
    } else {
      out += static_cast<char>(c);
    }
  }
  return out + "\"";
}

std::string number(double value) {
  char text[64];
  std::snprintf(text, sizeof(text), "%.17g", value);
  return text;
}

std::string hex_string(const std::uint8_t* bytes, std::size_t length) {
  constexpr char digits[] = "0123456789abcdef";
  std::string out;
  for (std::size_t i = 0; i < length; ++i) {
    out += digits[bytes[i] >> 4];
    out += digits[bytes[i] & 0x0f];
  }
  return out;
}

std::string error_json(const std::string& message) { return "{\"type\":\"error\",\"message\":" + quote(message) + "}"; }

// ---------------------------------------------------------------------------------------------
// SHA-1 and base64, only for Sec-WebSocket-Accept.
std::uint32_t rotl(std::uint32_t value, int bits) { return (value << bits) | (value >> (32 - bits)); }

std::array<std::uint8_t, 20> sha1(const std::string& data) {
  std::uint32_t h[5] = {0x67452301u, 0xEFCDAB89u, 0x98BADCFEu, 0x10325476u, 0xC3D2E1F0u};
  std::string message = data;
  message += static_cast<char>(0x80);
  while (message.size() % 64 != 56) message += '\0';
  const std::uint64_t bits = static_cast<std::uint64_t>(data.size()) * 8;
  for (int shift = 56; shift >= 0; shift -= 8) message += static_cast<char>((bits >> shift) & 0xff);
  for (std::size_t chunk = 0; chunk < message.size(); chunk += 64) {
    std::uint32_t w[80];
    for (std::size_t i = 0; i < 16; ++i) {
      std::uint32_t word = 0;
      for (std::size_t j = 0; j < 4; ++j) word = (word << 8) | static_cast<std::uint8_t>(message[chunk + i * 4 + j]);
      w[i] = word;
    }
    for (std::size_t i = 16; i < 80; ++i) w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    std::uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4];
    for (std::size_t i = 0; i < 80; ++i) {
      std::uint32_t f = 0, k = 0;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5A827999u;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ED9EBA1u;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8F1BBCDCu;
      } else {
        f = b ^ c ^ d;
        k = 0xCA62C1D6u;
      }
      const std::uint32_t next = rotl(a, 5) + f + e + k + w[i];
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = next;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
  }
  std::array<std::uint8_t, 20> digest{};
  for (std::size_t i = 0; i < 20; ++i) digest[i] = static_cast<std::uint8_t>(h[i / 4] >> (24 - 8 * (i % 4)));
  return digest;
}

std::string base64(const std::uint8_t* bytes, std::size_t length) {
  constexpr char table[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  for (std::size_t i = 0; i < length; i += 3) {
    const std::size_t left = length - i;
    std::uint32_t group = static_cast<std::uint32_t>(bytes[i]) << 16;
    if (left > 1) group |= static_cast<std::uint32_t>(bytes[i + 1]) << 8;
    if (left > 2) group |= bytes[i + 2];
    out += table[(group >> 18) & 0x3f];
    out += table[(group >> 12) & 0x3f];
    out += left > 1 ? table[(group >> 6) & 0x3f] : '=';
    out += left > 2 ? table[group & 0x3f] : '=';
  }
  return out;
}

std::string accept_key(const std::string& client_key) {
  const auto digest = sha1(client_key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
  return base64(digest.data(), digest.size());
}

bool valid_utf8(const std::uint8_t* bytes, std::size_t length) {
  std::size_t i = 0;
  while (i < length) {
    const std::uint8_t lead = bytes[i];
    if (lead < 0x80) {
      ++i;
      continue;
    }
    std::size_t extra = 0;
    std::uint32_t code = 0, minimum = 0;
    if ((lead & 0xE0) == 0xC0) {
      extra = 1, code = lead & 0x1f, minimum = 0x80;
    } else if ((lead & 0xF0) == 0xE0) {
      extra = 2, code = lead & 0x0f, minimum = 0x800;
    } else if ((lead & 0xF8) == 0xF0) {
      extra = 3, code = lead & 0x07, minimum = 0x10000;
    } else {
      return false;
    }
    if (i + extra >= length) return false;
    for (std::size_t k = 1; k <= extra; ++k) {
      if ((bytes[i + k] & 0xC0) != 0x80) return false;
      code = (code << 6) | (bytes[i + k] & 0x3f);
    }
    if (code < minimum || code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF)) return false;
    i += extra + 1;
  }
  return true;
}

bool valid_close_code(int code) {
  return (code >= 1000 && code <= 1003) || (code >= 1007 && code <= 1011) || (code >= 3000 && code <= 4999);
}

// ---------------------------------------------------------------------------------------------
// One accepted TCP connection. Every write goes through `write_mutex_` so frames never interleave.
class Conn {
 public:
  explicit Conn(SOCKET socket) : socket_(socket) {}
  Conn(const Conn&) = delete;
  Conn& operator=(const Conn&) = delete;
  ~Conn() { closesocket(socket_); }

  bool send_raw(const std::string& bytes) {
    const std::lock_guard<std::mutex> lock(write_mutex_);
    return send_all(reinterpret_cast<const char*>(bytes.data()), bytes.size());
  }

  bool send_frame(std::uint8_t opcode, const std::uint8_t* data, std::size_t length) {
    if (length > 0xffff) return false;
    std::string frame;
    frame += static_cast<char>(0x80 | opcode);
    if (length < 126) {
      frame += static_cast<char>(length);
    } else {
      frame += static_cast<char>(126);
      frame += static_cast<char>(length >> 8);
      frame += static_cast<char>(length & 0xff);
    }
    if (length != 0) frame.append(reinterpret_cast<const char*>(data), length);
    return send_raw(frame);
  }

  bool send_text(const std::string& text) {
    return send_frame(0x1, reinterpret_cast<const std::uint8_t*>(text.data()), text.size());
  }

  bool send_close(std::uint16_t code) {
    const std::uint8_t payload[2] = {static_cast<std::uint8_t>(code >> 8), static_cast<std::uint8_t>(code & 0xff)};
    return send_frame(0x8, payload, sizeof(payload));
  }

  // Waits for `length` bytes, polling so `stopping` and the optional absolute deadline are honored.
  Recv recv_exact(std::uint8_t* buffer, std::size_t length, const std::function<bool()>& stopping, double deadline_ms) {
    std::size_t got = 0;
    while (got < length) {
      if (stopping()) return Recv::Stopped;
      if (deadline_ms > 0 && hid::now_ms() > deadline_ms) return Recv::Timeout;
      WSAPOLLFD poll = {socket_, POLLRDNORM, 0};
      const int ready = WSAPoll(&poll, 1, 100);
      if (ready == 0) continue;
      if (ready < 0) return Recv::Closed;
      const int received = recv(socket_, reinterpret_cast<char*>(buffer + got), static_cast<int>(length - got), 0);
      if (received <= 0) return Recv::Closed;
      got += static_cast<std::size_t>(received);
    }
    return Recv::Ok;
  }

  // 1 = readable (data or hang-up), 0 = timeout, -1 = error.
  int wait_readable(int timeout_ms) {
    WSAPOLLFD poll = {socket_, POLLRDNORM, 0};
    const int ready = WSAPoll(&poll, 1, timeout_ms);
    if (ready < 0) return -1;
    return ready > 0 ? 1 : 0;
  }

  // Sends FIN, then reads for a moment so the peer receives our last frame instead of a reset.
  void graceful_close() {
    shutdown(socket_, SD_SEND);
    char sink[256];
    const double end = hid::now_ms() + 300;
    while (hid::now_ms() < end) {
      WSAPOLLFD poll = {socket_, POLLRDNORM, 0};
      if (WSAPoll(&poll, 1, 50) <= 0) continue;
      if (recv(socket_, sink, sizeof(sink), 0) <= 0) break;
    }
  }

 private:
  bool send_all(const char* data, std::size_t length) {
    std::size_t sent = 0;
    while (sent < length) {
      const int n = send(socket_, data + sent, static_cast<int>(length - sent), 0);
      if (n <= 0) return false;
      sent += static_cast<std::size_t>(n);
    }
    return true;
  }

  SOCKET socket_;
  std::mutex write_mutex_;
};

void configure(SOCKET socket) {
  const BOOL no_delay = TRUE;
  setsockopt(socket, IPPROTO_TCP, TCP_NODELAY, reinterpret_cast<const char*>(&no_delay), sizeof(no_delay));
  const DWORD send_timeout_ms = 2000;
  setsockopt(socket, SOL_SOCKET, SO_SNDTIMEO, reinterpret_cast<const char*>(&send_timeout_ms), sizeof(send_timeout_ms));
}

void respond(Conn& conn, const char* status) {
  conn.send_raw(std::string("HTTP/1.1 ") + status + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
}

// ---------------------------------------------------------------------------------------------
// Handshake
std::string lower(std::string text) {
  for (char& c : text) {
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
  }
  return text;
}

std::string trim(const std::string& text) {
  const std::size_t first = text.find_first_not_of(" \t");
  if (first == std::string::npos) return {};
  return text.substr(first, text.find_last_not_of(" \t") - first + 1);
}

struct Request {
  std::string method, path;
  std::vector<std::pair<std::string, std::string>> headers;  // names lower-cased

  const std::string* header(const std::string& name) const {
    for (const auto& entry : headers) {
      if (entry.first == name) return &entry.second;
    }
    return nullptr;
  }
};

bool parse_head(const std::string& head, Request& request) {
  std::size_t line_end = head.find("\r\n");
  const std::string first = head.substr(0, line_end);
  const std::size_t space1 = first.find(' ');
  const std::size_t space2 = first.rfind(' ');
  if (space1 == std::string::npos || space2 == space1) return false;
  request.method = first.substr(0, space1);
  request.path = first.substr(space1 + 1, space2 - space1 - 1);
  std::size_t pos = line_end + 2;
  while (pos < head.size()) {
    line_end = head.find("\r\n", pos);
    const std::string line = head.substr(pos, line_end - pos);
    pos = line_end + 2;
    if (line.empty()) break;
    const std::size_t colon = line.find(':');
    if (colon == std::string::npos) return false;
    request.headers.emplace_back(lower(trim(line.substr(0, colon))), trim(line.substr(colon + 1)));
  }
  return true;
}

bool all_port_digits(const std::string& text) {
  if (text.empty() || text.size() > 5) return false;
  for (const char c : text) {
    if (c < '0' || c > '9') return false;
  }
  return std::strtoul(text.c_str(), nullptr, 10) <= 65535;
}

bool origin_allowed(const std::string& origin, const std::vector<std::string>& extra) {
  for (const auto& allowed : extra) {
    if (origin == allowed) return true;
  }
  // Browsers omit the port for the default port 80.
  if (origin == "http://127.0.0.1" || origin == "http://localhost") return true;
  for (const char* prefix : {"http://127.0.0.1:", "http://localhost:"}) {
    const std::size_t length = std::strlen(prefix);
    if (origin.compare(0, length, prefix) == 0) return all_port_digits(origin.substr(length));
  }
  return false;
}

bool read_head(Conn& conn, std::string& head, const char*& status) {
  const double deadline = hid::now_ms() + kHandshakeMs;
  const auto stopping = [] { return g_stop.load(); };
  while (head.size() < kMaxHead) {
    std::uint8_t byte = 0;
    if (conn.recv_exact(&byte, 1, stopping, deadline) != Recv::Ok) {
      status = nullptr;
      return false;
    }
    head += static_cast<char>(byte);
    if (head.size() >= 4 && head.compare(head.size() - 4, 4, "\r\n\r\n") == 0) return true;
  }
  status = "431 Request Header Fields Too Large";
  return false;
}

// Returns the status line to reject with (nullptr when the request is acceptable).
const char* validate(const Request& request, const Options& options, std::string& reason) {
  const std::string* origin = request.header("origin");
  if (origin != nullptr && !origin_allowed(*origin, options.allow_origins)) {
    reason = "origin not allowed: " + printable(*origin);
    return "403 Forbidden";
  }
  if (request.path != "/") {
    reason = "path " + printable(request.path) + " is not /";
    return "404 Not Found";
  }
  const std::string* upgrade = request.header("upgrade");
  const std::string* version = request.header("sec-websocket-version");
  const std::string* key = request.header("sec-websocket-key");
  if (request.method != "GET" || upgrade == nullptr || lower(*upgrade).find("websocket") == std::string::npos) {
    reason = "not a WebSocket upgrade request";
    return "400 Bad Request";
  }
  if (version == nullptr || *version != "13") {
    reason = "unsupported Sec-WebSocket-Version";
    return "400 Bad Request";
  }
  if (key == nullptr || key->size() != 24) {
    reason = "missing or malformed Sec-WebSocket-Key";
    return "400 Bad Request";
  }
  return nullptr;
}

// State shared by the accept loop and the per-connection threads.
struct Shared {
  explicit Shared(const Options& opts) : options(opts) {}
  const Options& options;
  std::atomic<bool> slot{false};  // held only by a connection that completed a valid handshake
  std::atomic<int> pending{0};    // connections still in the handshake stage
};

// On success the caller holds the slot and `origin` holds the Origin header (empty when absent).
bool handshake(Conn& conn, Shared& shared, std::string& origin) {
  std::string head;
  const char* status = nullptr;
  if (!read_head(conn, head, status)) {
    if (status != nullptr) {
      respond(conn, status);
      log_line("rejected: request head over 8 KB");
    } else {
      log_line("rejected: no complete request head");
    }
    return false;
  }
  Request request;
  std::string reason;
  if (!parse_head(head, request)) {
    respond(conn, "400 Bad Request");
    log_line("rejected: malformed request");
    return false;
  }
  const std::string* origin_header = request.header("origin");
  origin = origin_header != nullptr ? *origin_header : std::string();
  if (const char* rejection = validate(request, shared.options, reason)) {
    respond(conn, rejection);
    log_line("rejected: " + reason + " (" + rejection + ")");
    return false;
  }
  bool expected = false;
  if (!shared.slot.compare_exchange_strong(expected, true)) {
    respond(conn, "409 Conflict");
    log_line("rejected: another client is connected (409 Conflict)");
    return false;
  }
  conn.send_raw("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
                accept_key(*request.header("sec-websocket-key")) + "\r\n\r\n");
  return true;
}

// ---------------------------------------------------------------------------------------------
struct Frame {
  std::uint8_t opcode = 0;
  bool fin = false;
  std::vector<std::uint8_t> payload;
};

class Session {
 public:
  Session(Conn& conn, const Options& options) : conn_(conn), options_(options) {}
  Session(const Session&) = delete;
  Session& operator=(const Session&) = delete;
  ~Session() { release_device(); }

  // Returns after the client is gone, the device failed, or Ctrl+C.
  std::string run() {
    hid::DeviceInfo info;
    std::string error;
    if (!options_.pick_device(info, error) || !device_.open(info, error)) {
      conn_.send_text(error_json(error));
      conn_.send_close(1011);
      return "device unavailable: " + error;
    }
    device_open_ = true;
    const std::string product = info.product.empty() ? "DualSense Wireless Controller" : info.product;
    conn_.send_text("{\"type\":\"hello\",\"version\":" + quote(dualsense::kVersion) + ",\"device\":{\"vendorId\":" +
                    std::to_string(info.vendor_id) + ",\"productId\":" + std::to_string(info.product_id) +
                    ",\"product\":" + quote(product) + "}}");
    reader_ = std::thread([this] { read_loop(); });
    int code = client_loop();
    if (code == kEnded && stopping()) code = g_stop.load() ? 1001 : 1011;
    // The reader is joined here, so no binary frame can follow our Close frame.
    release_device();
    if (code == kClientClosed) {
      conn_.send_close(close_reply_);
      return "client closed the connection";
    }
    if (code != kEnded) conn_.send_close(static_cast<std::uint16_t>(code));
    if (code == kEnded) return "client closed the connection";
    return "closed with code " + std::to_string(code) + (reason_.empty() ? std::string() : ": " + reason_);
  }

 private:
  bool stopping() const { return stop_.load() || g_stop.load(); }

  // Returns 0, kEnded, or the close code to send when a started frame stalls.
  int receive(std::uint8_t* buffer, std::size_t length, double deadline_ms) {
    switch (conn_.recv_exact(buffer, length, [this] { return stopping(); }, deadline_ms)) {
      case Recv::Ok: return 0;
      case Recv::Timeout:
        reason_ = "frame did not arrive within 5 s";
        return 1008;
      default: return kEnded;
    }
  }

  void read_loop() {
    std::vector<std::uint8_t> report;
    std::string error;
    while (!stopping()) {
      const int status = device_.read(report, 100, error);
      if (status < 0) {
        conn_.send_text(error_json("device read failed: " + error));
        log_line("device read failed: " + error);
        stop_ = true;
        return;
      }
      if (status == 0 || report.empty()) continue;
      if (!conn_.send_frame(0x2, report.data(), report.size())) {
        stop_ = true;
        return;
      }
    }
  }

  // Stops the reader first: Device::close cancels the pending read the reader thread owns.
  void release_device() {
    stop_ = true;
    if (reader_.joinable()) reader_.join();
    if (!device_open_) return;
    device_open_ = false;
    std::uint8_t bytes[dualsense::kOutputLength];
    dualsense::build_output_report(dualsense::OutputRequest{}, bytes);
    std::string error;
    if (device_.write(std::vector<std::uint8_t>(bytes, bytes + sizeof(bytes)), error)) {
      log_line("stop report sent");
    } else {
      log_line("stop report failed: " + error);
    }
    device_.close();
  }

  // Waits for the first byte of a frame while pinging and watching for a silent client.
  // Returns 0 when data is waiting, kEnded, or a close code.
  int wait_for_frame() {
    for (;;) {
      if (stopping()) return kEnded;
      const double now = hid::now_ms();
      if (now - last_rx_ > kIdleMs) {
        reason_ = "client silent for 30 s";
        return 1008;
      }
      if (now - last_ping_ >= kPingMs) {
        last_ping_ = now;
        if (!conn_.send_frame(0x9, nullptr, 0)) return kEnded;
      }
      const int ready = conn_.wait_readable(100);
      if (ready < 0) return kEnded;
      if (ready > 0) return 0;
    }
  }

  // 0 = frame read, kEnded = connection ended, anything else = close code to send.
  int read_frame(Frame& frame) {
    if (const int waiting = wait_for_frame()) return waiting;
    last_rx_ = hid::now_ms();
    const double deadline = last_rx_ + kFrameMs;
    std::uint8_t head[2];
    if (const int result = receive(head, sizeof(head), deadline)) return result;
    frame.fin = (head[0] & 0x80) != 0;
    frame.opcode = static_cast<std::uint8_t>(head[0] & 0x0f);
    if ((head[0] & 0x70) != 0 || (head[1] & 0x80) == 0) return 1002;
    std::uint64_t length = head[1] & 0x7f;
    if (length >= 126) {
      std::uint8_t extended[8];
      const std::size_t size = length == 126 ? 2 : 8;
      if (const int result = receive(extended, size, deadline)) return result;
      const std::uint64_t shortest = size == 2 ? 126 : 0x10000;
      length = 0;
      for (std::size_t i = 0; i < size; ++i) length = (length << 8) | extended[i];
      // RFC 6455 5.2: the shortest length encoding is required, and the top bit of a 64-bit length must be 0.
      if (length < shortest || (extended[0] & 0x80) != 0) return 1002;
    }
    if ((frame.opcode & 0x8) != 0 && (length > 125 || !frame.fin)) return 1002;
    if (length > kMaxPayload) return 1009;
    std::uint8_t mask[4];
    if (const int result = receive(mask, sizeof(mask), deadline)) return result;
    frame.payload.assign(static_cast<std::size_t>(length), 0);
    if (length != 0) {
      if (const int result = receive(frame.payload.data(), frame.payload.size(), deadline)) return result;
    }
    for (std::size_t i = 0; i < frame.payload.size(); ++i) frame.payload[i] = static_cast<std::uint8_t>(frame.payload[i] ^ mask[i % 4]);
    last_rx_ = hid::now_ms();
    return 0;
  }

  int client_loop() {
    last_rx_ = last_ping_ = hid::now_ms();
    while (!stopping()) {
      Frame frame;
      int result = read_frame(frame);
      if (result == 0) result = dispatch(frame);
      if (result != 0) return result;
    }
    return kEnded;
  }

  int dispatch(const Frame& frame) {
    switch (frame.opcode) {
      case 0x0: return on_continuation(frame);
      case 0x1: return on_text(frame);
      case 0x2: return in_message_ ? 1002 : 1003;
      case 0x8: return on_close(frame);
      case 0x9:
        conn_.send_frame(0xA, frame.payload.data(), frame.payload.size());
        return 0;
      case 0xA: return 0;
      default: return 1002;
    }
  }

  int on_text(const Frame& frame) {
    if (in_message_) return 1002;
    message_.assign(frame.payload.begin(), frame.payload.end());
    in_message_ = !frame.fin;
    return in_message_ ? 0 : finish_message();
  }

  int on_continuation(const Frame& frame) {
    if (!in_message_) return 1002;
    message_.append(frame.payload.begin(), frame.payload.end());
    if (message_.size() > kMaxPayload) return 1009;
    if (!frame.fin) return 0;
    in_message_ = false;
    return finish_message();
  }

  int finish_message() {
    std::string text;
    text.swap(message_);
    if (!valid_utf8(reinterpret_cast<const std::uint8_t*>(text.data()), text.size())) return 1007;
    handle_text(text);
    return 0;
  }

  int on_close(const Frame& frame) {
    const auto& payload = frame.payload;
    if (payload.empty()) {
      close_reply_ = 1000;
      return kClientClosed;
    }
    if (payload.size() == 1) return 1002;
    const int code = (payload[0] << 8) | payload[1];
    if (!valid_close_code(code)) return 1002;
    if (!valid_utf8(payload.data() + 2, payload.size() - 2)) return 1007;
    close_reply_ = static_cast<std::uint16_t>(code);
    return kClientClosed;
  }

  void handle_text(const std::string& text) {
    ClientMessage message;
    if (options_.parse_message(text, message) && message.has_id) {
      if (message.type == "output") return on_output(message);
      if (message.type == "feature" && message.has_report_id) return on_feature(message);
    }
    conn_.send_text(error_json("unknown message"));
  }

  void on_output(const ClientMessage& message) {
    std::vector<std::uint8_t> bytes;
    std::string error;
    bool ok = false;
    if (!options_.parse_hex(message.hex, bytes) || bytes.size() != dualsense::kOutputLength || bytes[0] != 0x02) {
      error = "hex must decode to exactly 48 bytes starting with 0x02";
    } else {
      ok = device_.write(bytes, error);
    }
    std::string reply = "{\"type\":\"ack\",\"id\":" + number(message.id) + ",\"ok\":" + (ok ? "true" : "false");
    if (!ok) reply += ",\"error\":" + quote(error);
    conn_.send_text(reply + "}");
  }

  void on_feature(const ClientMessage& message) {
    std::vector<std::uint8_t> report;
    std::string error;
    bool ok = false;
    if (message.report_id != kFeatureFirmware) {
      error = "only feature report 0x20 is allowed";
    } else {
      ok = device_.get_feature(kFeatureFirmware, report, error);
    }
    std::string reply = "{\"type\":\"feature\",\"id\":" + number(message.id) + ",\"ok\":" + (ok ? "true" : "false");
    if (ok) {
      reply += ",\"hex\":\"" + hex_string(report.data() + 1, report.size() - 1) + "\"";
    } else {
      reply += ",\"error\":" + quote(error);
    }
    conn_.send_text(reply + "}");
  }

  Conn& conn_;
  const Options& options_;
  hid::Device device_;
  bool device_open_ = false;
  std::atomic<bool> stop_{false};
  std::thread reader_;
  std::string message_;
  bool in_message_ = false;
  std::uint16_t close_reply_ = 1000;
  std::string reason_;
  double last_rx_ = 0;
  double last_ping_ = 0;
};

struct Handler {
  std::thread thread;
  std::atomic<bool> finished{false};
};

void serve(SOCKET socket, Shared& shared, Handler& self) {
  {
    Conn conn(socket);
    std::string origin;
    const bool accepted = handshake(conn, shared, origin);
    if (accepted) {
      shared.pending--;
      log_line("client connected (Origin: " + (origin.empty() ? std::string("none") : printable(origin)) + ")");
      std::string reason;
      {
        Session session(conn, shared.options);
        reason = session.run();
      }
      shared.slot = false;
      log_line("client disconnected (" + reason + ")");
    }
    conn.graceful_close();
    if (!accepted) shared.pending--;
  }
  self.finished = true;
}

void reap(std::list<std::unique_ptr<Handler>>& handlers) {
  for (auto it = handlers.begin(); it != handlers.end();) {
    if ((*it)->finished.load()) {
      (*it)->thread.join();
      it = handlers.erase(it);
    } else {
      ++it;
    }
  }
}

void spawn(SOCKET accepted, Shared& shared, std::list<std::unique_ptr<Handler>>& handlers) {
  shared.pending++;
  auto handler = std::make_unique<Handler>();
  Handler& ref = *handler;
  try {
    handler->thread = std::thread(serve, accepted, std::ref(shared), std::ref(ref));
  } catch (const std::system_error&) {
    shared.pending--;
    closesocket(accepted);
    return;
  }
  handlers.push_back(std::move(handler));
}

}  // namespace

bool run(const Options& options) {
  g_stop = false;
  const DoneSignal done;
  WSADATA wsa;
  if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
    std::fputs("error: WSAStartup failed\n", stderr);
    return false;
  }
  SOCKET listener = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  sockaddr_in address = {};
  address.sin_family = AF_INET;
  address.sin_port = htons(static_cast<u_short>(options.port));
  inet_pton(AF_INET, "127.0.0.1", &address.sin_addr);
  const BOOL exclusive = TRUE;
  if (listener != INVALID_SOCKET) setsockopt(listener, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, reinterpret_cast<const char*>(&exclusive), sizeof(exclusive));
  if (listener == INVALID_SOCKET || bind(listener, reinterpret_cast<const sockaddr*>(&address), sizeof(address)) != 0 ||
      listen(listener, 4) != 0) {
    std::fprintf(stderr, "error: cannot listen on 127.0.0.1:%u (Winsock error %d)\n", options.port, WSAGetLastError());
    if (listener != INVALID_SOCKET) closesocket(listener);
    WSACleanup();
    return false;
  }
  SetConsoleCtrlHandler(on_console_event, TRUE);
  log_line("listening on ws://127.0.0.1:" + std::to_string(options.port) + "/");

  Shared shared(options);
  std::list<std::unique_ptr<Handler>> handlers;
  while (!g_stop) {
    reap(handlers);
    WSAPOLLFD poll = {listener, POLLRDNORM, 0};
    const int ready = WSAPoll(&poll, 1, 200);
    if (ready < 0) break;
    if (ready == 0) continue;
    SOCKET accepted = accept(listener, nullptr, nullptr);
    if (accepted == INVALID_SOCKET) continue;
    configure(accepted);
    if (shared.pending.load() >= kMaxPendingHandshakes) {
      closesocket(accepted);
      log_line("rejected: too many pending handshakes");
      continue;
    }
    spawn(accepted, shared, handlers);
  }
  g_stop = true;
  for (auto& handler : handlers) handler->thread.join();
  closesocket(listener);
  SetConsoleCtrlHandler(on_console_event, FALSE);
  WSACleanup();
  log_line("stopped");
  return true;
}

}  // namespace bridge

#else

namespace bridge {

bool run(const Options&) {
  std::fputs("error: the bridge needs Winsock and Win32 HID, so it is implemented for Windows only.\n", stderr);
  return false;
}

}  // namespace bridge

#endif
