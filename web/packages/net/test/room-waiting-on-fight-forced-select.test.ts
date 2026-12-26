// Room.waitingOn in the Fight phase's Consolidate step (coordinator wave 12, AI4's finding): an Engaging Consolidation
// forces a fight; the fighter's owner SELECTs it, which opens a pile_in decision for that seat, but FightPhase then
// offers only the consolidating player's END_CONSOLIDATION (GODOT DEFECT Y6-7, .llm/godot-defects-copied.md: Godot's AI
// takes exactly that path). With the selecting seat HUMAN, the room named it although the engine offers it nothing;
// only the AI seat's 2 s deadlock fallback moved the game on. Real Room + engine on Y1's g68 R3 state (seq 236; P2 END_FIGHT,
// P1 CONSOLIDATE Custodian Guard B into Gretchin B, P2 SELECT_FIGHTER Gretchin B), with P1 the AI and P2 human.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createEngineContext, stampTokenLoadouts } from '@w40k/engine/engine-context';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { SeedSource } from '@w40k/engine/rng';
import { InProcessLink, Room } from '../src/index.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Dict = { [key: string]: any };

const fx = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/g68-consolidate-early-select-seq239.json.gz', import.meta.url))).toString()) as Dict;
const tables = nodeEngineData();

function play(aiSeat: number): { room: Room; offers: () => Dict[]; a: InProcessLink; b: InProcessLink } {
  const state = structuredClone(fx.before.state);
  const seeds = new SeedSource({ testModeSeed: BigInt(fx.before.rng.testModeSeed), counter: Number(fx.before.rng.counter) });
  const ctx = createEngineContext(tables, { initialState: state }, { seats: { isAi: (p: number) => p === aiSeat, networked: true }, seeds } as never);
  const room = Room.create({ room: 'g68-239', ctx, state, tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none', localEffect: (s) => void stampTokenLoadouts(s as never, tables.loadout) });
  const a = new InProcessLink(room, { player: 1, token: 'a' });
  const b = new InProcessLink(room, { player: 2, token: 'b' });
  assert.ok(a.connect() && b.connect());
  const offers = (): Dict[] => (ctx.registry.get(Number(room.state.meta.phase)) as unknown as { availableActions(c: unknown, s: unknown): Dict[] }).availableActions(ctx, structuredClone(room.state));
  b.client.submit(fx.results[0].action); // P2 END_FIGHT: the Fight step ends, P1 consolidates
  a.client.submit(fx.results[1].action); // P1 CONSOLIDATE: an Engaging Consolidation into Gretchin B
  b.client.submit(fx.results[2].action); // P2 SELECT_FIGHTER Gretchin B (the forced fight)
  assert.equal(room.currentSeq, 3, JSON.stringify([a.client.rejections.at(-1), b.client.rejections.at(-1)]));
  return { room, offers, a, b };
}

test('P1 AI consolidating, P2 human selects the forced fighter: FightPhase offers only P1\'s END_CONSOLIDATION and the room waits on P1', () => {
  const { room, offers, a } = play(1);
  assert.deepEqual(offers().map((x) => [x.type, x.player ?? null]), [['END_CONSOLIDATION', 1]], 'GODOT DEFECT Y6-7: only the consolidating player\'s step');
  assert.deepEqual(room.openDecisions().map((d) => [d.kind, d.player]), [['pile_in', 2]], 'P2\'s pile_in from its SELECT_FIGHTER');
  assert.equal(room.waitingOn(), 1, 'the seat the engine waits on: P1 (was P2, whom the engine offers nothing)');
  assert.equal(room.lastResult().waitingOn, 1, 'the result told the clients so');
  // P1's END_CONSOLIDATION goes through and the phase moves on (Godot's path)
  a.client.submit({ type: 'END_CONSOLIDATION', player: 1 });
  assert.equal(room.currentSeq > 3, true, JSON.stringify(a.client.rejections.at(-1)));
});

test('both human: the same — the turn is P1\'s, whose END_CONSOLIDATION is the only offer', () => {
  const { room } = play(0);
  assert.equal(room.waitingOn(), 1);
});
