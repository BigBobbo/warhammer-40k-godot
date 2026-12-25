// GODOT DEFECT AI2-C1 (.llm/defect-fix-plan.md, wave 3): AIDecisionMaker._compute_charge_move's coherency pre-check
// (_cm_unit_coherent, :20288) only asks that each of the unit's OWN models end within 2" of another, while the charge
// phase (ChargePhase._validate_unit_coherency_for_charge, :2458) applies 03.03 UNIT COHERENCY, within 2" of a mate
// AND within 9" of every other model, to the attached unit (04.01: its CHARACTER models included, riding the first
// model's delta). The AI then sends formations the phase refuses, and the driver skips the charge.
//   faithful (the default, Godot's): the AI's 14-Boyz formation (Warboss + Painboss attached) is refused for
//   coherency and the charge is lost;
//   fixed (AI2-C1 off): the AI places the attached CHARACTERs too, keeps the 9" span, judges the formation with the
//   engine's checkUnitCoherency, and the phase accepts the charge; the attached unit ends coherent.
//
// Fixture: Godot save audit_372_charge_modifier. As committed it starts INCOHERENT (each Warboss ~11" from its Boyz),
// so every formation is refused whatever the AI does; the test first places each attached character beside its
// bodyguard (as a legal game would have it). Seeds whose roll lets the AI move (AI2 measurement, 2026-12-24).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dispatch, startPhase, type Action, type DispatchResult, type State } from '@w40k/engine/core';
import { createEngineContext, nodeLoadoutContext } from '@w40k/engine/replay';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { SeedSource } from '@w40k/engine/rng';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { attachedCharacterIds } from '@w40k/engine/rules';
import { checkUnitCoherency } from '@w40k/engine/rules/coherency';
import { AiDriver } from '../src/driver/loop.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts

const DATA = loadAiData();
const UNIT = 'U_BOYZ_E';
const ATTACHED: [string, string[]][] = [['U_BOYZ_E', ['U_WARBOSS_B', 'U_PAINBOSS_I']], ['U_BOYZ_F', ['U_WARBOSS_IN_MEGA_ARMOUR_D', 'U_WARBOSS_C']]];
/** Seeds 1-10 where the faithful AI's formation is refused for coherency (the others roll short or charge cleanly). */
const SEEDS = [2, 3, 5, 6, 8, 10];
/** Of those, seed 5: the fixed AI finds no coherent formation and skips without sending a move the phase refuses. */
const NO_FORMATION = [5];

interface Run { attempts: Obj[]; refusals: string[]; charged: boolean; coherent: boolean; riderKeys: number }

function charge(seed: number, fixed: boolean): Run {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/audit_372_charge_modifier.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Obj;
  assert.ok(r.ok, r.error);
  const state = r.state as State & Obj;
  state.meta.phase = 9;
  // The fixture's own defect: put each attached CHARACTER 1" behind a bodyguard model (distinct models).
  for (const [u, chars] of ATTACHED) {
    const bg = (state.units[u].models as Obj[]).filter((m) => m.alive !== false);
    chars.forEach((cid, i) => { const m = bg[i * 3]; for (const cm of state.units[cid].models as Obj[]) cm.position = { x: m.position.x, y: m.position.y + 40 }; });
  }
  if (fixed) state.meta.rules_profile = { fixed: ['AI2-C1'] };
  const ctx = createEngineContext(nodeEngineData() as never, { initialState: state }, { seeds: new SeedSource({ testModeSeed: BigInt(seed), counter: 0 }), seats: { isAi: () => true, networked: false } });
  startPhase(ctx, state);
  const attempts: Obj[] = [];
  const refusals: string[] = [];
  const drv = new AiDriver({
    engine: ctx, state, mem: seededAiMemory(DATA, seed), data: DATA, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext(), isAi: () => true,
    dispatch: (a) => {
      const res = dispatch(ctx, state, a as Action) as DispatchResult;
      const x = a as Obj;
      if (x.type === 'APPLY_CHARGE_MOVE' && x.actor_unit_id === UNIT) {
        attempts.push(x);
        if (!res.success) refusals.push(JSON.stringify(res.errors ?? res.error));
      }
      return res;
    },
  });
  for (let i = 0; i < 300 && Number(state.meta.phase) === 9; i++) {
    const st = drv.step();
    drv.drainDeferred();
    if (st === 'idle') break;
  }
  const group = [UNIT, ...attachedCharacterIds(UNIT, state as never).map(String)];
  const models = group.flatMap((u) => (state.units[u].models as Obj[]).filter((m) => m.alive !== false));
  const last = attempts.at(-1);
  return {
    attempts, refusals,
    charged: state.units[UNIT].flags?.charged_this_turn === true,
    coherent: checkUnitCoherency({ models }).coherent,
    riderKeys: last === undefined ? 0 : Object.keys(last.payload?.per_model_paths ?? {}).filter((k) => k.includes(':')).length,
  };
}

describe('faithful: AI2-C1 (Godot)', () => {
  test('the AI\'s formation (own models, 2" mates only) is refused for coherency and the charge is lost', () => {
    for (const seed of SEEDS) {
      const r = charge(seed, false);
      assert.equal(r.attempts.length, 1, `seed ${seed}: one charge move sent`);
      assert.equal(r.riderKeys, 0, `seed ${seed}: the attached characters are not placed (they ride)`);
      assert.match(r.refusals[0] ?? '', /Unit coherency broken/, `seed ${seed}: refused for coherency`);
      assert.equal(r.charged, false, `seed ${seed}: the charge is lost`);
    }
  });
});

describe('fixed: AI2-C1 (03.03 UNIT COHERENCY over the attached unit, 04.01)', () => {
  test('the AI places the attached CHARACTERs too and the phase accepts a coherent charge', () => {
    for (const seed of SEEDS.filter((s) => !NO_FORMATION.includes(s))) {
      const r = charge(seed, true);
      assert.equal(r.attempts.length, 1, `seed ${seed}: one charge move sent`);
      assert.deepEqual(r.refusals, [], `seed ${seed}: accepted by the charge phase`);
      assert.ok(r.riderKeys > 0, `seed ${seed}: the attached characters are placed ("<unit>:<model>" path keys)`);
      assert.equal(r.charged, true, `seed ${seed}: the unit charged`);
      assert.equal(r.coherent, true, `seed ${seed}: the attached unit ends in coherency`);
    }
  });

  test('with no coherent formation the AI skips the charge itself (no refused move)', () => {
    for (const seed of NO_FORMATION) {
      const r = charge(seed, true);
      assert.equal(r.attempts.length, 0, `seed ${seed}: no charge move sent`);
      assert.equal(r.charged, false, `seed ${seed}: not charged`);
      assert.equal(r.coherent, true, `seed ${seed}: the unit stays coherent`);
    }
  });
});
