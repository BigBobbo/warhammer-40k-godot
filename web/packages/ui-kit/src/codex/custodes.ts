// Adeptus Custodes prompts (session Z3b). Ka'tah stance cards, the Custodes rule /
// enhancement / ability cards and their secondary picks (Huntress' Eye, Sword of the
// Throne, Purity of Execution, …) are StratagemDialog cards: the core window prompt
// renders them (cost label "KA'TAH" / FREE / the ability's text — StratagemDialog.gd:
// 549-557; secondary choices as context.secondary_id — Main.gd:16420-16446).
// Codex-only phase actions get their own prompts here:
//   UNLEASH THE LIONS        CommandPhase USE_UNLEASH_THE_LIONS rows (CommandPhase.gd:672-702):
//                            split an Allarus / Aquilon unit into single-model units (1 CP).
// The CUS11E_SELECT_*_UNIT actions are not choices Godot offers: the host routes one
// itself when the player starts a Custodes unit's ingress / pile-in / consolidation and
// the owner has a stratagem for that window (Main._cus11e_route_ingress_selection,
// Main.gd:3097-3112; FightController._cus11e_route_step_unit, FightController.gd:2984-
// 2992) — custodesStepRoute below. The window it may open is a StratagemDialog (core).
// SWEEPING_ADVANCE / DECLINE_SWEEPING_ADVANCE is SweepingAdvanceDialog in the core dialog table.

import type { Action, EngineContext } from '@w40k/engine/core';
import { Phase } from '@w40k/engine/state';
import type { DecisionRequest, PromptOption } from '../prompt.ts';
import { unitLabel } from '../model.ts';
import type { Dict, State } from '../model.ts';
import type { CodexPrompts } from './index.ts';
import { secondaryOptions } from './index.ts';

export const UNLEASH = 'USE_UNLEASH_THE_LIONS';

export type CustodesStep = 'ingress' | 'pile_in' | 'consolidate';

/** step -> [routed action, window, Godot scripts whose player_has_window_stratagem is asked]. */
export const STEP_ROUTES: { readonly [k in CustodesStep]: readonly [string, string, readonly string[]] } = {
  // Main.gd:3104: CustodesCodex11e only.
  ingress: ['CUS11E_SELECT_INGRESS_UNIT', 'unit_selected_to_ingress', ['CustodesCodex11e']],
  // FightController.gd:2987-2988: CustodesCodex11e, or SMCodex11e (TACTICAL FOCUS rides the same windows).
  pile_in: ['CUS11E_SELECT_PILE_IN_UNIT', 'unit_selected_to_pile_in', ['CustodesCodex11e', 'SMCodex11e']],
  consolidate: ['CUS11E_SELECT_CONSOLIDATION_UNIT', 'unit_selected_to_consolidate', ['CustodesCodex11e', 'SMCodex11e']],
};

/**
 * The action a host routes BEFORE starting `unitId`'s ingress placement / pile-in /
 * consolidation (so the unit_selected_to_* stratagem window can open first), or null to
 * start the move at once. Godot does not check CP here: when no card is affordable the
 * engine opens no window and answers *_unit_ready at once. Ingress asks once per unit
 * per phase (MovementPhase._cus11e_ingress_asked, Main.gd:3101).
 */
export function custodesStepRoute(ctx: EngineContext, state: State, step: CustodesStep, unitId: string): Action | null {
  const [type, windowId, scripts] = STEP_ROUTES[step];
  if (step === 'ingress') {
    if (Number(state.meta?.phase) !== Phase.MOVEMENT) return null;
    const asked = state.phase_state?.movement?._cus11e_ingress_asked;
    if (asked !== null && typeof asked === 'object' && Object.prototype.hasOwnProperty.call(asked, unitId)) return null;
  }
  const owner = Number(state.units?.[unitId]?.owner ?? 0);
  if (!ctx.codex.anyOf('player_has_window_stratagem', scripts, { ctx, state }, owner, windowId)) return null;
  return { type, unit_id: unitId, player: owner };
}

function choose(state: State, key: string, dialog: string, title: string, body: string, offers: readonly Dict[]): DecisionRequest {
  const player = Number(offers[0].player ?? state.meta?.active_player ?? 0);
  const options: PromptOption[] = offers.map((a, i) => {
    const uid = String(a.unit_id ?? '');
    return { id: `${dialog}:${i}`, label: String(a.description ?? (uid ? unitLabel(state, uid) : String(a.type))), tone: 'primary', highlight: uid ? [uid] : [], group: uid ? unitLabel(state, uid) : undefined, action: a as Action };
  });
  return { key: `codex:cus:${key}:${player}`, dialog, variant: 'choose', player, title, body, options };
}

export const CUSTODES_PROMPTS: CodexPrompts = {
  faction: 'Adeptus Custodes',
  // cus11e_* cards with a secondary pick (Huntress' Eye, Sword of the Throne, High King of Fenris, Howlmaw, …).
  offerOptions: (a) => (String(a.offer.stratagem_id ?? '').startsWith('cus11e_') ? secondaryOptions(a) : null),
  consumes: [UNLEASH],
  phaseRequests(_ctx, state, offers) {
    const out: DecisionRequest[] = [];
    const utl = offers.filter((a) => a.type === UNLEASH);
    if (utl.length > 0) out.push(choose(state, 'unleash', 'UnleashTheLions', 'UNLEASH THE LIONS', 'Lions of the Emperor (1 CP): split an Allarus / Aquilon unit into single-model units.', utl));
    return out;
  },
};
