// node levers.mjs <dir> : each sample to the FIRST matching lever (priority order) -> disjoint shares.
import { readFileSync, readdirSync } from 'node:fs';
const dir = process.argv[2];
const p = JSON.parse(readFileSync(`${dir}/${readdirSync(dir).find((x) => x.endsWith('.cpuprofile'))}`, 'utf8'));
const byId = new Map(p.nodes.map((n) => [n.id, n])); const parent = new Map();
for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const anyFn = (re) => (ch) => ch.some((f) => re.test(f.functionName));
const leaf = (pred) => (ch) => pred(ch[ch.length - 1]);
const L = [
  ['L1 targeting + LOS (getEligibleTargets, hasEligibleTargets, visibility)', anyFn(/^(getEligibleTargets|hasEligibleTargets|checkTargetVisibility\w*|checkLineOfSight|unitSightLine)$/)],
  ['L2 objective control (checkAllObjectives / checkObjectiveControl)', anyFn(/^(checkAllObjectives|checkObjectiveControl|checkOne)$/)],
  ['L3 stratagem window offers (rest)', anyFn(/^(getAllWindowOffers|windowOffersFor|getWindowOffers)$/)],
  ['L5 availableActions (charge / movement / fight / command)', anyFn(/^(availableActions|chargeAvailableActions|fightAvailableActionsFor|commandAvailableActions)$/)],
  ['L4c AI movement driver: staging + confirming model moves (incl. the engine validation it triggers)', anyFn(/^(executeAiMovement|tryStageAndConfirm)$/)],
  ['L4a AI thinking: movement', (ch) => ch.some((f) => /ai\/src\/phases\/movement/.test(f.url)) && !ch.some((f) => /core\/pipeline\.ts/.test(f.url))],
  ['L4b AI thinking: other decisions', (ch) => { const a = ch.findIndex((f) => f.url.includes('/ai/src/')); const d = ch.findIndex((f, i) => i > a && /core\/pipeline\.ts/.test(f.url)); return a >= 0 && d < 0; }],
  ['L6 clone family (structuredClone / cloneValue)', leaf((f) => /structuredClone|cloneValue|dupJson|cloneStructured|cloneForState/.test(f.functionName) || /js_transferable|core\/structured-clone\.ts/.test(f.url))],
  ['L7 GC', leaf((f) => f.functionName === '(garbage collector)')],
  ['L8 geometry kernels (engine side: move validation, terrain penalty, bases)', leaf((f) => /engine\/src\/geometry\/|rules\/state-geometry|movement\/geometry/.test(f.url))],
  ['L9 engagement scans', leaf((f) => /rules\/engagement/.test(f.url))],
  ['L10 codex per-query helpers', leaf((f) => /engine\/src\/codex\//.test(f.url))],
  ['L11 per-query lookups (attached, detachments, effects, weapons, loadout)', leaf((f) => /rules\/attached|army-detachments|effects\/variant|data\/loadout|weapons\/catalog|data\/army/.test(f.url))],
  ['L12 fight runtime flush / reload', leaf((f) => /phases\/fight\/runtime|shooting\/locals/.test(f.url))],
  ['L13 formatting / string building', leaf((f) => /compat\/format|godot-string/.test(f.url) || /^(gdFormat|stringify|str)$/.test(f.functionName))],
  ['L14 JSON equality', leaf((f) => /json-text-equal|jsonEqual|sameJson|eqNorm/.test(f.url + f.functionName))],
  ['L15 sim runner / harness', leaf((f) => /\/sim\/src\/|\/whatif\//.test(f.url))],
  ['L16 engine other (rules code self time)', leaf((f) => f.url.includes('/engine/src/'))],
  ['L17 AI other self', leaf((f) => f.url.includes('/ai/src/'))],
  ['rest (runtime builtins, program)', () => true],
];
const out = new Map(L.map(([k]) => [k, 0])); const top = new Map(); let total = 0; const memo = new Map();
p.samples.forEach((id, i) => {
  const t = p.timeDeltas[i] ?? 0;
  let k = memo.get(id);
  if (k === undefined) {
    const ch = []; for (let c = id; c !== undefined; c = parent.get(c)) ch.push(byId.get(c).callFrame); ch.reverse();
    k = ch.some((f) => f.url.startsWith('node:internal/modules') || f.url.includes('amaro') || f.url.startsWith('wasm://')) ? null : L.find(([, m]) => m(ch))[0];
    memo.set(id, k);
  }
  if (k === null) return; total += t; out.set(k, out.get(k) + t); { const f = byId.get(id).callFrame; const m = top.get(k) ?? new Map(); const kk = `${f.functionName || '(anon)'} ${f.url.replace(/^.*packages\//, '')}:${f.lineNumber + 1}`; m.set(kk, (m.get(kk) ?? 0) + t); top.set(k, m); }
});
if (process.env.TOP) { for (const [k, m] of top) { console.log(`## ${k} ${(100 * out.get(k) / total).toFixed(1)}%`); for (const [f, t] of [...m].sort((a, b) => b[1] - a[1]).slice(0, Number(process.env.TOP))) console.log(`   ${(100 * t / total).toFixed(2)}% ${f}`); } process.exit(0); }
console.log(JSON.stringify(Object.fromEntries([...out].map(([k, t]) => [k, +(t / total).toFixed(4)]))));
