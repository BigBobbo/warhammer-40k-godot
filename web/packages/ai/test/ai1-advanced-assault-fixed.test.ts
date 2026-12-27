// GODOT DEFECT AI1-ADVANCED-ASSAULT (.llm/defect-fix-plan.md, wave 13), from Y3's fixed AI-vs-AI refusal sweep on head 5
// (whatif scripts/ai-refusal-sweep.ts --root ironhands-vs-wolves --profile fixed, seeds 1-20, both seat orders: ~120 SHOOT
// refusals "Cannot fire non-Assault weapon '…' after Advancing"). Godot's _sanitize_shoot_assignments never asks 10.05,
// so a unit that Advanced is given its non-Assault weapons and validate_shoot refuses the whole SHOOT. Fixed: the
// assignments the engine would refuse are dropped (the engine's own rule, RulesPort.advanceForbidsWeapon); a unit left
// with none is skipped.
// Fixtures (ai/test/fixtures/advanced-assault/): two sweep dumps {aiAction, error, before:{state}}, the state the refused
// SHOOT was sent on.
//   s1-r3-scout-squad-b    Scout Squad B (P1) Advanced; the AI assigned its Missile Launcher – Krak and Shotgun [ASSAULT]
//   s13-r3-grey-hunters-a  Grey Hunters A (P2) Advanced; Bolt Carbine [ASSAULT] + Bolt Pistol + Plasma Pistol
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { cloneValue, dispatch, type Action, type State } from '@w40k/engine/core';
import { GODOT_FAITHFUL, godotDefectsWithout } from '@w40k/engine/engine';
import { Phase } from '@w40k/engine/state';
import { engineContextFor, nodeLoadoutContext, type ReplaySource } from '@w40k/engine/replay';
import { createAiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { enginePorts } from '../src/ports/engine.ts';
import { sanitizeShootAssignments } from '../src/eval/shooting.ts';
import { decideShooting } from '../src/phases/shooting.ts';
import { AiWindowDecider } from '../src/reactive/window-decider.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';
import { engineDataTables } from './support/engine-data.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };

const DATA = loadAiData();
const dump = (name: string): Obj => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/advanced-assault/${name}.json.gz`, import.meta.url))).toString('utf8')) as Obj;
const ADV = /after Advancing/;

function setup(name: string, fixed: boolean) {
  const d = dump(name);
  const state = cloneValue(d.before.state) as Obj;
  const engine = engineContextFor({ initialState: state, rng: { testModeSeed: d.seed, counter: 0 } } as unknown as ReplaySource, {
    data: engineDataTables() as never,
    settings: { godotDefects: fixed ? godotDefectsWithout('AI1-ADVANCED-ASSAULT') : GODOT_FAITHFUL },
  } as never);
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine, state: state as State, log: () => {}, ports: enginePorts(engine, state as State, nodeLoadoutContext()) });
  // the reaction windows a SHOOT opens (unit_has_shot) are answered by the AI, as in an AI-vs-AI game
  engine.windowDecider = new AiWindowDecider({ mem: createAiMemory(), data: DATA, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext(), engine });
  return { d, state, engine, c, uid: String(d.aiAction.actor_unit_id), player: Number(d.aiAction.player) };
}

/** Dispatch on a copy; the engine's errors joined. */
function tryShoot(engine: ReturnType<typeof engineContextFor>, state: Obj, action: Obj): { ok: boolean; error: string } {
  const r = dispatch(engine, cloneValue(state) as State, cloneValue(action) as Action);
  return { ok: r.success, error: String(r.error ?? (r.errors ?? []).join(' | ')) };
}

const weapons = (as: Obj[]): string[] => as.map((a) => String(a.weapon_id)).sort();

for (const [name, keep] of [['s1-r3-scout-squad-b', ['shotgun_ranged']], ['s13-r3-grey-hunters-a', ['bolt_carbine_ranged']]] as const) {
  describe(`AI1-ADVANCED-ASSAULT on the sweep state ${name}`, () => {
    test('the dump: the shooter Advanced and the engine refused the SHOOT for non-Assault weapons', () => {
      const { d, state, engine, uid } = setup(name, false);
      assert.equal(Number(state.meta.phase), Phase.SHOOTING);
      assert.equal(state.units[uid].flags.advanced, true);
      assert.match(String(d.error), ADV);
      const r = tryShoot(engine, state, d.aiAction);
      assert.equal(r.ok, false);
      assert.match(r.error, ADV);
    });

    test('faithful: Godot\'s sanitising keeps every assignment (the SHOOT is refused again)', () => {
      const { d, state, c, uid } = setup(name, false);
      const planned = d.aiAction.payload.assignments as Obj[];
      const kept = sanitizeShootAssignments(c, uid, planned, cloneValue(state) as Obj);
      assert.deepEqual(weapons(kept), weapons(planned));
    });

    test('fixed: the non-Assault weapons are dropped; what is left (if anything) the engine accepts', () => {
      const { d, state, engine, c, uid } = setup(name, true);
      const kept = sanitizeShootAssignments(c, uid, d.aiAction.payload.assignments as Obj[], cloneValue(state) as Obj);
      assert.deepEqual(weapons(kept), [...keep].sort());
      const r = tryShoot(engine, state, { ...d.aiAction, payload: { assignments: kept } });
      assert.equal(r.ok, true, r.error);
    });

    test('faithful: the AI\'s shooting decision on this state is the refused SHOOT (Godot\'s gap)', () => {
      const { state, engine, c, uid, player } = setup(name, false);
      const handler = engine.registry.get(Phase.SHOOTING) as unknown as { availableActions(ctx: unknown, s: unknown): Obj[] };
      const a = decideShooting(c, cloneValue(state) as Obj, handler.availableActions(engine, state), player);
      assert.equal(a.type, 'SHOOT');
      assert.equal(a.actor_unit_id, uid);
      const r = tryShoot(engine, state, { player, ...a });
      assert.equal(r.ok, false);
      assert.match(r.error, ADV);
    });

    test('fixed: the AI\'s whole shooting decision on this state is accepted by the engine (no Advancing refusal)', () => {
      const { state, engine, c, uid, player } = setup(name, true);
      const handler = engine.registry.get(Phase.SHOOTING) as unknown as { availableActions(ctx: unknown, s: unknown): Obj[] };
      const available = handler.availableActions(engine, state);
      const a = decideShooting(c, cloneValue(state) as Obj, available, player);
      assert.ok(typeof a.type === 'string' && a.type !== '', JSON.stringify(a));
      const r = tryShoot(engine, state, { player, ...a });
      assert.ok(!ADV.test(r.error), `${a.type} ${a.actor_unit_id ?? ''}: ${r.error}`);
      assert.equal(r.ok, true, `${a.type} ${a.actor_unit_id ?? ''}: ${r.error}`);
      if (a.type === 'SHOOT' && a.actor_unit_id === uid) {
        for (const as of (a as Obj).payload.assignments as Obj[]) assert.ok((keep as readonly string[]).includes(String(as.weapon_id)), String(as.weapon_id));
      }
    });
  });
}
