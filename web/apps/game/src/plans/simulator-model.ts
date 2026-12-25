// The Battle Simulator's model, DOM-free (autoloads/PlanSimulator.gd + PlanSimulatorUI.gd's pickers and rows):
//   normaliseSim     PlanSimulator._normalise (defaults: 5 games, seed base 1000, Hammer and Anvil, take_and_hold)
//   simPlanOptions   PlanSimulatorUI._refresh_plan_pickers: "None (no plan)" + that seat's army's plans ([zone] flag)
//   simGameConfig    PlanSimulator._game_config's plan keys: both seats AI, player<N>_plan = the plan path or "none"
//   gameResult       PlanSimulator._collect_result over a @w40k/sim play-out (winner by VP, status, plan adherence)
//   buildSummary     PlanSimulator.build_summary (wins, draws, mean margin P1 - P2, population sd, stalls, timeouts)
//   resultRow        PlanSimulatorUI._add_result_row's cells (Game, Seed, Result, VP, Round, Plan hits P1/P2, Seconds)
//
// Web: the games run headless in @w40k/sim Web Workers (each a fresh engine state and AI memory, so Godot's
// reset-between-games list has nothing to reset), and every row offers "Watch game k": the same setup and seed in
// the board's AI-vs-AI watch mode (AI4's startWatch). See .llm/plan-tools-port.md §7.
import type { PlanListEntry } from '@w40k/ai/plans/store';
import type { PlayoutResult, StopReason } from '@w40k/sim';

type Dict = { [key: string]: unknown };

export const DEFAULT_GAMES = 5;
export const DEFAULT_SEED_BASE = 1000;
export const MAX_GAMES = 20;
export const LARGE_RUN_WARNING_GAMES = 8;

export interface SimConfig {
  zone_id: string;
  layout_id: string;
  mission_id: string;
  army1: string;
  army2: string;
  /** 11e Force Dispositions per seat ("" = take_and_hold). */
  disposition1: string;
  disposition2: string;
  /** A plan path, or "none" (PlanSimulator: "" / "none" = no plan). */
  plan1: string;
  plan2: string;
  games: number;
  seed_base: number;
}

/** PlanSimulator._normalise */
export function normaliseSim(o: Partial<SimConfig> & Dict): SimConfig {
  const s = (k: string, d: string): string => (o[k] === undefined || o[k] === null ? d : String(o[k]));
  const plan = (v: unknown): string => (v === undefined || v === null || String(v) === '' ? 'none' : String(v));
  return {
    zone_id: s('zone_id', 'hammer_anvil'),
    layout_id: s('layout_id', ''),
    mission_id: s('mission_id', 'take_and_hold'),
    army1: s('army1', ''),
    army2: s('army2', s('army1', '')),
    disposition1: s('disposition1', ''),
    disposition2: s('disposition2', ''),
    plan1: plan(o.plan1),
    plan2: plan(o.plan2),
    games: Math.min(MAX_GAMES, Math.max(1, Math.trunc(Number(o.games ?? DEFAULT_GAMES)) || 1)),
    seed_base: Math.trunc(Number(o.seed_base ?? DEFAULT_SEED_BASE)) || 0,
  };
}

export interface PlanOption {
  value: string;
  label: string;
}

/** _refresh_plan_pickers for one seat: "None (no plan)" first, then the army's plans (a different zone flagged). */
export function simPlanOptions(entries: readonly PlanListEntry[], armyId: string, zoneId: string): PlanOption[] {
  const out: PlanOption[] = [{ value: 'none', label: 'None (no plan)' }];
  for (const e of entries) {
    if (e.metadata.army_file !== armyId) continue;
    out.push({ value: e.path, label: e.metadata.deployment_zone_id !== zoneId ? `${e.name}  [${e.metadata.deployment_zone_id}]` : e.name });
  }
  return out;
}

/** The game_config keys PlanSimulator._game_config adds to a new game: both seats AI, each seat's plan or "none". */
export function simGameConfig(cfg: SimConfig): Dict {
  return { player1_type: 'AI', player2_type: 'AI', player1_plan: cfg.plan1, player2_plan: cfg.plan2, plan_sim: true, ai_speed: 0 };
}

export type SimStatus = 'completed' | 'stalled' | 'timeout' | 'error';

/** A play-out's stop as PlanSimulator's game status (GameWatcher: completed / stalled / timeout). */
export function statusOf(stop: StopReason): SimStatus {
  if (stop === 'game_end' || stop === 'horizon') return 'completed';
  if (stop === 'stuck') return 'stalled';
  if (stop === 'max_actions') return 'timeout';
  return 'error';
}

export interface SimGameResult {
  game: number;
  seed: number;
  status: SimStatus;
  note: string;
  winner: 0 | 1 | 2;
  vp_p1: number;
  vp_p2: number;
  margin: number;
  battle_round: number;
  actions: number;
  plan_adherence_p1: number;
  plan_adherence_p2: number;
  wall_seconds: number;
  headline: string;
}

/**
 * _plan_adherence from the play-out's trace: per seat, the deployment decisions taken from a plan, i.e. the AI's
 * DEPLOY_UNIT and (retrofit) PLACE_IN_RESERVES whose description says "from plan '…'" (the actions whose decision
 * record has context.source "plan:<name>" and decision_type "deployment", plans/consume.ts).
 */
export function planAdherence(trace: ReadonlyArray<{ player: number; action: Dict }> | undefined): { 1: number; 2: number } {
  const out = { 1: 0, 2: 0 };
  for (const t of trace ?? []) {
    const type = String(t.action?.type ?? '');
    if (type !== 'DEPLOY_UNIT' && type !== 'PLACE_IN_RESERVES') continue;
    if (!String(t.action?._ai_description ?? '').includes("from plan '")) continue;
    const seat = Number(t.player);
    if (seat === 1 || seat === 2) out[seat]++;
  }
  return out;
}

/** _collect_result: the winner by VP (as MissionManager.get_vp_summary totals), the round, the plan hits. */
export function gameResult(r: PlayoutResult, index: number, wallSeconds = 0): SimGameResult {
  const [vp1, vp2] = r.vp;
  const winner: 0 | 1 | 2 = vp1 > vp2 ? 1 : vp2 > vp1 ? 2 : 0;
  const adherence = planAdherence(r.trace as never);
  const status = statusOf(r.stop);
  return {
    game: index + 1,
    seed: r.seed,
    status,
    note: r.error ?? (status === 'completed' ? '' : r.stop),
    winner,
    vp_p1: vp1,
    vp_p2: vp2,
    margin: vp1 - vp2,
    battle_round: r.round,
    actions: r.actions,
    plan_adherence_p1: adherence[1],
    plan_adherence_p2: adherence[2],
    wall_seconds: wallSeconds,
    headline: `P1 ${vp1} - ${vp2} P2 (round ${r.round})`,
  };
}

/** _mean */
export function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, v) => a + v, 0) / values.length;
}

/** _sd: population standard deviation; 0 for fewer than two samples. */
export function sd(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  return Math.sqrt(values.reduce((a, v) => a + (v - m) ** 2, 0) / values.length);
}

/** %+.1f */
const signed1 = (x: number): string => `${x >= 0 ? '+' : '-'}${Math.abs(x).toFixed(1)}`;

export interface SimSummary {
  games_requested: number;
  games_run: number;
  games_completed: number;
  wins_p1: number;
  wins_p2: number;
  draws: number;
  mean_margin: number;
  sd_margin: number;
  mean_seconds_per_game: number;
  seed_base: number;
  zone_id: string;
  layout_id: string;
  army1: string;
  army2: string;
  plan1: string;
  plan2: string;
  cancelled: boolean;
  stalls: number;
  timeouts: number;
  headline: string;
}

/** build_summary */
export function buildSummary(cfg: SimConfig, results: readonly SimGameResult[], planLabels: { 1: string; 2: string }, cancelled: boolean): SimSummary {
  const completed = results.filter((r) => r.status === 'completed');
  const wins = { 0: 0, 1: 0, 2: 0 };
  for (const r of completed) wins[r.winner]++;
  const margins = completed.map((r) => r.margin);
  const s: Omit<SimSummary, 'headline'> = {
    games_requested: cfg.games,
    games_run: results.length,
    games_completed: completed.length,
    wins_p1: wins[1],
    wins_p2: wins[2],
    draws: wins[0],
    mean_margin: mean(margins),
    sd_margin: sd(margins),
    mean_seconds_per_game: mean(results.map((r) => r.wall_seconds)),
    seed_base: cfg.seed_base,
    zone_id: cfg.zone_id,
    layout_id: cfg.layout_id,
    army1: cfg.army1,
    army2: cfg.army2,
    plan1: planLabels[1],
    plan2: planLabels[2],
    cancelled,
    stalls: results.filter((r) => r.status === 'stalled').length,
    timeouts: results.filter((r) => r.status === 'timeout').length,
  };
  return { ...s, headline: `P1 ${s.wins_p1} - ${s.wins_p2} P2 (${s.draws} draw(s)) over ${s.games_completed} completed game(s), mean margin ${signed1(s.mean_margin)} ± ${s.sd_margin.toFixed(1)}` };
}

/** _add_result_row's cells: Game, Seed, Result, VP, Round, Plan hits P1/P2, Seconds. */
export function resultRow(r: SimGameResult): { cells: string[]; failed: boolean } {
  let verdict = r.winner === 1 ? 'Player 1' : r.winner === 2 ? 'Player 2' : 'Draw';
  const failed = r.status !== 'completed';
  if (failed) verdict = `${verdict} (${r.status})`;
  return { cells: [String(r.game), String(r.seed), verdict, `${r.vp_p1} - ${r.vp_p2}`, String(r.battle_round), `${r.plan_adherence_p1} / ${r.plan_adherence_p2}`, r.wall_seconds.toFixed(1)], failed };
}

/** _refresh_estimate: from the measured seconds per game, never a guess. */
export function estimateText(results: readonly SimGameResult[], games: number, running: boolean): string {
  if (results.length === 0) {
    if (running) return 'Time left is unknown until the first game finishes — a battle takes anywhere from a few seconds to several minutes depending on the armies.';
    return games >= LARGE_RUN_WARNING_GAMES ? `${games} games is a long run — a single battle can take several minutes with a full army. You can cancel part way through and keep the games already played.` : '';
  }
  const perGame = mean(results.map((r) => r.wall_seconds));
  const remaining = Math.max(0, games - results.length);
  const fmt = (s: number): string => (s < 90 ? `${s.toFixed(0)} seconds` : `${(s / 60).toFixed(0)} minutes`);
  return remaining <= 0 ? `Measured ${perGame.toFixed(0)}s per game.` : `Measured ${perGame.toFixed(0)}s per game — about ${fmt(perGame * remaining)} left for the remaining ${remaining}.`;
}

/** The results file (_write_results): {summary, games}, tab-indented as Godot's JSON.stringify(…, "\t"). */
export function resultsFileText(summary: SimSummary, games: readonly SimGameResult[]): string {
  return JSON.stringify({ summary, games }, null, '\t');
}
