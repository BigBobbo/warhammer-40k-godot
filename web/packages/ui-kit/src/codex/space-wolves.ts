// Space Wolves / Combat Doctrines prompts (session Z3b):
//   COMBAT DOCTRINES  SWArmyRules11e.build_command_ui (SWArmyRules11e.gd:373-427,
//                     the Command panel's SW11eDoctrinesBox): one button per doctrine
//                     ("ASSAULT DOCTRINE", "(Assault Mastery)" / "(Codex Discipline)" on a
//                     second selection), the status line, "No doctrine this turn".
//                     Shared by Space Marines armies (the same SWArmyRules11e block).
//   HOWLING ONSLAUGHT SWDetachments11e.build_command_ui (SWDetachments11e.gd:277-300).
//   UNIT SPLITS       FormationsDeclarationDialog._build_sw11e_split_section
//                     (FormationsDeclarationDialog.gd:168-206): the SW11E_SPLIT_UNIT rows,
//                     "Grey Hunters (10 models) — Old Greymanes", first in the form.
// Answers are the engine's own offers (commandAvailableActions -> command_actions hooks).

import type { Action, EngineContext } from '@w40k/engine/core';
import { astartesCommon, astartesDoctrines as AR, SW_DISPLAY, swSplitKind } from '@w40k/engine/codex';
import type { DecisionRequest, PromptOption } from '../prompt.ts';
import { unitLabel } from '../model.ts';
import type { Dict, State } from '../model.ts';
import type { CodexPrompts } from './index.ts';
import { secondaryOptions } from './index.ts';

const DOCTRINE_LABELS = astartesCommon.DOCTRINE_LABELS;

export const SELECT = 'SELECT_COMBAT_DOCTRINE';
export const SKIP = 'SKIP_COMBAT_DOCTRINE';
export const HOWLING = 'USE_HOWLING_ONSLAUGHT';

/** The status line of the doctrines block (SWArmyRules11e.gd:384-396). */
export function doctrineStatus(state: State, player: number): string {
  const active = AR.armyDoctrine(state, player);
  if (active !== '') return `Active: ${DOCTRINE_LABELS[active]} — ${AR.DOCTRINE_SHORT[active]} (until your next Command phase)`;
  if (AR.decidedThisCommandPhase(state, player)) return 'No doctrine selected this turn';
  return `Select one doctrine for your units with Combat Doctrines (each once per battle${AR.hasCodexDiscipline(state, player) ? '; Codex Discipline: one may be selected twice' : ''}).`;
}

/** A doctrine button's text (SWArmyRules11e.gd:405-409). */
export function doctrineButtonText(ctx: EngineContext, state: State, player: number, d: string): string {
  const env = { ctx, state };
  const used = AR.timesUsed(state, player, d);
  let extra = AR.doctrineExtraSource(env, player, d);
  if (extra === '' || used >= 2) extra = AR.hasCodexDiscipline(state, player) ? 'Codex Discipline' : extra;
  const suffix = used >= AR.doctrineLimit(env, player, d) ? '  (used)' : used >= 1 ? `  (${extra})` : '';
  return `${String(DOCTRINE_LABELS[d]).toUpperCase()}${suffix}`;
}

function doctrinesRequest(ctx: EngineContext, state: State, offers: readonly Dict[]): DecisionRequest | null {
  const sel = offers.filter((a) => a.type === SELECT);
  const skip = offers.find((a) => a.type === SKIP);
  if (sel.length === 0 && skip === undefined) return null;
  const player = Number((sel[0] ?? skip)!.player ?? state.meta?.active_player ?? 0);
  const options: PromptOption[] = sel.map((a) => {
    const d = String(a.doctrine_key ?? '');
    return { id: `doctrine:${d}`, label: doctrineButtonText(ctx, state, player, d), detail: AR.DOCTRINE_TEXT[d], tone: 'primary', group: 'COMBAT DOCTRINES', action: a as Action };
  });
  return {
    key: `codex:sw:doctrines:${player}`,
    dialog: 'SW11eDoctrinesBox',
    variant: 'choose',
    player,
    title: 'COMBAT DOCTRINES',
    body: doctrineStatus(state, player),
    options,
    decline: skip === undefined ? undefined : { id: 'doctrine:skip', label: 'No doctrine this turn', tone: 'decline', action: skip as Action },
  };
}

function howlingRequest(state: State, offers: readonly Dict[]): DecisionRequest | null {
  const a = offers.find((o) => o.type === HOWLING);
  if (a === undefined) return null;
  const player = Number(a.player ?? state.meta?.active_player ?? 0);
  return {
    key: `codex:sw:howling:${player}`,
    dialog: 'SW11eHowlingOnslaughtButton',
    variant: 'choose',
    player,
    title: 'HOWLING ONSLAUGHT (Logan Grimnar)',
    body: 'Once per battle: friendly ADEPTUS ASTARTES MONSTER / VEHICLE units benefit from the Master of Wolves rule until the start of your next Command phase.',
    options: [{ id: 'howling', label: 'HOWLING ONSLAUGHT (Logan Grimnar)', detail: String(a.description ?? ''), tone: 'primary', action: a as Action }],
  };
}

export const SPLIT = 'SW11E_SPLIT_UNIT';
export const SPLIT_GROUP = 'UNIT SPLITS (SPACE WOLVES)';
export const SPLIT_TEXT = 'Old Greymanes / Let Loose the Wolves: split a unit into two. Split first — the form is rebuilt with the new units.';

/** A split row (FormationsDeclarationDialog.gd:190-204): "<unit> (<n> models) — <ability>", button "Split". */
export function splitOption(state: State, option: PromptOption): PromptOption {
  const uid = String(option.action.unit_id ?? '');
  const n = Array.isArray(state.units?.[uid]?.models) ? state.units[uid].models.length : 0;
  const kind = swSplitKind(state, uid);
  return { ...option, label: `Split — ${unitLabel(state, uid)} (${n} models) — ${SW_DISPLAY[kind] ?? kind}`, detail: SPLIT_TEXT, group: SPLIT_GROUP, highlight: [uid] };
}

export const SPACE_WOLVES_PROMPTS: CodexPrompts = {
  faction: 'Space Wolves',
  // sw11e_* cards with a secondary pick (Huntress' Eye, Sword of the Throne, High King of Fenris, Howlmaw, …).
  offerOptions: (a) => (String(a.offer.stratagem_id ?? '').startsWith('sw11e_') ? secondaryOptions(a) : null),
  consumes: [SELECT, SKIP, HOWLING],
  formationOption: (state, o) => (o.action.type === SPLIT ? splitOption(state, o) : null),
  phaseRequests(ctx, state, offers) {
    return [doctrinesRequest(ctx, state, offers), howlingRequest(state, offers)].filter((r): r is DecisionRequest => r !== null);
  },
};
