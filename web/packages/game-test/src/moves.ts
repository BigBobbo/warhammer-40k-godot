// move_unit_to (the Godot MCP bridge command) for the browser: a whole unit move through
// window.__game, as the engine actions the board sends for a drag: BEGIN_<mode>, one
// STAGE_MODEL_MOVE per alive model, CONFIRM_UNIT_MOVE. An Advance that pauses for its Command
// Re-roll decision is answered first (kept by default). Works on any page that installs
// window.__game (GameDriver).

import type { GameDriver } from './playwright.ts';
import type { DispatchSummary } from './api.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state dicts

/** Inches -> board px (the engine's PIXELS_PER_INCH). */
export const PX_PER_INCH = 40;

export type MoveMode = 'NORMAL' | 'ADVANCE' | 'FALL_BACK';

export interface MoveUnitOptions {
  /** BEGIN_NORMAL_MOVE (default), BEGIN_ADVANCE or BEGIN_FALL_BACK. */
  mode?: MoveMode;
  /** Advance: take the Command Re-roll when offered (default: keep the roll). */
  rerollAdvance?: boolean;
  /** Leave the move staged (no CONFIRM_UNIT_MOVE). */
  noConfirm?: boolean;
  /** A refused stage / confirm leaves the move begun but unconfirmed: RESET_UNIT_MOVE it (default true). */
  resetOnRefusal?: boolean;
  /**
   * Called after BEGIN_* and before CONFIRM_UNIT_MOVE / RESET_UNIT_MOVE: answer what the move opened
   * (a stratagem window on the move's start, ...) the way the caller plays, UI first or __game.
   */
  answer?: () => Promise<void>;
}

export interface MoveUnitResult {
  success: boolean;
  /** The first refusal (engine text), when not successful. */
  error?: string;
  /** Every dispatch made, in order. */
  steps: Array<{ action: Dict; summary: DispatchSummary }>;
  /** A refusal after BEGIN_* was undone with RESET_UNIT_MOVE (the unit can be moved again). */
  reset?: boolean;
}

const refusal = (s: DispatchSummary): string => s.error ?? ((s.errors ?? []).join('; ') || s.failure || 'refused');

/**
 * StratagemDialog Decline for every window waiting on a decision (DECLINE_WINDOW_STRATAGEM, as the
 * scenario runner's click on the dialog's Decline does). Returns the windows declined, in order;
 * stops at the first refusal (thrown) or after `max` windows.
 */
export async function declinePendingWindows(driver: GameDriver, max = 20): Promise<string[]> {
  const done: string[] = [];
  for (let i = 0; i < max; i++) {
    const w = await driver.page.evaluate(() => (globalThis as unknown as { __game: { pendingWindow(): { player: number; window_id: string } | null } }).__game.pendingWindow());
    if (w === null) break;
    const r = await driver.dispatch({ type: 'DECLINE_WINDOW_STRATAGEM', player: w.player, window_id: w.window_id, dont_offer_again: false });
    if (!r.success) throw new Error(`DECLINE_WINDOW_STRATAGEM ${w.window_id} (P${w.player}) refused: ${refusal(r)}`);
    done.push(`P${w.player} ${w.window_id}`);
  }
  return done;
}

/**
 * CoherencyRemovalDialog for a human owner (03.03, end of turn): remove the first listed offender
 * (the dialog's most-isolated model) of the first pending unit, again and again, until the scoring
 * phase stops waiting. Returns the models removed ("unit/model"); throws on a refusal or after `max`.
 */
export async function resolveCoherencyRemovals(driver: GameDriver, max = 200): Promise<string[]> {
  const removed: string[] = [];
  for (let i = 0; i < max; i++) {
    const sc = (await driver.path('phase_state.scoring')) as Dict | null;
    const pending = (sc?._awaiting_coherency_removal === true ? (sc._coherency_removal_pending ?? []) : []) as Dict[];
    const entry = pending.find((e) => (e.offenders ?? []).length > 0);
    if (entry === undefined) return removed;
    const model = String(entry.offenders[0]);
    // No player, as ScoringController's dialog button (scoring_action_requested): the host stamps the seat.
    const r = await driver.dispatch({ type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: entry.unit_id, model_id: model });
    if (!r.success) throw new Error(`REMOVE_MODEL_FOR_COHERENCY ${entry.unit_id}/${model} refused: ${refusal(r)}`);
    removed.push(`${entry.unit_id}/${model}`);
  }
  throw new Error(`coherency removal still pending after ${max} removals`);
}

/**
 * Move `unitId` by an offset in inches ({dx, dy}: every alive model shifted alike) or to explicit
 * per-model board positions in px ({ [modelId]: [x, y] }).
 */
export async function moveUnitTo(driver: GameDriver, unitId: string, target: { dx: number; dy: number } | Record<string, [number, number]>, o: MoveUnitOptions = {}): Promise<MoveUnitResult> {
  const state = await driver.state();
  const unit = (state.units ?? {})[unitId] as Dict | undefined;
  if (unit === undefined) return { success: false, error: `no unit ${unitId}`, steps: [] };
  const player = Number(unit.owner);
  const steps: MoveUnitResult['steps'] = [];
  const send = async (action: Dict): Promise<DispatchSummary> => {
    const summary = await driver.dispatch(action);
    steps.push({ action, summary });
    return summary;
  };
  const fail = (s: DispatchSummary): MoveUnitResult => ({ success: false, error: refusal(s), steps });
  // (after BEGIN_*: the panel's Reset Move button, so END_MOVEMENT is not held by a half-made move)
  const failAndReset = async (s: DispatchSummary): Promise<MoveUnitResult> => {
    const out = fail(s);
    if (o.resetOnRefusal === false) return out;
    await o.answer?.();
    const r = await send({ type: 'RESET_UNIT_MOVE', actor_unit_id: unitId, player });
    return { ...out, reset: r.success };
  };

  const mode = o.mode ?? 'NORMAL';
  const beginType = mode === 'NORMAL' ? 'BEGIN_NORMAL_MOVE' : mode === 'ADVANCE' ? 'BEGIN_ADVANCE' : 'BEGIN_FALL_BACK';
  const begin = await send({ type: beginType, actor_unit_id: unitId, player });
  if (!begin.success) return fail(begin);
  if ((begin.result as Dict | undefined)?.awaiting_reroll === true) {
    const ans = await send({ type: o.rerollAdvance === true ? 'USE_COMMAND_REROLL' : 'DECLINE_COMMAND_REROLL', actor_unit_id: unitId, player });
    if (!ans.success) return failAndReset(ans);
  }
  await o.answer?.();
  const offset = 'dx' in target && 'dy' in target && typeof target.dx === 'number' ? (target as { dx: number; dy: number }) : null;
  for (const m of (unit.models ?? []) as Dict[]) {
    if (m.alive === false) continue;
    const mid = String(m.id);
    let dest: [number, number] | undefined;
    if (offset !== null) {
      const p = m.position as { x: number; y: number } | null;
      if (p == null) continue;
      dest = [p.x + offset.dx * PX_PER_INCH, p.y + offset.dy * PX_PER_INCH];
    } else dest = (target as Record<string, [number, number]>)[mid];
    if (dest === undefined) continue;
    const s = await send({ type: 'STAGE_MODEL_MOVE', actor_unit_id: unitId, player, payload: { model_id: mid, dest, rotation: 0.0 } });
    if (!s.success) return failAndReset(s);
  }
  if (o.noConfirm === true) return { success: true, steps };
  await o.answer?.();
  const c = await send({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: unitId, player });
  return c.success ? { success: true, steps } : failAndReset(c);
}
