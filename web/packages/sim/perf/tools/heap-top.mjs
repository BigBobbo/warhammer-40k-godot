// node heap-top.mjs <file.heapprofile> [N]: sampled allocation (bytes) by allocating function, with owner-ish path.
import { readFileSync } from 'node:fs';
const [file, nArg] = process.argv.slice(2);
const N = Number(nArg ?? 25);
const p = JSON.parse(readFileSync(file, 'utf8'));
const self = new Map();
let total = 0;
const name = (cf) => `${cf.functionName || '(anon)'} ${cf.url.replace(/^.*packages\//, '').replace(/^file:\/\//, '')}:${cf.lineNumber + 1}`;
const walk = (n, stack, parentJs) => {
  const cf = n.callFrame;
  const s = n.selfSize ?? 0;
  const loader = stack || cf.url.startsWith('node:internal/modules') || cf.url.includes('amaro');
  const builtin = cf.url === '';
  if (s > 0 && !loader) {
    total += s;
    // A built-in (Object.keys, iterators, String, ...) is charged to its JavaScript caller.
    const k = builtin && parentJs ? `${cf.functionName || '(builtin)'} <- ${name(parentJs)}` : name(cf);
    self.set(k, (self.get(k) ?? 0) + s);
  }
  for (const c of n.children ?? []) walk(c, loader, builtin ? parentJs : cf);
};
walk(p.head, false, null);
console.log(`sampled allocations ${(total / 1e6).toFixed(1)} MB (module loading excluded)\n\n| # | MB | % | allocating function |\n|---|---|---|---|`);
[...self].sort((a, b) => b[1] - a[1]).slice(0, N).forEach(([k, b], i) => console.log(`| ${i + 1} | ${(b / 1e6).toFixed(1)} | ${((100 * b) / total).toFixed(1)}% | ${k} |`));
