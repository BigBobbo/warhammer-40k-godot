// The driver's Command-phase SecondaryInteractionResponder (src/driver/secondary-responder.ts):
// a card still pending after a draw (1CP replace, New Orders) is answered by the AI's
// Decider and applied through the missions port; {kind: 'none'} leaves it pending (Godot).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '@w40k/engine/core';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { aiInteractionResponder } from '../src/driver/secondary-responder.ts';
import { AiDriver } from '../src/driver/loop.ts';
import { createAiMemory } from '../src/memory.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test doubles over untyped JSON
type Obj = { [k: string]: any };

function spyPort(calls: unknown[][]): Obj {
  return {
    resolve_marked_for_death: (_c: unknown, _s: unknown, _t: unknown, p: number, a: unknown[], g: string) => calls.push(['mfd', p, a, g]),
    resolve_tempting_target: (_c: unknown, _s: unknown, _t: unknown, p: number, o: string) => calls.push(['tt', p, o]),
    resolve_beacon_unit: (_c: unknown, _s: unknown, _t: unknown, p: number, u: string) => calls.push(['beacon', p, u]),
  };
}

test('responder: each answer kind goes to its resolve_* call for the drawer; none writes nothing', () => {
  const answers: Obj[] = [
    { kind: 'beacon', unit_id: 'U_A' },
    { kind: 'tempting_target', objective_id: 'obj_center' },
    { kind: 'marked_for_death', alpha_targets: ['U_X', 'U_Y'], gamma_target: 'U_Z' },
    { kind: 'none', reason: 'no NML objectives' },
  ];
  const asked: Obj[] = [];
  const decider = { decide: (_s: unknown, req: Obj) => { asked.push(req); return answers[asked.length - 1]; } };
  const calls: unknown[][] = [];
  const ctx = { decider: null, services: { CommandMissions: spyPort(calls) } } as never;
  const r = aiInteractionResponder(decider as never);
  for (const [id, type] of [['beacon', 'drawer_selects_unit'], ['a_tempting_target', 'opponent_selects_objective'], ['marked_for_death', 'opponent_selects_units'], ['a_tempting_target', 'opponent_selects_objective']]) {
    r(ctx, {} as never, {} as never, 2, { id, interaction_type: type, interaction_details: { n: 1 }, pending_interaction: true });
  }
  assert.deepEqual(asked.map((q) => [q.kind, q.player, q.data.mission_id, q.data.interaction_type]), [
    ['secondary_interaction', 2, 'beacon', 'drawer_selects_unit'],
    ['secondary_interaction', 2, 'a_tempting_target', 'opponent_selects_objective'],
    ['secondary_interaction', 2, 'marked_for_death', 'opponent_selects_units'],
    ['secondary_interaction', 2, 'a_tempting_target', 'opponent_selects_objective'],
  ]);
  assert.deepEqual(calls, [['beacon', 2, 'U_A'], ['tt', 2, 'obj_center'], ['mfd', 2, ['U_X', 'U_Y'], 'U_Z']]);
});

test('driver installs the AiDecider and a responder backed by it (only where none is set)', () => {
  const bundle = readBundle('cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz');
  const source = fromBundle(bundle, 'cf_g01');
  const data = loadAiData();
  const mk = () => {
    const engine = engineContextFor(source);
    return { engine, drv: new AiDriver({ engine, state: cloneValue(source.initialState), mem: createAiMemory(), data, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext() }) };
  };
  const a = mk();
  assert.ok(a.engine.decider !== null);
  assert.equal(typeof a.engine.services.SecondaryInteractionResponder, 'function');
  const mine = () => {};
  const engine = engineContextFor(source);
  engine.services.SecondaryInteractionResponder = mine;
  new AiDriver({ engine, state: cloneValue(source.initialState), mem: createAiMemory(), data, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext() });
  assert.equal(engine.services.SecondaryInteractionResponder, mine);
});
