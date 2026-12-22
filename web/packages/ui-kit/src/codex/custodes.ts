// Adeptus Custodes prompts (session Z3b). Ka'tah stance cards, the Custodes rule /
// enhancement / ability cards and their secondary picks (Huntress' Eye, Sword of the
// Throne, Purity of Execution, …) are StratagemDialog cards: the core window prompt
// renders them (cost label "KA'TAH" / FREE / the ability's text — StratagemDialog.gd:
// 549-557; secondary choices as context.secondary_id — Main.gd:16420-16446).
// Codex-only phase actions get their own prompts here:
//   UNLEASH THE LIONS        CommandPhase USE_UNLEASH_THE_LIONS rows (CommandPhase.gd:672-702):
//                            split an Allarus / Aquilon unit into single-model units (1 CP).
//   CUS11E_SELECT_*_UNIT     the Custodes unit pick before an ingress / pile-in / consolidation
//                            (Main.gd:3109, FightController.gd:2798, :2974, :2984).
// SWEEPING_ADVANCE / DECLINE_SWEEPING_ADVANCE is SweepingAdvanceDialog in the core dialog table.

import type { Action } from '@w40k/engine/core';
import type { DecisionRequest, PromptOption } from '../prompt.ts';
import { unitLabel } from '../model.ts';
import type { Dict, State } from '../model.ts';
import type { CodexPrompts } from './index.ts';
import { secondaryOptions } from './index.ts';

export const UNLEASH = 'USE_UNLEASH_THE_LIONS';
export const SELECT_UNIT: { readonly [type: string]: string } = {
  CUS11E_SELECT_INGRESS_UNIT: 'Choose the unit to arrive',
  CUS11E_SELECT_PILE_IN_UNIT: 'Choose the unit to pile in',
  CUS11E_SELECT_CONSOLIDATION_UNIT: 'Choose the unit to consolidate',
};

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
  consumes: [UNLEASH, ...Object.keys(SELECT_UNIT)],
  phaseRequests(_ctx, state, offers) {
    const out: DecisionRequest[] = [];
    const utl = offers.filter((a) => a.type === UNLEASH);
    if (utl.length > 0) out.push(choose(state, 'unleash', 'UnleashTheLions', 'UNLEASH THE LIONS', 'Lions of the Emperor (1 CP): split an Allarus / Aquilon unit into single-model units.', utl));
    for (const [type, title] of Object.entries(SELECT_UNIT)) {
      const rows = offers.filter((a) => a.type === type);
      if (rows.length > 0) out.push(choose(state, type.toLowerCase(), type, title, 'Codex: Adeptus Custodes', rows));
    }
    return out;
  },
};
