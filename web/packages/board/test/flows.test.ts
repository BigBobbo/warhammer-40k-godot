// Phase 5.3 flows driven headless through the live engine on cf_g01 (human
// seats: windows pause for the board's prompt), with the same helpers the UI uses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { availableActionsFor, liveSessionFromBundle, resolveAnchor } from '../src/index.ts';
import type { LiveSession } from '../src/index.ts';
import * as F from '../src/flows.ts';
import { attachForScenario } from '../src/scenario.ts';
import { fightResolving } from '../src/interact.ts';
import { B, engineTables } from './support/cf-g01.ts';

import type { Dict } from '../src/flows.ts';
const avail = (s: LiveSession) => availableActionsFor(s.ctx, s.state).actions;
const run = (s: LiveSession, a: Dict) => {
  const r = s.dispatch(a);
  assert.ok(r.success, `${a.type}: ${r.error}`);
  return (r.result ?? {}) as Dict;
};
const alive = (s: LiveSession, u: string) => s.state.units[u].models.filter((m: Dict) => m.alive !== false).length;

/** First (dx, dy) on rings around `dir` whose actions(dx, dy) the engine accepts. */
function search(s: LiveSession, actions: (dx: number, dy: number) => Dict[], dir: [number, number] | null, radii: number[]): [number, number] {
  for (const r of radii)
    for (let a = 0; a < 24; a++) {
      const base = dir ? Math.atan2(dir[1], dir[0]) : 0;
      const ang = base + (a % 2 ? 1 : -1) * Math.ceil(a / 2) * (Math.PI / 12);
      const dx = Math.round(r * Math.cos(ang)), dy = Math.round(r * Math.sin(ang));
      if (s.trial(actions(dx, dy)).valid) return [dx, dy];
    }
  throw new Error('no legal delta');
}
const centre = (s: LiveSession, u: string): [number, number] => {
  const ms = s.state.units[u].models.filter((m: Dict) => m.alive !== false);
  return [ms.reduce((a: number, m: Dict) => a + m.position.x, 0) / ms.length, ms.reduce((a: number, m: Dict) => a + m.position.y, 0) / ms.length];
};

test('MOVEMENT: advance (dice) then drag; fall back from engagement; attached character moves with its bodyguard', () => {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'movement'), { seats: 'human' });
  const U = 'U_CUSTODIAN_GUARD_B';
  assert.ok(avail(s).some((a) => a.type === 'BEGIN_ADVANCE' && a.actor_unit_id === U));
  const adv = run(s, { type: 'BEGIN_ADVANCE', actor_unit_id: U });
  assert.equal(F.diceRows(adv)[0].context, 'advance', 'advance rolled');
  const fu = F.resultFollowUps(adv, U);
  if (adv.awaiting_reroll) {
    assert.deepEqual(fu.map((a) => a.type), ['USE_COMMAND_REROLL', 'DECLINE_COMMAND_REROLL']);
    run(s, fu[1]);
  }
  assert.ok(F.activeMove(s.state, U), 'move in progress');
  const d = search(s, (dx, dy) => F.unitMoveActions(s.state, U, dx, dy, null), [0, 1], [200, 160, 120, 80]);
  const v = s.dispatchAll(F.unitMoveActions(s.state, U, d[0], d[1], null));
  assert.ok(v.valid, v.reason);
  assert.equal(s.state.units[U].flags.advanced, true);

  const f = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'fall-back'), { seats: 'human' });
  const W = 'U_WAZDAKKA_GUTSMEK_A';
  assert.ok(avail(f).some((a) => a.type === 'BEGIN_FALL_BACK' && a.actor_unit_id === W), 'fall back offered when engaged');
  const fd = search(f, (dx, dy) => F.unitMoveActions(f.state, W, dx, dy, 'BEGIN_FALL_BACK'), null, [240, 320, 400]);
  assert.ok(f.dispatchAll(F.unitMoveActions(f.state, W, fd[0], fd[1], 'BEGIN_FALL_BACK')).valid);
  assert.equal(f.state.units[W].flags.fell_back, true);

  const a = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'movement'), { seats: 'human', editEntry: (st) => attachForScenario(st, 'U_BLADE_CHAMPION_A', 'U_CUSTODIAN_GUARD_A') });
  assert.equal(F.actingUnit(a.state, 'U_BLADE_CHAMPION_A'), 'U_CUSTODIAN_GUARD_A', 'clicking the character acts for the bodyguard');
  const c0 = { ...a.state.units.U_BLADE_CHAMPION_A.models[0].position };
  const ad = search(a, (dx, dy) => F.unitMoveActions(a.state, 'U_CUSTODIAN_GUARD_A', dx, dy, true), [0, 1], [120, 80, 160, 60]);
  const acts = F.unitMoveActions(a.state, 'U_CUSTODIAN_GUARD_A', ad[0], ad[1], true);
  assert.ok(acts.some((x) => x.payload?.model_source_unit_id === 'U_BLADE_CHAMPION_A'), 'the character model is staged with the bodyguard');
  assert.ok(a.dispatchAll(acts).valid);
  const c1 = a.state.units.U_BLADE_CHAMPION_A.models[0].position;
  assert.ok(Math.abs(c1.x - (c0.x + ad[0])) < 0.05 && Math.abs(c1.y - (c0.y + ad[1])) < 0.05, 'character moved by the drag');
});

test('SHOOTING: select shooter -> eligible targets -> assign -> confirm -> resolve -> saves -> casualties removed', () => {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'shooting-kill'), { seats: 'human' });
  const SH = 'U_ALLARUS_CUSTODIANS_A';
  run(s, { type: 'SELECT_SHOOTER', actor_unit_id: SH });
  assert.equal(F.activeShooter(s.state), SH);
  const targets = F.shootingTargets(s.ctx, s.state, SH);
  assert.ok(targets.includes('U_GRETCHIN_A'), targets.join());
  for (const a of F.shootingAssignActions(s.ctx, s.state, SH, 'U_GRETCHIN_A')) run(s, a);
  run(s, { type: 'CONFIRM_TARGETS', actor_unit_id: SH });
  const res = run(s, { type: 'RESOLVE_SHOOTING', actor_unit_id: SH });
  assert.ok(F.diceRows(res).some((d) => d.context === 'to_hit' && d.rolls.length === 10), 'hit rolls');
  const saves = avail(s).map(F.asDispatchable).find((a) => a?.type === 'ALLOCATE_SAVES');
  assert.ok(saves, 'saves step offered');
  const after = run(s, saves!);
  const fu = F.resultFollowUps(after, SH);
  assert.deepEqual(fu.map((a) => a.type), ['COMPLETE_SHOOTING_FOR_UNIT']);
  run(s, fu[0]);
  assert.equal(alive(s, 'U_GRETCHIN_A'), 4, '7 of 11 slain (as Godot recorded)');
  assert.equal(s.state.units[SH].flags.has_shot, true);
});

test('CHARGE: declare (targets from the engine) -> roll -> re-roll prompt -> charge move drag (legal / illegal) -> complete', () => {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'charge'), { seats: 'human' });
  const U = 'U_CUSTODIAN_GUARD_C';
  const t = F.chargeTargets(s.ctx, s.state, U);
  assert.ok(t.includes('U_WAZDAKKA_GUTSMEK_A') && t.includes('U_STORMBOYZ_C'), t.join());
  run(s, { type: 'DECLARE_CHARGE', actor_unit_id: U, payload: { target_unit_ids: ['U_WAZDAKKA_GUTSMEK_A', 'U_STORMBOYZ_C'] } });
  const roll = run(s, { type: 'CHARGE_ROLL', actor_unit_id: U });
  assert.equal(F.diceRows(roll)[0].rolls.length, 2);
  assert.ok(avail(s).some((a) => a.type === 'USE_COMMAND_REROLL'), 'command re-roll prompt');
  run(s, { type: 'USE_COMMAND_REROLL', actor_unit_id: U });
  const bad = s.trial(F.chargeMoveActions(s.state, U, 0, -40));
  assert.equal(bad.valid, false);
  assert.match(bad.reason, /engagement range|within 1"/);
  const [tx, ty] = centre(s, 'U_WAZDAKKA_GUTSMEK_A');
  const [ux, uy] = centre(s, U);
  const d = search(s, (dx, dy) => F.chargeMoveActions(s.state, U, dx, dy), [tx - ux, ty - uy], [240, 220, 260, 200, 280]);
  assert.ok(s.dispatchAll(F.chargeMoveActions(s.state, U, d[0], d[1])).valid);
  assert.ok(s.state.units[U].flags.charged_this_turn, 'charged');
});

test('FIGHT: pile in (drag) -> select fighter -> assign attacks (engine weapon ids) -> dice steps -> saves -> consolidate', () => {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'fight-2'), { seats: 'human' });
  // pile-ins in the order the engine asks (P2 then P1)
  for (let i = 0; i < 6; i++) {
    const p = avail(s).find((a) => a.type === 'PILE_IN');
    if (!p) break;
    const u = String(p.unit_id);
    const zero = F.fightMoveAction(s.state, 'PILE_IN', u, 0, 0);
    run(s, s.trial([zero]).valid ? zero : F.fightMoveAction(s.state, 'PILE_IN', u, ...search(s, (dx, dy) => [F.fightMoveAction(s.state, 'PILE_IN', u, dx, dy)], null, [20, 40])));
  }
  const sel = avail(s).find((a) => a.type === 'SELECT_FIGHTER');
  assert.ok(sel, 'fight selection');
  const fighter = String(sel!.unit_id);
  const r = run(s, sel!);
  const target = Object.keys(r.attack_targets ?? {})[0];
  assert.ok(target, 'attack targets from the engine');
  const weapons = F.meleeWeaponIds(s.ctx, s.state, fighter);
  assert.ok(weapons.length > 0);
  const w = weapons.find((x) => s.validate({ type: 'ASSIGN_ATTACKS', unit_id: fighter, target_id: target, weapon_id: x.id }).valid);
  assert.ok(w, `a valid melee weapon among ${weapons.map((x) => x.id).join()}`);
  assert.equal(fightResolving(s.state), false, 'assigning: the assignment UI is up');
  run(s, { type: 'ASSIGN_ATTACKS', unit_id: fighter, target_id: target, weapon_id: w!.id });
  run(s, { type: 'CONFIRM_AND_RESOLVE_ATTACKS' });
  // Z4-10: confirmed, the engine (as Godot's get_available_actions) still lists ASSIGN_ATTACKS_UI, but the board shows
  // no assignment UI (#weapons / the dialog) while the attacks resolve
  assert.ok(avail(s).some((a) => a.type === 'ASSIGN_ATTACKS_UI'), 'the engine still lists ASSIGN_ATTACKS_UI');
  assert.equal(fightResolving(s.state), true, 'resolving: no assignment UI');
  let rows = 0;
  for (let i = 0; i < 12; i++) {
    const next = avail(s).map(F.asDispatchable).find((a) => a && /^(ROLL_DICE|CONTINUE_TO_WOUNDS|CONTINUE_TO_SAVES|ALLOCATE_SAVES)$/.test(a.type));
    if (!next) break;
    rows += F.diceRows(run(s, next)).length;
  }
  assert.ok(rows >= 2, 'hit and wound dice shown');
  assert.ok(avail(s).some((a) => a.type === 'SELECT_FIGHTER' || a.type === 'CONSOLIDATE' || a.type === 'END_FIGHT'), 'next fighter / consolidation');
});

test('stratagem window: END_MOVEMENT opens FIRE OVERWATCH for the other player -> decline closes it; use spends CP', () => {
  const k = resolveAnchor(B, 'movement');
  const upto = resolveAnchor(B, 'movement-end');
  const s = liveSessionFromBundle(B, engineTables(), k, { seats: 'human', replayTo: upto });
  assert.equal(s.history.length, upto - k, 'recorded movement replayed into the history');
  run(s, { type: 'END_MOVEMENT' });
  const w = F.pendingWindow(s.state);
  assert.ok(w, 'window pending');
  assert.equal(w!.player, 2);
  assert.equal(w!.offers[0].stratagemId, 'fire_overwatch_11e');
  assert.equal(s.validate({ type: 'END_MOVEMENT' }).valid, false, 'other actions refused while the window is open');
  const cp0 = Number(s.state.players['2'].cp);
  // Godot (BasePhase: action.get("context", {})): a target with a secondary choice needs context.secondary_id.
  const tgt = w!.offers[0].targets[0];
  const choices = w!.offers[0].secondary[tgt];
  assert.ok(choices && choices.length > 0, 'FIRE OVERWATCH targets carry a unit choice');
  const bare = { type: 'USE_WINDOW_STRATAGEM', player: w!.player, window_id: w!.windowId, stratagem_id: 'fire_overwatch_11e', target_unit_id: tgt };
  const refused = s.validate(bare);
  assert.equal(refused.valid, false, 'USE without context is refused');
  assert.match(refused.reason, /needs a unit choice/);
  const use = F.useWindowAction(w!, 'fire_overwatch_11e', tgt);
  assert.equal(use.context?.secondary_id, choices[0], 'the first offered choice by default');
  const t = s.trial([use]);
  assert.ok(t.valid, t.reason);
  if (choices.length > 1) assert.ok(s.trial([F.useWindowAction(w!, 'fire_overwatch_11e', tgt, choices[1])]).valid, 'an explicit choice');
  assert.equal(s.trial([F.useWindowAction(w!, 'fire_overwatch_11e', tgt, 'NOT_OFFERED')]).valid, false, 'a choice not offered is refused');
  run(s, F.declineWindowAction(w!));
  assert.equal(F.pendingWindow(s.state), null);
  assert.equal(Number(s.state.players['2'].cp), cp0);
  assert.equal(s.phase, F.Phase.SHOOTING, 'movement ended after the decision');
});

test('Shift-drag model filter: only the grabbed model is staged / moved', () => {
  const s = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'movement'), { seats: 'human' });
  const only = new Set(['U_PROSECUTORS_A/m2']);
  const acts = F.unitMoveActions(s.state, 'U_PROSECUTORS_A', 10, 0, true, only);
  assert.deepEqual(acts.filter((a) => a.type === 'STAGE_MODEL_MOVE').map((a) => a.payload.model_id), ['m2']);
  const fm = F.fightMoveAction(s.state, 'CONSOLIDATE', 'U_PROSECUTORS_A', 5, 5, only);
  assert.deepEqual(Object.keys(fm.movements), ['1']);
  const cm = F.chargeMoveActions(s.state, 'U_PROSECUTORS_A', 5, 5, only)[0];
  assert.deepEqual(Object.keys(cm.payload.per_model_paths), ['m2']);
});

test('gameLogLines: the core game_log event and the charge phase game_event_log signal, in order', () => {
  const lines = F.gameLogLines([
    { type: 'phase_signal', name: 'game_event_log', data: { player: 1, text: 'A declares charge against B' } },
    { type: 'action_taken', actionType: 'DECLARE_CHARGE' },
    { type: 'game_log', player: 2, text: 'Neutronium Cascade Mine: …' },
  ]);
  assert.deepEqual(lines, [{ player: 1, text: 'A declares charge against B' }, { player: 2, text: 'Neutronium Cascade Mine: …' }]);
});
