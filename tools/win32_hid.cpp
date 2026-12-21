#include "win32_hid.hpp"

#include <chrono>

#if defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <setupapi.h>
#include <hidsdi.h>
#include <hidpi.h>
#endif

namespace hid {

double now_ms() {
  using clock = std::chrono::steady_clock;
  return std::chrono::duration<double, std::milli>(clock::now().time_since_epoch()).count();
}

#if defined(_WIN32)

namespace {

std::string narrow(const std::wstring& text) {
  if (text.empty()) return {};
  const int size = WideCharToMultiByte(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), nullptr, 0, nullptr, nullptr);
  std::string out(static_cast<std::size_t>(size), '\0');
  WideCharToMultiByte(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), out.data(), size, nullptr, nullptr);
  return out;
}

std::wstring widen(const std::string& text) {
  if (text.empty()) return {};
  const int size = MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), nullptr, 0);
  std::wstring out(static_cast<std::size_t>(size), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), out.data(), size);
  return out;
}

std::string last_error(const char* what) {
  const DWORD code = GetLastError();
  wchar_t* message = nullptr;
  FormatMessageW(FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS, nullptr, code,
                 0, reinterpret_cast<LPWSTR>(&message), 0, nullptr);
  std::string text = std::string(what) + " failed (Win32 error " + std::to_string(code) + ")";
  if (message != nullptr) {
    std::wstring wide(message);
    LocalFree(message);
    while (!wide.empty() && (wide.back() == L'\r' || wide.back() == L'\n' || wide.back() == L' ')) wide.pop_back();
    text += ": " + narrow(wide);
  }
  return text;
}

bool is_dualsense(const HIDD_ATTRIBUTES& attributes) {
  return attributes.VendorID == kSonyVendorId &&
         (attributes.ProductID == kDualSensePid || attributes.ProductID == kDualSenseEdgePid);
}

// Fills `info` for a DualSense interface; returns false for any other HID device.
bool describe(const std::wstring& path, DeviceInfo& info) {
  HANDLE handle = CreateFileW(path.c_str(), 0, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, 0, nullptr);
  if (handle == INVALID_HANDLE_VALUE) return false;
  HIDD_ATTRIBUTES attributes = {};
  attributes.Size = sizeof(attributes);
  bool match = HidD_GetAttributes(handle, &attributes) != FALSE && is_dualsense(attributes);
  if (match) {
    info.path = narrow(path);
    info.vendor_id = attributes.VendorID;
    info.product_id = attributes.ProductID;
    wchar_t name[128] = {};
    if (HidD_GetProductString(handle, name, sizeof(name)) != FALSE) info.product = narrow(name);
    PHIDP_PREPARSED_DATA preparsed = nullptr;
    if (HidD_GetPreparsedData(handle, &preparsed) != FALSE) {
      HIDP_CAPS caps = {};
      if (HidP_GetCaps(preparsed, &caps) == HIDP_STATUS_SUCCESS) {
        info.input_report_bytes = caps.InputReportByteLength;
        info.output_report_bytes = caps.OutputReportByteLength;
        info.feature_report_bytes = caps.FeatureReportByteLength;
      }
      HidD_FreePreparsedData(preparsed);
    }
  }
  CloseHandle(handle);
  return match;
}

}  // namespace

struct Device::OverlappedBox {
  OVERLAPPED overlapped = {};
};

bool backend_available() { return true; }

bool list_devices(std::vector<DeviceInfo>& devices, std::string& error) {
  GUID guid = {};
  HidD_GetHidGuid(&guid);
  HDEVINFO set = SetupDiGetClassDevsW(&guid, nullptr, nullptr, DIGCF_PRESENT | DIGCF_DEVICEINTERFACE);
  if (set == INVALID_HANDLE_VALUE) {
    error = last_error("SetupDiGetClassDevs");
    return false;
  }
  for (DWORD index = 0;; ++index) {
    SP_DEVICE_INTERFACE_DATA data = {};
    data.cbSize = sizeof(data);
    if (!SetupDiEnumDeviceInterfaces(set, nullptr, &guid, index, &data)) break;
    DWORD size = 0;
    SetupDiGetDeviceInterfaceDetailW(set, &data, nullptr, 0, &size, nullptr);
    if (size == 0) continue;
    std::vector<char> buffer(size);
    auto* detail = reinterpret_cast<SP_DEVICE_INTERFACE_DETAIL_DATA_W*>(buffer.data());
    detail->cbSize = sizeof(SP_DEVICE_INTERFACE_DETAIL_DATA_W);
    if (!SetupDiGetDeviceInterfaceDetailW(set, &data, detail, size, nullptr, nullptr)) continue;
    DeviceInfo info;
    if (describe(detail->DevicePath, info)) devices.push_back(info);
  }
  SetupDiDestroyDeviceInfoList(set);
  return true;
}

Device::~Device() { close(); }

bool Device::open(const DeviceInfo& info, std::string& error) {
  close();
  HANDLE handle = CreateFileW(widen(info.path).c_str(), GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
                              nullptr, OPEN_EXISTING, FILE_FLAG_OVERLAPPED, nullptr);
  if (handle == INVALID_HANDLE_VALUE) {
    error = last_error("CreateFile");
    return false;
  }
  handle_ = handle;
  read_event_ = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  write_event_ = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  input_bytes_ = info.input_report_bytes != 0 ? info.input_report_bytes : 64;
  output_bytes_ = info.output_report_bytes != 0 ? info.output_report_bytes : 64;
  feature_bytes_ = info.feature_report_bytes != 0 ? info.feature_report_bytes : 64;
  read_buffer_.assign(input_bytes_, 0);
  read_overlapped_ = new OverlappedBox();
  return true;
}

void Device::close() {
  if (handle_ != nullptr) {
    if (read_pending_) {
      CancelIoEx(static_cast<HANDLE>(handle_), &read_overlapped_->overlapped);
      DWORD ignored = 0;
      GetOverlappedResult(static_cast<HANDLE>(handle_), &read_overlapped_->overlapped, &ignored, TRUE);
    }
    CloseHandle(static_cast<HANDLE>(handle_));
  }
  if (read_event_ != nullptr) CloseHandle(static_cast<HANDLE>(read_event_));
  if (write_event_ != nullptr) CloseHandle(static_cast<HANDLE>(write_event_));
  delete read_overlapped_;
  handle_ = read_event_ = write_event_ = nullptr;
  read_overlapped_ = nullptr;
  read_pending_ = false;
}

int Device::read(std::vector<std::uint8_t>& report, unsigned timeout_ms, std::string& error) {
  HANDLE handle = static_cast<HANDLE>(handle_);
  OVERLAPPED& overlapped = read_overlapped_->overlapped;
  if (!read_pending_) {
    overlapped = {};
    overlapped.hEvent = static_cast<HANDLE>(read_event_);
    ResetEvent(overlapped.hEvent);
    DWORD ignored = 0;
    if (!ReadFile(handle, read_buffer_.data(), static_cast<DWORD>(read_buffer_.size()), &ignored, &overlapped)) {
      if (GetLastError() != ERROR_IO_PENDING) {
        error = last_error("ReadFile");
        return -1;
      }
    }
    read_pending_ = true;
  }
  const DWORD wait = WaitForSingleObject(overlapped.hEvent, timeout_ms);
  if (wait == WAIT_TIMEOUT) return 0;
  if (wait != WAIT_OBJECT_0) {
    error = last_error("WaitForSingleObject");
    return -1;
  }
  DWORD received = 0;
  read_pending_ = false;
  if (!GetOverlappedResult(handle, &overlapped, &received, FALSE)) {
    error = last_error("GetOverlappedResult");
    return -1;
  }
  report.assign(read_buffer_.begin(), read_buffer_.begin() + received);
  return 1;
}

bool Device::write(const std::vector<std::uint8_t>& report, std::string& error) {
  HANDLE handle = static_cast<HANDLE>(handle_);
  std::vector<std::uint8_t> padded(report);
  if (padded.size() < output_bytes_) padded.resize(output_bytes_, 0);
  OVERLAPPED overlapped = {};
  overlapped.hEvent = static_cast<HANDLE>(write_event_);
  ResetEvent(overlapped.hEvent);
  DWORD ignored = 0;
  if (!WriteFile(handle, padded.data(), static_cast<DWORD>(padded.size()), &ignored, &overlapped)) {
    if (GetLastError() != ERROR_IO_PENDING) {
      error = last_error("WriteFile");
      return false;
    }
  }
  const DWORD wait = WaitForSingleObject(overlapped.hEvent, 1000);
  DWORD written = 0;
  if (wait != WAIT_OBJECT_0) {
    // The kernel may still touch `overlapped` and `padded`, so the cancelled I/O must finish before they go out of scope.
    const std::string reason = wait == WAIT_FAILED ? last_error("WaitForSingleObject (write)") : "WriteFile timed out after 1000 ms";
    CancelIoEx(handle, &overlapped);
    GetOverlappedResult(handle, &overlapped, &written, TRUE);
    error = reason;
    return false;
  }
  if (!GetOverlappedResult(handle, &overlapped, &written, FALSE)) {
    error = last_error("GetOverlappedResult (write)");
    return false;
  }
  return true;
}

bool Device::get_feature(std::uint8_t id, std::vector<std::uint8_t>& out, std::string& error) {
  if (handle_ == nullptr) {
    error = "device is not open";
    return false;
  }
  std::vector<std::uint8_t> buffer(feature_bytes_, 0);
  buffer[0] = id;
  // HidD_GetFeature is synchronous and cannot be cancelled.
  if (HidD_GetFeature(static_cast<HANDLE>(handle_), buffer.data(), static_cast<ULONG>(buffer.size())) == FALSE) {
    error = last_error("HidD_GetFeature");
    return false;
  }
  out = std::move(buffer);
  return true;
}

#else

struct Device::OverlappedBox {};

bool backend_available() { return false; }

bool list_devices(std::vector<DeviceInfo>&, std::string& error) {
  error = "Direct USB HID access is implemented for Windows (SetupAPI + HID) only.";
  return false;
}

Device::~Device() = default;
bool Device::open(const DeviceInfo&, std::string& error) {
  error = "Direct USB HID access is implemented for Windows only.";
  return false;
}
void Device::close() {}
int Device::read(std::vector<std::uint8_t>&, unsigned, std::string& error) {
  error = "Direct USB HID access is implemented for Windows only.";
  return -1;
}
bool Device::write(const std::vector<std::uint8_t>&, std::string& error) {
  error = "Direct USB HID access is implemented for Windows only.";
  return false;
}
bool Device::get_feature(std::uint8_t, std::vector<std::uint8_t>&, std::string& error) {
  error = "Direct USB HID access is implemented for Windows only.";
  return false;
}

#endif

}  // namespace hid
