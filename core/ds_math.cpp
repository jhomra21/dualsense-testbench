#include "ds_math.hpp"

#if defined(_MSC_VER) && !defined(__clang__)
#include <math.h>
#endif

namespace dualsense::math {
namespace {

double inf_value() { return __builtin_bit_cast(double, 0x7ff0000000000000ull); }

uint32_t high_word(double x) { return static_cast<uint32_t>(__builtin_bit_cast(uint64_t, x) >> 32); }
uint32_t low_word(double x) { return static_cast<uint32_t>(__builtin_bit_cast(uint64_t, x)); }
double from_words(uint32_t hi, uint32_t lo) {
  return __builtin_bit_cast(double, (static_cast<uint64_t>(hi) << 32) | lo);
}
double with_high_word(double x, uint32_t hi) { return from_words(hi, low_word(x)); }

double kernel_cos(double x, double y) {
  constexpr double c1 = 4.16666666666666019037e-02;
  constexpr double c2 = -1.38888888888741095749e-03;
  constexpr double c3 = 2.48015872894767294178e-05;
  constexpr double c4 = -2.75573143513906633035e-07;
  constexpr double c5 = 2.08757232129817482790e-09;
  constexpr double c6 = -1.13596475577881948265e-11;
  const uint32_t ix = high_word(x) & 0x7fffffffu;
  if (ix < 0x3e400000u && static_cast<int>(x) == 0) return 1.0;
  const double z = x * x;
  const double r = z * (c1 + z * (c2 + z * (c3 + z * (c4 + z * (c5 + z * c6)))));
  if (ix < 0x3FD33333u) return 1.0 - (0.5 * z - (z * r - x * y));
  const double qx = ix > 0x3fe90000u ? 0.28125 : from_words(ix - 0x00200000u, 0);
  const double hz = 0.5 * z - qx;
  const double a = 1.0 - qx;
  return a - (hz - (z * r - x * y));
}

double kernel_sin(double x, double y) {
  constexpr double s1 = -1.66666666666666324348e-01;
  constexpr double s2 = 8.33333333332248946124e-03;
  constexpr double s3 = -1.98412698298579493134e-04;
  constexpr double s4 = 2.75573137070700676789e-06;
  constexpr double s5 = -2.50507602534068634195e-08;
  constexpr double s6 = 1.58969099521155010221e-10;
  const uint32_t ix = high_word(x) & 0x7fffffffu;
  if (ix < 0x3e400000u && static_cast<int>(x) == 0) return x;
  const double z = x * x;
  const double v = z * x;
  const double r = s2 + z * (s3 + z * (s4 + z * (s5 + z * s6)));
  return x - ((z * (0.5 * y - v * r) - y) - v * s1);
}

// Medium-size argument reduction from fdlibm's __ieee754_rem_pio2 (|x| < ~1.6e6).
int rem_pio2(double x, double& y0, double& y1) {
  constexpr double invpio2 = 6.36619772367581382433e-01;
  constexpr double pio2_1 = 1.57079632673412561417e+00;
  constexpr double pio2_1t = 6.07710050650619224932e-11;
  constexpr double pio2_2 = 6.07710050630396597660e-11;
  constexpr double pio2_2t = 2.02226624879595063154e-21;
  constexpr double pio2_3 = 2.02226624871116645580e-21;
  constexpr double pio2_3t = 8.47842766036889956997e-32;
  const bool negative = (high_word(x) & 0x80000000u) != 0;
  double t = abs(x);
  const int n = static_cast<int>(t * invpio2 + 0.5);
  const double fn = static_cast<double>(n);
  double r = t - fn * pio2_1;
  double w = fn * pio2_1t;
  const int j = static_cast<int>((high_word(x) & 0x7fffffffu) >> 20);
  double a = r - w;
  int i = j - static_cast<int>((high_word(a) >> 20) & 0x7ff);
  if (i > 16) {
    t = r;
    w = fn * pio2_2;
    r = t - w;
    w = fn * pio2_2t - ((t - r) - w);
    a = r - w;
    i = j - static_cast<int>((high_word(a) >> 20) & 0x7ff);
    if (i > 49) {
      t = r;
      w = fn * pio2_3;
      r = t - w;
      w = fn * pio2_3t - ((t - r) - w);
      a = r - w;
    }
  }
  const double b = (r - a) - w;
  y0 = negative ? -a : a;
  y1 = negative ? -b : b;
  return negative ? -n : n;
}

double atan(double x) {
  constexpr double atanhi[] = {4.63647609000806093515e-01, 7.85398163397448278999e-01,
                               9.82793723247329054082e-01, 1.57079632679489655800e+00};
  constexpr double atanlo[] = {2.26987774529616870924e-17, 3.06161699786838301793e-17,
                               1.39033110312309984516e-17, 6.12323399573676603587e-17};
  constexpr double at[] = {3.33333333333329318027e-01,  -1.99999999998764832476e-01,
                           1.42857142725034663711e-01,  -1.11111104054623557880e-01,
                           9.09088713343650656196e-02,  -7.69187620504482999495e-02,
                           6.66107313738753120669e-02,  -5.83357013379057348645e-02,
                           4.97687799461593236017e-02,  -3.65315727442169155270e-02,
                           1.62858201153657823623e-02};
  const uint32_t hx = high_word(x);
  const uint32_t ix = hx & 0x7fffffffu;
  const bool negative = (hx & 0x80000000u) != 0;
  int id = 0;
  if (ix >= 0x44100000u) {
    if (is_nan(x)) return x + x;
    return negative ? -atanhi[3] - atanlo[3] : atanhi[3] + atanlo[3];
  }
  if (ix < 0x3fdc0000u) {
    if (ix < 0x3e200000u) return x;
    id = -1;
  } else {
    x = abs(x);
    if (ix < 0x3ff30000u) {
      if (ix < 0x3fe60000u) {
        id = 0;
        x = (2.0 * x - 1.0) / (2.0 + x);
      } else {
        id = 1;
        x = (x - 1.0) / (x + 1.0);
      }
    } else if (ix < 0x40038000u) {
      id = 2;
      x = (x - 1.5) / (1.0 + 1.5 * x);
    } else {
      id = 3;
      x = -1.0 / x;
    }
  }
  const double z = x * x;
  const double w = z * z;
  const double s1 = z * (at[0] + w * (at[2] + w * (at[4] + w * (at[6] + w * (at[8] + w * at[10])))));
  const double s2 = w * (at[1] + w * (at[3] + w * (at[5] + w * (at[7] + w * at[9]))));
  if (id < 0) return x - x * (s1 + s2);
  const double r = atanhi[id] - ((x * (s1 + s2) - atanlo[id]) - x);
  return negative ? -r : r;
}

double log(double x) {
  constexpr double ln2_hi = 6.93147180369123816490e-01;
  constexpr double ln2_lo = 1.90821492927058770002e-10;
  constexpr double two54 = 1.80143985094819840000e+16;
  constexpr double lg1 = 6.666666666666735130e-01;
  constexpr double lg2 = 3.999999999940941908e-01;
  constexpr double lg3 = 2.857142874366239149e-01;
  constexpr double lg4 = 2.222219843214978396e-01;
  constexpr double lg5 = 1.818357216161805012e-01;
  constexpr double lg6 = 1.531383769920937332e-01;
  constexpr double lg7 = 1.479819860511658591e-01;
  uint32_t hx = high_word(x);
  const uint32_t lx = low_word(x);
  int k = 0;
  if (hx < 0x00100000u) {
    if (((hx & 0x7fffffffu) | lx) == 0) return -inf_value();
    if ((hx & 0x80000000u) != 0) return nan_value();
    k -= 54;
    x *= two54;
    hx = high_word(x);
  }
  if (hx >= 0x7ff00000u) return x + x;
  k += static_cast<int>(hx >> 20) - 1023;
  hx &= 0x000fffffu;
  const uint32_t i = (hx + 0x95f64u) & 0x100000u;
  x = with_high_word(x, hx | (i ^ 0x3ff00000u));
  k += static_cast<int>(i >> 20);
  const double f = x - 1.0;
  const double dk = static_cast<double>(k);
  if ((0x000fffffu & (2u + hx)) < 3u) {
    if (f == 0.0) return k == 0 ? 0.0 : dk * ln2_hi + dk * ln2_lo;
    const double r = f * f * (0.5 - 0.33333333333333333 * f);
    return k == 0 ? f - r : dk * ln2_hi - ((r - dk * ln2_lo) - f);
  }
  const double s = f / (2.0 + f);
  const double z = s * s;
  const double w = z * z;
  const int32_t ii = static_cast<int32_t>(hx) - 0x6147a;
  const int32_t jj = 0x6b851 - static_cast<int32_t>(hx);
  const double t1 = w * (lg2 + w * (lg4 + w * lg6));
  const double t2 = z * (lg1 + w * (lg3 + w * (lg5 + w * lg7)));
  const double r = t2 + t1;
  if ((ii | jj) > 0) {
    const double hfsq = 0.5 * f * f;
    return k == 0 ? f - (hfsq - s * (hfsq + r))
                  : dk * ln2_hi - ((hfsq - (s * (hfsq + r) + dk * ln2_lo)) - f);
  }
  return k == 0 ? f - s * (f - r) : dk * ln2_hi - ((s * (f - r) - dk * ln2_lo) - f);
}

double split_high(double a) {
  const double c = 134217729.0 * a;
  return c - (c - a);
}

// Error term of a * b = p + err, computed without fused multiply-add.
double two_product_error(double a, double b, double p) {
  const double ah = split_high(a);
  const double al = a - ah;
  const double bh = split_high(b);
  const double bl = b - bh;
  return ((ah * bh - p) + ah * bl + al * bh) + al * bl;
}

double scaled_hypot(const double* v, int n) {
  double max = 0.0;
  for (int i = 0; i < n; ++i) {
    const double a = abs(v[i]);
    if (a > max) max = a;
  }
  if (max == 0.0) return 0.0;
  double sum = 0.0;
  double compensation = 0.0;
  for (int i = 0; i < n; ++i) {
    const double q = abs(v[i]) / max;
    const double summand = q * q - compensation;
    const double preliminary = sum + summand;
    compensation = (preliminary - sum) - summand;
    sum = preliminary;
  }
  return sqrt(sum) * max;
}

}  // namespace

#if defined(_MSC_VER) && !defined(__clang__)
double floor(double x) { return ::floor(x); }
double sqrt(double x) { return ::sqrt(x); }
#else
double floor(double x) { return __builtin_floor(x); }
double sqrt(double x) { return __builtin_sqrt(x); }
#endif

double abs(double x) { return x < 0.0 ? -x : (x == 0.0 ? 0.0 : x); }
bool is_nan(double x) { return x != x; }
double nan_value() { return __builtin_bit_cast(double, 0x7ff8000000000000ull); }
bool is_finite(double x) { return !is_nan(x) && x - x == 0.0; }

double js_round(double x) {
  if (!is_finite(x)) return x;
  const double r = floor(x);
  return x - r >= 0.5 ? r + 1.0 : r;
}

int32_t js_to_int32(double x) {
  if (!is_finite(x)) return 0;
  const double t = x < 0.0 ? -floor(-x) : floor(x);
  constexpr double two32 = 4294967296.0;
  double m = t - floor(t / two32) * two32;
  if (m >= 2147483648.0) m -= two32;
  return static_cast<int32_t>(m);
}

double cos(double x) {
  const uint32_t ix = high_word(x) & 0x7fffffffu;
  if (ix <= 0x3fe921fbu) return kernel_cos(x, 0.0);
  if (ix >= 0x7ff00000u || ix > 0x413921fbu) return x - x;
  double y0 = 0.0;
  double y1 = 0.0;
  const int n = rem_pio2(x, y0, y1);
  switch (n & 3) {
    case 0: return kernel_cos(y0, y1);
    case 1: return -kernel_sin(y0, y1);
    case 2: return -kernel_cos(y0, y1);
    default: return kernel_sin(y0, y1);
  }
}

double atan2(double y, double x) {
  constexpr double pi = 3.1415926535897931160e+00;
  constexpr double pi_lo = 1.2246467991473531772e-16;
  constexpr double pi_o_2 = 1.5707963267948965580e+00;
  if (is_nan(x) || is_nan(y)) return x + y;
  const uint32_t hx = high_word(x);
  const uint32_t lx = low_word(x);
  const uint32_t hy = high_word(y);
  const uint32_t ly = low_word(y);
  const uint32_t ix = hx & 0x7fffffffu;
  const uint32_t iy = hy & 0x7fffffffu;
  if (((hx - 0x3ff00000u) | lx) == 0) return atan(y);
  const uint32_t m = ((hy >> 31) & 1u) | ((hx >> 30) & 2u);
  if ((iy | ly) == 0) {
    if (m < 2) return y;
    return m == 2 ? pi : -pi;
  }
  if ((ix | lx) == 0) return (hy & 0x80000000u) != 0 ? -pi_o_2 : pi_o_2;
  if (ix == 0x7ff00000u || iy == 0x7ff00000u) {
    if (iy == 0x7ff00000u && ix != 0x7ff00000u) return (hy & 0x80000000u) != 0 ? -pi_o_2 : pi_o_2;
    const double quarter = 7.8539816339744827900e-01;
    const double base = (hx & 0x80000000u) != 0 ? 3.0 * quarter : quarter;
    return (hy & 0x80000000u) != 0 ? -base : base;
  }
  const int32_t k = (static_cast<int32_t>(iy) - static_cast<int32_t>(ix)) >> 20;
  double z;
  if (k > 60) {
    z = pi_o_2 + 0.5 * pi_lo;
  } else if ((hx & 0x80000000u) != 0 && k < -60) {
    z = 0.0;
  } else {
    z = atan(abs(y / x));
  }
  switch (m) {
    case 0: return z;
    case 1: return -z;
    case 2: return pi - (z - pi_lo);
    default: return (z - pi_lo) - pi;
  }
}

double log10(double x) {
  constexpr double two54 = 1.80143985094819840000e+16;
  constexpr double ivln10 = 4.34294481903251816668e-01;
  constexpr double log10_2hi = 3.01029995663611771306e-01;
  constexpr double log10_2lo = 3.69423907715893078616e-13;
  uint32_t hx = high_word(x);
  uint32_t lx = low_word(x);
  int32_t k = 0;
  if (hx < 0x00100000u) {
    if (((hx & 0x7fffffffu) | lx) == 0) return -inf_value();
    if ((hx & 0x80000000u) != 0) return nan_value();
    k -= 54;
    x *= two54;
    hx = high_word(x);
    lx = low_word(x);
  }
  if (hx >= 0x7ff00000u) return x + x;
  if (hx == 0x3ff00000u && lx == 0) return 0.0;
  k += static_cast<int32_t>(hx >> 20) - 1023;
  const uint32_t i = k < 0 ? 1u : 0u;
  hx = (hx & 0x000fffffu) | ((0x3ffu - i) << 20);
  const double y = static_cast<double>(k + static_cast<int32_t>(i));
  x = from_words(hx, lx);
  const double z = y * log10_2lo + ivln10 * log(x);
  return z + y * log10_2hi;
}

double hypot2(double x, double y) {
  const double v[2] = {x, y};
  return scaled_hypot(v, 2);
}

double hypot3(double x, double y, double z) {
  const double v[3] = {x, y, z};
  return scaled_hypot(v, 3);
}

bool round_scaled(double x, int digits, bool& negative, uint64_t& scaled) {
  constexpr double kLimit = 4503599627370496.0;  // 2^52: products stay exact integers plus fraction
  negative = x < 0.0;
  const double ax = negative ? -x : x;
  const double p = static_cast<double>(pow10_u64(digits));
  const double prod = ax * p;
  if (!(prod < kLimit)) return false;
  const double err = two_product_error(ax, p, prod);
  const double fl = floor(prod);
  const double d = (prod - fl) - 0.5;
  const bool up = d > -err || d == -err;
  scaled = static_cast<uint64_t>(fl) + (up ? 1u : 0u);
  return true;
}

double round_digits(double x, int digits) {
  bool negative = false;
  uint64_t scaled = 0;
  if (!is_finite(x) || !round_scaled(x, digits, negative, scaled)) return x;
  const double r = static_cast<double>(scaled) / static_cast<double>(pow10_u64(digits));
  return negative ? -r : r;
}

}  // namespace dualsense::math
