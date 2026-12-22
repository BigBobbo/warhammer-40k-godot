// The Fight phase's codex sites that take FightPhase as `phase` or run another
// session's bodies (src/phases/fight/codex-sites.ts, kill.ts):
//   * Space Marines WIND-SWIFT EVASION (SMCodexAMovement.fight_move_*, Z5):
//     validate gate, ORK11E_REACTIVE_MOVE_* actions, the sm11e_fight_move
//     follow-up, through the FightMovePhase adapter (writes visible at once);
//   * the embark / strategic_reserves follow-ups (Z1 bodies);
//   * Fight On Death (Z1 fodIntercept / fodRemove) on the working copy.
// The SM hooks are stand-ins registered here (Z5's bodies are not merged into
// this branch yet): they exercise the adapter contract, not the stratagem.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { windowCtx } from '../src/engine/windows/state.ts';
import { Tx } from '../src/core/tx.ts';
import { UnitStatus } from '../src/state/schema.ts';
import { UnportedRuleError } from '../src/phases/unported.ts';
import { SPEC } from '../src/phases/fight/index.ts';
import { fodIntercept, fodRemove, FLAG_FOD_MODE, FLAG_FOD_PENDING } from '../src/phases/fight/kill.ts';
import { fightGame, infantry } from './support/fight-harness.ts';
import type { Obj } from './support/fight-harness.ts';

function game(testSeed = 4242): ReturnType<typeof fightGame> {
  const a = infantry('U_A', 1, 400, 400);
  const b = infantry('U_B', 2, 440, 400);
  const far = infantry('U_FAR', 1, 1200, 1800);
  return fightGame({ U_A: a, U_B: b, U_FAR: far }, { activePlayer: 1, battleRound: 2, testSeed });
}

function followup(g: ReturnType<typeof fightGame>, f: Obj): boolean {
  const tx = new Tx(g.state);
  const w = windowCtx(g.ctx, g.state, tx, SPEC);
  return SPEC.executeFollowup!(w, 1, 'test_window', f, {});
}

test('sm11e_fight_move follow-up: UnportedRuleError without SMCodexAMovement; with it, the adapter applies sync + phase-state writes at once', () => {
  let g = game();
  assert.throws(() => followup(g, { type: 'sm11e_fight_move', unit_id: 'U_FAR' }), UnportedRuleError);
  g = game();
  g.setFp((L) => (L.active_fighter_id = 'U_A'));
  let seen: Obj = {};
  g.ctx.codex.register(
    'fight_move_start',
    (env: Obj, phase: any, player: number, fu: Obj) => {
      phase.applySyncDiffs([{ op: 'set', path: `units.${fu.unit_id}.flags.fell_back`, value: true }]);
      // visible at once in env.state, and the phase's own members are current
      seen = { fell: env.state.units[fu.unit_id].flags.fell_back, fighter: env.state.phase_state.fight.active_fighter_id, ai: phase.isAiWindowDecider(player) };
      phase.applyPhaseState([{ op: 'set', path: 'phase_state.fight.sm11e_fight_move', value: { player, unit_id: fu.unit_id, source: 'TEST' } }]);
      phase.logPhaseMessage('stand-in move started');
      return true;
    },
    'SMCodexAMovement.fight_move_start',
  );
  assert.equal(followup(g, { type: 'sm11e_fight_move', unit_id: 'U_FAR' }), true, 'a human move pauses the phase');
  assert.deepEqual(seen, { fell: true, fighter: 'U_A', ai: false });
  assert.equal(g.state.units.U_FAR.flags.fell_back, true);
  assert.equal((g.fp().sm11e_fight_move as Obj).unit_id, 'U_FAR');
  assert.equal(g.fp().active_fighter_id, 'U_A', 'the working copy did not overwrite the phase members');
});

test('fight_move gate: without the module ORK11E_REACTIVE_MOVE_* is refused; with it the gate decides and the action runs through fight_move_action', () => {
  let g = game();
  const v = g.validate({ type: 'ORK11E_REACTIVE_MOVE_CONFIRM', player: 1 });
  assert.ok(!v.valid && (v.errors ?? []).join().includes('No move is in progress'), JSON.stringify(v));
  g = game();
  g.ctx.codex.register('fight_move_gate', (_env: Obj, _phase: unknown, action: Obj) => (String(action.type).startsWith('ORK11E_') ? { valid: true, errors: [] } : { valid: false, errors: ['Waiting for Player 1 to finish the TEST'] }), 'SMCodexAMovement.fight_move_gate');
  g.ctx.codex.register('fight_move_action', (_env: Obj, phase: any) => phase.createResult(true, [{ op: 'set', path: 'units.U_FAR.models.0.position', value: { x: 1210, y: 1800 } }]), 'SMCodexAMovement.fight_move_action');
  const blocked = g.validate({ type: 'END_FIGHT', player: 1 });
  assert.ok(!blocked.valid && (blocked.errors ?? []).join().includes('Waiting for Player 1'), JSON.stringify(blocked));
  const r = g.exec({ type: 'ORK11E_REACTIVE_MOVE_STAGE', player: 1 });
  assert.ok(r.success, String(r.error));
  assert.deepEqual(g.state.units.U_FAR.models[0].position, { x: 1210, y: 1800 });
});

test('strategic_reserves follow-up (Z1 body): the unit leaves the battlefield into strategic reserves', () => {
  const g = game();
  assert.equal(followup(g, { type: 'strategic_reserves', unit_id: 'U_FAR', source: 'INSTINCTIVE HUNTERS' }), false);
  const u = g.state.units.U_FAR;
  assert.equal(u.status, UnitStatus.IN_RESERVES);
  assert.equal(u.reserve_type, 'strategic_reserves');
  assert.equal(u.flags.repositioned_to_reserves, true);
  assert.equal(u.models[0].position, null);
});

test('embark follow-up (Z1 body): an invalid embark is refused loudly and writes nothing', () => {
  const g = game();
  const before = JSON.stringify(g.state.units);
  assert.equal(followup(g, { type: 'embark', unit_id: 'U_FAR', transport_id: 'NO_SUCH_TRANSPORT' }), false);
  assert.equal(JSON.stringify(g.state.units), before);
});

test('Fight On Death (Z1 bodies): a kill of a FOD unit not yet selected to fight is rolled once; fodRemove takes the kept models', () => {
  // test seed 4242 rolls a fail, 4243 a pass (both branches)
  const outcomes: boolean[] = [];
  for (const seed of [4242, 4243]) {
    const g = game(seed);
    g.state.units.U_B.flags[FLAG_FOD_MODE] = 'ork11e';
    const changes = g.live((rt) => {
      const ch = [{ op: 'set', path: 'units.U_B.models.0.alive', value: false }] as any[];
      fodIntercept(rt, ch);
      return ch;
    });
    assert.equal(g.fp()._ork11e_fod_rolled['U_B:0'], true, 'the roll is recorded in the phase members');
    assert.ok((g.fp().dice_log as Obj[]).some((d) => d.context === 'ork11e_fight_on_death'), 'dice logged');
    const kept = changes[0].value === true;
    outcomes.push(kept);
    if (kept) {
      assert.deepEqual(changes.find((c: Obj) => c.path === `units.U_B.flags.${FLAG_FOD_PENDING}`)?.value, [0]);
      g.state.units.U_B.flags[FLAG_FOD_PENDING] = [0];
      const removed = g.live((rt) => fodRemove(rt, ['U_B'], 'has fought'));
      assert.deepEqual(removed[0], { op: 'set', path: 'units.U_B.models.0.alive', value: false });
      assert.deepEqual(removed[1], { op: 'set', path: `units.U_B.flags.${FLAG_FOD_PENDING}`, value: [] });
    }
    // a second intercept of the same model does not roll again
    const again = g.live((rt) => {
      const ch = [{ op: 'set', path: 'units.U_B.models.0.alive', value: false }] as any[];
      fodIntercept(rt, ch);
      return ch;
    });
    assert.equal(again[0].value, false);
  }
  assert.deepEqual(outcomes, [false, true]);
});
