// NetBoardSession's isAi option (Y1, cf_g01 seq 206): the client's context must know the AI seats as the room's does,
// or flows.fightStagePause never sees `spectating` for the AI's fighter and the human defender gets no
// "Show Wound Roll ▶" (the room waits on it: an AI attacker vs a human defender).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveSessionFromBundle, NetBoardSession, resolveAnchor } from '../src/index.ts';
import { fightStagePause } from '../src/flows.ts';
import type { Dict } from '../src/flows.ts';
import { B, engineTables } from './support/cf-g01.ts';

/** cf_g01's state, put in the Fight phase with a P1 fighter paused at hits_pending (the seq 206 shape). */
function pausedFight(): { client: { state: Dict; decisions: Map<string, never>; submit(): void; decide(): void }; fighter: string } {
  const room = liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'movement'), { seats: 'human' });
  const state = structuredClone(room.state) as Dict;
  const fighter = Object.keys(state.units).find((id) => Number(state.units[id].owner) === 1) as string;
  state.meta.phase = 10;
  state.phase_state = { ...(state.phase_state ?? {}), fight: { active_fighter_id: fighter, staged_fight_state: { stage: 'hits_pending', assignments: [], current_index: 0, hit_context: { hit_rolls: [], hit_evals: [] } } } };
  return { client: { state, decisions: new Map<string, never>(), submit() {}, decide() {} }, fighter };
}

test('default: no AI seat — the AI fighter is not "spectating" (the two-human case, unchanged)', () => {
  const { client } = pausedFight();
  const net = new NetBoardSession(client, engineTables(), 2);
  assert.equal(net.ctx.seats.isAi(1), false);
  assert.equal(fightStagePause(net.ctx, client.state)?.spectating, false);
});

test('isAi: the AI seat is AI in the session context and its trial context; the defender spectates the AI fighter', () => {
  const { client, fighter } = pausedFight();
  const net = new NetBoardSession(client, engineTables(), 2, { isAi: (p) => p === 1 });
  assert.equal(net.ctx.seats.isAi(1), true);
  assert.equal(net.ctx.seats.isAi(2), false);
  assert.equal(net.trialState([]).ctx.seats.isAi(1), true);
  const pause = fightStagePause(net.ctx, client.state);
  assert.equal(pause?.fighterId, fighter);
  assert.equal(pause?.spectating, true);
});
