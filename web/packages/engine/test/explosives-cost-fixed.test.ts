// GODOT DEFECT D-STRAT-4: StratagemManager.execute_grenade validates the use as EXPLOSIVES (15.05) and
// records it under "explosives", but pays the retired 10e GRENADE entry's cp_cost. The two cost the same
// (1 CP) in the shipped data, so the test gives GRENADE another cost to tell them apart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { liveStratagemRules } from '../src/stratagems/live-rules.ts';
import { executeGrenade } from '../src/stratagems/core/shooting-command.ts';
import { godotDefectsWithout, GODOT_FAITHFUL } from '../src/engine/defects.ts';
import type { GodotDefectId } from '../src/engine/defects.ts';
import { DATA, makeCtx } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { REPO_40K } from './support/save-roundtrip.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

const SAVE = 'asym_orks_vs_custodes_postdeploy.w40ksave';

function setup(godotDefects: ReadonlySet<GodotDefectId>): { ctx: ReturnType<typeof makeCtx>; state: Obj; thrower: string; target: string } {
  const r = loadSave(readFileSync(new URL(`tests/saves/${SAVE}`, REPO_40K)), { codec: nodeGzipCodec }) as Obj;
  assert.ok(r.ok, SAVE);
  const state: Obj = cloneValue(r.state);
  const ids = Object.keys(state.units).sort();
  const thrower = ids.find((id) => state.units[id].owner === 1 && !state.units[id].attached_to)!;
  const target = ids.find((id) => state.units[id].owner === 2 && !state.units[id].attached_to)!;
  applyChanges(state, [
    { op: 'set', path: 'meta.phase', value: 8 },
    { op: 'set', path: 'meta.active_player', value: 1 },
    { op: 'set', path: 'players.1.cp', value: 5 },
    { op: 'set', path: `units.${thrower}.meta.keywords`, value: [...(state.units[thrower].meta.keywords ?? []), 'GRENADES'] },
  ]);
  // GRENADE (10e, the entry Godot pays) at 2 CP; EXPLOSIVES (15.05) keeps its 1 CP.
  const core = cloneValue(DATA.stratagems.core) as Obj;
  core.core.grenade.cp_cost = 2;
  const ctx = makeCtx({ codex: registerCodexModules(), seeds: new SeedSource({ testModeSeed: 4242, counter: 0 }), data: { ...DATA, stratagems: { ...DATA.stratagems, core: core as never }, loadout: loadoutCtx() }, settings: { godotDefects } });
  ctx.stratagemRules = liveStratagemRules(ctx);
  return { ctx, state, thrower, target };
}

function cpPaid(godotDefects: ReadonlySet<GodotDefectId>): number {
  const { ctx, state, thrower, target } = setup(godotDefects);
  const tx = new Tx(state as never);
  const res = executeGrenade(ctx, state as never, tx, 1, thrower, target);
  assert.ok(res.success, String(res.error));
  const cp = (res.diffs as Obj[]).find((d) => d.path === 'players.1.cp');
  assert.ok(cp, JSON.stringify(res.diffs));
  return 5 - Number(cp.value);
}

test('faithful (Godot): EXPLOSIVES is paid with the 10e GRENADE entry\'s cost', () => {
  assert.equal(cpPaid(GODOT_FAITHFUL), 2);
});

// fixed: D-STRAT-4. 15.05 EXPLOSIVES costs 1CP (docs/rules/40k_11th_edition_core_rules.txt:2651 "EXPLOSIVES 15.05 1CP").
test('fixed: D-STRAT-4 (EXPLOSIVES is paid with its own 15.05 cost)', () => {
  assert.equal(cpPaid(godotDefectsWithout('D-STRAT-4')), 1);
});
