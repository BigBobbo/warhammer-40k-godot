// Diagnostic: node test/support/ork-golden-diag.ts FILE [fixture] [kinds,...]
import { readGoldens, runGoldens } from './ork-stratagem-goldens.ts';
const [file, fx, kinds] = process.argv.slice(2);
const g = readGoldens(new URL(`file://${file}`));
const t0 = Date.now();
const r = runGoldens(g, { fixtures: fx && fx !== '-' ? fx.split(',') : undefined, kinds: kinds ? kinds.split(',') : undefined, maxMismatches: 4000 });
console.log('calls', JSON.stringify(r.calls), 'ms', Date.now() - t0);
console.log('mismatches', r.mismatches.length, 'errors', r.errors.length);
const by: Record<string, number> = {};
for (const m of r.mismatches) { const k = m.where.split(' ').slice(1, 3).join(' ') + (m.where.match(/\[[^\]]+\]/)?.[0] ?? ''); by[k] = (by[k] ?? 0) + 1; }
console.log(JSON.stringify(by, null, 0));
const ebys: Record<string, number> = {};
for (const e of r.errors) { const k = String(e.actual).split('\n')[0].slice(0, 160); ebys[k] = (ebys[k] ?? 0) + 1; }
console.log(JSON.stringify(ebys, null, 1));
const show = Number(process.env.SHOW ?? 5);
for (const m of r.mismatches.slice(0, show)) console.log('\n#', m.where, '\n  ctx', JSON.stringify(m.call.c), '\n  exp', JSON.stringify(m.expected).slice(0, 1500), '\n  got', JSON.stringify(m.actual).slice(0, 1500));
for (const e of r.errors.slice(0, Number(process.env.SHOWE ?? 2))) console.log('\n! ', e.where, '\n', String(e.actual).slice(0, 1500));
