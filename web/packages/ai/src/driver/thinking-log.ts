// The game-log entries of one AI decision's reasoning (AIPlayer._execute_next_action, AIPlayer.gd:2320-2346, and
// _log_ai_thinking_block :3761): the once-per-phase "Movement plan" lines get their own card (COORD-3); then one
// thinking step logs as a plain line, several as one collapsible "Thinking: <description>" block carrying the
// decision's board-link context (AIDecisionMaker._capture_thinking_context: the deciding unit and the considered
// options with their board positions), which the game log draws on the board on hover / click (AIThoughtLinkVisual).
import { get, isEmpty, type Dict } from '../gd.ts';

/** One option the decision weighed, at its board position (px). */
export interface ThoughtCandidate {
  label: string;
  score: number;
  pos: [number, number];
  chosen: boolean;
}

/** AIDecisionMaker._thinking_context: {decision_type, unit_id, unit_name, unit_pos: [x, y] | [], candidates}. */
export interface ThoughtLinkContext {
  decision_type: string;
  unit_id: string;
  unit_name: string;
  unit_pos: number[];
  candidates: ThoughtCandidate[];
}

/** A game-log entry: `lines` empty = a plain "ai_thinking" line, else an "ai_thinking_block" card. */
export interface ThinkingLogBlock {
  header: string;
  lines: string[];
  /** The board-link context (blocks only; null when the decision had no positioned options). */
  context: ThoughtLinkContext | null;
}

/** The context when it can draw (GameLogPanel is_linked: non-empty with candidates), else null. */
export function linkContextOf(v: unknown): ThoughtLinkContext | null {
  if (v === null || typeof v !== 'object' || isEmpty(v as Dict)) return null;
  const c = v as Dict;
  const cands = (Array.isArray(c.candidates) ? c.candidates : []) as Dict[];
  if (cands.length === 0) return null;
  const xy = (p: unknown): number[] => (Array.isArray(p) && p.length === 2 ? [Number(p[0]), Number(p[1])] : []);
  return {
    decision_type: String(get(c, 'decision_type', '')),
    unit_id: String(get(c, 'unit_id', '')),
    unit_name: String(get(c, 'unit_name', '')),
    unit_pos: xy(c.unit_pos),
    candidates: cands
      .map((k) => ({ label: String(get(k, 'label', '')), score: Number(get(k, 'score', 0)), pos: xy(k.pos) as [number, number], chosen: Boolean(get(k, 'chosen', false)) }))
      .filter((k) => k.pos.length === 2),
  };
}

/** The log entries one decision adds, in Godot's order (the plan card first). */
export function thinkingLogBlocks(decision: Dict): ThinkingLogBlock[] {
  let steps = ((Array.isArray(decision._ai_thinking_steps) ? decision._ai_thinking_steps : []) as unknown[]).map(String);
  const out: ThinkingLogBlock[] = [];
  const block = (header: string, lines: string[], context: ThoughtLinkContext | null): void => {
    // _log_ai_thinking_block: no detail lines -> a plain line
    out.push(lines.length === 0 ? { header, lines: [], context: null } : { header, lines, context });
  };
  const planStart = steps.findIndex((s) => s.startsWith('Movement plan'));
  if (planStart >= 0) {
    let planEnd = planStart + 1;
    while (planEnd < steps.length && steps[planEnd].startsWith('  ')) planEnd += 1;
    const plan = steps.slice(planStart, planEnd);
    block(plan[0], plan.slice(1), null);
    steps = [...steps.slice(0, planStart), ...steps.slice(planEnd)];
  }
  if (steps.length === 1) out.push({ header: steps[0], lines: [], context: null });
  else if (steps.length > 1) {
    const head = String(get(decision, '_ai_description', String(get(decision, 'type', 'decision'))));
    block(`Thinking: ${head}`, steps, linkContextOf(decision._ai_thinking_context));
  }
  return out;
}
