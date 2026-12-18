#pragma once

#include <stdint.h>

// Freestanding math helpers. The transcendental kernels are ports of fdlibm (the
// implementation V8 uses for Math.cos/atan2/log10), so the core matches browser
// arithmetic without linking a C library.
namespace dualsense::math {

constexpr double kPi = 3.141592653589793;

double floor(double x);
double sqrt(double x);
double abs(double x);
bool is_nan(double x);
double nan_value();
bool is_finite(double x);
// ECMAScript Math.round: ties go toward +infinity.
double js_round(double x);
// ECMAScript ToInt32.
int32_t js_to_int32(double x);

double cos(double x);
double atan2(double y, double x);
double log10(double x);
// Same algorithm as V8's Math.hypot (scaled, Kahan-compensated sum).
double hypot2(double x, double y);
double hypot3(double x, double y, double z);

// Computes n = round-half-up(|x| * 10^digits) the way Number.prototype.toFixed does,
// using the exact product so ties are decided on the true decimal value of x.
// Returns false when the value is too large for exact scaling.
bool round_scaled(double x, int digits, bool& negative, uint64_t& scaled);

// Number(x.toFixed(digits)): the correctly rounded double nearest the rounded decimal.
double round_digits(double x, int digits);

constexpr uint64_t pow10_u64(int n) {
  uint64_t v = 1;
  for (int i = 0; i < n; ++i) v *= 10;
  return v;
}

}  // namespace dualsense::math
