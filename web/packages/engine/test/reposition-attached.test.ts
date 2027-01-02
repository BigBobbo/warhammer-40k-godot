// REPOSITION-ATTACHED (.llm/defect-fix-plan.md). 19.01: "An attached unit is a single unit for all rules purposes", so
// an ability that removes "this unit" and places it into strategic reserves (From Golden Light and the like, Acrobatic
// Escape) takes the whole attached unit, and it arrives again as one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dispatch, startPhase } from '../src/core/index.ts';
import type { State } from '../src/core/index.ts';
import { createEngineContext } from '../src/replay/context.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { DEFAULT_SETTINGS } from '../src/engine/context.ts';
import { GODOT_FAITHFUL, godotDefectsWithout } from '../src/engine/defects.ts';
import { Phase } from '../src/state/schema.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- test state
const SAVE = new URL('../../../../40k/tests/saves/audit_baseline_postdeploy.w40ksave', import.meta.url);
const data = nodeEngineData();

interface Setup { readonly fixed: boolean; readonly ability?: string; readonly bearer?: 'unit' | 'leader'; readonly change?: (st: Dict, unit: Dict, leader: Dict) => void }

/** The Scoring phase at the end of the opponent's turn, round 2, with an attached unit of the other seat far from everyone. */
function endOfTurn({ fixed, ability = 'From Golden Light', bearer = 'unit', change }: Setup) {
  const st = JSON.parse(readFileSync(SAVE, 'utf8')) as Dict;
  delete st._serialization;
  const units = Object.values(st.units as Dict) as Dict[];
  // the save has nobody attached: a character of seat 1 joins a unit of seat 1 and stands beside it
  const free = units.filter((u) => Number(u.owner) === 1 && Number(u.status) === 2 && !u.attached_to && !u.embarked_in);
  const isCharacter = (u: Dict): boolean => (u.meta.keywords as string[]).includes('CHARACTER');
  const leader = free.find(isCharacter)!;
  const unit = free.find((u) => !isCharacter(u) && !(u.meta.keywords as string[]).includes('VEHICLE'))!;
  unit.attachment_data = { ...(unit.attachment_data ?? {}), attached_characters: [leader.id] };
  leader.attached_to = unit.id;
  const beside = unit.models[0].position;
  (leader.models as Dict[]).forEach((m, i) => { m.position = { x: beside.x + 60 * i, y: beside.y + 60 }; });
  const carrier = bearer === 'unit' ? unit : leader;
  carrier.meta.abilities = [...(carrier.meta.abilities ?? []), { name: ability }];
  const mine = Number(unit.owner);
  st.meta.phase = Phase.SCORING;
  st.meta.battle_round = 2;
  st.meta.active_player = 3 - mine;
  change?.(st, unit, leader);
  const ctx = createEngineContext(data, { initialState: st as never, rng: { testModeSeed: 1, counter: 0 } } as never, { settings: { ...DEFAULT_SETTINGS, godotDefects: fixed ? godotDefectsWithout('REPOSITION-ATTACHED') : GODOT_FAITHFUL } });
  startPhase(ctx, st as never);
  const act = (a: Dict) => dispatch(ctx, st as never as State, { player: mine, ...a } as never);
  // (in the faithful game an enemy in reserves counts as standing in the corner, beside this save's units)
  if (!fixed) for (const u of units) if (u.owner !== unit.owner) for (const m of u.models) m.position ??= { x: 880, y: 1200 };
  const end = act({ type: 'END_SCORING', player: 3 - mine });
  assert.equal(end.success, true, String(end.error ?? ''));
  const asked = end.events.find((e: Dict) => e.type === 'decision_required') as Dict | undefined;
  return { ctx, st, unit, leader, mine, act, asked };
}
/** Ends the owner's Command phase, taking whatever it still asks on the way. */
function toMovement(ctx: ReturnType<typeof createEngineContext>, st: Dict, mine: number): void {
  const send = (a: Dict) => dispatch(ctx, st as never as State, a as never);
  const asked = (events: Dict[]): Dict | undefined => events.find((e) => e.kind === 'stratagem_window');
  let window: Dict | undefined;
  for (let n = 0; n < 12 && Number(st.meta.phase) === Phase.COMMAND; n++) {
    const a = window ? { type: 'DECLINE_WINDOW_STRATAGEM', window_id: window.data.window_id, player: window.player } : { type: 'END_COMMAND', player: mine };
    const r = send(a);
    // (a window of the other seat may open on the way: answered next time round)
    if (!r.success && /decide on a stratagem/.test(String(r.error))) { window = { data: window!.data, player: 3 - Number(window!.player) }; continue; }
    assert.equal(r.success, true, String(r.error ?? ''));
    window = asked(r.events as Dict[]);
  }
  assert.equal(Number(st.meta.phase), Phase.MOVEMENT);
}
const bare = (u: Dict): boolean => (u.models as Dict[]).every((m) => m.position === null);

test('GODOT DEFECT REPOSITION-ATTACHED (faithful): the unit goes and its leader stays on the table alone', () => {
  const { unit, leader, act, asked } = endOfTurn({ fixed: false });
  assert.equal(asked?.kind, 'end_turn_redeploy');
  assert.equal(act({ type: 'END_TURN_REDEPLOY', unit_id: asked!.data.unit_id }).success, true);
  assert.equal(Number(unit.status), 7);
  assert.equal(Number(leader.status), 2);
});

for (const bearer of ['unit', 'leader'] as const) test(`REPOSITION-ATTACHED fixed: From Golden Light on the ${bearer} takes the whole attached unit, which arrives again as one`, () => {
  const { ctx, st, unit, leader, mine, act, asked } = endOfTurn({ fixed: true, bearer });
  assert.equal(asked?.kind, 'end_turn_redeploy');
  assert.equal(act({ type: 'END_TURN_REDEPLOY', unit_id: asked!.data.unit_id }).success, true);
  for (const u of [unit, leader]) {
    assert.equal(Number(u.status), 7, u.id);
    assert.equal(u.reserve_type, 'strategic_reserves');
    assert.ok(bare(u), `${u.id} is off the table`);
  }
  // its owner's next Movement phase
  assert.equal(Number(st.meta.active_player), mine);
  toMovement(ctx, st, mine);
  const y = mine === 1 ? 40 : 2360;
  const r = act({ type: 'PLACE_REINFORCEMENT', unit_id: unit.id, model_positions: (unit.models as Dict[]).map((_m, i) => ({ x: 80 + i * 70, y })) });
  assert.equal(r.success, true, String(r.error ?? ''));
  for (const u of [unit, leader]) {
    assert.equal(Number(u.status), 2, u.id);
    assert.ok(!bare(u), `${u.id} is back`);
    assert.equal(u.flags.strategic_reserves_redeploy, undefined);
  }
});

test('REPOSITION-ATTACHED fixed: Acrobatic Escape too', () => {
  const { unit, leader, act, asked } = endOfTurn({ fixed: true, ability: 'Acrobatic Escape' });
  assert.equal(asked?.kind, 'acrobatic_escape');
  assert.equal(act({ type: 'ACROBATIC_ESCAPE_VANISH', unit_id: asked!.data.unit_id }).success, true);
  for (const u of [unit, leader]) { assert.equal(Number(u.status), 7, u.id); assert.ok(bare(u)); }
});

test('REPOSITION-ATTACHED fixed: an enemy next to the leader keeps the whole unit where it is', () => {
  const near = (st: Dict, _unit: Dict, leader: Dict): void => {
    const foe = (Object.values(st.units as Dict) as Dict[]).find((u) => u.owner !== leader.owner && Number(u.status) === 2 && !u.attached_to)!;
    const at = leader.models[0].position;
    foe.models[0].position = { x: at.x + 60, y: at.y };
  };
  assert.notEqual(endOfTurn({ fixed: true, change: near }).asked?.kind, 'end_turn_redeploy');
});

test('REPOSITION-ATTACHED fixed: a leader whose unit is dead goes alone, and can come back', () => {
  const dead = (_st: Dict, unit: Dict): void => { for (const m of unit.models) m.alive = false; };
  const { ctx, st, unit, leader, act, asked } = endOfTurn({ fixed: true, bearer: 'leader', change: dead });
  assert.equal(asked?.kind, 'end_turn_redeploy');
  assert.equal(act({ type: 'END_TURN_REDEPLOY', unit_id: asked!.data.unit_id }).success, true);
  assert.equal(Number(leader.status), 7);
  assert.equal(Number(unit.status), 2);
  toMovement(ctx, st, Number(leader.owner));
  const y = Number(leader.owner) === 1 ? 40 : 2360;
  const r = act({ type: 'PLACE_REINFORCEMENT', unit_id: leader.id, model_positions: [{ x: 300, y }] });
  assert.equal(r.success, true, String(r.error ?? ''));
  assert.equal(Number(leader.status), 2);
});
