// Start an AI-vs-AI watch game (Godot's watch mode) from a setup, without the New game form: the armies,
// dispositions, terrain layout, deployment, mission and seed, plus an AI plan per seat (AIPlayer.set_player_plan
// on each seat's AI memory). Used by the test hook (window.__game.startWatch) for AI1's plan authoring: watch a
// plan play out in the real app. The same path as the menu's "Watch AI vs AI" (buildNewGame -> PlayScreen).

import { buildNewGame, setupOptions } from '@w40k/board/setup';
import type { SetupTables } from '@w40k/board/setup';
import { armyList, armyText } from './data.ts';
import { PlayScreen } from './play.ts';
import type { GameConfig, PlayDeps } from './play.ts';
import { randomToken } from '../core/lobby.ts';
import { isNewAi } from '../core/seats.ts';
import type { AiKinds } from '../core/seats.ts';

type Dict = { [key: string]: unknown };

/** An army by its list name (data.ts armyList: 40k/armies/<name>.json) or as its own JSON text. */
export type WatchArmy = string | { name: string; text: string };

export interface WatchSetup {
  armies: { 1: WatchArmy; 2: WatchArmy };
  /** Mission dispositions (default: the first the setup options list). */
  dispositions?: { 1: string; 2: string };
  /** Terrain layout id (default: the first layout for the dispositions). */
  terrain?: string;
  /** Deployment zone id (default: the layout's first recommended deployment). */
  deployment?: string;
  /** The 10e base mission (NewGameConfig.mission). */
  mission?: string;
  /** RulesEngine test seed (default 1). */
  seed?: number;
  /** AI seeds: seat 2's is aiSeed, seat 1's aiSeed + 7919 (default seed + 1); the in-action deciders' (default seed + 2). */
  aiSeed?: number;
  inActionSeed?: number;
  /**
   * Extra meta.game_config keys, merged over the new game's (MainMenu's game_config), e.g. { player1_plan, player2_plan }
   * (a plan path or "none": Main._apply_configured_plans, on the seats AND the room's in-action deciders).
   */
  gameConfig?: Dict;
  /** AI plans per seat (an AiPlan dict, as AIPlayer.set_player_plan takes it). */
  plans?: { 1?: Dict; 2?: Dict };
  /** Which AI plays each seat ('new' = @w40k/new-ai; absent = the game's own). */
  aiKinds?: AiKinds;
  /** The AI speed preset (0 Fast, 1 Normal (default), 2 Slow, 3 Step-by-step: game_config.ai_speed). */
  aiSpeed?: number;
  /** A custom delay, ms each AI waits after an action, instead of the preset's (Normal: 200). */
  speedMs?: number;
  /** Start paused (Step / Resume from the topbar or the returned handle). */
  paused?: boolean;
  label?: string;
}

export interface WatchStarted {
  play: PlayScreen;
  roomId: string;
  cfg: GameConfig;
  /** Army load problems (buildNewGame). */
  problems: string[];
}

async function armyOf(a: WatchArmy): Promise<{ name: string; text: string }> {
  if (typeof a !== 'string') return a;
  if (!armyList().some((x) => x.name === a)) throw new Error(`startWatch: no army named ${a} (armyList: ${armyList().map((x) => x.name).join(', ')})`);
  return { name: a, text: await armyText(a) };
}

/** Build the game and start it as a watch game in `d.root` (the caller owns the PlayScreen: app.play = play). */
export async function startWatch(d: PlayDeps, tables: SetupTables, s: WatchSetup): Promise<WatchStarted> {
  const opts = setupOptions(tables);
  const dispositions = s.dispositions ?? { 1: opts.dispositions[0].id, 2: opts.dispositions[0].id };
  const layouts = opts.layoutsFor(dispositions[1], dispositions[2]);
  const terrain = s.terrain ?? layouts[0]?.id;
  if (terrain === undefined) throw new Error(`startWatch: no terrain layout for dispositions ${dispositions[1]} / ${dispositions[2]}`);
  const deployment = s.deployment ?? layouts.find((l) => l.id === terrain)?.deployments[0] ?? opts.deployments[0].id;
  const [a1, a2] = await Promise.all([armyOf(s.armies[1]), armyOf(s.armies[2])]);
  const seed = Math.trunc(s.seed ?? 1);
  const { state, problems } = buildNewGame(tables, {
    armies: { 1: a1, 2: a2 },
    dispositions,
    terrain,
    deployment,
    ...(s.mission !== undefined ? { mission: s.mission } : {}),
    seed,
    gameId: `watch-${Date.now()}`,
    createdAt: Date.now(),
    playerTypes: { 1: isNewAi(s.aiKinds?.[1]) ? 'HUMAN' : 'AI', 2: isNewAi(s.aiKinds?.[2]) ? 'HUMAN' : 'AI' },
  });
  for (const p of [1, 2] as const) if (isNewAi(s.aiKinds?.[p])) (state.meta as { game_config: Dict }).game_config[`player${p}_ai`] = 'new';
  if (s.gameConfig !== undefined) {
    const meta = ((state as Dict).meta ??= {}) as Dict;
    meta.game_config = { ...((meta.game_config ?? {}) as Dict), ...s.gameConfig };
  }
  const plans: { [seat: number]: Dict } = {};
  if (s.plans?.[1] !== undefined) plans[1] = s.plans[1];
  if (s.plans?.[2] !== undefined) plans[2] = s.plans[2];
  const cfg: GameConfig = {
    mode: 'watch',
    label: s.label ?? `${a1.name.replace(/_/g, ' ')} vs ${a2.name.replace(/_/g, ' ')} · watch`,
    seed,
    aiSeed: s.aiSeed ?? seed + 1,
    inActionSeed: s.inActionSeed ?? seed + 2,
    ...(Object.keys(plans).length > 0 ? { plans } : {}),
    ...(s.aiKinds !== undefined ? { aiKinds: s.aiKinds } : {}),
    ...(s.aiSpeed !== undefined ? { aiSpeed: s.aiSpeed } : {}),
    ...(s.speedMs !== undefined ? { watchDelayMs: s.speedMs } : {}),
    ...(s.paused === true ? { watchPaused: true } : {}),
  };
  const roomId = `g-${randomToken(9)}`;
  const play = new PlayScreen(d, cfg, roomId);
  await play.startNew(state);
  d.log(`watch: ${cfg.label} (seed ${seed}, ${dispositions[1]} / ${dispositions[2]}, ${terrain}, ${deployment}${s.mission ? `, ${s.mission}` : ''}; plans for ${Object.keys(plans).map((p) => `P${p}`).join(', ') || 'none'})`);
  return { play, roomId, cfg, problems };
}
