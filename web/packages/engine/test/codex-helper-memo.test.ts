// The memoized codex helpers (codex/common.ts hasKeyword / normName, hooks.ts neutral
// handling) answer exactly as their plain definitions, including keyword lists edited in
// place between calls (a keyword grant on an in-place working copy).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasKeyword, normName } from '../src/codex/common.ts';
import { CodexHooks, HOOK_SPECS } from '../src/codex/hooks.ts';
import type { HookName } from '../src/codex/hooks.ts';

const refHasKeyword = (u: { meta?: { keywords?: unknown } }, keyword: string): boolean => {
  const want = keyword.toUpperCase();
  for (const kw of (u?.meta?.keywords ?? []) as Iterable<unknown>) if ((kw === null ? '<null>' : kw === undefined ? '' : String(kw)).toUpperCase() === want) return true;
  return false;
};
const refNormName = (n: string): string => n.replace(/\u2019/g, "'").replace(/\u2018/g, "'").trim().toLowerCase();

let seed = 7;
const rnd = (n: number): number => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed % n;
};
const WORDS = ['ORKS', 'Infantry', 'infantry', 'VEHICLE', 'Adeptus Astartes', 'ADEPTUS CUSTODES', 'GRETCHIN', 'Character', 'MOB', 'BEASTS', '', 'Warboss'];

test('hasKeyword (cached per keyword list) = the plain scan, with lists edited in place between calls', () => {
  const lists: unknown[][] = Array.from({ length: 12 }, () => Array.from({ length: rnd(6) }, () => WORDS[rnd(WORDS.length)]));
  lists.push([1, null, undefined, 'orks'] as unknown[]);
  let checks = 0;
  for (let step = 0; step < 4000; step++) {
    const kws = lists[rnd(lists.length)];
    const op = rnd(10);
    if (op === 0) kws.push(WORDS[rnd(WORDS.length)]);
    else if (op === 1 && kws.length > 0) kws[rnd(kws.length)] = WORDS[rnd(WORDS.length)];
    else if (op === 2 && kws.length > 0) kws.splice(rnd(kws.length), 1);
    const u = { meta: { keywords: kws } };
    const k = WORDS[rnd(WORDS.length)];
    assert.equal(hasKeyword(u, k), refHasKeyword(u, k), `${JSON.stringify(kws)} ${k}`);
    checks += 1;
  }
  // Not an array: the plain scan (a missing list, a string).
  for (const u of [{}, { meta: {} }, { meta: { keywords: 'ORKS' } }, null] as never[]) for (const k of ['ORKS', 'O']) assert.equal(hasKeyword(u, k), refHasKeyword(u, k));
  assert.ok(checks === 4000);
});

test('normName (memoized) = the plain normalization', () => {
  for (const n of ["Da Jump", " DA JUMP ", 'Mob Rule\u2019s', '\u2018Ard as Nails', "'ard as nails", '', '  ', 'Waaagh!']) {
    assert.equal(normName(n), refNormName(n));
    assert.equal(normName(n), refNormName(n), 'second (memoized) call');
  }
});

test('hooks: any / first / sum on an empty registry give the generated neutral (a fresh copy for object neutrals)', () => {
  const codex = new CodexHooks();
  const env = { ctx: {} as never, state: {} };
  for (const name of Object.keys(HOOK_SPECS) as HookName[]) {
    const spec = HOOK_SPECS[name] as { kind: string; neutral?: unknown };
    const call = (): unknown => (codex as unknown as Record<string, (n: HookName, e: unknown) => unknown>)[spec.kind === 'min_positive' ? 'minPositive' : spec.kind].call(codex, name, env);
    if (spec.kind === 'any') assert.equal(call(), JSON.parse(JSON.stringify(spec.neutral ?? null)) === true, name);
    if (spec.kind === 'first') {
      const a = call();
      assert.deepEqual(a, spec.neutral === undefined ? undefined : JSON.parse(JSON.stringify(spec.neutral)), name);
      if (a !== null && typeof a === 'object') assert.notEqual(a, call(), `${name}: a fresh copy each call`);
    }
  }
});
