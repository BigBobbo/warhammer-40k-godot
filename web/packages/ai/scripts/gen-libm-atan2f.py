#!/usr/bin/env python3
"""Writes test/fixtures/libm-atan2f.json.gz: atan2f(y, x) from THIS machine's libm
(the libm the Godot binary links: glibc 2.39 on the reference container), on
float32 inputs, as float32 bit patterns. Oracle for src/f32math.ts.

    python3 scripts/gen-libm-atan2f.py
"""
import ctypes, ctypes.util, gzip, json, os, platform, random, struct

libm = ctypes.CDLL(ctypes.util.find_library("m"))
libm.atan2f.restype = ctypes.c_float
libm.atan2f.argtypes = [ctypes.c_float, ctypes.c_float]
f32 = lambda v: struct.unpack("<f", struct.pack("<f", v))[0]
b32 = lambda v: struct.unpack("<i", struct.pack("<f", v))[0]

rnd = random.Random(1234)
pairs = []
specials = [0.0, -0.0, 1.0, -1.0, float("inf"), float("-inf"), float("nan"), 1e-30, -1e-30, 3.4e38, 1e-45, 0.5, 2.4375, 1.1875]
for a in specials:
    for b in specials:
        pairs.append((a, b))
for _ in range(60000):
    kind = rnd.random()
    if kind < 0.5:   # board-px directions: differences of float32 px coordinates
        pairs.append((f32(rnd.uniform(-2400, 2400)) - f32(rnd.uniform(-2400, 2400)), f32(rnd.uniform(-1760, 1760)) - f32(rnd.uniform(-1760, 1760))))
    elif kind < 0.7:  # small integer px steps (model rows)
        pairs.append((float(rnd.randint(-200, 200)), float(rnd.randint(-200, 200))))
    else:             # any magnitude
        pairs.append((rnd.choice([-1, 1]) * 10 ** rnd.uniform(-40, 38), rnd.choice([-1, 1]) * 10 ** rnd.uniform(-40, 38)))
out = []
for y, x in pairs:
    y, x = f32(y), f32(x)
    out.append([b32(y), b32(x), b32(libm.atan2f(y, x))])
here = os.path.dirname(os.path.abspath(__file__))
with gzip.GzipFile(os.path.join(here, "..", "test", "fixtures", "libm-atan2f.json.gz"), "wb", 9, mtime=0) as fh:
    fh.write(json.dumps({"libc": " ".join(platform.libc_ver()), "machine": platform.machine(), "cases": out}, separators=(",", ":")).encode())
print("wrote %d cases (%s)" % (len(out), " ".join(platform.libc_ver())))
