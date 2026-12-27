// The active human (e2e/active-human.ts ShadowPolicy) answers a when-drawn card its seat owes before any other step,
// as Godot's AI does (AIPlayer._on_secondary_requires_interaction answers inside the draw). Y4's g70 --human 1
// --profile fixed run on train 60498b64f, seq 419: the policy's next step was a BATTLE_SHOCK_TEST, which the room
// refused ("answer your secondary_interaction decision first (RESOLVE_BEACON_UNIT)"). The dump is the room at that
// point (Command phase, P1's Beacon pending), from human-game on 95d3fb200 + this fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import type { State } from '@w40k/engine/core';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { engineContextFor } from '@w40k/engine/replay';
import { aiDataFrom } from '@w40k/ai';
import { ShadowPolicy } from './active-human.ts';

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- dumps are untyped JSON
const web = join(import.meta.dirname, '../../..');
const d = JSON.parse(gunzipSync(readFileSync(new URL('fixtures-card-g70-seq419.json.gz', import.meta.url))).toString()) as Dict;
const aiData = aiDataFrom(JSON.parse(readFileSync(join(web, 'packages/ai/src/data/generated/ai-data.json'), 'utf8')));
const policy = (): ShadowPolicy => new ShadowPolicy({ tables: nodeEngineData(), aiData, seed: Number(d.aiSeed) + 1, seat: Number(d.human), humanSeats: [Number(d.human)], inAction: { aiData, seed: Number(d.inActionSeed) } });
const rng = { testModeSeed: String(d.rng0.testModeSeed), counter: Number(d.rng0.counter) } as never;

test('g70 #419: the human seat owes its Beacon — the policy answers RESOLVE_BEACON_UNIT, which the engine accepts', () => {
  const card = (d.openDecisions as Dict[]).find((x) => x.kind === 'secondary_interaction');
  assert.ok(card, 'the Beacon decision is open in the dump');
  assert.equal(card.data.mission_id, 'beacon');
  const r = policy().secondary(structuredClone(d.before.state) as State, rng, card as never);
  assert.equal(r.actions.length, 1, r.outcome);
  const a = r.actions[0];
  assert.equal(a.type, 'RESOLVE_BEACON_UNIT');
  assert.equal(a.player, Number(d.human));
  assert.deepEqual(r.refused, [false], 'the engine accepts the answer');
  // the room's own engine on the dump's state: valid, and the card is answered
  const state = structuredClone(d.before.state) as State;
  const ctx = engineContextFor({ initialState: state });
  const v = (ctx.registry.get(Number((state as Dict).meta.phase)) as unknown as { validate(c: unknown, s: unknown, x: unknown): { valid: boolean; errors?: string[] } }).validate(ctx, state, a);
  assert.equal(v.valid, true, JSON.stringify(v.errors));
});

test('g70 #419: the policy\'s ordinary next step (decide) is what the room refused while the card is pending', () => {
  const state = structuredClone(d.before.state) as State;
  const r = policy().decide(state, rng);
  assert.ok(r.actions.length > 0, r.outcome);
  assert.notEqual(r.actions[0].type, 'RESOLVE_BEACON_UNIT', 'decide() alone never answers the card — hence secondary() first');
});
