// Oracle: 40k/tools/parity/export_sm11e_hook_goldens.gd (session Z5). Every
// Astartes / Space Marines codex query function that takes one unit (dict or
// id), called by Godot on every unit of every SM test fixture (the save as
// loaded, no phase entered), against the TS hook with only that Godot
// script's module registered. Plus the army gates and the per-unit doctrine /
// Librarius reads of SWCommon.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CodexHooks, HOOK_NAMES, HOOK_SPECS } from '../src/codex/hooks.ts';
import type { HookName } from '../src/codex/hooks.ts';
import { registerAstartes } from '../src/codex/astartes/index.ts';
import * as C from '../src/codex/astartes/common.ts';
import { registerSmAbilitiesA } from '../src/codex/space_marines/abilities-a.ts';
import { registerSmAbilitiesB } from '../src/codex/space_marines/abilities-b.ts';
import { registerSmAbilitiesC } from '../src/codex/space_marines/abilities-c.ts';
import { registerSmCodexB } from '../src/codex/space_marines/codex-b.ts';
import { SM_DISPATCHER, eligibleTargets, registerSmCodex, validate } from '../src/codex/space_marines/codex.ts';
import { getFactionStratagemsForPlayer } from '../src/stratagems/registry.ts';
import { registerSmDetachmentsA } from '../src/codex/space_marines/detachments-a.ts';
import { registerSmDetachmentsB } from '../src/codex/space_marines/detachments-b.ts';
import { createContext } from '../src/engine/context.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import { nodeLoadoutContext } from '../src/replay/godot-ui-effects.ts';
import { DATA, readFixture } from './support/stratagem-goldens.ts';
import { oracleBundleUrl } from './support/bundle-path.ts';
import { loadFixture, smCtx } from './support/sm11e.ts';
import type { Obj } from './support/sm11e.ts';

const GOLD = readFixture(new URL('./fixtures/godot-sm11e-hook-goldens.json.gz', import.meta.url));

const MODULES: { [script: string]: (c: CodexHooks) => CodexHooks } = {
  SWArmyRules11e: registerAstartes,
  SWCommon: registerAstartes,
  SMAbilitiesA: registerSmAbilitiesA,
  SMAbilitiesB: registerSmAbilitiesB,
  SMAbilitiesC: registerSmAbilitiesC,
  SMDetachmentsA: registerSmDetachmentsA,
  SMDetachmentsB: registerSmDetachmentsB,
  SMCodex11e: registerSmCodex,
  SMCodexB: registerSmCodexB,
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
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as Obj).sort();
    const kb = Object.keys(b as Obj).sort();
    return same(ka, kb) && ka.every((k) => same((a as Obj)[k], (b as Obj)[k]));
  }
  return a === b;
}

test('SM hook goldens: header and coverage', () => {
  assert.equal(GOLD.header.format, 'w40k-sm11e-hook-goldens');
  assert.equal(GOLD.header.edition, 11);
  assert.ok(!String(GOLD.header.git_commit).endsWith('-dirty'), 'exported from a clean tree');
  assert.ok(GOLD.fixtures.length >= 28, `${GOLD.fixtures.length} fixtures`);
});

for (const fx of GOLD.fixtures as Obj[]) {
  test(`SM hook goldens: ${fx.fixture}`, () => {
    const state = loadFixture(fx.fixture);
    const registries = new Map<string, CodexHooks>();
    const ctxFor = (script: string): { ctx: ReturnType<typeof createContext>; codex: CodexHooks } => {
      let codex = registries.get(script);
      if (codex === undefined) {
        codex = MODULES[script](new CodexHooks());
        registries.set(script, codex);
      }
      return { ctx: createContext({ registry: new PhaseRegistry(), data: { ...DATA, loadout: nodeLoadoutContext() }, codex }), codex };
    };
    for (const p of ['1', '2']) {
      assert.equal(C.isSmArmy(state, Number(p)), fx.players[p].is_sm_army, `P${p} is_sm_army`);
      assert.equal(C.isSwArmy(state, Number(p)), fx.players[p].is_sw_army, `P${p} is_sw_army`);
    }
    for (const uid of Object.keys(fx.units)) {
      const g = fx.units[uid];
      const u = state.units[uid];
      assert.deepEqual(C.activeDoctrines(state, u), g.active_doctrines, `${uid} active_doctrines`);
      assert.equal(C.hasCombatDoctrines(state, u), g.has_combat_doctrines, `${uid} has_combat_doctrines`);
      assert.equal(C.librariusPsykerLevel(state, u), g.librarius_psyker_level, `${uid} librarius_psyker_level`);
      assert.equal(C.librariusLevelsUsed(state, u), g.librarius_levels_used, `${uid} librarius_levels_used`);
    }
    const queries = new Map<string, string>();
    for (const q of GOLD.queries as string[][]) queries.set(`${q[0].split('/').pop()!.replace('.gd', '')}.${q[1]}`, q[2]);
    const bad: string[] = [];
    for (const [script, func, uid, want] of fx.rows as [string, string, string, unknown][]) {
      const name = hookFor(script, func);
      const { ctx, codex } = ctxFor(script);
      assert.ok(codex.sources(name).includes(`${script}.${func}`), `${script}.${func} is registered on hook ${name}`);
      const arg = queries.get(`${script}.${func}`) === 'unit' ? state.units[uid] : uid;
      const got = codex.call(name, { ctx, state }, ...([arg] as never));
      if (!same(got, want)) bad.push(`${script}.${func}(${uid}): TS ${JSON.stringify(got)} != Godot ${JSON.stringify(want)}`);
    }
    assert.deepEqual(bad, [], `${bad.length} of ${fx.rows.length} rows differ`);
  });
}

for (const fx of GOLD.fixtures as Obj[]) {
  if ((fx.strats ?? []).length === 0) continue;
  test(`SM dispatcher goldens: ${fx.fixture}`, () => {
    const state = loadFixture(fx.fixture);
    const ctx = smCtx();
    const e = { ctx, state };
    const bad: string[] = [];
    const rowsOf = new Map<number, Obj[]>();
    for (const p of [1, 2]) rowsOf.set(p, getFactionStratagemsForPlayer(ctx, state, p).filter((x) => SM_DISPATCHER.handles(x)));
    // The same custom:sm11e rows are loaded (csv_id order), per player.
    for (const p of [1, 2]) {
      const want = [...new Set((fx.strats as Obj[]).filter((r) => r.player === p).map((r) => r.csv_id))];
      assert.deepEqual(rowsOf.get(p)!.map((x) => x.csv_id).sort(), want, `P${p} custom:sm11e rows`);
    }
    for (const r of fx.strats as Obj[]) {
      const strat = rowsOf.get(r.player)!.find((x) => x.csv_id === r.csv_id)!;
      const tag = `P${r.player} ${r.csv_id} @${r.window}`;
      if (SM_DISPATCHER.isImplemented(strat) !== r.implemented) bad.push(`${tag}: implemented`);
      if (SM_DISPATCHER.cpCostFor(strat, {}) !== r.cp_cost) bad.push(`${tag}: cp_cost`);
      const targets = eligibleTargets(e, strat, r.player, r.window, {});
      if (!same(targets, r.targets)) bad.push(`${tag}: targets TS ${JSON.stringify(targets)} != Godot ${JSON.stringify(r.targets)}`);
      for (const uid of Object.keys(r.validate)) {
        const v = validate(e, strat, r.player, uid, { window_id: r.window });
        if (!same(v, r.validate[uid])) bad.push(`${tag} validate(${uid}): TS ${JSON.stringify(v)} != Godot ${JSON.stringify(r.validate[uid])}`);
      }
    }
    assert.deepEqual(bad.slice(0, 20), [], `${bad.length} dispatcher answers differ`);
  });
}

// Real mid-game states: every 5th snapshot (and the final one) of the recorded
// SM / SW games (test/fixtures/replay-astartes, session R1), as the bundle holds them.
for (const bs of (GOLD.bundle_states ?? []) as Obj[]) {
  test(`SM hook goldens on recorded game states: ${bs.bundle} @${bs.snapshot}`, () => {
    // Exported against the exporter 2.0.0 milestone-1 bundles (snapshot indices): replay-legacy-2.0/ when kept there.
    const b = readFixture(oracleBundleUrl(bs.bundle) ?? new URL(`./fixtures/replay-astartes/${bs.bundle}`, import.meta.url));
    const state: Obj = structuredClone(bs.snapshot === 'final' ? b.final_snapshot : b.snapshots[bs.snapshot]);
    const registries = new Map<string, CodexHooks>();
    const queries = new Map<string, string>();
    for (const q of GOLD.queries as string[][]) queries.set(`${q[0].split('/').pop()!.replace('.gd', '')}.${q[1]}`, q[2]);
    const bad: string[] = [];
    for (const [script, func, uid, want] of bs.rows as [string, string, string, unknown][]) {
      const name = hookFor(script, func);
      let codex = registries.get(script);
      if (codex === undefined) {
        codex = MODULES[script](new CodexHooks());
        registries.set(script, codex);
      }
      const ctx = createContext({ registry: new PhaseRegistry(), data: { ...DATA, loadout: nodeLoadoutContext() }, codex });
      const arg = queries.get(`${script}.${func}`) === 'unit' ? state.units[uid] : uid;
      const got = codex.call(name, { ctx, state }, ...([arg] as never));
      if (!same(got, want)) bad.push(`${script}.${func}(${uid}): TS ${JSON.stringify(got)} != Godot ${JSON.stringify(want)}`);
    }
    assert.deepEqual(bad.slice(0, 20), [], `${bad.length} of ${bs.rows.length} rows differ`);
  });
}
