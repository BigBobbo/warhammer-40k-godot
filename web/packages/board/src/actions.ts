// What the engine says can be done now (Godot BasePhase.get_available_actions),
// for the select-unit panel. A phase handler that carries `availableActions`
// (MovementPhase on Y3's branch) is used first; else the exported per-phase
// functions the engine has today; else "not available" (SHOOTING / FIGHT until
// Y4 / Y6 land, MOVEMENT until Y3 lands).

import type { EngineContext } from '@w40k/engine/engine';
import { commandAvailableActions } from '@w40k/engine/phases/command';
import { chargeAvailableActions } from '@w40k/engine/phases/charge';
import { scoringAvailableActions } from '@w40k/engine/phases/scoring';
import { deploymentAvailableActions, firstTurnAvailableActions, formationsAvailableActions, rollOffAvailableActions } from '@w40k/engine/phases/setup';
import { PHASE_NAMES } from './bundle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Dict = { [key: string]: any };
type Lister = (ctx: EngineContext, state: Dict) => Dict[];

const BY_PHASE: { [phase: number]: Lister } = {
  0: (ctx, s) => formationsAvailableActions(ctx, s as never),
  1: (_ctx, s) => deploymentAvailableActions(s as never),
  3: (_ctx, s) => rollOffAvailableActions(s as never),
  6: (ctx, s) => commandAvailableActions(ctx, s as never),
  9: (ctx, s) => chargeAvailableActions(ctx, s as never),
  11: (ctx, s) => scoringAvailableActions(ctx, s as never),
  13: (_ctx, s) => firstTurnAvailableActions(s as never),
};

export interface AvailableActions {
  phase: number;
  phaseName: string;
  /** False: the engine has no availableActions for this phase yet. */
  available: boolean;
  via: 'handler' | 'engine' | 'none';
  actions: Dict[];
}

/** The engine's available actions in the current phase. */
export function availableActionsFor(ctx: EngineContext, state: Dict): AvailableActions {
  const phase = Number(state.meta?.phase ?? -1);
  const phaseName = PHASE_NAMES[phase] ?? `phase ${phase}`;
  const h = ctx.registry.get(phase) as unknown as { availableActions?: Lister; actionTypes: ReadonlySet<string> } | undefined;
  if (h && typeof h.availableActions === 'function') return { phase, phaseName, available: true, via: 'handler', actions: withStagedEndMovement(ctx, state, phase, h.availableActions(ctx, state)) };
  const f = BY_PHASE[phase];
  if (f) return { phase, phaseName, available: true, via: 'engine', actions: f(ctx, state) };
  // No list for this phase in the engine (a handler without availableActions):
  // at least the phase's END_* actions the handler accepts now, so a game can move on.
  const ends = h ? [...h.actionTypes].filter((t) => /^END_/.test(t)).map((t) => ({ type: t, description: `${t} (fallback: the engine lists no actions for ${phaseName})` })).filter((a) => validNow(ctx, state, a)) : [];
  return { phase, phaseName, available: false, via: 'none', actions: ends };
}

/**
 * Main's End Movement button stays up while units hold staged moves (STAGE_MODEL_MOVE not yet ended with "End This
 * Unit's Move"): pressing it auto-confirms them first (MovementController._auto_confirm_all_pending_moves, the
 * board's run()). The engine lists END_MOVEMENT only once no move is open, so it is added here when every unfinished
 * move is such a staged move and the engine accepts its CONFIRM_UNIT_MOVE now. A move begun with nothing staged still
 * hides it (Godot: "active moves that need to be confirmed or reset").
 */
function withStagedEndMovement(ctx: EngineContext, state: Dict, phase: number, actions: Dict[]): Dict[] {
  if (phase !== 7 || actions.some((a) => a.type === 'END_MOVEMENT')) return actions;
  const am = (state.phase_state?.movement?.active_moves ?? {}) as Dict;
  const units = (state.units ?? {}) as Dict;
  const open = new Set<string>();
  for (const id of Object.keys(am)) if (!units[id]?.flags?.moved) open.add(id);
  for (const [id, u] of Object.entries(units)) if ((u as Dict)?.flags?.movement_active && !(u as Dict)?.flags?.moved) open.add(id);
  if (open.size === 0) return actions;
  for (const id of open) {
    const md = am[id] as Dict | undefined;
    const staged = !!md && md.completed !== true && ((Array.isArray(md.staged_moves) && md.staged_moves.length > 0) || (Array.isArray(md.model_moves) && md.model_moves.length > 0));
    if (!staged || !validNow(ctx, state, { type: 'CONFIRM_UNIT_MOVE', actor_unit_id: id, payload: {} })) return actions;
  }
  return [...actions, { type: 'END_MOVEMENT', description: 'End Movement Phase' }];
}

function validNow(ctx: EngineContext, state: Dict, a: Dict): boolean {
  try {
    return (ctx.registry.get(Number(state.meta?.phase ?? -1)) as unknown as { validate(c: EngineContext, s: Dict, x: Dict): { valid: boolean } }).validate(ctx, state, a).valid;
  } catch {
    return false;
  }
}

/** The unit an available action is about (unit_id / actor_unit_id / payload.unit_id), or ''. */
export function actionUnit(a: Dict): string {
  return String(a.unit_id ?? a.actor_unit_id ?? a.payload?.unit_id ?? a.payload?.actor_unit_id ?? '');
}

/** The actions about `unitId`. */
export function actionsForUnit(actions: Dict[], unitId: string): Dict[] {
  return actions.filter((a) => actionUnit(a) === unitId);
}

/**
 * A button's text, as a player reads it: the engine's description (Godot's panels label their buttons, never with
 * the action id), else the action type in words ("SKIP_UNIT" -> "Skip unit"). The type stays on data-action-type.
 */
export function describeAction(a: Dict): string {
  const d = a.description ?? a.label ?? a.name;
  if (d !== undefined && d !== null && String(d) !== '') return String(d);
  const t = String(a.type ?? '').toLowerCase().replace(/_/g, ' ').trim();
  return t === '' ? '?' : t.charAt(0).toUpperCase() + t.slice(1);
}
