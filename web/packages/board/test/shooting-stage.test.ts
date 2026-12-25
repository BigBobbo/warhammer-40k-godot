// The staged hit / wound pause (non-networked sequential_staged; Godot ShootingResolutionDock):
// flows.shootingStagePause reads it from the state (engine ShootingPhase.stagedPauseInfo) with
// Godot's dock wording, a Command Re-roll chip per die, and the continue / fast-roll actions. A
// local game driven only by those answers reaches the end of the shot (no stall); the ui-kit
// prompt read from the state offers the same re-roll dice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { availableActionsFor, liveSessionFromBundle, resolveAnchor } from '../src/index.ts';
import type { LiveSession } from '../src/index.ts';
import * as F from '../src/flows.ts';
import { pendingRequests } from '@w40k/ui-kit';
import { B, engineTables } from './support/cf-g01.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, actions)
type Dict = { [k: string]: any };
const run = (s: LiveSession, a: Dict) => {
  const r = s.dispatch(a);
  assert.ok(r.success, `${a.type}: ${r.error}`);
  return r;
};

/** cf_g01 SHOOTING entry, human seats: the first shooter whose confirmed targets use ONE weapon type, paused at its hits. */
function pausedAtHits(): { s: LiveSession; shooter: string } {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'shooting-entry'), { seats: 'human' });
  const units = Object.keys(s.state.units).filter((u) => s.validate({ type: 'SELECT_SHOOTER', actor_unit_id: u }).valid);
  for (const u of units) {
    const t1 = s.trialState([{ type: 'SELECT_SHOOTER', actor_unit_id: u }]);
    const tgt = F.shootingTargets(t1.ctx, t1.state, u)[0];
    if (!tgt) continue;
    const assign = F.shootingAssignActions(t1.ctx, t1.state, u, tgt);
    if (!assign.length) continue;
    const t2 = s.trialState([{ type: 'SELECT_SHOOTER', actor_unit_id: u }, ...assign, { type: 'CONFIRM_TARGETS', actor_unit_id: u }]);
    const rs = t2.state.phase_state?.shooting?.resolution_state ?? {};
    if (!t2.verdict.valid || rs.phase !== 'awaiting_weapon_order' || new Set(rs.assignments.map((a: Dict) => a.weapon_id)).size !== 1) continue;
    run(s, { type: 'SELECT_SHOOTER', actor_unit_id: u });
    for (const a of assign) run(s, a);
    run(s, { type: 'CONFIRM_TARGETS', actor_unit_id: u });
    const auto = F.shootingAutoAction(s.ctx, s.state, () => true);
    assert.equal(auto?.type, 'RESOLVE_WEAPON_SEQUENCE');
    assert.equal(auto?.payload?.fast_roll, false);
    run(s, auto!);
    return { s, shooter: u };
  }
  throw new Error('no one-weapon shooter at cf_g01 shooting-entry');
}

test('shootingStagePause: the hits pause with Godot\'s dock wording, Command Re-roll chips, continue / fast', () => {
  const { s, shooter } = pausedAtHits();
  const rs = s.state.phase_state.shooting.resolution_state;
  assert.equal(rs.mode, 'sequential_staged', 'a local game runs the staged mode');
  assert.equal(rs.stage, 'hits_pending');
  const p = F.shootingStagePause(s.ctx, s.state)!;
  assert.ok(p !== null);
  assert.equal(p.stage, 'hits');
  assert.equal(p.shooterId, shooter);
  assert.equal(p.player, Number(s.state.units[shooter].owner));
  // the datasheet name (Godot shows the id here: GODOT DEFECT Y4-15), the threshold with its note ("3+ (cover)")
  assert.equal(p.weaponName, 'Guardian spear – Ranged');
  assert.match(p.status, /^Guardian spear – Ranged — hit roll \d\+( \([^)]*\))?: \d+ hit\(s\)\.$/);
  assert.equal(p.primary.label, 'Roll to Wound ▶');
  assert.equal(p.primary.action.type, 'CONTINUE_TO_WOUNDS');
  assert.equal(p.fast.label, 'Fast Roll ⏩');
  assert.equal(p.progress, 'Weapon 1 of 1');
  assert.ok(s.validate(p.primary.action).valid && s.validate(p.fast.action).valid);
  const rolls = s.state.phase_state.shooting.resolution_state.staged_hit_context.hit_rolls as number[];
  assert.ok(Number(s.state.players[String(p.player)].cp) >= 1, 'precondition: the shooter has CP');
  assert.equal(p.chips.length, rolls.length, 'one chip per hit die');
  assert.equal(p.rerollLabel, 'Command Re-roll (1 CP) — click a hit die to re-roll it:');
  assert.ok(p.chips.every((c) => c.action?.type === 'USE_SHOOTING_REROLL' && s.validate(c.action).valid));
  // the ui-kit prompt read from the state (the game app's mount) offers the same dice
  const req = pendingRequests(s.ctx as never, s.state as never).find((r) => r.key.startsWith('shoot-stage:'));
  assert.ok(req, 'ui-kit staged prompt');
  assert.deepEqual(req!.options.filter((o) => o.id.startsWith('rr')).map((o) => (o.action as Dict).payload.die_index), rolls.map((_, i) => i));
});

test('a local game answered only from the dock reaches the end of the shot: re-roll, Roll to Wound, then saves (no stall)', () => {
  const { s, shooter } = pausedAtHits();
  const before = F.shootingStagePause(s.ctx, s.state)!;
  const cp0 = Number(s.state.players[String(before.player)].cp);
  run(s, before.chips[0].action!);
  assert.equal(Number(s.state.players[String(before.player)].cp), cp0 - 1, 'Command Re-roll: 1 CP');
  const after = F.shootingStagePause(s.ctx, s.state)!;
  assert.equal(after.stage, 'hits', 'still at the hits pause');
  assert.deepEqual(after.chips, [], 'no second re-roll at this pause (once per phase)');
  assert.equal(after.rerollLabel, '');
  const req = pendingRequests(s.ctx as never, s.state as never).find((r) => r.key.startsWith('shoot-stage:'));
  assert.ok(req && !req.options.some((o) => o.id.startsWith('rr')), 'ui-kit: no re-roll dice once spent');
  // answer every pause from the dock only (the primary), then the defender's saves
  for (let i = 0; i < 12; i++) {
    const p = F.shootingStagePause(s.ctx, s.state);
    if (p !== null) {
      run(s, p.primary.action);
      continue;
    }
    const pend = s.state.phase_state.shooting.pending_save_data ?? [];
    if (pend.length) {
      run(s, { type: 'ALLOCATE_SAVES', payload: {} });
      continue;
    }
    break;
  }
  const L = s.state.phase_state.shooting;
  const done = s.state.units[shooter].flags?.has_shot === true || ['CONTINUE_SEQUENCE', 'COMPLETE_SHOOTING_FOR_UNIT'].some((t) => s.validate({ type: t, actor_unit_id: shooter }).valid);
  assert.equal(F.shootingStagePause(s.ctx, s.state), null, 'no pause left');
  assert.ok(done, `the shot resolved (${JSON.stringify({ has_shot: s.state.units[shooter].flags?.has_shot, rs: L.resolution_state })})`);
});

test('Fast Roll ⏩ from the hits pause resolves the rest of the shot with no more pauses', () => {
  const { s } = pausedAtHits();
  run(s, F.shootingStagePause(s.ctx, s.state)!.fast.action);
  assert.equal(F.shootingStagePause(s.ctx, s.state), null);
});

test('no pause, no dock: outside SHOOTING and before any roll', () => {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'shooting-entry'), { seats: 'human' });
  assert.equal(F.shootingStagePause(s.ctx, s.state), null);
  assert.ok(F.STAGED_PAUSE_HIDES.has('RESOLVE_SHOOTING') && F.STAGED_PAUSE_HIDES.has('CONTINUE_SEQUENCE') && !F.STAGED_PAUSE_HIDES.has('END_SHOOTING'));
});

test('GODOT DEFECT Y4-16: RESOLVE_SHOOTING is never offered while a weapon sequence is under way (hits pause, wounds pause, next-weapon step)', () => {
  const { s, shooter } = pausedAtHits();
  // the engine offers it (copied from Godot) ...
  const offered = (): string[] => availableActionsFor(s.ctx, s.state).actions.map((a) => String(a.type));
  assert.ok(offered().includes('RESOLVE_SHOOTING'), 'the engine offers RESOLVE_SHOOTING at the pause, as Godot does');
  // ... the board does not: the staged pause hides it with the other mid-shot actions
  assert.ok(F.shootingHiddenActions(s.state, F.shootingStagePause(s.ctx, s.state) !== null).has('RESOLVE_SHOOTING'));
  // past the pauses (the next-weapon / complete step of the same sequence): still hidden
  for (let i = 0; i < 12; i++) {
    const p = F.shootingStagePause(s.ctx, s.state);
    if (p !== null) {
      run(s, p.primary.action);
      continue;
    }
    if ((s.state.phase_state.shooting.pending_save_data ?? []).length) {
      run(s, { type: 'ALLOCATE_SAVES', payload: {} });
      continue;
    }
    break;
  }
  if (s.state.units[shooter].flags?.has_shot !== true) {
    assert.match(String(s.state.phase_state.shooting.resolution_state?.mode ?? ''), /^sequential/);
    assert.ok(F.shootingHiddenActions(s.state, false).has('RESOLVE_SHOOTING'), 'next-weapon / complete step: hidden');
  }
  // outside a sequence (no resolution under way): nothing hidden (the board's own one-shot RESOLVE_SHOOTING after CONFIRM_TARGETS)
  const fresh = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'shooting-entry'), { seats: 'human' });
  assert.equal(F.shootingHiddenActions(fresh.state, false).size, 0);
});

test('RESOLVE_SHOOTING hidden at the single-weapon miss pause (awaiting_confirmation, Y4-14), while the weapon order is asked, and in fast mode (Y4-13: the engine would re-roll the attack)', () => {
  const at = (rs: Dict): Set<string> => F.shootingHiddenActions({ meta: { phase: F.Phase.SHOOTING }, phase_state: { shooting: { resolution_state: rs } } }, false);
  // AI4's UI-first e2e: after a Caladius Grav-tank's single-weapon miss the board offered RESOLVE_SHOOTING, pressed 6 times
  assert.ok(at({ phase: 'awaiting_confirmation' }).has('RESOLVE_SHOOTING'));
  // the weapon order asked (WeaponOrderDialog, modal in Godot): pressed again and again in that e2e, each press resolving again
  assert.ok(at({ phase: 'awaiting_weapon_order', assignments: [{}, {}, {}] }).has('RESOLVE_SHOOTING'));
  assert.ok(at({ mode: 'fast', current_index: 1, weapon_order: [{}, {}] }).has('RESOLVE_SHOOTING'));
  assert.ok(at({ mode: 'sequential_staged', current_index: 1, weapon_order: [{}] }).has('RESOLVE_SHOOTING'));
  assert.equal(at({}).size, 0, 'no resolution under way: the one-shot RESOLVE_SHOOTING after CONFIRM_TARGETS stays');
});
