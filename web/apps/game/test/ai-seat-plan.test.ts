// An AI seat's plan (AIPlayer.set_player_plan; GameConfig.plans: watch mode's startWatch, AI1's plan authoring)
// in lockstep: Godot's plan store is AIDecisionMaker's static data, so whatever decides for the seat sees it — its
// own turn (the seat's driver) AND the in-action deciders inside the room's / every replica's engine context
// (lockstepContext). A real Room with both seats AI, Recon Stomps (P1, with orks_recon_stomps_hammer_anvil) vs
// Custodes on Hammer and Anvil from a new game: P1 declares the plan's formations, the room and both replicas agree
// (no resync), and the room's in-action deciders hold P1's plan (an explicit plan: no auto-match there).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { engineDataFromJson, ENGINE_DATA_FILES, stampTokenLoadouts } from '@w40k/engine/engine-context';
import type { State } from '@w40k/engine/core';
import { aiDataFrom } from '@w40k/ai';
import type { AiDecider } from '@w40k/ai/reactive/decider';
import type { AiWindowDecider } from '@w40k/ai/reactive/window-decider';
import { buildNewGame, setupOptions } from '@w40k/board/setup';
import type { SetupTables } from '@w40k/board/setup';
import { InProcessLink, Room } from '@w40k/net';
import type { ServerMessage } from '@w40k/net';
import { AiSeat, lockstepContext } from '../src/ui/ai-seat.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state dicts

const web = fileURLToPath(new URL('../../../', import.meta.url));
const files: Dict = {};
for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(`${web}packages/engine/src/data/generated/${f}`, 'utf8'));
const tables: SetupTables = { ...engineDataFromJson(files as never), armyTables: JSON.parse(readFileSync(`${web}packages/engine/src/data/generated/army-40kdc.json`, 'utf8')) };
const rawAi = JSON.parse(readFileSync(`${web}packages/ai/src/data/generated/ai-data.json`, 'utf8')) as Dict;
const aiData = aiDataFrom(rawAi as never);
const plan = rawAi.plans['orks_recon_stomps_hammer_anvil.json'] as Dict;
const localEffect = (s: State): void => void stampTokenLoadouts(s, (tables as Dict).loadout);
const army = (name: string): { name: string; text: string } => ({ name, text: readFileSync(`${web}../40k/armies/${name}.json`, 'utf8') });

/** startWatch's new game: Recon Stomps vs Custodes, the first dispositions / layout, Hammer and Anvil, seed 3. */
function newGame(): State {
  const opts = setupOptions(tables);
  const dispositions = { 1: opts.dispositions[0].id, 2: opts.dispositions[0].id };
  const terrain = opts.layoutsFor(dispositions[1], dispositions[2])[0].id;
  const { state, problems } = buildNewGame(tables, { armies: { 1: army('recon_stomps'), 2: army('adeptus_custodes') }, dispositions, terrain, deployment: 'hammer_anvil', seed: 3, gameId: 'plan-lockstep', createdAt: 0, playerTypes: { 1: 'AI', 2: 'AI' } });
  assert.deepEqual(problems, []);
  return state as State;
}

const until = async (f: () => boolean, what: () => string, ms = 120_000): Promise<void> => {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what()}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

test('lockstepContext: the seats\' explicit plans are on the in-action deciders\' memory (window decider and decider alike)', () => {
  const s = newGame();
  const ctx = lockstepContext(tables as never, s, { testModeSeed: '3', counter: 0 }, { aiData, seed: 5, plans: { 1: plan } }, []);
  const wmem = (ctx.windowDecider as unknown as AiWindowDecider).o.mem;
  const dmem = (ctx.decider as unknown as AiDecider).o.mem;
  assert.equal(wmem, dmem, 'one AI memory for both deciders');
  assert.equal(wmem.config.playerPlans.get(1)?.name, plan.name, 'P1 has its plan');
  assert.equal(wmem.config.planAutoMatchAttempted.get(1), true, 'an explicit plan: no auto-match');
  assert.equal(wmem.config.playerPlans.has(2), false, 'P2 has none (auto-match at decision time)');
  const none = lockstepContext(tables as never, s, { testModeSeed: '3', counter: 0 }, { aiData, seed: 5 }, []);
  assert.equal((none.decider as unknown as AiDecider).o.mem.config.playerPlans.has(1), false, 'no plans: nothing set');
});

test('an AI seat with a plan plays the plan\'s formations in lockstep with the room (room and replicas agree, no resync)', async () => {
  const s = newGame();
  const plans = { 1: plan };
  const rng = { testModeSeed: '3', counter: 0 };
  const roomCtx = lockstepContext(tables as never, structuredClone(s), rng, { aiData, seed: 5, plans }, []);
  const room = Room.create({ room: 'plan', ctx: roomCtx, state: structuredClone(s), tokens: { '1': 'a', '2': 'b' }, localEffect, rngSeeds: 'none', shareRng: true });
  const seats: AiSeat[] = [];
  const runs: Promise<void>[] = [];
  const lines: string[] = [];
  for (const seat of [1, 2]) {
    let fwd: (m: ServerMessage) => void = () => undefined;
    const link = new InProcessLink(room, { player: seat, token: seat === 1 ? 'a' : 'b', onMessage: (m) => fwd(m) });
    assert.ok(link.connect());
    const ai = new AiSeat({ seat, client: link.client, tables: tables as never, aiData, aiSeed: 4 + seat * 7919, inActionSeed: 5, humanSeats: [], started: false, localEffect, ...(seat === 1 ? { plan } : {}), plans, log: (l) => void lines.push(`P${seat} ${l}`) });
    fwd = (m) => ai.onMessage(m);
    seats.push(ai);
  }
  assert.ok(room.start().ok, 'START_GAME');
  for (const ai of seats) runs.push(ai.run());
  const attachments = (plan.deployment as Dict).attachments as Array<{ bodyguard: string; character: string }>;
  const attached = (): string[] => attachments.filter((a) => (room.state as Dict).units?.[a.character]?.attached_to === a.bodyguard).map((a) => `${a.character}->${a.bodyguard}`);
  try {
    await until(
      () => attached().length === attachments.length && Number((room.state as Dict).meta?.phase ?? 0) >= 1,
      () => `phase ${(room.state as Dict).meta?.phase} seq ${room.currentSeq} attached ${attached().join(', ')} / ${attachments.length}; ${lines.slice(-4).join(' | ')}`,
    );
    assert.equal(attached().length, attachments.length, `the plan's attachments: ${attached().join(', ')}`);
    assert.ok(lines.some((l) => /^P1 .*Set plan 'Orks — Recon Stomps on Hammer and Anvil' for player 1/.test(l)), 'P1\'s driver set its plan');
    assert.deepEqual(seats.map((a) => a.replica.resyncs), [0, 0], 'the room and both replicas decided alike (no resync)');
    assert.equal((roomCtx.decider as unknown as AiDecider).o.mem.config.playerPlans.get(1)?.name, plan.name, 'the room\'s in-action deciders hold P1\'s plan');
    assert.equal((seats[0].replica.ctx.decider as unknown as AiDecider).o.mem.config.playerPlans.get(1)?.name, plan.name, 'so does P1\'s replica');
  } finally {
    for (const ai of seats) ai.stop();
    await Promise.all(runs);
  }
});
