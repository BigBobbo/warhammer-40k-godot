// Orks prompts (session Z1, the Ork codex owner):
//   WAAAGH!          CommandController._setup_waaagh_subsection (CommandController.gd:748-800):
//                    the "WAAAGH!" heading, its 11e description, the "CALL DA WAAAGH!" button
//                    (tooltip "Declare a Waaagh! — all Ork units gain …"), or "DA BOSS IS WATCHIN' —
//                    WAAAGH AGAIN!" when the phase offers the second (Bully Boyz) call.
//   PLANT DA WAAAGH! BANNER  CommandController._setup_plant_waaagh_banner_subsection
//                    (CommandController.gd:802-826): one "Plant Banner: <unit>" button per eligible unit.
//   THROAT SLITTAS   ShootingController._on_throat_slittas_available (ShootingController.gd:4016-4081):
//                    the confirmation dialog "<unit> can use Throat Slittas! …", "Use Throat Slittas" /
//                    "Shoot Normally".
//   Ork cards        faction_ork_* stratagems and ork11e_* ability / detachment-rule offers whose
//                    target carries a secondary pick (MOB MENTALITY, GROT SHIELDS, ROAR OF MORK,
//                    FLYIN' HEADBUTT, …): one option per choice, asked after the card
//                    (Main._on_window_stratagem_selected), as the other codex files do.
// Answers are the engine's own offers (CommandPhase / ShootingPhase availableActions).

import type { Action, EngineContext } from '@w40k/engine/core';
import { orks } from '@w40k/engine/codex';
import type { DecisionRequest, PromptOption } from '../prompt.ts';
import { unitLabel } from '../model.ts';
import type { Dict, State } from '../model.ts';
import type { CodexPrompts } from './index.ts';
import { secondaryOptions } from './index.ts';

export const CALL_WAAAGH = 'CALL_WAAAGH';
export const PLANT_BANNER = 'PLANT_WAAAGH_BANNER';
export const USE_THROAT_SLITTAS = 'USE_THROAT_SLITTAS';
export const DECLINE_THROAT_SLITTAS = 'DECLINE_THROAT_SLITTAS';

/** CommandController.gd:759 (GameConstants.edition >= 11). */
export const WAAAGH_TEXT = 'Once per battle. All Ork units with the Waaagh! ability are riled up until the end of the next turn: 5+ invulnerable save, ranged attacks have [ASSAULT], advancing does not prevent charging.';
/** CommandController.gd:812. */
export const BANNER_TEXT = 'Once per battle per unit. Grants Waaagh! effects, 4+ invuln, OC 5.';

const playerOf = (state: State, a: Dict | undefined): number => Number(a?.player ?? state.meta?.active_player ?? 0);

/**
 * Godot's WAAAGH! / banner blocks are Command-panel buttons, not modals: the player who does not press them just ends
 * the phase. Here they are prompts (panel: queued after the modal GuardDialog / Condemn / relic popups), so they take a
 * seat-local "Not now" that only closes the prompt (no engine action; HUD __UI_CANCEL__) — the board's own WAAAGH!
 * section (board interact.ts #orkCommandHtml) keeps the button for the rest of the phase. Keyed per battle round: the
 * next Command phase asks again, as Godot's panel shows the button again (tutorial gap #12, T7).
 */
const NOT_NOW: PromptOption = { id: 'not_now', label: 'Not now', tone: 'decline', action: { type: '__UI_CANCEL__' } as Action };
const roundOf = (state: State): number => Number(state.meta?.battle_round ?? 0);

/** The WAAAGH! block (CommandController.gd:748-800); null when the phase offers no CALL_WAAAGH. */
function waaaghRequest(state: State, offers: readonly Dict[]): DecisionRequest | null {
  const a = offers.find((o) => o.type === CALL_WAAAGH);
  if (a === undefined) return null;
  const player = playerOf(state, a);
  // The phase offers CALL_WAAAGH for the first call, or for Da Boss Is Watchin's second one once the first is spent.
  const first = orks.orkArmyRules.isWaaaghAvailable(state, player);
  const option: PromptOption = first
    ? { id: 'waaagh', label: 'CALL DA WAAAGH!', detail: `Declare a Waaagh! — all Ork units gain ${orks.orkArmyRules.waaaghEffectsSummary()}`, tone: 'primary', action: a as Action }
    : { id: 'waaagh:boss', label: "DA BOSS IS WATCHIN' — WAAAGH AGAIN!", detail: 'Bully Boyz: call a Waaagh! a second time this battle — only Warboss, Nobz and Meganobz units gain the effects', tone: 'primary', action: a as Action };
  return { key: `codex:ork:waaagh:${player}:${roundOf(state)}`, dialog: 'OrkWaaaghBox', variant: 'choose', player, title: 'WAAAGH!', body: WAAAGH_TEXT, options: [option], decline: NOT_NOW, panel: true };
}

/** The PLANT DA WAAAGH! BANNER block (CommandController.gd:802-826): one button per eligible unit. */
function bannerRequest(state: State, offers: readonly Dict[]): DecisionRequest | null {
  const mine = offers.filter((o) => o.type === PLANT_BANNER);
  if (mine.length === 0) return null;
  const player = playerOf(state, mine[0]);
  const options: PromptOption[] = mine.map((a) => {
    const uid = String(a.unit_id ?? '');
    const name = String(state.units?.[uid]?.meta?.name ?? uid);
    return { id: `banner:${uid}`, label: `Plant Banner: ${name}`, detail: `Plant the Waaagh! Banner with ${name}`, tone: 'primary', highlight: [uid], action: a as Action };
  });
  return { key: `codex:ork:banner:${player}:${roundOf(state)}`, dialog: 'OrkPlantBannerBox', variant: 'choose', player, title: 'PLANT DA WAAAGH! BANNER', body: BANNER_TEXT, options, decline: NOT_NOW, panel: true };
}

/** The Throat Slittas text (ShootingController.gd:4040-4054) for the targets within 9" (ShootingPhase._get_throat_slittas_targets). */
export function throatSlittasText(state: State, unitId: string): string {
  const unitName = String(state.units?.[unitId]?.meta?.display_name ?? state.units?.[unitId]?.meta?.name ?? unitId);
  let targets = '';
  let total = 0;
  for (const t of orks.orkShootingPhase.throatSlittasTargets(state, unitId)) {
    const n = Number(t.models_in_range ?? 0);
    total += n;
    targets += `  ${String(t.target_name ?? '?')}: ${n} ${n === 1 ? 'model' : 'models'} in range\n`;
  }
  return `${unitName} can use Throat Slittas!\n\nRoll ${total} dice (1 per model in range), 5+ = mortal wound.\nUnit cannot shoot this phase if used.\n\n${targets}\nUse Throat Slittas?`;
}

/** The Throat Slittas confirmation (ShootingController.gd:4036-4081): "Use Throat Slittas" / "Shoot Normally". */
function throatSlittasRequest(state: State, offers: readonly Dict[]): DecisionRequest | null {
  const use = offers.find((o) => o.type === USE_THROAT_SLITTAS);
  if (use === undefined) return null;
  const uid = String(use.actor_unit_id ?? '');
  const decline = offers.find((o) => o.type === DECLINE_THROAT_SLITTAS && String(o.actor_unit_id ?? '') === uid);
  const player = Number(use.player ?? state.units?.[uid]?.owner ?? state.meta?.active_player ?? 0);
  return {
    key: `codex:ork:throat_slittas:${uid}`,
    dialog: 'OrkThroatSlittasDialog',
    variant: 'confirm',
    player,
    title: 'Throat Slittas',
    body: throatSlittasText(state, uid),
    options: [{ id: 'throat_slittas', label: 'Use Throat Slittas', tone: 'primary', highlight: [uid], group: unitLabel(state, uid), action: { ...use, player } as Action }],
    decline: decline === undefined ? undefined : { id: 'throat_slittas:decline', label: 'Shoot Normally', tone: 'decline', action: { ...decline, player } as Action },
  };
}

/** Ork card ids: the codex stratagems (faction_ork_*) and the ability / detachment-rule offers (ork11e_*). */
export const isOrkCard = (stratagemId: string): boolean => stratagemId.startsWith('faction_ork_') || stratagemId.startsWith('ork11e_');

export const ORKS_PROMPTS: CodexPrompts = {
  faction: 'Orks',
  offerOptions: (a) => (isOrkCard(String(a.offer.stratagem_id ?? '')) ? secondaryOptions(a) : null),
  consumes: [CALL_WAAAGH, PLANT_BANNER, USE_THROAT_SLITTAS, DECLINE_THROAT_SLITTAS],
  phaseRequests(_ctx: EngineContext, state, offers) {
    return [waaaghRequest(state, offers), bannerRequest(state, offers), throatSlittasRequest(state, offers)].filter((r): r is DecisionRequest => r !== null);
  },
};
