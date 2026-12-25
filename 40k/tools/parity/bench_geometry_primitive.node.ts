// Node side of bench_geometry_primitive.gd (AI-speed baseline,
// .llm/ai-speed-baseline.md): the web port's inEngagementRange on the same
// model pairs, and a JS version of TerrainManager.is_barricade_between's
// common path (scan every terrain feature, none is a barricade; 44 features as
// on the benchmark board). Gives a measured GDScript-vs-JS factor for the
// hottest kind of engine code in a benchmark game.
//
// Usage (Node 22 runs the .ts directly):
//   node 40k/tools/parity/bench_geometry_primitive.node.ts [n=2000000]
// Positions are in inches (port convention) = Godot px / 40.
import { inEngagementRange } from "../../../web/packages/engine/src/geometry/index.ts";

const n = Number(process.argv[2] ?? 2000000);
const pairs = [
  [{ position: { x: 10, y: 10 }, base_mm: 32, base_type: "circular", rotation: 0 },
   { position: { x: 12.75, y: 10 }, base_mm: 32, base_type: "circular", rotation: 0 }],
  [{ position: { x: 10, y: 10 }, base_mm: 40, base_type: "circular", rotation: 0 },
   { position: { x: 35, y: 22.5 }, base_mm: 32, base_type: "circular", rotation: 0 }],
  [{ position: { x: 20, y: 15 }, base_mm: 90, base_type: "oval", base_dimensions: { length: 90, width: 52 }, rotation: 0.6 },
   { position: { x: 22.5, y: 16.25 }, base_mm: 32, base_type: "circular", rotation: 0 }],
];
const results: Record<string, unknown> = {};
for (let p = 0; p < pairs.length; p++) {
  const [a, b] = pairs[p];
  for (let w = 0; w < 200000; w++) inEngagementRange(a, b); // JIT warm-up
  const t = process.hrtime.bigint();
  let hits = 0;
  for (let i = 0; i < n; i++) if (inEngagementRange(a, b)) hits++;
  const ns = Number(process.hrtime.bigint() - t);
  results["pair" + p] = { in_er: hits > 0, inEngagementRange_us: ns / 1000 / n };
}

const types = ["ruins", "woods", "crater", "container", "hill"];
const features = Array.from({ length: 44 }, (_, i) => ({ id: "t" + i, type: types[i % types.length], polygon: [] }));
function isBarricadeBetween(_a: { x: number; y: number }, _b: { x: number; y: number }): boolean {
  for (const t of features) {
    if (t.type !== "barricade") continue;
    return true;
  }
  return false;
}
let acc = 0;
const pa = { x: 10, y: 10 };
const pb = { x: 12, y: 10 };
for (let i = 0; i < 200000; i++) acc += isBarricadeBetween(pa, pb) ? 2 : 1;
const t0 = process.hrtime.bigint();
for (let i = 0; i < n; i++) acc += isBarricadeBetween(pa, pb) ? 2 : 1;
const barricade_us = Number(process.hrtime.bigint() - t0) / 1000 / n;

console.log(JSON.stringify({ format: "w40k-geometry-primitive-bench-node", n, node: process.version,
  results, barricade_scan_44_us: barricade_us, acc }));
