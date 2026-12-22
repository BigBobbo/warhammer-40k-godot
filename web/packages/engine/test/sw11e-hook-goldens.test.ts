// Oracle: 40k/tools/parity/export_sw11e_hook_goldens.gd (session Z3b). The
// SWDetachments11e / SWEnhancements11e / SWAbilities11e query functions,
// called by Godot on every res://tests/saves/sw11e_* fixture (the save as
// loaded, no phase entered) and on every 5th snapshot (and the final one) of
// the recorded Space Wolves games (test/fixtures/replay-astartes, session R1),
// against the TS port:
//   unit / player rows   the hook with only that Godot script's module
//                        registered (non-hook helpers: the module function)
//   pair rows            merge_attack_mods of each module on a fresh dict
//   strat rows           the stratagem discounts / Grimnar's Mark override
//   attach rows          SWEnhancements11e.attach_block_reason
//   model rows           SWAbilities11e.model_oc

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CodexHooks, HOOK_NAMES, HOOK_SPECS } from '../src/codex/hooks.ts';
import type { HookName } from '../src/codex/hooks.ts';
import * as D from '../src/codex/space_wolves/detachments.ts';
import { registerSwDetachments } from '../src/codex/space_wolves/register-detachments.ts';
import { registerSwAbilities } from '../src/codex/space_wolves/abilities.ts';
import { createContext } from '../src/engine/context.ts';
import type { EngineContext } from '../src/engine/context.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import { nodeLoadoutContext } from '../src/replay/godot-ui-effects.ts';
import { DATA, readFixture } from './support/stratagem-goldens.ts';
import { loadFixture } from './support/sm11e.ts';
import type { Obj } from './support/sm11e.ts';
import { oracleBundleUrl } from './support/bundle-path.ts';

const GOLD = readFixture(new URL('./fixtures/godot-sw11e-hook-goldens.json.gz', import.meta.url));

/** Non-hook module functions the exporter calls. */
const DIRECT: { [key: string]: (state: Obj, arg: any) => unknown } = {
  'SWDetachments11e.has_master_of_wolves': (s, u) => D.hasMasterOfWolves(s, u),
  'SWDetachments11e.logan_id': (s, p) => D.loganId(s, p),
  'SWDetachments11e.ai_command_action': (s, p) => D.aiCommandAction(s, p),
};

/** The hook a Godot (script, function) implements (SPLITS: the hook's godotName). */
function hookFor(script: string, func: string): HookName {
  for (const name of HOOK_NAMES) {
    const spec = HOOK_SPECS[name];
    if ((spec.godotName ?? name) !== func) continue;
    if (spec.impls.some((i) => i.split(':')[0].endsWith(`/${script}.gd`))) return name;
  }
  throw new Error(`no hook for ${script}.${func}`);
}

/** Godot JSON numbers are floats ("0.0"); compare numbers by value, everything else structurally. */
function same(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return a === b || (Number.isNaN(a) && Number.isNaN(b));
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as Obj).sort();
    const kb = Object.keys(b as Obj).sort();
    return same(ka, kb) && ka.every((k) => same((a as Obj)[k], (b as Obj)[k]));
  }
  return a === b;
}

/** One registry per Godot module (SWAbilities11e, or SWDetachments11e + SWEnhancements11e: disjoint hooks), one context each. */
class Modules {
  readonly #ctx = new Map<string, { ctx: EngineContext; codex: CodexHooks }>();
  get(script: string): { ctx: EngineContext; codex: CodexHooks } {
    const key = script === 'SWAbilities11e' ? script : 'SWDetachments11e';
    let e = this.#ctx.get(key);
    if (e === undefined) {
      const codex = key === 'SWAbilities11e' ? registerSwAbilities(new CodexHooks()) : registerSwDetachments(new CodexHooks());
      e = { ctx: createContext({ registry: new PhaseRegistry(), data: { ...DATA, loadout: nodeLoadoutContext() }, codex }), codex };
      this.#ctx.set(key, e);
    }
    return e;
  }
}

const UNIT_KIND = new Map<string, string>();
for (const q of GOLD.unit_queries as string[][]) UNIT_KIND.set(`${q[0].split('/').pop()!.replace('.gd', '')}.${q[1]}`, q[2]);

/** Every row of one state; returns the differences. */
function check(state: Obj, entry: Obj): { bad: string[]; rows: number } {
  const mods = new Modules();
  const bad: string[] = [];
  let rows = 0;
  const callHook = (script: string, func: string, args: unknown[]): unknown => {
    const key = `${script}.${func}`;
    if (DIRECT[key] !== undefined) return DIRECT[key](state, args[0]);
    const name = hookFor(script, func);
    const { ctx, codex } = mods.get(script);
    assert.ok(codex.sources(name).some((src) => src.startsWith(`${script}.`)), `${key} is registered on hook ${name}`);
    const r = codex.results(name, { ctx, state }, ...(args as never[]));
    assert.equal(r.length, 1, `${key}: one implementation`);
    return r[0].value;
  };
  for (const [script, func, uid, want] of entry.units as [string, string, string, unknown][]) {
    const kind = UNIT_KIND.get(`${script}.${func}`);
    const u = state.units[uid];
    const args = kind === 'unit' ? [u] : kind === 'unit_id' ? [uid] : kind === 'unit_round' ? [u, Number(state.meta?.battle_round ?? 1)] : [uid, Number(u?.owner ?? 0)];
    const got = callHook(script, func, args);
    rows++;
    if (!same(got, want)) bad.push(`${script}.${func}(${uid}): TS ${JSON.stringify(got)} != Godot ${JSON.stringify(want)}`);
  }
  for (const [script, func, p, want] of entry.players as [string, string, number, unknown][]) {
    const got = callHook(script, func, [p]);
    rows++;
    if (!same(got, want)) bad.push(`${script}.${func}(P${p}): TS ${JSON.stringify(got)} != Godot ${JSON.stringify(want)}`);
  }
  for (const [script, , aid, tid, melee, want] of entry.pairs as [string, string, string, string, boolean, Obj][]) {
    const m: Obj = {};
    const { ctx, codex } = mods.get(script);
    codex.results('merge_attack_mods', { ctx, state }, m, state.units[aid], state.units[tid], { name: 'golden' }, melee, state);
    rows++;
    if (!same(m, want)) bad.push(`${script}.merge_attack_mods(${aid} -> ${tid}, ${melee ? 'melee' : 'ranged'}): TS ${JSON.stringify(m)} != Godot ${JSON.stringify(want)}`);
  }
  for (const [script, func, p, sid, uid, want] of entry.strats as [string, string, number, string, string, unknown][]) {
    let got: unknown;
    if (script === 'SWDetachments11e' && func === 'stratagem_cp_discount') got = D.stratagemCpDiscount(state, p, sid, uid);
    else if (script === 'SWDetachments11e' && func === 'stratagem_override') got = D.stratagemOverride(state, p, sid, uid);
    else got = callHook(script, func, [p, uid]);
    rows++;
    if (!same(got, want)) bad.push(`${script}.${func}(P${p}, ${sid}, ${uid}): TS ${JSON.stringify(got)} != Godot ${JSON.stringify(want)}`);
  }
  for (const [, , cid, bid, want] of entry.attach as [string, string, string, string, unknown][]) {
    const got = D.attachBlockReason(state, state.units[cid], state.units[bid]);
    rows++;
    if (!same(got, want)) bad.push(`attach_block_reason(${cid}, ${bid}): TS ${JSON.stringify(got)} != Godot ${JSON.stringify(want)}`);
  }
  for (const [script, func, uid, i, oc, want] of entry.models as [string, string, string, number, number, unknown][]) {
    const u = state.units[uid];
    const got = callHook(script, func, [u, u.models[i], oc]);
    rows++;
    if (!same(got, want)) bad.push(`${script}.${func}(${uid}#${i}, oc ${oc}): TS ${JSON.stringify(got)} != Godot ${JSON.stringify(want)}`);
  }
  return { bad, rows };
}

test('SW hook goldens: header and coverage', () => {
  assert.equal(GOLD.header.format, 'w40k-sw11e-hook-goldens');
  assert.equal(GOLD.header.edition, 11);
  assert.ok(!String(GOLD.header.git_commit).endsWith('-dirty'), 'exported from a clean tree');
  assert.ok(GOLD.fixtures.length >= 12, `${GOLD.fixtures.length} fixtures`);
  assert.ok(GOLD.bundle_states.length >= 4, `${GOLD.bundle_states.length} bundle states`);
});

for (const fx of GOLD.fixtures as Obj[]) {
  test(`SW hook goldens: ${fx.fixture}`, (t) => {
    const { bad, rows } = check(loadFixture(fx.fixture), fx);
    t.diagnostic(`${rows} rows`);
    assert.deepEqual(bad.slice(0, 20), [], `${bad.length} of ${rows} rows differ`);
  });
}

for (const bs of (GOLD.bundle_states ?? []) as Obj[]) {
  test(`SW hook goldens on recorded game states: ${bs.bundle} @${bs.snapshot}`, (t) => {
    // The goldens were exported against the exporter 2.0.0 bundles; R1's 2.1.0 re-recordings (replay-astartes)
    // renumber the snapshots, so oracleBundleUrl reads the archived 2.0.0 copies (replay-legacy-2.0, byte-identical).
    const b = readFixture(oracleBundleUrl(String(bs.bundle))!);
    const state: Obj = structuredClone(bs.snapshot === 'final' ? b.final_snapshot : b.snapshots[bs.snapshot]);
    const { bad, rows } = check(state, bs);
    t.diagnostic(`${rows} rows`);
    assert.deepEqual(bad.slice(0, 20), [], `${bad.length} of ${rows} rows differ`);
  });
}
