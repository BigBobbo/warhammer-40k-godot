// The AI's turns as the game log and the AI Turn Replay panel show them (Godot AIPlayer's _action_log /
// _turn_history + scripts/AITurnSummaryPanel.gd + scripts/AITurnReplayPanel.gd), DOM-free.
//
// Godot's AIPlayer keeps an action log ({phase, action_type, description, player}) of every action the AI executes,
// and ends a "thinking sequence" (_end_ai_thinking) at every phase change and whenever the AI has nothing left to do
// (the other seat's move). At that end it emits ai_turn_ended(active_player, that sequence's actions): the summary
// card goes into the game log, and the sequence is stored in _turn_history (MEM-4: at most 30 on web) for the R-key
// replay panel. The web AI runs in a Worker, so the page rebuilds the same log from the room's result stream: every
// result an AI seat sent is an action-log entry (its description = the action's _ai_description, as AIPlayer logs it),
// and a sequence ends when the phase changes or a result from another seat arrives.
//
// GODOT (copied): the card and the history entry name the ACTIVE player when the sequence ends (AIPlayer.
// _end_ai_thinking reads GameState.get_active_player()), even for an AI reaction in the other player's turn.

type Dict = { [key: string]: unknown };

/** GameStateData.Phase values the panels name (AITurnSummaryPanel / AITurnReplayPanel PHASE_NAMES). */
export const AI_PHASE_NAMES: { readonly [phase: number]: string } = { 1: 'Deployment', 3: 'Roll-Off', 6: 'Command', 7: 'Movement', 8: 'Shooting', 9: 'Charge', 10: 'Fight', 11: 'Scoring', 12: 'Morale' };
const phaseName = (p: number): string => AI_PHASE_NAMES[p] ?? `Phase ${p}`;

/** One AIPlayer._action_log entry. */
export interface AiAction {
  phase: number;
  action_type: string;
  description: string;
  player: number;
  /** The room result it came from. */
  seq: number;
}

/** One AIPlayer._turn_history entry (a finished thinking sequence). */
export interface AiTurn {
  battle_round: number;
  /** The active player when the sequence ended. */
  player: number;
  /** The phase when it ended. */
  phase: number;
  actions: AiAction[];
  /** The last result of the sequence (the summary card follows it in the log). */
  endSeq: number;
}

/** The room result fields the tracker reads (a ServerMessage `result`). */
export interface TrackedResult {
  seq: number;
  by: number;
  action: Dict;
  /** meta.phase after the result. */
  phase: number;
}

/** MEM-4 on web: _max_turn_history_entries 30, _max_action_log_entries 300. */
export const MAX_TURN_HISTORY = 30;

export class AiTurnTracker {
  readonly turns: AiTurn[] = [];
  /** Turns finished since the last takeFinished(). */
  #finished: AiTurn[] = [];
  #current: AiAction[] = [];
  #lastSeq = -1;
  #phase: number;
  readonly isAi: (player: number) => boolean;

  /** `phase`: meta.phase of the state the stream starts from. */
  constructor(isAi: (player: number) => boolean, phase: number, lastSeq = -1) {
    this.isAi = isAi;
    this.#phase = phase;
    this.#lastSeq = lastSeq;
  }

  /**
   * One room result (idempotent per seq: every seat's copy may be fed). `after` = the state after it (round, active
   * player). Returns the sequence it ended, if any.
   */
  onResult(r: TrackedResult, after: { round: number; activePlayer: number }): AiTurn | null {
    if (r.seq <= this.#lastSeq) return null;
    this.#lastSeq = r.seq;
    const before = this.#phase;
    this.#phase = Number(r.phase);
    let ended: AiTurn | null = null;
    if (r.by > 0 && this.isAi(r.by)) {
      const a = r.action;
      this.#current.push({ phase: before, action_type: String(a.type ?? ''), description: String(a._ai_description ?? a.type ?? ''), player: Number(a.player ?? r.by), seq: r.seq });
      // _on_phase_changed -> _end_ai_thinking: the action that moved the phase on is the sequence's last
      if (this.#phase !== before) ended = this.#end(after, r.seq);
    } else {
      // the other seat (or the room) acts: the AI had nothing left to do
      ended = this.#end(after, this.#current.at(-1)?.seq ?? r.seq);
    }
    return ended;
  }

  /** _end_ai_thinking: store the sequence (none when it is empty). */
  #end(after: { round: number; activePlayer: number }, endSeq: number): AiTurn | null {
    if (this.#current.length === 0) return null;
    const t: AiTurn = { battle_round: after.round, player: after.activePlayer, phase: this.#phase, actions: this.#current, endSeq };
    this.#current = [];
    this.turns.push(t);
    while (this.turns.length > MAX_TURN_HISTORY) this.turns.shift();
    this.#finished.push(t);
    return t;
  }

  /** The sequences finished since the last call. */
  takeFinished(): AiTurn[] {
    const out = this.#finished;
    this.#finished = [];
    return out;
  }
}

// ── the summary card (AITurnSummaryPanel._build_summary) ──────────────

/** _categorize_action */
export function categorizeAction(actionType: string): string {
  switch (actionType) {
    case 'DEPLOY_UNIT': return 'units_deployed';
    case 'REMAIN_STATIONARY': return 'units_stationary';
    case 'CONFIRM_UNIT_MOVE': case 'BEGIN_NORMAL_MOVE': return 'units_moved';
    case 'BEGIN_ADVANCE': return 'units_advanced';
    case 'BEGIN_FALL_BACK': return 'units_fell_back';
    case 'SHOOT': return 'units_shot';
    case 'DECLARE_CHARGE': return 'charges_declared';
    case 'SELECT_FIGHTER': case 'ASSIGN_ATTACKS': return 'units_fought';
    case 'USE_REACTIVE_STRATAGEM': case 'USE_FIRE_OVERWATCH': case 'USE_COUNTER_OFFENSIVE': case 'USE_HEROIC_INTERVENTION': case 'USE_TANK_SHOCK':
    case 'USE_GRENADE_STRATAGEM': case 'USE_COMMAND_REROLL': case 'USE_RAPID_INGRESS': case 'USE_WINDOW_STRATAGEM':
      return 'stratagems_used';
    case 'SKIP_UNIT': case 'SKIP_CHARGE': return 'units_skipped';
    case 'PLACE_REINFORCEMENT': return 'reinforcements';
    case 'CONFIRM_SCOUT_MOVE': return 'scouts_moved';
    default: return '';
  }
}

/** _format_category_counts' display order, labels and icons. */
const DISPLAY: ReadonlyArray<{ key: string; label: string; icon: string }> = [
  { key: 'units_deployed', label: 'Units deployed', icon: '+' },
  { key: 'scouts_moved', label: 'Scout moves', icon: '>' },
  { key: 'units_moved', label: 'Units moved', icon: '>' },
  { key: 'units_advanced', label: 'Units advanced', icon: '>>' },
  { key: 'units_fell_back', label: 'Units fell back', icon: '<' },
  { key: 'units_stationary', label: 'Units remained stationary', icon: '-' },
  { key: 'reinforcements', label: 'Reinforcements arrived', icon: '+' },
  { key: 'units_shot', label: 'Units fired', icon: '*' },
  { key: 'charges_declared', label: 'Charges declared', icon: '!' },
  { key: 'units_fought', label: 'Units fought', icon: 'x' },
  { key: 'stratagems_used', label: 'Stratagems used', icon: '#' },
  { key: 'units_skipped', label: 'Units skipped', icon: '~' },
];

/** _get_notable_actions' types (charges, stratagems, reinforcements); at most 4 per phase. */
const NOTABLE = ['DECLARE_CHARGE', 'USE_REACTIVE_STRATAGEM', 'USE_FIRE_OVERWATCH', 'USE_COUNTER_OFFENSIVE', 'USE_HEROIC_INTERVENTION', 'USE_TANK_SHOCK', 'USE_GRENADE_STRATAGEM', 'USE_COMMAND_REROLL', 'PLACE_REINFORCEMENT', 'USE_WINDOW_STRATAGEM', 'USE_RAPID_INGRESS'];

export interface TurnSummary {
  header: string;
  lines: string[];
}

/**
 * _build_summary(player, actions): "AI Turn Summary — Player N (Faction), Battle Round R", then the plan line
 * (PM-7a), then per phase (in order of appearance) its name, "  <icon> <label>: <count>" and "  > <notable>";
 * "No significant actions taken." when nothing counts. `planLine` = _plan_line ("" when the seat has no plan).
 */
export function buildTurnSummary(player: number, actions: readonly AiAction[], o: { faction: string; round: number; planLine: string }): TurnSummary | null {
  if (actions.length === 0) return null;
  let header = `AI Turn Summary — Player ${player}`;
  if (o.faction !== '') header += ` (${o.faction})`;
  if (o.round > 0) header += `, Battle Round ${o.round}`;
  const lines: string[] = [];
  if (o.planLine !== '') lines.push(o.planLine);
  const byPhase = new Map<number, AiAction[]>();
  for (const a of actions) {
    if (!byPhase.has(a.phase)) byPhase.set(a.phase, []);
    byPhase.get(a.phase)!.push(a);
  }
  let any = false;
  for (const [phase, list] of byPhase) {
    const counts = new Map<string, number>();
    for (const a of list) {
      const c = categorizeAction(a.action_type);
      if (c !== '') counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    if (counts.size === 0) continue;
    any = true;
    lines.push(phaseName(phase));
    for (const d of DISPLAY) if ((counts.get(d.key) ?? 0) > 0) lines.push(`  ${d.icon} ${d.label}: ${counts.get(d.key)}`);
    const notable: string[] = [];
    for (const a of list) {
      if (notable.length >= 4) break;
      if (NOTABLE.includes(a.action_type) && a.description !== '') notable.push(a.description);
    }
    for (const n of notable) lines.push(`  > ${n}`);
  }
  if (!any) lines.push('No significant actions taken.');
  return { header, lines };
}

/** _plan_line: "Plan: <name> (assigned|auto-matched)", "" without a plan. */
export function planLine(planName: string, configured: string): string {
  if (planName === '') return '';
  return `Plan: ${planName} (${configured !== '' && configured !== 'none' ? 'assigned' : 'auto-matched'})`;
}

// ── the AI Turn Replay panel (AITurnReplayPanel) ──────────────────────

export interface ReplayLine {
  kind: 'round' | 'player' | 'phase' | 'action' | 'more' | 'empty' | 'blank';
  text: string;
  /** The acting player (colours: P1 blue, P2 red). */
  player?: number;
}

export interface ReplayPanelView {
  /** "No AI Turns" / "All Turns (N)" / "Round R - PN (i/N)". */
  label: string;
  prevDisabled: boolean;
  nextDisabled: boolean;
  empty: boolean;
  lines: ReplayLine[];
}

export const REPLAY_EMPTY_TEXT = 'No AI actions recorded yet.\nAI actions will appear here after the AI takes its turn.';

/** _render_turn_actions: phase headers on change; abbreviated = at most 8 actions, then "... +N more actions". */
function turnLines(t: AiTurn, abbreviated: boolean): ReplayLine[] {
  const out: ReplayLine[] = [];
  if (t.actions.length === 0) return [{ kind: 'empty', text: '  (no actions)' }];
  let last = -1;
  let n = 0;
  for (const a of t.actions) {
    if (a.phase !== last) {
      out.push({ kind: 'phase', text: `  -- ${phaseName(a.phase)} --` });
      last = a.phase;
    }
    out.push({ kind: 'action', text: `  ${a.description !== '' ? a.description : a.action_type || 'Unknown'}`, player: a.player || t.player });
    n++;
    if (abbreviated && n >= 8 && t.actions.length > 8) {
      out.push({ kind: 'more', text: `  ... +${t.actions.length - n} more actions` });
      break;
    }
  }
  out.push({ kind: 'blank', text: '' });
  return out;
}

/** _update_nav_state + _render_all_turns / _render_single_turn for `index` (-1 = All Turns). */
export function replayPanelView(turns: readonly AiTurn[], index: number): ReplayPanelView {
  if (turns.length === 0) return { label: 'No AI Turns', prevDisabled: true, nextDisabled: true, empty: true, lines: [] };
  const i = Math.min(index, turns.length - 1);
  if (i < 0) {
    const lines: ReplayLine[] = [];
    let lastRound = -1;
    for (const t of turns) {
      if (t.battle_round !== lastRound) {
        lines.push({ kind: 'round', text: `=== Battle Round ${t.battle_round} ===` });
        lastRound = t.battle_round;
      }
      lines.push({ kind: 'player', text: `Player ${t.player} (${t.actions.length} actions)`, player: t.player });
      lines.push(...turnLines(t, true));
    }
    return { label: `All Turns (${turns.length})`, prevDisabled: true, nextDisabled: false, empty: false, lines };
  }
  const t = turns[i];
  return {
    label: `Round ${t.battle_round} - P${t.player} (${i + 1}/${turns.length})`,
    prevDisabled: false,
    nextDisabled: i >= turns.length - 1,
    empty: false,
    lines: [{ kind: 'round', text: `Battle Round ${t.battle_round}` }, { kind: 'player', text: `Player ${t.player} Actions`, player: t.player }, { kind: 'blank', text: '' }, ...turnLines(t, false)],
  };
}

/** _on_prev_turn / _on_next_turn: index -1 = All Turns. */
export function replayPrev(index: number, count: number): number {
  if (count === 0) return index;
  return index <= 0 ? -1 : index - 1;
}
export function replayNext(index: number, count: number): number {
  if (count === 0) return index;
  return index < count - 1 ? index + 1 : index;
}
