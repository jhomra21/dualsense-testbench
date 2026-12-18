#pragma once

#include <stddef.h>
#include <stdint.h>

namespace dualsense {

// Fixed-capacity JSON/text writer. It never allocates and never writes past the buffer;
// overflow is recorded and the output stays NUL-terminated.
class Writer {
 public:
  Writer(char* buffer, size_t capacity);

  void clear();
  bool overflowed() const { return overflow_; }
  size_t size() const { return length_; }
  const char* c_str() const { return buffer_; }

  void raw(const char* text);
  void raw(const char* text, size_t length);
  void ch(char c);
  void hex_byte(uint8_t value);
  void uint(uint64_t value);
  // JS String(number): "NaN", "Infinity", exponent form, shortest round-trip digits.
  void js_number(double value);

  // JSON building. Separators are inserted automatically.
  void begin_object();
  void end_object();
  void begin_array();
  void end_array();
  void key(const char* name);
  void string(const char* text);
  void string(const char* text, size_t length);
  // JSON number; non-finite values become null, like JSON.stringify.
  void number(double value);
  void boolean(bool value);
  void null();
  void field(const char* name, double value);
  void field(const char* name, const char* text);
  void field_bool(const char* name, bool value);
  void field_null(const char* name);
  // Appends an already valid JSON value.
  void json(const char* text);

 private:
  void separator();
  void quoted(const char* text, size_t length);
  void terminate();

  char* buffer_;
  size_t capacity_;
  size_t length_ = 0;
  bool overflow_ = false;
  bool after_key_ = false;
  int depth_ = 0;
  bool first_[24] = {};
};

size_t c_length(const char* text);
void c_copy(char* destination, size_t capacity, const char* source);

}  // namespace dualsense
