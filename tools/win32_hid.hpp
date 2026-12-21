#pragma once

#include <cstdint>
#include <string>
#include <vector>

// Win32 SetupAPI + HID access for the native CLI. Everything here is compiled only on Windows;
// other platforms get stubs that report the missing backend. Report layouts are PROVISIONAL.
namespace hid {

constexpr std::uint16_t kSonyVendorId = 0x054c;
constexpr std::uint16_t kDualSensePid = 0x0ce6;
constexpr std::uint16_t kDualSenseEdgePid = 0x0df2;

struct DeviceInfo {
  std::string path;
  std::uint16_t vendor_id = 0;
  std::uint16_t product_id = 0;
  std::string product;
  std::uint16_t input_report_bytes = 0;
  std::uint16_t output_report_bytes = 0;
  std::uint16_t feature_report_bytes = 0;
};

bool backend_available();
// Lists connected DualSense / DualSense Edge HID interfaces. Returns false and sets `error` on failure.
bool list_devices(std::vector<DeviceInfo>& devices, std::string& error);

class Device {
 public:
  Device() = default;
  Device(const Device&) = delete;
  Device& operator=(const Device&) = delete;
  ~Device();

  bool open(const DeviceInfo& info, std::string& error);
  void close();
  // Returns 1 when a report was read (report[0] is the report ID), 0 on timeout, -1 on error.
  int read(std::vector<std::uint8_t>& report, unsigned timeout_ms, std::string& error);
  // `report` starts with the report ID; it is zero-padded to the device's output report length.
  bool write(const std::vector<std::uint8_t>& report, std::string& error);
  // HidD_GetFeature into a buffer of the device's feature report length. `out` starts with the report ID.
  bool get_feature(std::uint8_t id, std::vector<std::uint8_t>& out, std::string& error);

 private:
  void* handle_ = nullptr;
  void* read_event_ = nullptr;
  void* write_event_ = nullptr;
  std::uint16_t input_bytes_ = 0;
  std::uint16_t output_bytes_ = 0;
  std::uint16_t feature_bytes_ = 0;
  bool read_pending_ = false;
  std::vector<std::uint8_t> read_buffer_;
  struct OverlappedBox;
  OverlappedBox* read_overlapped_ = nullptr;
};

double now_ms();

}  // namespace hid
