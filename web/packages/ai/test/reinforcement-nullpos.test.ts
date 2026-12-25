// GODOT DEFECT AI4-RI-NULLPOS, own-turn arrival (PLACE_REINFORCEMENT), the same gap as Rapid Ingress
// (rapid-ingress-nullpos.test.ts). Fixture: Z2's human-game cf_g01 seq 439 (battle round 4), where P2's Deffkoptas B and
// Warbikers C / D were destroyed in reserves (not arrived by the end of round 3) and keep status IN_RESERVES. Here the
// state is moved to P2's own movement phase of that round:
//   - faithful (Godot): all three are offered "Arrive from Reserves"; the AI builds a formation for 0 alive models
//     (vacuously valid) and sends an all-null PLACE_REINFORCEMENT; the validator accepts it;
//   - fixed (AI4-RI-NULLPOS): none offered; the AI (even given Godot's offer) has no formation for them; the validator
//     refuses a unit with no models left, and an alive model without a position.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { cloneValue, dispatch, startPhase, type Action, type DispatchResult, type State } from '@w40k/engine/core';
import { createEngineContext } from '@w40k/engine/engine-context';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { SeedSource } from '@w40k/engine/rng';
import { FIXED_DEFECT_IDS, godotDefectsWithout } from '@w40k/engine/engine';
import { nodeLoadoutContext } from '@w40k/engine/replay';
import { AiDriver } from '../src/driver/loop.ts';
import { decideMovement } from '../src/phases/movement.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts

const FIX = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/z2-ri-dead-reserves-cf_g01-seq439.json.gz', import.meta.url))).toString()) as Dict;
const DEAD = ['U_DEFFKOPTAS_B', 'U_WARBIKERS_C', 'U_WARBIKERS_D'];
const data = loadAiData();
const tables = nodeEngineData();
const MOVEMENT = 7;

/** P2's own movement phase of round 4 (the fixture is P1's, at the end-of-movement Rapid Ingress prompt). */
function ownTurn(fixed: boolean, edit: (s: Dict) => void = () => {}) {
  const s = cloneValue(FIX.state) as State & Dict;
  s.meta.active_player = 2;
  s.meta.phase = MOVEMENT;
  edit(s);
  const ctx = createEngineContext(tables, { initialState: s }, {
    seeds: new SeedSource({ testModeSeed: 4001n, counter: 0 }),
    seats: { isAi: () => true, networked: false },
    ...(fixed ? { settings: { godotDefects: godotDefectsWithout('AI4-RI-NULLPOS') } } : {}),
  });
  startPhase(ctx, s);
  const drv = new AiDriver({
    engine: ctx, state: s, mem: seededAiMemory(data, 1), data, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext(), isAi: () => true, installDecider: false,
    dispatch: (a) => dispatch(ctx, s, a as never) as DispatchResult,
  });
  return { s, ctx, drv };
}

const offered = (drv: AiDriver): string[] => drv.available().filter((a) => a.type === 'PLACE_REINFORCEMENT').map((a) => String(a.unit_id));
const allNull = (s: Dict, id: string): Action => {
  const n = (s.units[id].models as unknown[]).length;
  return { type: 'PLACE_REINFORCEMENT', unit_id: id, player: 2, model_positions: Array(n).fill(null), model_rotations: Array(n).fill(0) } as Action;
};

test('the fixture: P2\'s reserves are the three dead units, battle round 4', () => {
  const s = FIX.state as Dict;
  assert.equal(Number(s.meta.battle_round), 4);
  const reserves = Object.entries(s.units as Dict).filter(([, u]) => Number(u.owner) === 2 && Number(u.status) === 7).map(([id]) => id).sort();
  assert.deepEqual(reserves, DEAD);
  for (const id of DEAD) assert.ok(!(s.units[id].models as Dict[]).some((m) => m.alive !== false), `${id} all dead`);
});

test('offer: faithful (Godot) offers the three dead units "Arrive from Reserves"; fixed offers none', () => {
  assert.deepEqual(offered(ownTurn(false).drv).sort(), DEAD);
  assert.deepEqual(offered(ownTurn(true).drv), []);
});

test('AI: faithful sends an all-null PLACE_REINFORCEMENT for a dead unit; fixed (given the same offer) sends no arrival', () => {
  const offer = ownTurn(false).drv.available();
  const run = (fixed: boolean): Dict => {
    const { drv } = ownTurn(fixed);
    const snap = drv.snapshot();
    return decideMovement(drv.contextFor(snap), snap, offer, 2);
  };
  const f = run(false);
  assert.equal(f.type, 'PLACE_REINFORCEMENT', JSON.stringify(f));
  assert.ok(DEAD.includes(String(f.unit_id)));
  assert.ok((f.model_positions as unknown[]).every((p) => p === null), 'all null');
  const x = run(true);
  assert.notEqual(x.type, 'PLACE_REINFORCEMENT', JSON.stringify(x));
});

test('validator: faithful (Godot) accepts the all-null arrival of a unit with no models left; fixed refuses it', () => {
  const f = ownTurn(false);
  const vf = f.ctx.registry.get(MOVEMENT)!.validate(f.ctx, f.s, allNull(f.s, 'U_DEFFKOPTAS_B'));
  assert.equal(vf.valid, true, JSON.stringify(vf.errors));
  const x = ownTurn(true);
  const r = dispatch(x.ctx, x.s, allNull(x.s, 'U_DEFFKOPTAS_B'));
  assert.equal(r.success, false);
  assert.match(String(r.error ?? r.errors), /U_DEFFKOPTAS_B has no models left to set up/);
  assert.equal(Number(x.s.units.U_DEFFKOPTAS_B.status), 7, 'still in reserves');
});

test('validator: an alive unit set up with null positions: faithful accepts it; fixed names the models without a position', () => {
  const revive = (s: Dict): void => { for (const m of s.units.U_DEFFKOPTAS_B.models as Dict[]) m.alive = true; };
  const f = ownTurn(false, revive);
  const vf = f.ctx.registry.get(MOVEMENT)!.validate(f.ctx, f.s, allNull(f.s, 'U_DEFFKOPTAS_B'));
  assert.equal(vf.valid, true, JSON.stringify(vf.errors));
  const x = ownTurn(true, revive);
  const n = (x.s.units.U_DEFFKOPTAS_B.models as unknown[]).length;
  const vx = x.ctx.registry.get(MOVEMENT)!.validate(x.ctx, x.s, allNull(x.s, 'U_DEFFKOPTAS_B'));
  assert.equal(vx.valid, false);
  assert.match(String(vx.errors), new RegExp(`Every model must be set up: no position for model\\(s\\) ${[...Array(n).keys()].join(', ')} of U_DEFFKOPTAS_B`));
});

test('new games play it fixed: FIXED_DEFECT_IDS has AI4-RI-NULLPOS', () => {
  assert.ok(FIXED_DEFECT_IDS.includes('AI4-RI-NULLPOS'));
});
