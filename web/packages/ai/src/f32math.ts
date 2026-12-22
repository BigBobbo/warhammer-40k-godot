// float32 libm functions Godot reaches through real_t (= float) math.
//
// Vector2.angle() is Math::atan2(float, float) -> ::atan2f. On the reference
// machine (Godot 4.4.1 official Linux build, glibc 2.39) that is glibc's
// sysdeps/ieee754/flt-32/e_atan2f.c + s_atanf.c, the fdlibm float port, which
// is NOT correctly rounded: fround(Math.atan2(y, x)) differs from it by an ulp
// for a few % of inputs. This is a line-for-line port with every float
// operation rounded to float32 (Math.fround), checked against the machine's
// libm in test/f32math.test.ts (fixtures/libm-atan2f.json, written with
// Python ctypes). Other platforms' libms (macOS, Windows) may differ from glibc
// by an ulp; the oracles are Linux-only.

const f = Math.fround;
const buf = new DataView(new ArrayBuffer(4));
function bits(x: number): number {
  buf.setFloat32(0, x);
  return buf.getInt32(0);
}
function fromBits(b: number): number {
  buf.setInt32(0, b);
  return buf.getFloat32(0);
}

const atanhi = [f(4.6364760399e-01), f(7.8539812565e-01), f(9.8279368877e-01), f(1.5707962513e+00)];
const atanlo = [f(5.0121582440e-09), f(3.7748947079e-08), f(3.4473217170e-08), f(7.5497894159e-08)];
const aT = [
  f(3.3333334327e-01), f(-2.0000000298e-01), f(1.4285714924e-01), f(-1.1111110449e-01), f(9.0908870101e-02),
  f(-7.6918758452e-02), f(6.6610731184e-02), f(-5.8335702866e-02), f(4.9768779427e-02), f(-3.6531571299e-02),
  f(1.6285819933e-02),
];
const one = 1, huge = f(1.0e30);

/** glibc __atanf (flt-32/s_atanf.c). Input and output are float32 values. */
export function atanf(xIn: number): number {
  let x = f(xIn);
  const hx = bits(x);
  const ix = hx & 0x7fffffff;
  let id: number;
  if (ix >= 0x4c000000) {
    if (ix > 0x7f800000) return f(x + x);
    return hx > 0 ? f(atanhi[3] + atanlo[3]) : f(-atanhi[3] - atanlo[3]);
  }
  if (ix < 0x3ee00000) {
    if (ix < 0x31000000) {
      if (f(huge + x) > one) return x;
    }
    id = -1;
  } else {
    x = Math.abs(x);
    if (ix < 0x3f980000) {
      if (ix < 0x3f300000) { id = 0; x = f(f(f(2.0 * x) - one) / f(2.0 + x)); }
      else { id = 1; x = f(f(x - one) / f(x + one)); }
    } else if (ix < 0x401c0000) { id = 2; x = f(f(x - 1.5) / f(one + f(1.5 * x))); }
    else { id = 3; x = f(-1.0 / x); }
  }
  const z = f(x * x);
  const w = f(z * z);
  const s1 = f(z * f(aT[0] + f(w * f(aT[2] + f(w * f(aT[4] + f(w * f(aT[6] + f(w * f(aT[8] + f(w * aT[10])))))))))));
  const s2 = f(w * f(aT[1] + f(w * f(aT[3] + f(w * f(aT[5] + f(w * f(aT[7] + f(w * aT[9])))))))));
  if (id < 0) return f(x - f(x * f(s1 + s2)));
  const r = f(atanhi[id] - f(f(f(x * f(s1 + s2)) - atanlo[id]) - x));
  return hx < 0 ? -r : r;
}

const tiny = f(1.0e-30);
const pi_o_4 = f(7.8539818525e-01), pi_o_2 = f(1.5707963705e+00), pi = f(3.1415927410e+00), pi_lo = f(-8.7422776573e-08);

/** glibc __ieee754_atan2f (flt-32/e_atan2f.c): atan2f(y, x) on float32 inputs. */
export function atan2f(yIn: number, xIn: number): number {
  const y = f(yIn), x = f(xIn);
  const hx = bits(x), ix = hx & 0x7fffffff;
  const hy = bits(y), iy = hy & 0x7fffffff;
  if (ix > 0x7f800000 || iy > 0x7f800000) return f(x + y);
  if (hx === 0x3f800000) return atanf(y);
  const m = ((hy >>> 31) & 1) | ((hx >>> 30) & 2);
  if (iy === 0) {
    if (m === 0 || m === 1) return y;
    if (m === 2) return f(pi + tiny);
    return f(-pi - tiny);
  }
  if (ix === 0) return hy < 0 ? f(-pi_o_2 - tiny) : f(pi_o_2 + tiny);
  if (ix === 0x7f800000) {
    if (iy === 0x7f800000) {
      switch (m) {
        case 0: return f(pi_o_4 + tiny);
        case 1: return f(-pi_o_4 - tiny);
        case 2: return f(f(3.0 * pi_o_4) + tiny);
        default: return f(f(-3.0 * pi_o_4) - tiny);
      }
    }
    switch (m) {
      case 0: return 0;
      case 1: return -0;
      case 2: return f(pi + tiny);
      default: return f(-pi - tiny);
    }
  }
  if (iy === 0x7f800000) return hy < 0 ? f(-pi_o_2 - tiny) : f(pi_o_2 + tiny);
  const k = (iy - ix) >> 23;
  let z: number;
  if (k > 60) z = f(pi_o_2 + f(0.5 * pi_lo));
  else if (hx < 0 && k < -60) z = 0.0;
  else z = atanf(Math.abs(f(y / x)));
  switch (m) {
    case 0: return z;
    case 1: return fromBits(bits(z) ^ 0x80000000);
    case 2: return f(pi - f(z - pi_lo));
    default: return f(f(z - pi_lo) - pi);
  }
}
