// The phone's fight form where the engine plays the published Fight rules (FIGHT-SKIP, FIGHT-MODEL-TARGET, EPIC-ONE-MODEL fixed):
// no Skip for a unit that can strike (12.01 "you have to fight with all units that can"), one weapon row still sends the whole
// unit, a unit that only its leader can strike for has its button, and Epic Challenge asks which CHARACTER (15.03).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, dispatch, startPhase } from '@w40k/engine/core';
import type { Action, EngineContext, State } from '@w40k/engine/core';
import { engineContextFor } from '@w40k/engine/replay';
import { SeedSource } from '@w40k/engine/rng';
import { Phase } from '@w40k/engine/state';
import { attackAssignmentRequest, pendingRequests, requestFromResult } from '../src/index.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts
const FIXED = ['ATTACHED-ENGAGED', 'EPIC-ONE-MODEL', 'FIGHT-MODEL-TARGET', 'FIGHT-SKIP'];
const CHOPPA = { name: 'Test Choppa', type: 'Melee', range: 'Melee', attacks: '2', weapon_skill: '3', strength: '4', ap: '0', damage: '1', special_rules: '' };
const unit = (id: string, owner: number, at: Array<[number, number]>, more: Dict = {}): Dict => ({ id, owner, status: 2, flags: {}, attached_to: null, attachment_data: { attached_characters: [] }, meta: { name: id, keywords: more.keywords ?? ['INFANTRY'], stats: { move: 6, toughness: 4, save: 4, wounds: 2 }, weapons: [CHOPPA] },
  models: at.map(([x, y], i) => ({ id: `m${i + 1}`, alive: true, wounds: 2, current_wounds: 2, base_mm: 32, base_type: 'circular', position: { x, y } })), ...(more.unit ?? {}) });

/** Player 1 has picked SQUAD to fight. */
function picked(units: Dict[], fixed: boolean): { ctx: EngineContext; s: State; last: Dict } {
  const s = { meta: { phase: Phase.FIGHT, active_player: 1, battle_round: 2, turn_number: 2, ...(fixed ? { rules_profile: { fixed: FIXED } } : {}) }, board: { size: { width: 44, height: 60 }, objectives: [], terrain: [], terrain_features: [], deployment_zones: [] },
    players: { 1: { cp: 3, vp: 0 }, 2: { cp: 0, vp: 0 } }, factions: {}, phase_log: [], history: [], phase_state: {}, units: Object.fromEntries(units.map((u) => [u.id, u])) } as unknown as State;
  const ctx = engineContextFor({ initialState: s } as never, { windowDecider: null, seats: { isAi: () => false, networked: false }, seeds: new SeedSource({ testModeSeed: 7, counter: 0 }) });
  startPhase(ctx, s);
  for (let i = 0; i < 4; i++) {
    const end = (ctx.registry.get(Phase.FIGHT)! as unknown as { availableActions(c: unknown, st: State): Dict[] }).availableActions(ctx, s).find((a) => a.type === 'END_PILE_IN');
    if (end) dispatch(ctx, s, end as unknown as Action);
  }
  const r = dispatch(ctx, s, { type: 'SELECT_FIGHTER', unit_id: 'SQUAD', player: 1 } as unknown as Action);
  assert.ok(r.success, String(r.error ?? r.errors));
  return { ctx, s, last: { ...(r.result as Dict), request: requestFromResult(s, { type: 'SELECT_FIGHTER', unit_id: 'SQUAD', player: 1 } as unknown as Action, r.result as Dict, ctx) } };
}

test('the form: Skip only where the engine takes it; one row sends the whole unit, each model at whom it reaches', () => {
  const row = (): Dict[] => [unit('SQUAD', 1, [[400, 400], [400, 470], [400, 540], [400, 610]]), unit('X', 2, [[500, 400]]), unit('Y', 2, [[500, 610]])];
  assert.equal(attackAssignmentRequest(picked(row(), false).ctx, picked(row(), false).s, 'SQUAD')!.decline!.action.type, 'SKIP_UNIT');
  const { ctx, s } = picked(row(), true);
  const req = attackAssignmentRequest(ctx, s, 'SQUAD')!;
  assert.equal(req.decline, undefined);
  const map = { [req.assign!.rows[0].id]: 'X' };
  assert.equal(req.assign!.problem!(map), null);
  const after = cloneValue(s) as State;
  assert.ok(dispatch(ctx, after, req.assign!.submit!(map) as Action).success);
});

test('only the attached leader stands at the enemy: the form is its strike', () => {
  const led = (): Dict[] => [unit('SQUAD', 1, [[400, 400], [400, 470]], { unit: { attachment_data: { attached_characters: ['BOSS'] } } }), unit('BOSS', 1, [[400, 330]], { unit: { attached_to: 'SQUAD' } }), unit('X', 2, [[400, 210]])];
  const { ctx, s } = picked(led(), true);
  const req = attackAssignmentRequest(ctx, s, 'SQUAD')!;
  assert.equal(req.variant, 'choose');
  assert.match(String(req.body), /BOSS strikes X/);
  const r = dispatch(ctx, cloneValue(s) as State, req.options[0].action);
  assert.ok(r.success, String(r.error ?? r.errors));
});

test('Epic Challenge with two CHARACTERS: one button each, the picked one alone gets it', () => {
  const two = (): Dict[] => [unit('SQUAD', 1, [[400, 400], [400, 470]], { unit: { attachment_data: { attached_characters: ['BOSS', 'MEDIC'] } } }),
    ...(['BOSS', 'MEDIC'] as const).map((id, i) => unit(id, 1, [[400, 330 + 210 * i]], { keywords: ['INFANTRY', 'CHARACTER'], unit: { attached_to: 'SQUAD' } })), unit('X', 2, [[500, 435]])];
  const { ctx, s, last } = picked(two(), true);
  const fromResult = last.request as { options: Array<{ action: Dict }> };
  assert.deepEqual(fromResult.options.map((o) => o.action.character_id), ['BOSS', 'MEDIC']);
  const offered = pendingRequests(ctx, s).find((q) => q.dialog === 'EpicChallengeDialog')!;
  assert.deepEqual(offered.options.map((o) => (o.action as Dict).character_id), ['BOSS', 'MEDIC']);
  assert.ok(dispatch(ctx, s, fromResult.options[1].action as unknown as Action).success);
  assert.deepEqual(['SQUAD', 'BOSS', 'MEDIC'].filter((id) => s.units[id].flags?.effect_precision_melee === true), ['MEDIC']);
});
