// Room.waitingOn with an AI seat's open REACTIVE STRATAGEM window (fixed profile, R1-6: the AI defender now gets
// ShootingPhase's reactive_stratagem_opportunity too). Y1's slice on train head 2 b8bfff999 (human-game --active, g70,
// human P1, fixed): P1 (human) picked targets, P2 (AI) had its reactive_stratagem decision open
// (awaiting_reactive_stratagem), yet the room named P1. The wave-12 rule "an AI decision the engine offers its seat
// nothing for holds no turn" (meant for decisions the room re-evaluates against the offers) read the engine's offers —
// P1's shooting buttons — and gave the turn to P1, whose GRENADE / clicks then met the engine's "waiting for the
// defender". An open decision with a state flag (a modal kind: its `open` predicate) holds the turn whatever the offers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createEngineContext, stampTokenLoadouts } from '@w40k/engine/engine-context';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { SeedSource } from '@w40k/engine/rng';
import { Room } from '../src/index.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Dict = { [key: string]: any };

const fx = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/g70-fixed-ai-reactive-open-seq226.json.gz', import.meta.url))).toString()) as Dict;
const tables = nodeEngineData();

function room(aiSeat: number): Room {
  const state = structuredClone(fx.before.state);
  const rng = fx.before.rng ?? fx.rng0;
  const seeds = new SeedSource({ testModeSeed: BigInt(rng.testModeSeed), counter: Number(rng.counter) });
  const ctx = createEngineContext(tables, { initialState: state }, { seats: { isAi: (p: number) => p === aiSeat, networked: true }, seeds } as never);
  return Room.create({ room: 'g70-226', ctx, state, tokens: { '1': 'a', '2': 'b' }, rngSeeds: 'none', roomState: { decisions: fx.openDecisions }, localEffect: (s) => void stampTokenLoadouts(s as never, tables.loadout) });
}

test('the fixture: P1 active in Shooting, P2\'s reactive_stratagem window open (awaiting_reactive_stratagem)', () => {
  assert.equal(fx.before.state.meta.active_player, 1);
  assert.equal(fx.before.state.phase_state.shooting.awaiting_reactive_stratagem, true);
  assert.deepEqual(fx.openDecisions.map((d: Dict) => [d.kind, d.player]), [['reactive_stratagem', 2]]);
});

test('P2 AI: the room waits on the AI defender, not on P1 whose shooting buttons the engine still lists', () => {
  assert.equal(room(2).waitingOn(), 2);
});

test('both human: the same (the defender decides)', () => {
  assert.equal(room(0).waitingOn(), 2);
});
