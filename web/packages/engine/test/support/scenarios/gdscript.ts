// A small GDScript subset interpreter for the Godot scenario `execute_script`
// steps (40k/tests/scenarios/_schema.md): the expressions and simple statement
// snippets that read / write GameState and talk to the current phase, run
// against the TS engine state instead of the Godot autoloads.
//
// Supported: literals (int/float/string/bool/null, arrays, dicts), locals
// (`var x = ...`, `:=`, `var x: T = ...`), assignment (=, +=, -=) to locals,
// dict keys, array items and attributes, `if/elif/else`, `for x in ...`,
// `while`, `break`, `continue`, `pass`, `return`, the ternary `a if c else b`,
// `and/or/not` (&&, ||, !), comparisons incl. `in` / `not in`, + - * / %,
// unary -, calls, indexing, attribute access, single-expression lambdas
// (`func(x): return expr`) and the dict / array / string methods listed in
// `callMethod`. Identifiers that are not locals resolve through the `globals`
// the caller binds (GameState, PhaseManager, ...); anything else is an
// `UnsupportedScript` (the classifier turns that into "UI / not portable").

import { GodotPackedVector2Array } from '../../../src/state/schema.ts';

export class UnsupportedScript extends Error {}

/** `x is T` for the builtin Variant types (JSON numbers are float unless integral, as the harness reads them). */
const IS_TYPES: { readonly [t: string]: (v: unknown) => boolean } = {
  Dictionary: (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
  Array: (v) => Array.isArray(v),
  String: (v) => typeof v === 'string',
  bool: (v) => typeof v === 'boolean',
  int: (v) => typeof v === 'number' && Number.isInteger(v),
  float: (v) => typeof v === 'number',
};
export class ScriptRuntimeError extends Error {}

type Tok = { t: 'num' | 'str' | 'id' | 'op' | 'nl' | 'indent' | 'dedent' | 'eof'; v: string; line: number };

const OPS = ['**', '==', '!=', '<=', '>=', '+=', '-=', '*=', '/=', ':=', '&&', '||', '->', '(', ')', '[', ']', '{', '}', ',', ':', '.', '+', '-', '*', '/', '%', '<', '>', '=', '!', '&', '|', '$'];

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  const lines = src.replace(/\r/g, '').split('\n');
  const indents: number[] = [0];
  let depth = 0; // bracket depth: newlines inside brackets are ignored
  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li];
    if (depth === 0) {
      const stripped = raw.replace(/#.*$/, '').trim();
      if (stripped === '') continue;
      const m = /^[\t ]*/.exec(raw)![0];
      const ind = m.replace(/\t/g, '    ').length;
      if (ind > indents[indents.length - 1]) {
        indents.push(ind);
        out.push({ t: 'indent', v: '', line: li });
      } else {
        while (ind < indents[indents.length - 1]) {
          indents.pop();
          out.push({ t: 'dedent', v: '', line: li });
        }
        if (ind !== indents[indents.length - 1]) throw new UnsupportedScript(`inconsistent indentation at line ${li + 1}`);
      }
    }
    let i = 0;
    while (i < raw.length) {
      const c = raw[i];
      if (c === ' ' || c === '\t') { i++; continue; }
      if (c === '#') break;
      if (c === '"' || c === "'") {
        let j = i + 1;
        let s = '';
        while (j < raw.length && raw[j] !== c) {
          if (raw[j] === '\\') {
            const n = raw[j + 1];
            s += n === 'n' ? '\n' : n === 't' ? '\t' : n;
            j += 2;
          } else s += raw[j++];
        }
        if (j >= raw.length) throw new UnsupportedScript('unterminated string');
        out.push({ t: 'str', v: s, line: li });
        i = j + 1;
        continue;
      }
      if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(raw[i + 1] ?? ''))) {
        const m = /^(0x[0-9a-fA-F_]+|[0-9_]*\.?[0-9_]+(e[+-]?[0-9]+)?\.?)/.exec(raw.slice(i))!;
        out.push({ t: 'num', v: m[0].replace(/_/g, ''), line: li });
        i += m[0].length;
        continue;
      }
      if (/[A-Za-z_]/.test(c)) {
        const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(raw.slice(i))!;
        out.push({ t: 'id', v: m[0], line: li });
        i += m[0].length;
        continue;
      }
      const op = OPS.find((o) => raw.startsWith(o, i));
      if (op === undefined) throw new UnsupportedScript(`unexpected character '${c}'`);
      if (op === '(' || op === '[' || op === '{') depth++;
      if (op === ')' || op === ']' || op === '}') depth--;
      out.push({ t: 'op', v: op, line: li });
      i += op.length;
    }
    if (depth === 0) out.push({ t: 'nl', v: '', line: li });
  }
  while (indents.length > 1) {
    indents.pop();
    out.push({ t: 'dedent', v: '', line: lines.length });
  }
  out.push({ t: 'eof', v: '', line: lines.length });
  return out;
}

// ------------------------------------------------------------------ AST

export type Expr =
  | { k: 'lit'; v: unknown }
  | { k: 'name'; n: string }
  | { k: 'arr'; items: Expr[] }
  | { k: 'dict'; items: Array<[Expr, Expr]> }
  | { k: 'attr'; o: Expr; n: string }
  | { k: 'idx'; o: Expr; i: Expr }
  | { k: 'call'; f: Expr; args: Expr[] }
  | { k: 'un'; op: string; a: Expr }
  | { k: 'bin'; op: string; a: Expr; b: Expr }
  | { k: 'tern'; c: Expr; a: Expr; b: Expr }
  | { k: 'lambda'; params: string[]; body: Stmt[] };

export type Stmt =
  | { k: 'var'; n: string; e: Expr | null }
  | { k: 'assign'; op: string; target: Expr; e: Expr }
  | { k: 'expr'; e: Expr }
  | { k: 'return'; e: Expr | null }
  | { k: 'if'; branches: Array<[Expr | null, Stmt[]]> }
  | { k: 'for'; n: string; e: Expr; body: Stmt[] }
  | { k: 'while'; c: Expr; body: Stmt[] }
  | { k: 'break' }
  | { k: 'continue' }
  | { k: 'pass' };

class Parser {
  p = 0;
  readonly toks: Tok[];
  constructor(toks: Tok[]) { this.toks = toks; }
  peek(o = 0): Tok { return this.toks[this.p + o]; }
  next(): Tok { return this.toks[this.p++]; }
  isOp(v: string): boolean { const t = this.peek(); return t.t === 'op' && t.v === v; }
  isId(v: string): boolean { const t = this.peek(); return t.t === 'id' && t.v === v; }
  eat(v: string): void {
    const t = this.next();
    if ((t.t !== 'op' && t.t !== 'id') || t.v !== v) throw new UnsupportedScript(`expected '${v}', got '${t.v || t.t}'`);
  }

  program(): Stmt[] {
    const out: Stmt[] = [];
    while (this.peek().t !== 'eof') {
      if (this.peek().t === 'nl') { this.next(); continue; }
      out.push(...this.statement());
    }
    return out;
  }

  block(): Stmt[] {
    // after ':'; either an inline simple statement or NEWLINE INDENT ... DEDENT
    if (this.peek().t !== 'nl') {
      const s = this.simple();
      if (this.peek().t === 'nl') this.next();
      return [s];
    }
    this.next();
    if (this.peek().t !== 'indent') throw new UnsupportedScript('expected an indented block');
    this.next();
    const out: Stmt[] = [];
    while (this.peek().t !== 'dedent' && this.peek().t !== 'eof') {
      if (this.peek().t === 'nl') { this.next(); continue; }
      out.push(...this.statement());
    }
    if (this.peek().t === 'dedent') this.next();
    return out;
  }

  statement(): Stmt[] {
    const t = this.peek();
    if (t.t === 'id' && t.v === 'if') {
      this.next();
      const branches: Array<[Expr | null, Stmt[]]> = [];
      const c = this.expr();
      this.eat(':');
      branches.push([c, this.block()]);
      while (this.isId('elif') || this.isId('else')) {
        if (this.isId('elif')) {
          this.next();
          const c2 = this.expr();
          this.eat(':');
          branches.push([c2, this.block()]);
        } else {
          this.next();
          this.eat(':');
          branches.push([null, this.block()]);
        }
      }
      return [{ k: 'if', branches }];
    }
    if (t.t === 'id' && t.v === 'for') {
      this.next();
      const n = this.next();
      if (n.t !== 'id') throw new UnsupportedScript('for: expected a name');
      if (this.isOp(':')) { this.next(); this.typeName(); }
      this.eat('in');
      const e = this.expr();
      this.eat(':');
      return [{ k: 'for', n: n.v, e, body: this.block() }];
    }
    if (t.t === 'id' && t.v === 'while') {
      this.next();
      const c = this.expr();
      this.eat(':');
      return [{ k: 'while', c, body: this.block() }];
    }
    const s = this.simple();
    const after = this.peek();
    if (after.t === 'nl') this.next();
    else if (after.t !== 'eof' && after.t !== 'dedent') throw new UnsupportedScript(`unexpected '${after.v || after.t}'`);
    return [s];
  }

  typeName(): void {
    const t = this.next();
    if (t.t !== 'id') throw new UnsupportedScript('expected a type');
    if (this.isOp('[')) { this.next(); this.typeName(); this.eat(']'); }
  }

  simple(): Stmt {
    const t = this.peek();
    if (t.t === 'id') {
      if (t.v === 'var') {
        this.next();
        const n = this.next();
        if (n.t !== 'id') throw new UnsupportedScript('var: expected a name');
        if (this.isOp(':=')) { this.next(); return { k: 'var', n: n.v, e: this.expr() }; }
        if (this.isOp(':')) { this.next(); this.typeName(); }
        if (this.isOp('=')) { this.next(); return { k: 'var', n: n.v, e: this.expr() }; }
        return { k: 'var', n: n.v, e: null };
      }
      if (t.v === 'return') {
        this.next();
        const nt = this.peek();
        if (nt.t === 'nl' || nt.t === 'eof' || nt.t === 'dedent') return { k: 'return', e: null };
        return { k: 'return', e: this.expr() };
      }
      if (t.v === 'break') { this.next(); return { k: 'break' }; }
      if (t.v === 'continue') { this.next(); return { k: 'continue' }; }
      if (t.v === 'pass') { this.next(); return { k: 'pass' }; }
      if (t.v === 'await' || t.v === 'class' || t.v === 'func' || t.v === 'signal' || t.v === 'match' || t.v === 'const' || t.v === 'static') throw new UnsupportedScript(`'${t.v}' is not supported`);
    }
    const e = this.expr();
    const o = this.peek();
    if (o.t === 'op' && ['=', '+=', '-=', '*=', '/='].includes(o.v)) {
      this.next();
      if (e.k !== 'name' && e.k !== 'attr' && e.k !== 'idx') throw new UnsupportedScript('bad assignment target');
      return { k: 'assign', op: o.v, target: e, e: this.expr() };
    }
    return { k: 'expr', e };
  }

  expr(): Expr {
    const a = this.or();
    if (this.isId('if')) {
      // ternary only when followed by `else` on the same expression
      const save = this.p;
      this.next();
      const c = this.or();
      if (this.isId('else')) {
        this.next();
        return { k: 'tern', c, a, b: this.expr() };
      }
      this.p = save;
    }
    if (this.isId('as')) { this.next(); this.typeName(); }
    return a;
  }
  or(): Expr {
    let a = this.and();
    while (this.isId('or') || this.isOp('||')) { this.next(); a = { k: 'bin', op: 'or', a, b: this.and() }; }
    return a;
  }
  and(): Expr {
    let a = this.not();
    while (this.isId('and') || this.isOp('&&')) { this.next(); a = { k: 'bin', op: 'and', a, b: this.not() }; }
    return a;
  }
  not(): Expr {
    if (this.isId('not') || this.isOp('!')) { this.next(); return { k: 'un', op: 'not', a: this.not() }; }
    return this.cmp();
  }
  cmp(): Expr {
    let a = this.bitor();
    for (;;) {
      const t = this.peek();
      if (t.t === 'op' && ['==', '!=', '<', '>', '<=', '>='].includes(t.v)) { this.next(); a = { k: 'bin', op: t.v, a, b: this.bitor() }; continue; }
      if (t.t === 'id' && t.v === 'in') { this.next(); a = { k: 'bin', op: 'in', a, b: this.bitor() }; continue; }
      if (t.t === 'id' && t.v === 'not' && this.peek(1).t === 'id' && this.peek(1).v === 'in') { this.next(); this.next(); a = { k: 'un', op: 'not', a: { k: 'bin', op: 'in', a, b: this.bitor() } }; continue; }
      // `x is <builtin type>` (Y2): the Variant types a state dictionary holds; any other class (Window, Button, ...) stays outside the subset.
      if (t.t === 'id' && t.v === 'is') {
        const ty = this.peek(1);
        if (ty.t === 'id' && Object.prototype.hasOwnProperty.call(IS_TYPES, ty.v)) { this.next(); this.next(); a = { k: 'bin', op: 'is', a, b: { k: 'lit', v: ty.v } }; continue; }
        // `x is <Node class>` (Z1): a Godot class (Window, Button, ...): true only for a harness host of that class
        // (HostObject.__host); a script reaching UI nodes still classifies by its free names (tree, main, ...).
        if (ty.t === 'id' && /^[A-Z][A-Za-z0-9]*$/.test(ty.v)) { this.next(); this.next(); a = { k: 'bin', op: 'is', a, b: { k: 'lit', v: ty.v } }; continue; }
        throw new UnsupportedScript("'is' is not supported");
      }
      return a;
    }
  }
  /** int `|` / `&` (GDScript: looser than + and -, tighter than the comparisons; & binds tighter than |). */
  bitor(): Expr {
    let a = this.bitand();
    while (this.isOp('|')) { this.next(); a = { k: 'bin', op: '|', a, b: this.bitand() }; }
    return a;
  }
  bitand(): Expr {
    let a = this.sum();
    while (this.isOp('&') && !this.isOp('&&')) { this.next(); a = { k: 'bin', op: '&', a, b: this.sum() }; }
    return a;
  }
  sum(): Expr {
    let a = this.term();
    while (this.isOp('+') || this.isOp('-')) { const op = this.next().v; a = { k: 'bin', op, a, b: this.term() }; }
    return a;
  }
  term(): Expr {
    let a = this.unary();
    while (this.isOp('*') || this.isOp('/') || this.isOp('%')) { const op = this.next().v; a = { k: 'bin', op, a, b: this.unary() }; }
    return a;
  }
  unary(): Expr {
    if (this.isOp('-')) { this.next(); return { k: 'un', op: '-', a: this.unary() }; }
    if (this.isOp('+')) { this.next(); return this.unary(); }
    return this.postfix();
  }
  postfix(): Expr {
    let e = this.primary();
    for (;;) {
      if (this.isOp('.')) {
        this.next();
        const n = this.next();
        if (n.t !== 'id') throw new UnsupportedScript('expected a member name');
        e = { k: 'attr', o: e, n: n.v };
      } else if (this.isOp('[')) {
        this.next();
        const i = this.expr();
        this.eat(']');
        e = { k: 'idx', o: e, i };
      } else if (this.isOp('(')) {
        this.next();
        const args: Expr[] = [];
        while (!this.isOp(')')) {
          args.push(this.expr());
          if (this.isOp(',')) this.next();
          else break;
        }
        this.eat(')');
        e = { k: 'call', f: e, args };
      } else return e;
    }
  }
  primary(): Expr {
    const t = this.next();
    if (t.t === 'num') return { k: 'lit', v: t.v.startsWith('0x') ? parseInt(t.v, 16) : Number(t.v) };
    if (t.t === 'str') return { k: 'lit', v: t.v };
    if (t.t === 'id') {
      if (t.v === 'true') return { k: 'lit', v: true };
      if (t.v === 'false') return { k: 'lit', v: false };
      if (t.v === 'null') return { k: 'lit', v: null };
      if (t.v === 'func') {
        this.eat('(');
        const params: string[] = [];
        while (!this.isOp(')')) {
          const pn = this.next();
          if (pn.t !== 'id') throw new UnsupportedScript('lambda: expected a parameter');
          params.push(pn.v);
          if (this.isOp(':')) { this.next(); this.typeName(); }
          if (this.isOp(',')) this.next();
        }
        this.eat(')');
        if (this.isOp('->')) { this.next(); this.typeName(); }
        this.eat(':');
        if (this.peek().t === 'nl') throw new UnsupportedScript('multi-line lambdas are not supported');
        return { k: 'lambda', params, body: [this.simple()] };
      }
      return { k: 'name', n: t.v };
    }
    if (t.t === 'op' && t.v === '(') { const e = this.expr(); this.eat(')'); return e; }
    if (t.t === 'op' && t.v === '[') {
      const items: Expr[] = [];
      while (!this.isOp(']')) { items.push(this.expr()); if (this.isOp(',')) this.next(); else break; }
      this.eat(']');
      return { k: 'arr', items };
    }
    if (t.t === 'op' && t.v === '{') {
      const items: Array<[Expr, Expr]> = [];
      while (!this.isOp('}')) {
        // `{key = value}` (Lua-style) or `{key: value}`
        let key: Expr;
        if (this.peek().t === 'id' && this.peek(1).t === 'op' && this.peek(1).v === '=') { key = { k: 'lit', v: this.next().v }; this.next(); }
        else { key = this.expr(); this.eat(':'); }
        items.push([key, this.expr()]);
        if (this.isOp(',')) this.next(); else break;
      }
      this.eat('}');
      return { k: 'dict', items };
    }
    if (t.t === 'op' && t.v === '$') throw new UnsupportedScript('$NodePath is UI');
    throw new UnsupportedScript(`unexpected '${t.v || t.t}'`);
  }
}

export interface ParsedScript { body: Stmt[]; multiline: boolean }

/** Parse an execute_script snippet (expression mode = one expression; statement mode = a function body). */
export function parseScript(src: string, multiline: boolean): ParsedScript {
  const p = new Parser(tokenize(src));
  if (!multiline) {
    while (p.peek().t === 'nl') p.next();
    const e = p.expr();
    while (p.peek().t === 'nl') p.next();
    if (p.peek().t !== 'eof') throw new UnsupportedScript('expression mode takes one expression');
    return { body: [{ k: 'return', e }], multiline };
  }
  return { body: p.program(), multiline };
}

/** Every free identifier and every member name used (for the static classifier). */
export function freeNames(s: ParsedScript): { names: Set<string>; members: Set<string> } {
  const names = new Set<string>();
  const members = new Set<string>();
  const walkE = (e: Expr, local: Set<string>): void => {
    switch (e.k) {
      case 'lit': return;
      case 'name': if (!local.has(e.n)) names.add(e.n); return;
      case 'arr': e.items.forEach((x) => walkE(x, local)); return;
      case 'dict': e.items.forEach(([a, b]) => { walkE(a, local); walkE(b, local); }); return;
      case 'attr': members.add(e.n); walkE(e.o, local); return;
      case 'idx': walkE(e.o, local); walkE(e.i, local); return;
      case 'call': walkE(e.f, local); e.args.forEach((x) => walkE(x, local)); return;
      case 'un': walkE(e.a, local); return;
      case 'bin': walkE(e.a, local); walkE(e.b, local); return;
      case 'tern': walkE(e.c, local); walkE(e.a, local); walkE(e.b, local); return;
      case 'lambda': { const l2 = new Set([...local, ...e.params]); walkS(e.body, l2); return; }
    }
  };
  const walkS = (ss: Stmt[], local: Set<string>): void => {
    for (const st of ss) {
      switch (st.k) {
        case 'var': if (st.e) walkE(st.e, local); local.add(st.n); break;
        case 'assign': walkE(st.target, local); walkE(st.e, local); break;
        case 'expr': walkE(st.e, local); break;
        case 'return': if (st.e) walkE(st.e, local); break;
        case 'if': st.branches.forEach(([c, b]) => { if (c) walkE(c, local); walkS(b, local); }); break;
        case 'for': walkE(st.e, local); local.add(st.n); walkS(st.body, local); break;
        case 'while': walkE(st.c, local); walkS(st.body, local); break;
        default: break;
      }
    }
  };
  walkS(s.body, new Set());
  return { names, members };
}

// ------------------------------------------------------------------ runtime

/** A host object the script can reach (GameState, the phase instance, ...). */
export interface HostObject {
  readonly __host: string;
  getMember(name: string): unknown;
  setMember?(name: string, value: unknown): void;
  callMethod?(name: string, args: unknown[]): unknown;
  /** `"name" in object` (Object: whether the script declares the property); absent: `in` on this host is unsupported. */
  hasMember?(name: string): boolean;
  /** `for x in host` (an Array-like host, e.g. TerrainManager.terrain_features); absent: not iterable. */
  items?(): unknown[];
}
const isHost = (v: unknown): v is HostObject => v !== null && typeof v === 'object' && '__host' in (v as object);

/** A Godot callable (lambda or bound method reference). */
class Callable {
  readonly fn: (args: unknown[]) => unknown;
  constructor(fn: (args: unknown[]) => unknown) { this.fn = fn; }
}

class Flow {
  readonly kind: 'return' | 'break' | 'continue';
  readonly value: unknown;
  constructor(kind: 'return' | 'break' | 'continue', value: unknown = null) { this.kind = kind; this.value = value; }
}

const isDict = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) && !isHost(v) && !(v instanceof Callable);
/** A Vector2 as the harness holds one: a {x, y} dictionary of numbers (Vector2(...), a model position). */
const isVec = (v: unknown): v is { x: number; y: number } => isDict(v) && Object.keys(v).length === 2 && typeof v.x === 'number' && typeof v.y === 'number';

/** GDScript == (int/float widen; deep for arrays / dicts). */
export function gdEquals(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  if (a === null || a === undefined) return b === null || b === undefined;
  if (b === null || b === undefined) return false;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => gdEquals(x, b[i]));
  if (isDict(a)) {
    if (!isDict(b)) return false;
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && gdEquals(a[k], b[k]));
  }
  return a === b;
}

export function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === '') return false;
  if (Array.isArray(v)) return v.length > 0;
  if (isDict(v)) return Object.keys(v).length > 0;
  return true;
}

/** Godot str() for the values a scenario formats (ints print without ".0"). */
export function gdStr(v: unknown): string {
  if (v === null || v === undefined) return '<null>';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return '[' + v.map((x) => (typeof x === 'string' ? `"${x}"` : gdStr(x))).join(', ') + ']';
  if (isHost(v)) return `<${v.__host}>`;
  if (isDict(v)) return '{ ' + Object.keys(v).map((k) => `"${k}": ${typeof v[k] === 'string' ? `"${v[k]}"` : gdStr(v[k])}`).join(', ') + ' }';
  return String(v);
}

function deepCopy<T>(v: T): T { return structuredClone(v); }

export class Interpreter {
  readonly globals: Record<string, unknown>;
  constructor(globals: Record<string, unknown>) { this.globals = globals; }

  run(s: ParsedScript): unknown {
    const scope = new Map<string, unknown>();
    try {
      this.execBlock(s.body, scope);
    } catch (e) {
      if (e instanceof Flow && e.kind === 'return') return e.value;
      throw e;
    }
    return null;
  }

  private execBlock(ss: Stmt[], scope: Map<string, unknown>): void {
    for (const st of ss) this.exec(st, scope);
  }

  private exec(st: Stmt, scope: Map<string, unknown>): void {
    switch (st.k) {
      case 'var': scope.set(st.n, st.e ? this.eval(st.e, scope) : null); return;
      case 'expr': this.eval(st.e, scope); return;
      case 'return': throw new Flow('return', st.e ? this.eval(st.e, scope) : null);
      case 'break': throw new Flow('break');
      case 'continue': throw new Flow('continue');
      case 'pass': return;
      case 'if':
        for (const [c, b] of st.branches) {
          if (c === null || truthy(this.eval(c, scope))) { this.execBlock(b, scope); return; }
        }
        return;
      case 'for': {
        const it0 = this.eval(st.e, scope);
        const it = it0 instanceof GodotPackedVector2Array ? it0.data : it0;
        const items: unknown[] = typeof it === 'number' ? [...Array(Math.max(0, Math.trunc(it))).keys()] : Array.isArray(it) ? [...it] : isDict(it) ? Object.keys(it) : typeof it === 'string' ? [...it] : isHost(it) && it.items !== undefined ? [...it.items()] : (() => { throw new ScriptRuntimeError(`cannot iterate ${gdStr(it)}`); })();
        for (const x of items) {
          scope.set(st.n, x);
          try { this.execBlock(st.body, scope); } catch (e) {
            if (e instanceof Flow && e.kind === 'break') break;
            if (e instanceof Flow && e.kind === 'continue') continue;
            throw e;
          }
        }
        return;
      }
      case 'while': {
        let guard = 0;
        while (truthy(this.eval(st.c, scope))) {
          if (++guard > 100000) throw new ScriptRuntimeError('while: no termination');
          try { this.execBlock(st.body, scope); } catch (e) {
            if (e instanceof Flow && e.kind === 'break') break;
            if (e instanceof Flow && e.kind === 'continue') continue;
            throw e;
          }
        }
        return;
      }
      case 'assign': {
        let v = this.eval(st.e, scope);
        if (st.op !== '=') v = this.binop(st.op[0], this.eval(st.target, scope), v);
        this.store(st.target, v, scope);
        return;
      }
    }
  }

  private store(t: Expr, v: unknown, scope: Map<string, unknown>): void {
    if (t.k === 'name') {
      if (scope.has(t.n)) { scope.set(t.n, v); return; }
      throw new UnsupportedScript(`assignment to global '${t.n}'`);
    }
    if (t.k === 'attr') {
      const o = this.eval(t.o, scope);
      if (isHost(o)) {
        if (!o.setMember) throw new UnsupportedScript(`${o.__host}.${t.n} is read-only`);
        o.setMember(t.n, v);
        return;
      }
      if (isDict(o)) { o[t.n] = v; return; }
      throw new ScriptRuntimeError(`cannot set .${t.n} on ${gdStr(o)}`);
    }
    if (t.k === 'idx') {
      const o = this.eval(t.o, scope);
      const i = this.eval(t.i, scope);
      if (Array.isArray(o)) { const n = Number(i); o[n < 0 ? o.length + n : n] = v; return; }
      if (isDict(o)) { o[this.key(i)] = v; return; }
      if (isHost(o) && o.setMember) { o.setMember(String(i), v); return; }
      throw new ScriptRuntimeError(`cannot index-assign ${gdStr(o)}`);
    }
  }

  /** Dict keys: the engine state keys are strings (players "1"/"2"); int keys are stringified. */
  private key(k: unknown): string { return typeof k === 'number' ? String(k) : String(k); }

  eval(e: Expr, scope: Map<string, unknown>): unknown {
    switch (e.k) {
      case 'lit': return e.v;
      case 'name': {
        if (scope.has(e.n)) return scope.get(e.n);
        if (Object.prototype.hasOwnProperty.call(this.globals, e.n)) return this.globals[e.n];
        if (Object.prototype.hasOwnProperty.call(BUILTINS, e.n)) return BUILTINS[e.n];
        throw new UnsupportedScript(`unknown identifier '${e.n}'`);
      }
      case 'arr': return e.items.map((x) => this.eval(x, scope));
      case 'dict': {
        const o: Record<string, unknown> = {};
        for (const [k, v] of e.items) o[this.key(this.eval(k, scope))] = this.eval(v, scope);
        return o;
      }
      case 'attr': {
        const o = this.eval(e.o, scope);
        return this.member(o, e.n);
      }
      case 'idx': {
        const o = this.eval(e.o, scope);
        const i = this.eval(e.i, scope);
        if (Array.isArray(o)) {
          const n = Math.trunc(Number(i));
          const j = n < 0 ? o.length + n : n;
          if (j < 0 || j >= o.length) throw new ScriptRuntimeError(`index ${n} out of range (size ${o.length})`);
          return o[j];
        }
        if (typeof o === 'string') return o[Math.trunc(Number(i))];
        if (isDict(o)) {
          const k = this.key(i);
          if (!Object.prototype.hasOwnProperty.call(o, k)) throw new ScriptRuntimeError(`invalid key ${gdStr(i)} (keys: ${Object.keys(o).slice(0, 8).join(', ')})`);
          return o[k];
        }
        if (isHost(o)) return o.getMember(String(i));
        throw new ScriptRuntimeError(`cannot index ${gdStr(o)}`);
      }
      case 'call': {
        const args = e.args.map((a) => this.eval(a, scope));
        if (e.f.k === 'attr') {
          const o = this.eval(e.f.o, scope);
          return this.callMethod(o, e.f.n, args);
        }
        const f = this.eval(e.f, scope);
        if (f instanceof Callable) return f.fn(args);
        if (typeof f === 'function') return (f as (...a: unknown[]) => unknown)(...args);
        throw new ScriptRuntimeError(`not callable: ${gdStr(f)}`);
      }
      case 'un': {
        const a = this.eval(e.a, scope);
        if (e.op === 'not') return !truthy(a);
        if (typeof a !== 'number') throw new ScriptRuntimeError(`unary - on ${gdStr(a)}`);
        return -a;
      }
      case 'bin': {
        if (e.op === 'and') return truthy(this.eval(e.a, scope)) ? truthy(this.eval(e.b, scope)) : false;
        if (e.op === 'or') return truthy(this.eval(e.a, scope)) ? true : truthy(this.eval(e.b, scope));
        return this.binop(e.op, this.eval(e.a, scope), this.eval(e.b, scope));
      }
      case 'tern': return truthy(this.eval(e.c, scope)) ? this.eval(e.a, scope) : this.eval(e.b, scope);
      case 'lambda': {
        const outer = scope;
        return new Callable((args) => {
          const inner = new Map(outer);
          e.params.forEach((p, i) => inner.set(p, args[i]));
          try { this.execBlock(e.body, inner); } catch (ex) {
            if (ex instanceof Flow && ex.kind === 'return') return ex.value;
            throw ex;
          }
          // a lambda whose body is a bare expression returns nothing in GDScript
          return null;
        });
      }
    }
  }

  private binop(op: string, a: unknown, b: unknown): unknown {
    switch (op) {
      case '==': return gdEquals(a, b);
      case '!=': return !gdEquals(a, b);
      case '<': return (a as number) < (b as number);
      case '>': return (a as number) > (b as number);
      case '<=': return (a as number) <= (b as number);
      case '>=': return (a as number) >= (b as number);
      case 'is': return Object.prototype.hasOwnProperty.call(IS_TYPES, String(b)) ? IS_TYPES[String(b)](a) : isHost(a) && a.__host === String(b);
      case 'in':
        if (Array.isArray(b)) return b.some((x) => gdEquals(x, a));
        if (isDict(b)) return Object.prototype.hasOwnProperty.call(b, this.key(a));
        if (typeof b === 'string') return b.includes(String(a));
        if (isHost(b) && b.hasMember !== undefined) return b.hasMember(String(a));
        throw new ScriptRuntimeError(`'in' on ${gdStr(b)}`);
      case '+':
        if (isVec(a) && isVec(b)) return { x: a.x + b.x, y: a.y + b.y };
        if (typeof a === 'string' && typeof b === 'string') return a + b;
        if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
        if (typeof a === 'number' && typeof b === 'number') return a + b;
        throw new ScriptRuntimeError(`invalid operands for +: ${gdStr(a)}, ${gdStr(b)}`);
      case '&': return Math.trunc(Number(a)) & Math.trunc(Number(b));
      case '|': return Math.trunc(Number(a)) | Math.trunc(Number(b));
      // Vector2 ({x, y}) arithmetic (Z1): vector ± vector, vector * / scalar, scalar * vector.
      case '-': return isVec(a) && isVec(b) ? { x: a.x - b.x, y: a.y - b.y } : (a as number) - (b as number);
      case '*':
        if (isVec(a) && typeof b === 'number') return { x: a.x * b, y: a.y * b };
        if (typeof a === 'number' && isVec(b)) return { x: a * b.x, y: a * b.y };
        return (a as number) * (b as number);
      case '/': return isVec(a) && typeof b === 'number' ? { x: a.x / b, y: a.y / b } : (a as number) / (b as number);
      case '%':
        if (typeof a === 'string') return formatPercent(a, b);
        return (a as number) % (b as number);
    }
    throw new ScriptRuntimeError(`operator ${op}`);
  }

  private member(o: unknown, n: string): unknown {
    if (isHost(o)) return o.getMember(n);
    if (o === BUILTINS.Vector2 && n === 'ZERO') return { x: 0, y: 0 };
    if (isDict(o)) {
      if (Object.prototype.hasOwnProperty.call(o, n)) return o[n];
      throw new ScriptRuntimeError(`invalid access to property or key '${n}'`);
    }
    if (Array.isArray(o) && n === 'size') return o.length;
    throw new ScriptRuntimeError(`.${n} on ${gdStr(o)}`);
  }

  callMethod(o: unknown, n: string, args: unknown[]): unknown {
    // (AI3) a loaded layout polygon (the engine's GodotPackedVector2Array): a PackedVector2Array is its points.
    if (o instanceof GodotPackedVector2Array) o = o.data;
    if (isHost(o)) {
      if (!o.callMethod) throw new UnsupportedScript(`${o.__host}.${n}() is not supported`);
      return o.callMethod(n, args);
    }
    const call = (f: unknown, ...a: unknown[]): unknown => {
      if (f instanceof Callable) return f.fn(a);
      throw new ScriptRuntimeError('expected a callable');
    };
    if (Array.isArray(o)) {
      switch (n) {
        case 'size': return o.length;
        case 'is_empty': return o.length === 0;
        case 'has': return o.some((x) => gdEquals(x, args[0]));
        case 'find': return o.findIndex((x) => gdEquals(x, args[0]));
        case 'count': return o.filter((x) => gdEquals(x, args[0])).length;
        case 'append': case 'push_back': o.push(args[0]); return null;
        case 'pop_back': return o.length > 0 ? o.pop() : null;
        case 'pop_front': return o.length > 0 ? o.shift() : null;
        case 'append_array': o.push(...(args[0] as unknown[])); return null;
        case 'erase': { const i = o.findIndex((x) => gdEquals(x, args[0])); if (i >= 0) o.splice(i, 1); return null; }
        case 'remove_at': { const i = Math.trunc(Number(args[0])); if (i < 0 || i >= o.length) throw new ScriptRuntimeError(`remove_at(${i}) out of bounds (size ${o.length})`); o.splice(i, 1); return null; }
        case 'clear': o.length = 0; return null;
        case 'duplicate': return args[0] ? deepCopy(o) : [...o];
        case 'filter': return o.filter((x) => truthy(call(args[0], x)));
        case 'map': return o.map((x) => call(args[0], x));
        case 'any': return o.some((x) => truthy(call(args[0], x)));
        case 'all': return o.every((x) => truthy(call(args[0], x)));
        case 'slice': return o.slice(Number(args[0]), args.length > 1 ? Number(args[1]) : undefined);
        case 'front': return o[0] ?? null;
        case 'back': return o[o.length - 1] ?? null;
        case 'max': return o.length ? o.reduce((m, x) => ((x as number) > (m as number) ? x : m)) : null;
        case 'min': return o.length ? o.reduce((m, x) => ((x as number) < (m as number) ? x : m)) : null;
        case 'sort': o.sort((x, y) => ((x as number) < (y as number) ? -1 : (x as number) > (y as number) ? 1 : 0)); return null;
        case 'reverse': o.reverse(); return null;
      }
    }
    if (isDict(o)) {
      switch (n) {
        case 'get': return Object.prototype.hasOwnProperty.call(o, this.key(args[0])) && o[this.key(args[0])] !== undefined ? o[this.key(args[0])] : args.length > 1 ? args[1] : null;
        case 'has': return Object.prototype.hasOwnProperty.call(o, this.key(args[0]));
        case 'has_all': return (args[0] as unknown[]).every((k) => Object.prototype.hasOwnProperty.call(o, this.key(k)));
        case 'keys': return Object.keys(o);
        case 'values': return Object.values(o);
        case 'size': return Object.keys(o).length;
        case 'is_empty': return Object.keys(o).length === 0;
        case 'erase': { const k = this.key(args[0]); const had = Object.prototype.hasOwnProperty.call(o, k); delete o[k]; return had; }
        case 'clear': for (const k of Object.keys(o)) delete o[k]; return null;
        case 'duplicate': return args[0] ? deepCopy(o) : { ...o };
        case 'merge': { const src = args[0] as Record<string, unknown>; for (const k of Object.keys(src)) if (args[1] || !Object.prototype.hasOwnProperty.call(o, k)) o[k] = src[k]; return null; }
        // Vector2 dicts ({x, y}) from the state
        case 'distance_to': { const p = args[0] as { x: number; y: number }; return Math.hypot(Number(o.x) - p.x, Number(o.y) - p.y); }
        case 'length': return Math.hypot(Number(o.x), Number(o.y));
      }
    }
    if (typeof o === 'string') {
      switch (n) {
        case 'contains': return o.includes(String(args[0]));
        case 'begins_with': return o.startsWith(String(args[0]));
        // String.is_valid_int (Z1): an optional sign, then digits only.
        case 'is_valid_int': return /^[+-]?\d+$/.test(o);
        case 'ends_with': return o.endsWith(String(args[0]));
        case 'find': return o.indexOf(String(args[0]));
        case 'length': return o.length;
        case 'to_lower': return o.toLowerCase();
        case 'to_upper': return o.toUpperCase();
        case 'strip_edges': return o.trim();
        case 'split': return o.split(String(args[0]));
        case 'is_empty': return o.length === 0;
        case 'to_int': return Math.trunc(Number(o)) || 0;
        case 'to_float': return Number(o) || 0;
        case 'substr': return o.substr(Number(args[0]), args.length > 1 ? Number(args[1]) : undefined);
        case 'replace': return o.split(String(args[0])).join(String(args[1]));
        case 'count': return o.split(String(args[0])).length - 1;
        case 'join': return (args[0] as unknown[]).map(gdStr).join(o);
      }
    }
    throw new UnsupportedScript(`method .${n}() on ${Array.isArray(o) ? 'Array' : isDict(o) ? 'Dictionary' : typeof o} is not supported`);
  }
}

function formatPercent(fmt: string, arg: unknown): string {
  const args = Array.isArray(arg) ? [...arg] : [arg];
  return fmt.replace(/%(\.\d+)?([sdf%])/g, (_m, prec: string | undefined, t: string) => {
    if (t === '%') return '%';
    const v = args.shift();
    if (t === 'd') return String(Math.trunc(Number(v)));
    if (t === 'f') return Number(v).toFixed(prec ? Number(prec.slice(1)) : 6);
    return gdStr(v);
  });
}

const BUILTINS: Record<string, unknown> = {
  int: (v: unknown) => (typeof v === 'boolean' ? (v ? 1 : 0) : typeof v === 'string' ? Math.trunc(Number(v)) || 0 : Math.trunc(Number(v ?? 0))),
  float: (v: unknown) => Number(v ?? 0),
  str: (...v: unknown[]) => v.map(gdStr).join(''),
  bool: (v: unknown) => truthy(v),
  len: (v: unknown) => (Array.isArray(v) ? v.length : typeof v === 'string' ? v.length : isDict(v) ? Object.keys(v).length : 0),
  abs: (v: number) => Math.abs(v),
  absf: (v: number) => Math.abs(v),
  absi: (v: number) => Math.abs(v),
  floor: (v: number) => Math.floor(v),
  ceil: (v: number) => Math.ceil(v),
  round: (v: number) => Math.round(v),
  sqrt: (v: number) => Math.sqrt(v),
  min: (...v: number[]) => Math.min(...v),
  max: (...v: number[]) => Math.max(...v),
  mini: (...v: number[]) => Math.min(...v),
  maxi: (...v: number[]) => Math.max(...v),
  minf: (...v: number[]) => Math.min(...v),
  maxf: (...v: number[]) => Math.max(...v),
  // lerpf / lerp (scalar) and snappedf (Math::snapped: floor(v / step + 0.5) * step) (Z1).
  INF: Infinity,
  lerpf: (a: number, b: number, t: number) => a + (b - a) * t,
  lerp: (a: number, b: number, t: number) => a + (b - a) * t,
  snappedf: (v: number, step: number) => (step === 0 ? v : Math.floor(v / step + 0.5) * step),
  is_equal_approx: (a: number, b: number) => Math.abs(a - b) <= Math.max(1e-5, Math.abs(a) * 1e-5),
  range: (a: number, b?: number, s = 1) => {
    const [lo, hi] = b === undefined ? [0, a] : [a, b];
    const out: number[] = [];
    for (let i = lo; s > 0 ? i < hi : i > hi; i += s) out.push(i);
    return out;
  },
  Vector2: (x = 0, y = 0) => ({ x, y }),
  // (Z1) PackedVector2Array([Vector2, ...]): the points as an array of {x, y} (board.terrain_features' live polygon form).
  PackedVector2Array: (pts: unknown[] = []) => (pts ?? []).map((p) => ({ x: Number((p as { x: number }).x), y: Number((p as { y: number }).y) })),
  // typeof(v) / TYPE_* (Variant.Type, Godot 4.4): the types a state value can hold.
  typeof: (v: unknown) => (v === null || v === undefined ? 0 : typeof v === 'boolean' ? 1 : typeof v === 'number' ? (Number.isInteger(v) ? 2 : 3) : typeof v === 'string' ? 4 : Array.isArray(v) ? 28 : isDict(v) ? 27 : 24),
  TYPE_NIL: 0,
  TYPE_BOOL: 1,
  TYPE_INT: 2,
  TYPE_FLOAT: 3,
  TYPE_STRING: 4,
  TYPE_OBJECT: 24,
  TYPE_DICTIONARY: 27,
  TYPE_ARRAY: 28,
  print: () => null,
  push_warning: () => null,
  print_debug: () => null,
  // (Z5) PI / TAU / cos / sin (@GlobalScope), and JSON.stringify(v) with Godot's defaults (no indent, sort_keys = true).
  // Numbers print in their JS form (an integral float has no ".0"): enough for the scripts' contains() checks on the text.
  PI: Math.PI,
  TAU: 2 * Math.PI,
  cos: (v: number) => Math.cos(v),
  sin: (v: number) => Math.sin(v),
  JSON: {
    __host: 'JSON',
    getMember: (n: string) => { throw new UnsupportedScript(`JSON.${n}`); },
    callMethod: (n: string, a: unknown[]) => {
      // JSON.parse_string(text) (Z4): the parsed value, null when the text is not JSON (Godot returns null).
      if (n === 'parse_string') {
        try {
          return JSON.parse(String(a[0] ?? ''));
        } catch {
          return null;
        }
      }
      if (n !== 'stringify' || (a.length > 1 && String(a[1]) !== '') || (a.length > 2 && a[2] !== true)) throw new UnsupportedScript(`JSON.${n}() (only stringify(v) / parse_string(s) are emulated)`);
      const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : isDict(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : v);
      return JSON.stringify(sorted(a[0]) ?? null);
    },
  } as HostObject,
};
export const BUILTIN_NAMES: ReadonlySet<string> = new Set(Object.keys(BUILTINS));

/** Whether the snippet assigns anything but its own local variables (an attribute, an index, a global). */
export function assignsNonLocal(s: ParsedScript): boolean {
  let found = false;
  const walk = (ss: Stmt[], local: Set<string>): void => {
    for (const st of ss) {
      if (found) return;
      switch (st.k) {
        case 'var': local.add(st.n); break;
        case 'assign': if (!(st.target.k === 'name' && local.has(st.target.n))) found = true; break;
        case 'if': st.branches.forEach(([, b]) => walk(b, local)); break;
        case 'for': local.add(st.n); walk(st.body, local); break;
        case 'while': walk(st.body, local); break;
        default: break;
      }
    }
  };
  walk(s.body, new Set());
  return found;
}
