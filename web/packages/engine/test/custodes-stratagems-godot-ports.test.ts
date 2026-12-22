// Godot test ports for the Custodes stratagem parts the exporter cannot reach
// (export_custodes_stratagem_goldens.gd has no live FightPhase instance):
// tests/test_custodes_codex_fight.gd _section_indomitable (INDOMITABLE
// GUARDIANS, :625-688) on the same board (tests/saves/cus11e_c5_active), with
// the Fight phase's sequencer state in phase_state.fight (the port's
// `_fight_phase()`), P2 (Orks) the active player after its Boyz have fought.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyStateChanges } from '../src/core/index.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { CUSTODES_DISPATCHER as D } from '../src/codex/stratagem-dispatchers.ts';
import { sequencerBegin, selectToFight, selectableUnits } from '../src/rules/fight-sequencer.ts';
import { engagementDeps } from '../src/rules/targeting-deps.ts';
import { createTargetingMemo } from '../src/rules/visibility.ts';
import type { HookEnv } from '../src/codex/hooks.ts';
import { DATA, makeCtx } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { REPO_40K } from './support/save-roundtrip.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

const ctx = makeCtx({ codex: registerCodexModules(), data: { ...DATA, loadout: loadoutCtx() } });
const INDOM: Obj = { id: 'faction_ac_shadowkeepers_indomitable_guardians', csv_id: 'indomitable-guardians-shadowkeepers', name: 'INDOMITABLE GUARDIANS', cp_cost: 1, effects: [{ type: 'custom:custodes11e' }] };

function board(): Obj {
  const r = loadSave(readFileSync(new URL('tests/saves/cus11e_c5_active.w40ksave', REPO_40K)), { codec: nodeGzipCodec }) as Obj;
  assert.ok(r.ok);
  const s: Obj = r.state;
  // The Orks' (P2) Fight phase; their Boyz have fought.
  s.meta.phase = 10;
  s.meta.active_player = 2;
  const env = { ctx, state: s, eng: engagementDeps({ memo: createTargetingMemo(), env: { ctx, state: s } }) };
  const seq = selectToFight(env, sequencerBegin(env, s, 2), 'U_BOYZ_B', s).state;
  s.phase_state = { fight: { sequencer_11e: seq, confirmed_attacks: [], units_that_fought: ['U_BOYZ_B'], _ork11e_selected_to_fight: {} } };
  return s;
}

test('INDOMITABLE GUARDIANS (test_custodes_codex_fight.gd _section_indomitable)', () => {
  const s = board();
  const env: HookEnv = { ctx, state: s };
  const w = { window_id: 'enemy_has_fought', phase: 'fight', enemy_unit_id: 'U_BOYZ_B' };
  const targets = D.eligibleTargets(env, INDOM, 1, 'enemy_has_fought', w).map((t) => t.unit_id);
  assert.ok(targets.includes('U_CUSTODIAN_GUARD_A'), `offered on Custodian Guard A (on obj_center, engaged = eligible to fight): ${targets}`);
  assert.ok(!targets.includes('U_VIGILATORS_A'), 'not offered on the Vigilators (not within range of an objective)');
  assert.match(D.validate(env, INDOM, 1, 'U_VIGILATORS_A', w).reason ?? '', /not within range of an objective/);
  const diffs = D.apply(env, INDOM, 'U_CUSTODIAN_GUARD_A', w) as Obj[];
  applyStateChanges(s, diffs);
  const f = s.units.U_CUSTODIAN_GUARD_A.flags;
  assert.ok(f.fights_first === true && f.cus11e_indomitable_guardians === true, "Fights First + the 'next unit' marker");
  assert.deepEqual(ctx.codex.fold('restrict_fight_candidates', env, 1, ['U_VIGILATORS_A', 'U_CUSTODIAN_GUARD_A']), ['U_CUSTODIAN_GUARD_A'], "P1's candidates are restricted to Custodian Guard A");
  assert.equal((ctx.codex.fold('restrict_fight_candidates', env, 2, ['U_WARBOSS_A', 'U_MEGANOBZ_A']) as unknown[]).length, 2, "P2's candidates unaffected");
  const menv = { ctx, state: s, eng: engagementDeps({ memo: createTargetingMemo(), env }) };
  assert.deepEqual(selectableUnits(menv, s.phase_state.fight.sequencer_11e, s, 1, false), ['U_CUSTODIAN_GUARD_A'], 'FightSequencer.selectable_units for P1 = [Custodian Guard A]');
  applyStateChanges(s, D.clear(env, INDOM, 'U_CUSTODIAN_GUARD_A'));
  const f2 = s.units.U_CUSTODIAN_GUARD_A.flags;
  assert.ok(!Object.hasOwn(f2, 'cus11e_indomitable_guardians') && !Object.hasOwn(f2, 'fights_first'), 'expiry: marker + the granted Fights First removed');
});

test('INDOMITABLE GUARDIANS: not offered outside the Fight phase (no live FightPhase: not eligible to fight)', () => {
  const s = board();
  s.meta.phase = 9;
  const env: HookEnv = { ctx, state: s };
  assert.deepEqual(D.eligibleTargets(env, INDOM, 1, 'enemy_has_fought', {}), []);
});
