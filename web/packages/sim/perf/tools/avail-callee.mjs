// node avail-callee.mjs <dir-with-cpuprofile> : availableActions samples, by handler file, by direct callee, by self function.
import { readFileSync, readdirSync } from 'node:fs';
const dir = process.argv[2];
const p = JSON.parse(readFileSync(`${dir}/${readdirSync(dir).find((x) => x.endsWith('.cpuprofile'))}`, 'utf8'));
const byId = new Map(p.nodes.map((n) => [n.id, n])); const parent = new Map();
for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const short = (u) => u.replace(/^.*\/packages\//, '').replace(/^node:/, 'node:');
const lab = (cf) => `${cf.functionName || '(anon)'} ${short(cf.url)}:${cf.lineNumber + 1}`;
let total = 0, inAvail = 0; const byH = new Map(), byChild = new Map(), bySelf = new Map(), byPath = new Map();
const add = (m, k, t) => m.set(k, (m.get(k) ?? 0) + t);
p.samples.forEach((id, i) => {
  const t = p.timeDeltas[i] ?? 0; total += t;
  // chain root..leaf
  const chain = []; for (let c = id; c !== undefined; c = parent.get(c)) chain.push(byId.get(c));
  chain.reverse();
  const a = chain.findIndex((n) => /^(availableActions|chargeAvailableActions|fightAvailableActionsFor|commandAvailableActions)$/.test(n.callFrame.functionName) && n.callFrame.url.includes('/packages/engine/'));
  if (a < 0) return;
  inAvail += t;
  const h = chain[a].callFrame; add(byH, lab(h), t);
  const ch = chain[a + 1]; add(byChild, `${lab(h).split(' ')[1].replace(/:\d+$/, '')} → ${ch ? lab(ch.callFrame) : '(self)'}`, t);
  add(bySelf, lab(chain[chain.length - 1].callFrame), t);
  const path = chain.slice(a + 1, a + (Number(process.env.DEPTH ?? 3) + 1)).map((n) => n.callFrame.functionName || '(anon)').join(' › ');
  add(byPath, `${short(h.url).replace(/:\d+$/, '')}: ${path || '(self)'}`, t);
});
const pc = (t) => `${((100 * t) / total).toFixed(2)}%`.padStart(7) + `  ${((100 * t) / inAvail).toFixed(1)}%`.padStart(8);
const show = (title, m, n) => { console.log(`\n### ${title}  (% of profile, % of availableActions)`); for (const [k, t] of [...m].sort((x, y) => y[1] - x[1]).slice(0, n)) console.log(`${pc(t)}  ${k}`); };
console.log(`availableActions inclusive: ${((100 * inAvail) / total).toFixed(1)}% of profile`);
show('by handler', byH, 15); show('by direct callee', byChild, 25); show('by call path (3 deep)', byPath, 25); show('by self function', bySelf, 30);
