// AI seat (src/seat): a LocalGame on the "main thread", AI seats in "workers"
// (AiSeatWorker behind an async, structured-clone message channel — what
// postMessage does), the floor granting one AI step at a time, every AI action
// applied by the host at its seq, the replica checked by hash after every action.
//
// Whole games need every battle phase's availableActions (Y1-Y6, the same gate
// as ai-replay.test.ts FULL_GAMES); until then the seats must reach the first
// phase without it in lockstep and stop there with an `error` status naming it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, type State } from '@w40k/engine/core';
import { applyTokenLoadoutStamping, engineContextFor, engineRegistry, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import type { ReplaySource } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { AiDriver } from '../src/driver/loop.ts';
import { availableActions } from '../src/driver/available.ts';
import { humanDefenderWindowPending } from '../src/driver/gates.ts';
import { decideSecondaryInteraction } from '../src/reactive/secondaries.ts';
import { pendingInteractions } from '@w40k/engine/missions/secondary';
import { AiSeatHost, AiSeatWorker, LocalGame, seededAiMemory } from '../src/seat/index.ts';
import type { HostMessage, RngShare, SeatEnv, SeatInfo, WorkerMessage } from '../src/seat/index.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';

const BUNDLE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const BATTLE_PHASES = [Phase.COMMAND, Phase.MOVEMENT, Phase.SHOOTING, Phase.CHARGE, Phase.FIGHT, Phase.SCORING];
const registry = engineRegistry();
const FULL_GAMES = BATTLE_PHASES.every((p) => typeof (registry.get(p) as { availableActions?: unknown } | undefined)?.availableActions === 'function');

function setup() {
  const bundle = readBundle(BUNDLE);
  const source = fromBundle(bundle, 'cf_g01');
  const env: SeatEnv = {
    ctxFor: (state: State, rng: RngShare | null) =>
      engineContextFor({ ...source, initialState: state, rng: rng === null || rng.testModeSeed === null ? undefined : { testModeSeed: BigInt(rng.testModeSeed), counter: rng.counter }, aiWindowDecisions: undefined } as unknown as ReplaySource),
    aiData: loadAiData(),
    abilityEffects: ABILITY_EFFECTS,
    loadout: nodeLoadoutContext(),
    beforeAction: (s) => void applyTokenLoadoutStamping(s),
  };
  const rng: RngShare = { testModeSeed: String(source.rng!.testModeSeed), counter: source.rng!.counter };
  return { bundle, source, env, rng };
}

/** A worker behind an async structured-clone channel (postMessage's semantics). */
function inProcessWorker(env: SeatEnv) {
  let host: AiSeatHost | null = null;
  const inflight = { n: 0 };
  const deliver = <T>(fn: (m: T) => void, m: T): void => {
    inflight.n += 1;
    const copy = structuredClone(m);
    setImmediate(() => {
      inflight.n -= 1;
      fn(copy);
    });
  };
  const worker = new AiSeatWorker({ env, post: (m: WorkerMessage) => deliver((x) => host?.receive(x), m) });
  const port = { postMessage: (m: HostMessage) => deliver((x) => worker.receive(x), m) };
  return { worker, port, inflight, bind: (h: AiSeatHost) => (host = h) };
}

/**
 * The human seat's when-drawn secondary dialogs (CommandController: Beacon, A Tempting Target,
 * Marked for Death). The UI pops them up in the Command phase and the player clicks a choice
 * (RESOLVE_* through CommandPhase); Godot's AI answers its own inside the draw, and an AI seat
 * waits while one is owed by the human (AIPlayer._human_secondary_interaction_pending) — an
 * unanswered Beacon designation stalls the AI's whole next turn. The "human" clicks what the
 * AI would pick (decideSecondaryInteraction with every seat treated as its own).
 */
function answerHumanSecondaryDialogs(game: LocalGame, human: AiDriver, humanSeat: number): boolean {
  if (Number(game.state.meta?.phase) !== Phase.COMMAND) return false;
  let acted = false;
  for (const p of pendingInteractions(game.state as Record<string, unknown>)) {
    const owes = p.responder === humanSeat || (p.interaction_type === 'opponent_selects_units' && p.player === humanSeat);
    if (!owes) continue;
    const ps = (game.state.secondary_missions as { player_state?: Record<string, { active?: Array<Record<string, unknown>> }> } | undefined)?.player_state?.[String(p.player)];
    const mission = (ps?.active ?? []).find((m) => m.id === p.mission_id && m.pending_interaction === true);
    const details = (mission?.interaction_details ?? {}) as Record<string, unknown>;
    const ans = decideSecondaryInteraction(human.c, () => true, p.player, p.mission_id, p.interaction_type, details);
    const action =
      ans.kind === 'beacon' ? { type: 'RESOLVE_BEACON_UNIT', player: p.player, unit_id: ans.unit_id }
        : ans.kind === 'tempting_target' ? { type: 'RESOLVE_TEMPTING_TARGET', player: p.player, objective_id: ans.objective_id }
          : ans.kind === 'marked_for_death' ? { type: 'RESOLVE_MARKED_FOR_DEATH', player: p.player, alpha_targets: ans.alpha_targets, gamma_target: ans.gamma_target }
            : null;
    if (action !== null && game.submit(action, 'human').success) acted = true;
  }
  return acted;
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const UNPORTED = /NOT-PORTED|NotPorted|Unported|unported rule/;

/** Run until the game ends or nothing moves; `act` is called whenever the game waits on the human, `tick` every turn. */
async function play(game: LocalGame, busy: () => boolean, act: () => void, limitMs: number, tick?: () => void): Promise<void> {
  const t0 = Date.now();
  let lastSeq = -1;
  let still = 0;
  while (game.state.meta?.game_ended !== true && Date.now() - t0 < limitMs) {
    await settle();
    tick?.();
    if (!busy() && game.floor.awaitingHuman) act();
    if (game.seq === lastSeq && !busy()) still += 1;
    else still = 0;
    lastSeq = game.seq;
    if (still > 100) break;
  }
  // let the last echoes reach the workers
  for (let i = 0; i < 1000 && busy(); i++) await settle();
}

test('AI vs AI: two worker seats play a local game in lockstep (floor: one AI step at a time)', { timeout: 900_000 }, async () => {
  const { source, env, rng } = setup();
  const game = new LocalGame(env, { state: cloneValue(source.initialState), rng, aiSeats: () => true, inActionSeed: 777 });
  const seats = [1, 2].map((seat) => {
    const w = inProcessWorker(env);
    const host = new AiSeatHost({ game, port: w.port, seat, aiSeed: 1000 + seat });
    w.bind(host);
    return { seat, w, host };
  });
  await settle();
  game.start();
  await play(game, () => seats.some((s) => s.w.inflight.n > 0), () => {}, 840_000);
  const reasons = seats.flatMap((s) => s.host.resyncReasons);
  const errors = seats.map((s) => s.host.info.error).filter((e) => e !== null);
  const where = `round ${String(game.state.meta?.battle_round)}, phase ${String(game.state.meta?.phase)}, seq ${game.seq}`;
  assert.deepEqual(reasons, [], `pure lockstep, no snapshot needed (${where})`);
  for (const s of seats) assert.equal(s.w.worker.hostSeq, game.seq, `P${s.seat} replica at the game's seq`);
  if (FULL_GAMES) {
    assert.equal(game.state.meta?.game_ended, true, `game ended (${where}; errors: ${errors.join(' / ')})`);
    assert.ok(seats.every((s) => s.host.info.applied > 50), 'both seats acted');
  } else {
    assert.ok(errors.length > 0 && errors.every((e) => UNPORTED.test(String(e))), `stopped only by an unported phase (${where}): ${errors.join(' / ')}`);
    assert.ok(Number(game.state.meta?.phase) >= Phase.COMMAND, `setup played through (${where})`);
    assert.ok(seats.every((s) => s.host.info.applied > 5), 'both seats deployed');
  }
});

test('human vs AI: the AI seat plays, the human acts when the game awaits them; cancel + resume', { timeout: 900_000 }, async () => {
  const { bundle, source, env, rng } = setup();
  const game = new LocalGame(env, { state: cloneValue(source.initialState), rng, aiSeats: (p) => p === 2, inActionSeed: 777 });
  const w = inProcessWorker(env);
  const statuses: SeatInfo[] = [];
  const host = new AiSeatHost({ game, port: w.port, seat: 2, aiSeed: 4242, options: { paceMs: 1 }, onStatus: (s) => statuses.push(s) });
  w.bind(host);
  // The "human" (P1): a host-side driver that dispatches through the game like the UI does,
  // and hears every action the AI seat applied (its prompts: saves, re-rolls, windows).
  const human = new AiDriver({
    engine: game.ctx,
    state: game.state,
    mem: seededAiMemory(env.aiData, Number(bundle.seed.ai_seed)),
    data: env.aiData,
    abilityEffects: env.abilityEffects,
    loadout: env.loadout,
    isAi: (p) => p === 1,
    // it plays the human's part: the roll-off button too (AIPlayer stands aside only for a real human)
    aiSeats: () => true,
    installDecider: false,
    snapshotMode: 'clone',
    dispatch: (a) => game.submit(a, 'human'),
  });
  game.on((ev) => {
    if (ev.t === 'applied' && ev.origin !== 'human') human.observe(ev.result);
  });
  await settle();
  game.start();
  let humanActions = 0;
  let cancelledAt = -1;
  let resumed = false;
  let pausedOffersHuman: boolean | null = null;
  let humanError: string | null = null;
  await play(
    game,
    () => w.inflight.n > 0,
    () => {
      if (humanError !== null) return;
      const before = game.seq;
      try {
        if (answerHumanSecondaryDialogs(game, human, 1)) {
          humanActions += 1;
          return;
        }
        human.step();
        // Human-only prompts an AI seat never gets (AI saves resolve inline): the save dialog's
        // Done = ALLOCATE_SAVES with the default allocation; anything else: click the first
        // offered action the game accepts, as a player would.
        if (game.seq === before && human.deferred.length === 0) {
          const offered = availableActions(game.ctx, game.state);
          // The save dialog also opens on saves no phase lists as an action (a Movement-phase
          // Fire Overwatch / Snap Shots at the human's unit): the defender gate the AI seat waits on.
          const saves = offered.some((x) => x.type === 'APPLY_SAVES' || x.type === 'APPLY_MELEE_SAVES') || humanDefenderWindowPending(game.state, (p) => p !== 1) === 1;
          const tries = saves ? [{ type: 'ALLOCATE_SAVES', payload: {} }, ...offered] : offered;
          for (const x of tries) if (game.submit(x, 'human').success) break;
        }
      } catch (e) {
        humanError = e instanceof Error ? e.message : String(e);
      }
      if (game.seq > before) humanActions += 1;
    },
    840_000,
    () => {
      // Once the AI has played a while: pause it while it thinks, check the human is not offered
      // its decisions meanwhile, then resume it.
      if (cancelledAt < 0 && host.info.applied >= 10 && host.status === 'thinking') {
        cancelledAt = game.seq;
        host.cancel();
      } else if (cancelledAt >= 0 && !resumed && host.status === 'paused' && w.inflight.n === 0) {
        pausedOffersHuman = game.floor.awaitingHuman;
        resumed = true;
        host.resume();
      }
    },
  );
  const where = `round ${String(game.state.meta?.battle_round)}, phase ${String(game.state.meta?.phase)}, seq ${game.seq}`;
  assert.equal(pausedOffersHuman, false, 'a paused AI seat: the game does not wait on the human');
  assert.deepEqual(host.resyncReasons.filter((r) => !r.startsWith('cancelled with')), [], `lockstep (${where})`);
  assert.equal(w.worker.hostSeq, game.seq);
  assert.ok(resumed && host.info.applied > 10, 'the AI was paused, resumed and kept playing');
  assert.ok(humanActions > 0, 'the human seat acted');
  assert.ok(statuses.some((s) => s.status === 'thinking' && s.thinkingSince !== null), 'think-time indicator: thinking with a start time');
  assert.ok(statuses.some((s) => s.status === 'paused'), 'paused status');
  assert.ok(statuses.some((s) => (s.status === 'waiting' || s.status === 'error') && s.lastActions > 0), 'a finished thought reports its actions');
  // Human-seat engine paths (a human defender's saves / prompts) are reached only here — AI-vs-AI
  // never meets them; one that is not ported yet stops the game with an UnportedRuleError
  // naming its owner, nothing else may.
  const errs = [host.info.error, humanError].filter((e) => e !== null);
  if (game.state.meta?.game_ended !== true) assert.ok(errs.length > 0 && errs.every((e) => UNPORTED.test(String(e))), `stopped only by an unported rule (${where}): ${errs.join(' / ')}`);
  // every battle phase ported: at least a whole battle round, both players' turns
  if (FULL_GAMES) assert.ok(game.state.meta?.game_ended === true || Number(game.state.meta?.battle_round ?? 0) >= 2, `a full battle round (${where}): ${errs.join(' / ')}`);
});
