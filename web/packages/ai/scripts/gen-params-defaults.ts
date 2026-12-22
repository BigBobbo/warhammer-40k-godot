// Generates src/params.defaults.ts from the GDScript source of truth,
// 40k/scripts/AIDecisionMaker.gd (port inventory ai.md §2.1: "generate the
// defaults table from the GDScript consts with a script, not by hand").
//
//   node scripts/gen-params-defaults.ts          write src/params.defaults.ts
//   node scripts/gen-params-defaults.ts --check  exit 1 if the file is stale
//
// Two tables come out:
//  - AI_CONSTS: every top-level `const` of AIDecisionMaker.gd whose value is a
//    number or an array of numbers/strings (preloads and enums are skipped),
//    with GDScript's int/float typing (`const X: float = 3` is the float 3.0,
//    `1 / 2` between ints is integer division).
//  - AI_PARAMS: the runtime-tunable surface: every name read through
//    get_param / get_param_int (and _ri_part_on, which forwards to get_param),
//    the kind of the call (float / int), the default the call site passes
//    (a const or a literal), and the line of each call site. Mirrors
//    tools/ai_lab/params_manifest.py, which builds the same surface for the
//    Python lab tools; a name read with two different defaults is an error.
// The tunables are not only in the 1600-2294 block: the efficiency, focus-fire,
// threat, tempo and macro coefficients live at 2513-2826 and the plan earmarks
// at 1264, so the whole file is scanned.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = join(HERE, '..');
const REPO = join(PKG, '..', '..', '..');
export const SOURCE = join(REPO, '40k', 'scripts', 'AIDecisionMaker.gd');
export const OUT = join(PKG, 'src', 'params.defaults.ts');

type Num = { t: 'int' | 'float'; v: number };
type ConstVal =
  | { kind: 'int' | 'float'; value: number; line: number }
  | { kind: 'array'; value: (number | string)[]; line: number };

// --- a tiny GDScript constant-expression evaluator (numbers, + - * /, parens, const refs) ---
function evalExpr(src: string, consts: Map<string, ConstVal>): Num {
  const toks = src.match(/\d+\.\d*(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?|\d+(?:e[+-]?\d+)?|[A-Za-z_][A-Za-z_0-9]*|[-+*/()]/gi);
  if (!toks || toks.join('') !== src.replace(/\s+/g, '')) throw new Error(`unsupported expression: ${src}`);
  let i = 0;
  const peek = () => toks[i];
  const next = () => toks[i++];
  const prim = (): Num => {
    const t = next();
    if (t === undefined) throw new Error(`truncated expression: ${src}`);
    if (t === '(') { const v = sum(); if (next() !== ')') throw new Error(`unbalanced: ${src}`); return v; }
    if (t === '-') { const v = prim(); return { t: v.t, v: -v.v }; }
    if (t === '+') return prim();
    if (/^[0-9.]/.test(t)) return /[.e]/i.test(t) ? { t: 'float', v: Number(t) } : { t: 'int', v: Number(t) };
    const c = consts.get(t);
    if (!c || c.kind === 'array') throw new Error(`unknown constant ${t} in: ${src}`);
    return { t: c.kind, v: c.value };
  };
  const prod = (): Num => {
    let a = prim();
    while (peek() === '*' || peek() === '/') {
      const op = next(), b = prim();
      const t = a.t === 'float' || b.t === 'float' ? 'float' : 'int';
      if (op === '*') a = { t, v: a.v * b.v };
      else if (t === 'int') { if (b.v === 0) throw new Error(`int division by zero: ${src}`); a = { t, v: Math.trunc(a.v / b.v) }; }
      else a = { t, v: a.v / b.v };
    }
    return a;
  };
  const sum = (): Num => {
    let a = prod();
    while (peek() === '+' || peek() === '-') {
      const op = next(), b = prod();
      const t = a.t === 'float' || b.t === 'float' ? 'float' : 'int';
      a = { t, v: op === '+' ? a.v + b.v : a.v - b.v };
    }
    return a;
  };
  const r = sum();
  if (i !== toks.length) throw new Error(`trailing tokens in: ${src}`);
  return r;
}

function stripComment(s: string): string {
  // GDScript comment outside a string literal
  let q = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '\\') i++; else if (c === q) q = ''; }
    else if (c === '"' || c === "'") q = c;
    else if (c === '#') return s.slice(0, i);
  }
  return s;
}

export interface ParamEntry { kind: 'float' | 'int'; default: number; constName: string | null; lines: number[] }
export interface Extracted {
  consts: Map<string, ConstVal>;
  skipped: { name: string; line: number; expr: string }[];
  params: Map<string, ParamEntry>;
}

export function extract(src: string): Extracted {
  const lines = src.split('\n');
  const consts = new Map<string, ConstVal>();
  const skipped: Extracted['skipped'] = [];
  const CONST_RE = /^const\s+([A-Za-z_][A-Za-z_0-9]*)\s*(?::\s*([A-Za-z_]+)\s*)?(:?=)\s*(.+)$/;
  lines.forEach((raw, idx) => {
    const m = CONST_RE.exec(stripComment(raw).trimEnd());
    if (!m) return;
    const [, name, type, , exprRaw] = m;
    const expr = exprRaw.trim();
    const line = idx + 1;
    if (expr.startsWith('[')) {
      const body = expr.slice(1, -1).trim();
      const items = body === '' ? [] : body.split(',').map((s) => s.trim());
      if (items.every((s) => /^"[^"]*"$/.test(s) || /^-?[0-9.]+$/.test(s))) {
        consts.set(name, { kind: 'array', value: items.map((s) => (s.startsWith('"') ? s.slice(1, -1) : Number(s))), line });
      } else skipped.push({ name, line, expr });
      return;
    }
    let v: Num;
    try { v = evalExpr(expr, consts); } catch { skipped.push({ name, line, expr }); return; }
    const kind = type === 'float' ? 'float' : type === 'int' ? 'int' : v.t;
    consts.set(name, { kind, value: kind === 'int' ? Math.trunc(v.v) : v.v, line });
  });

  const params = new Map<string, ParamEntry>();
  const CALL_RE = /(get_param_int|get_param|_ri_part_on)\(\s*"([A-Za-z_][A-Za-z_0-9]*)"\s*,\s*([^,()]*?)\s*\)/g;
  lines.forEach((raw, idx) => {
    const code = stripComment(raw);
    for (const m of code.matchAll(CALL_RE)) {
      const [, fn, name, dexpr] = m;
      const kind: 'float' | 'int' = fn === 'get_param_int' ? 'int' : 'float';
      let value: number;
      let constName: string | null = null;
      const c = consts.get(dexpr);
      if (c && c.kind !== 'array') { value = c.value; constName = dexpr; }
      else value = evalExpr(dexpr, consts).v;
      if (kind === 'int') value = Math.trunc(value);
      const prev = params.get(name);
      if (prev) {
        if (prev.kind !== kind || prev.default !== value || prev.constName !== constName)
          throw new Error(`${name}: conflicting get_param defaults at lines ${prev.lines[0]} and ${idx + 1}`);
        prev.lines.push(idx + 1);
      } else params.set(name, { kind, default: value, constName, lines: [idx + 1] });
    }
  });
  return { consts, skipped, params };
}

function num(v: number): string {
  if (Object.is(v, -0)) return '-0';
  return String(v);
}

export function render(x: Extracted, sourceRel: string): string {
  const out: string[] = [];
  out.push('// GENERATED by scripts/gen-params-defaults.ts from ' + sourceRel + ' — do not edit.');
  out.push('// Regenerate: npm run gen:params -w @w40k/ai   (CI/test: node scripts/gen-params-defaults.ts --check)');
  out.push('//');
  out.push('// AI_CONSTS: top-level numeric / array consts of AIDecisionMaker.gd (kind = GDScript type).');
  out.push('// AI_PARAMS: every name read through get_param / get_param_int / _ri_part_on, with the');
  out.push('// default its call sites pass. The resolver (src/params.ts) falls back to this default.');
  out.push('');
  out.push("export type ConstKind = 'int' | 'float' | 'array';");
  out.push('export interface AiConst { readonly kind: ConstKind; readonly value: number | readonly (number | string)[]; readonly line: number }');
  out.push("export interface AiParamDefault { readonly kind: 'float' | 'int'; readonly default: number; readonly const: string | null; readonly lines: readonly number[] }");
  out.push('');
  out.push(`export const AI_CONSTS_COUNT = ${x.consts.size};`);
  out.push('export const AI_CONSTS = {');
  for (const [name, c] of x.consts) {
    const v = c.kind === 'array' ? '[' + c.value.map((e) => (typeof e === 'string' ? JSON.stringify(e) : num(e))).join(', ') + ']' : num(c.value);
    out.push(`  ${name}: { kind: '${c.kind}', value: ${v}, line: ${c.line} },`);
  }
  out.push('} as const satisfies Record<string, AiConst>;');
  out.push('');
  out.push('/** Consts the generator could not evaluate (preloads, enums-as-values, other expressions). */');
  out.push('export const AI_CONSTS_SKIPPED: readonly { name: string; line: number; expr: string }[] = [');
  for (const s of x.skipped) out.push(`  { name: ${JSON.stringify(s.name)}, line: ${s.line}, expr: ${JSON.stringify(s.expr)} },`);
  out.push('];');
  out.push('');
  out.push(`export const AI_PARAMS_COUNT = ${x.params.size};`);
  out.push('/** Insertion order = first call site in the source. */');
  out.push('export const AI_PARAMS: Readonly<Record<string, AiParamDefault>> = {');
  for (const [name, p] of x.params) {
    out.push(`  ${name}: { kind: '${p.kind}', default: ${num(p.default)}, const: ${p.constName ? JSON.stringify(p.constName) : 'null'}, lines: [${p.lines.join(', ')}] },`);
  }
  out.push('};');
  out.push('');
  return out.join('\n');
}

export function generate(): string {
  const src = readFileSync(SOURCE, 'utf8');
  return render(extract(src), relative(REPO, SOURCE).split('\\').join('/'));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const text = generate();
  if (process.argv.includes('--check')) {
    let cur = '';
    try { cur = readFileSync(OUT, 'utf8'); } catch { /* missing */ }
    if (cur !== text) {
      console.error(`${relative(PKG, OUT)} is stale: run npm run gen:params -w @w40k/ai`);
      process.exit(1);
    }
    console.log(`${relative(PKG, OUT)} is up to date`);
  } else {
    writeFileSync(OUT, text);
    console.log(`wrote ${relative(PKG, OUT)}`);
  }
}
