// src/f32math.ts atan2f vs the reference machine's libm (glibc 2.39, the libm the
// Godot 4.4.1 Linux binary links). Fixture: scripts/gen-libm-atan2f.py (Python ctypes).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readGolden } from './support/golden.ts';
import { atan2f } from '../src/f32math.ts';

const dv = new DataView(new ArrayBuffer(4));
const fromBits = (b: number) => { dv.setInt32(0, b); return dv.getFloat32(0); };
const toBits = (v: number) => { dv.setFloat32(0, v); return dv.getInt32(0); };

test('atan2f is bit-exact with glibc atan2f (60k+ cases)', () => {
  const G = readGolden('libm-atan2f.json.gz');
  assert.match(G.libc, /glibc 2\.39/);
  let bad = 0, fr = 0;
  for (const [y, x, r] of G.cases as [number, number, number][]) {
    const got = atan2f(fromBits(y), fromBits(x));
    const want = fromBits(r);
    if (!(toBits(got) === r || (Number.isNaN(got) && Number.isNaN(want)))) bad++;
    if (Math.fround(Math.atan2(fromBits(y), fromBits(x))) !== want && !Number.isNaN(want)) fr++;
  }
  assert.equal(bad, 0, `${bad} mismatches`);
  assert.ok(fr > 0, 'fround(Math.atan2) differs from glibc somewhere (why this port exists)');
});
