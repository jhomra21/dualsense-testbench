#include "ds_text.hpp"

#include "ds_math.hpp"

namespace dualsense {
namespace {

constexpr int kLimbs = 40;

struct Big {
  uint32_t w[kLimbs];
  int n;
};

void big_set(Big& a, uint64_t v) {
  a.n = 0;
  while (v != 0) {
    a.w[a.n++] = static_cast<uint32_t>(v);
    v >>= 32;
  }
}

void big_mul_small(Big& a, uint32_t m) {
  uint64_t carry = 0;
  for (int i = 0; i < a.n; ++i) {
    const uint64_t t = static_cast<uint64_t>(a.w[i]) * m + carry;
    a.w[i] = static_cast<uint32_t>(t);
    carry = t >> 32;
  }
  if (carry != 0) a.w[a.n++] = static_cast<uint32_t>(carry);
}

void big_shl(Big& a, int bits) {
  if (a.n == 0) return;
  const int limbs = bits >> 5;
  const int rem = bits & 31;
  if (rem != 0) {
    uint32_t carry = 0;
    for (int i = 0; i < a.n; ++i) {
      const uint32_t next = (a.w[i] << rem) | carry;
      carry = a.w[i] >> (32 - rem);
      a.w[i] = next;
    }
    if (carry != 0) a.w[a.n++] = carry;
  }
  if (limbs != 0) {
    for (int i = a.n - 1; i >= 0; --i) a.w[i + limbs] = a.w[i];
    for (int i = 0; i < limbs; ++i) a.w[i] = 0;
    a.n += limbs;
  }
}

int big_cmp(const Big& a, const Big& b) {
  if (a.n != b.n) return a.n > b.n ? 1 : -1;
  for (int i = a.n - 1; i >= 0; --i) {
    if (a.w[i] != b.w[i]) return a.w[i] > b.w[i] ? 1 : -1;
  }
  return 0;
}

void big_add(Big& a, const Big& b) {
  const int n = a.n > b.n ? a.n : b.n;
  uint64_t carry = 0;
  for (int i = 0; i < n; ++i) {
    const uint64_t sum = static_cast<uint64_t>(i < a.n ? a.w[i] : 0u) +
                         (i < b.n ? b.w[i] : 0u) + carry;
    a.w[i] = static_cast<uint32_t>(sum);
    carry = sum >> 32;
  }
  a.n = n;
  if (carry != 0) a.w[a.n++] = static_cast<uint32_t>(carry);
}

void big_sub(Big& a, const Big& b) {
  int64_t borrow = 0;
  for (int i = 0; i < a.n; ++i) {
    int64_t diff = static_cast<int64_t>(a.w[i]) - (i < b.n ? b.w[i] : 0u) - borrow;
    borrow = diff < 0 ? 1 : 0;
    if (diff < 0) diff += 4294967296LL;
    a.w[i] = static_cast<uint32_t>(diff);
  }
  while (a.n > 0 && a.w[a.n - 1] == 0) --a.n;
}

void big_mul_pow10(Big& a, int k) {
  while (k >= 9) {
    big_mul_small(a, 1000000000u);
    k -= 9;
  }
  if (k > 0) big_mul_small(a, static_cast<uint32_t>(math::pow10_u64(k)));
}

// Burger & Dybvig free-format shortest digits. Produces the digit string and the decimal
// point position n such that value = 0.DIGITS * 10^n, matching ECMAScript Number::toString.
int shortest_digits(double v, char* digits, int& point) {
  constexpr uint64_t hidden = 1ull << 52;
  const uint64_t bits = __builtin_bit_cast(uint64_t, v);
  const int biased = static_cast<int>((bits >> 52) & 0x7ff);
  const uint64_t frac = bits & (hidden - 1);
  const uint64_t f = biased == 0 ? frac : (frac | hidden);
  const int e = biased == 0 ? -1074 : biased - 1075;
  const bool even = (f & 1u) == 0;

  Big r, s, mp, mm;
  if (e >= 0) {
    if (f != hidden) {
      big_set(r, f); big_shl(r, e + 1);
      big_set(s, 2);
      big_set(mp, 1); big_shl(mp, e);
      mm = mp;
    } else {
      big_set(r, f); big_shl(r, e + 2);
      big_set(s, 4);
      big_set(mp, 1); big_shl(mp, e + 1);
      big_set(mm, 1); big_shl(mm, e);
    }
  } else if (e == -1074 || f != hidden) {
    big_set(r, f); big_shl(r, 1);
    big_set(s, 1); big_shl(s, -e + 1);
    big_set(mp, 1);
    mm = mp;
  } else {
    big_set(r, f); big_shl(r, 2);
    big_set(s, 1); big_shl(s, -e + 2);
    big_set(mp, 2);
    big_set(mm, 1);
  }

  const double estimate = math::log10(v) - 1e-10;
  int k = static_cast<int>(estimate);
  if (estimate > static_cast<double>(k)) ++k;
  if (k >= 0) {
    big_mul_pow10(s, k);
  } else {
    big_mul_pow10(r, -k);
    big_mul_pow10(mp, -k);
    big_mul_pow10(mm, -k);
  }

  Big high = r;
  big_add(high, mp);
  const int fix = big_cmp(high, s);
  if (even ? fix >= 0 : fix > 0) {
    ++k;
  } else {
    big_mul_small(r, 10);
    big_mul_small(mp, 10);
    big_mul_small(mm, 10);
  }

  int count = 0;
  for (;;) {
    int d = 0;
    while (big_cmp(r, s) >= 0) {
      big_sub(r, s);
      ++d;
    }
    const int low_cmp = big_cmp(r, mm);
    const bool low = even ? low_cmp <= 0 : low_cmp < 0;
    Big top = r;
    big_add(top, mp);
    const int high_cmp = big_cmp(top, s);
    const bool up = even ? high_cmp >= 0 : high_cmp > 0;
    if (!low && !up) {
      digits[count++] = static_cast<char>('0' + d);
      big_mul_small(r, 10);
      big_mul_small(mp, 10);
      big_mul_small(mm, 10);
      continue;
    }
    if (low && up) {
      Big twice = r;
      big_shl(twice, 1);
      const int half = big_cmp(twice, s);
      if (half > 0 || (half == 0 && (d & 1) != 0)) ++d;
    } else if (up) {
      ++d;
    }
    digits[count++] = static_cast<char>('0' + d);
    break;
  }
  point = k;
  return count;
}

}  // namespace

size_t c_length(const char* text) {
  size_t n = 0;
  while (text[n] != '\0') ++n;
  return n;
}

void c_copy(char* destination, size_t capacity, const char* source) {
  size_t i = 0;
  if (capacity == 0) return;
  while (source[i] != '\0' && i + 1 < capacity) {
    destination[i] = source[i];
    ++i;
  }
  destination[i] = '\0';
}

Writer::Writer(char* buffer, size_t capacity) : buffer_(buffer), capacity_(capacity) {
  terminate();
}

void Writer::terminate() {
  if (capacity_ > 0) buffer_[length_ < capacity_ ? length_ : capacity_ - 1] = '\0';
}

void Writer::clear() {
  length_ = 0;
  overflow_ = false;
  after_key_ = false;
  depth_ = 0;
  terminate();
}

void Writer::raw(const char* text, size_t length) {
  for (size_t i = 0; i < length; ++i) ch(text[i]);
}

void Writer::raw(const char* text) { raw(text, c_length(text)); }

void Writer::ch(char c) {
  if (length_ + 1 < capacity_) {
    buffer_[length_++] = c;
  } else {
    overflow_ = true;
  }
  terminate();
}

void Writer::hex_byte(uint8_t value) {
  constexpr char digits[] = "0123456789abcdef";
  ch(digits[value >> 4]);
  ch(digits[value & 0x0f]);
}

void Writer::uint(uint64_t value) {
  char tmp[20];
  int len = 0;
  do {
    tmp[len++] = static_cast<char>('0' + value % 10);
    value /= 10;
  } while (value != 0);
  while (len > 0) ch(tmp[--len]);
}

void Writer::js_number(double value) {
  if (math::is_nan(value)) {
    raw("NaN");
    return;
  }
  if (!math::is_finite(value)) {
    raw(value < 0 ? "-Infinity" : "Infinity");
    return;
  }
  if (value == 0.0) {
    ch('0');
    return;
  }
  if (value < 0) {
    ch('-');
    value = -value;
  }
  char digits[40];
  int point = 0;
  const int count = shortest_digits(value, digits, point);
  const int n = point;
  if (count <= n && n <= 21) {
    raw(digits, static_cast<size_t>(count));
    for (int i = count; i < n; ++i) ch('0');
  } else if (0 < n && n <= 21) {
    raw(digits, static_cast<size_t>(n));
    ch('.');
    raw(digits + n, static_cast<size_t>(count - n));
  } else if (-6 < n && n <= 0) {
    raw("0.");
    for (int i = 0; i < -n; ++i) ch('0');
    raw(digits, static_cast<size_t>(count));
  } else {
    ch(digits[0]);
    if (count > 1) {
      ch('.');
      raw(digits + 1, static_cast<size_t>(count - 1));
    }
    ch('e');
    int exponent = n - 1;
    ch(exponent < 0 ? '-' : '+');
    if (exponent < 0) exponent = -exponent;
    char tmp[8];
    int len = 0;
    do {
      tmp[len++] = static_cast<char>('0' + exponent % 10);
      exponent /= 10;
    } while (exponent > 0);
    while (len > 0) ch(tmp[--len]);
  }
}

void Writer::separator() {
  if (after_key_) {
    after_key_ = false;
    return;
  }
  if (depth_ > 0) {
    if (!first_[depth_ - 1]) ch(',');
    first_[depth_ - 1] = false;
  }
}

void Writer::begin_object() {
  separator();
  ch('{');
  if (depth_ < 24) first_[depth_++] = true;
}

void Writer::end_object() {
  if (depth_ > 0) --depth_;
  ch('}');
}

void Writer::begin_array() {
  separator();
  ch('[');
  if (depth_ < 24) first_[depth_++] = true;
}

void Writer::end_array() {
  if (depth_ > 0) --depth_;
  ch(']');
}

void Writer::key(const char* name) {
  separator();
  quoted(name, c_length(name));
  ch(':');
  after_key_ = true;
}

void Writer::string(const char* text) { string(text, c_length(text)); }

void Writer::string(const char* text, size_t length) {
  separator();
  quoted(text, length);
}

void Writer::quoted(const char* text, size_t length) {
  ch('"');
  for (size_t i = 0; i < length; ++i) {
    const unsigned char c = static_cast<unsigned char>(text[i]);
    switch (c) {
      case '"': raw("\\\""); break;
      case '\\': raw("\\\\"); break;
      case '\b': raw("\\b"); break;
      case '\f': raw("\\f"); break;
      case '\n': raw("\\n"); break;
      case '\r': raw("\\r"); break;
      case '\t': raw("\\t"); break;
      default:
        if (c < 0x20) {
          raw("\\u00");
          hex_byte(c);
        } else {
          ch(static_cast<char>(c));
        }
    }
  }
  ch('"');
}

void Writer::number(double value) {
  separator();
  if (!math::is_finite(value)) {
    raw("null");
    return;
  }
  js_number(value);
}

void Writer::boolean(bool value) {
  separator();
  raw(value ? "true" : "false");
}

void Writer::null() {
  separator();
  raw("null");
}

void Writer::json(const char* text) {
  separator();
  raw(text);
}

void Writer::field(const char* name, double value) {
  key(name);
  number(value);
}

void Writer::field(const char* name, const char* text) {
  key(name);
  string(text);
}

void Writer::field_bool(const char* name, bool value) {
  key(name);
  boolean(value);
}

void Writer::field_null(const char* name) {
  key(name);
  null();
}

}  // namespace dualsense
