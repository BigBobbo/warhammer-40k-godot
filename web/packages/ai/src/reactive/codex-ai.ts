// Codex AI hooks of the reactive deciders (AI4): the codex-side `ai_pick` /
// `ai_decide` / `ai_kind` / `ai_score` functions AIDecisionMaker reaches
// through `load()` (CustodesKatah, OrkDetachments11e, CustodesDetachments,
// SWDetachments11e, SMDetachmentsA/B, the four codex stratagem dispatchers,
// the datasheet-ability scorers). They are AI heuristics, so they live in the
// AI package as plug-in modules, registered in Godot's call order.
//
// A module that is not ported yet is a GUARD: neutral when none of its offers
// are present (Godot's codex functions return {} / skip then), and throws
// NotPortedError naming the codex owner as soon as an offer it would answer
// shows up — never a guessed answer.

import { NotPortedError } from '../context.ts';
import type { AiContext } from '../context.ts';
import { get, type Dict } from '../gd.ts';
import { CUSTODES_CODEX_AI, custodesAbilityScore, custodesRuleAiDecide, katahAiPick } from './codex/custodes.ts';
import { orkRuleAiDecide } from './codex/orks.ts';
import { smRuleAiDecideA, smRuleAiDecideB, swRuleAiDecide } from './codex/astartes.ts';
import { ORK_CODEX_AI } from './codex/orks-shooting.ts';

/** The codex dispatcher a stratagem belongs to (by its marker effect), with its AI API. */
export interface CodexStratAi {
  aiKind(c: AiContext, strat: Dict): string;
  aiScore(c: AiContext, strat: Dict, player: number, targetUnitId: string, windowId: string, ctx: Dict): number;
}

export interface WindowCodexAi {
  /** CustodesKatah.ai_pick -> {use:false} or a ka'tah use. */
  katahPick(c: AiContext, player: number, windowId: string, offers: readonly Dict[], ctx: Dict): Dict;
  /** CustodesKatah.is_katah_offer */
  isKatahOffer(offer: Dict): boolean;
  /** The free rule choosers in Godot's order: Ork, Custodes, Space Wolves, SM A, SM B. {} = none. */
  ruleDeciders: ReadonlyArray<(c: AiContext, player: number, windowId: string, offers: readonly Dict[], ctx: Dict) => Dict>;
  /** OrkDetachments11e.is_rule_offer (the only filter Godot applies before scoring). */
  isOrkRuleOffer(offer: Dict): boolean;
  /** _codex_for_strat(strat): Ork, Custodes, SW, SM dispatchers by marker effect; null = core / effects-mapped. */
  codexForStrat(strat: Dict): CodexStratAi | null;
  /** Datasheet-ability offer scorer (is_ability offers): Custodes / Ork, then SW, SM B, SM C, SM A overrides. */
  abilityScore(c: AiContext, player: number, sid: string, targetUnitId: string, windowId: string, ctx: Dict): number;
}

const KATAH_PREFIX = 'cus11e_katah_';
const KATAHS = ['conservai', 'calistus', 'salvus', 'dacatarai', 'kaptaris', 'rendax'];

export function isKatahOfferId(sid: string): boolean {
  return sid.startsWith(KATAH_PREFIX) && KATAHS.includes(sid.slice(KATAH_PREFIX.length));
}

export function isKatahOffer(offer: Dict): boolean {
  return String(get(offer, 'kind', '')) === 'katah' || isKatahOfferId(String(get(offer, 'stratagem_id', '')));
}

const sidOf = (o: Dict): string => String(get(o, 'stratagem_id', ''));
const U = 'U (codex / faction & unit abilities)' as const;

/** A not-yet-ported codex rule chooser: neutral unless one of its rule offers (with targets) is present. */
export function guardRuleDecider(name: string, isRuleOffer: (o: Dict) => boolean) {
  return (_c: AiContext, _p: number, windowId: string, offers: readonly Dict[]): Dict => {
    for (const o of offers) {
      if (isRuleOffer(o) && (get(o, 'targets', []) as unknown[]).length > 0) throw new NotPortedError(U, `${name}.ai_decide (${sidOf(o)} in ${windowId}; AI4 codex AI module)`);
    }
    return {};
  };
}

export const ORK_RULE_PREFIX = 'ork11e_rule_';
export const CUS_RULE_PREFIX = 'cus11e_rule_';
export const SW_RULE_PREFIX = 'sw11e_rule_';
export const SM_RULE_PREFIX = 'sm11e_rule_';

/** OrkDetachments11e.is_rule_offer */
export function isOrkRuleOffer(o: Dict): boolean {
  return Boolean(get(o, 'rule', false)) || sidOf(o).startsWith(ORK_RULE_PREFIX);
}

const MARKERS: ReadonlyArray<[string, string]> = [
  ['custom:ork11e', 'OrkCodex11e'],
  ['custom:custodes11e', 'CustodesCodex11e'],
  ['custom:sw11e', 'SWCodex11e'],
  ['custom:sm11e', 'SMCodex11e'],
];

/** The marker effect type of a codex stratagem ('' = none): `handles(strat)` of the four dispatchers. */
export function codexMarker(strat: Dict): string {
  const effects = get(strat, 'effects', []);
  if (!Array.isArray(effects) || effects.length === 0) return '';
  const first = effects[0];
  return first !== null && typeof first === 'object' && !Array.isArray(first) ? String(get(first, 'type', '')) : '';
}

/** Ported codex stratagem AIs by marker (filled by the codex AI modules). */
export const CODEX_STRAT_AI = new Map<string, CodexStratAi>([['custom:ork11e', ORK_CODEX_AI], ['custom:custodes11e', CUSTODES_CODEX_AI]]);
/** Ported ability scorers, tried in order; each returns null when it does not handle the id. */
export const ABILITY_SCORERS: Array<(c: AiContext, player: number, sid: string, tid: string, windowId: string, ctx: Dict) => number | null> = [custodesAbilityScore];
/** Ported ka'tah picker (CustodesKatah.ai_pick). */
export const KATAH_AI: { pick: ((c: AiContext, player: number, windowId: string, offers: readonly Dict[], ctx: Dict) => Dict) | null } = { pick: katahAiPick };
/** Ported rule deciders by Godot module name (replace the guards). */
export const RULE_AI = new Map<string, (c: AiContext, player: number, windowId: string, offers: readonly Dict[], ctx: Dict) => Dict>([
  ['OrkDetachments11e', orkRuleAiDecide],
  ['CustodesDetachments', custodesRuleAiDecide],
  ['SWDetachments11e', swRuleAiDecide],
  ['SMDetachmentsA', smRuleAiDecideA],
  ['SMDetachmentsB', smRuleAiDecideB],
]);

/** The default codex AI: ported modules where registered, guards elsewhere. */
export function defaultWindowCodexAi(): WindowCodexAi {
  const rule = (name: string, isRule: (o: Dict) => boolean) => (c: AiContext, p: number, w: string, offers: readonly Dict[], ctx: Dict): Dict =>
    (RULE_AI.get(name) ?? guardRuleDecider(name, isRule))(c, p, w, offers, ctx);
  return {
    katahPick: (c, player, windowId, offers, ctx) => {
      if (KATAH_AI.pick !== null) return KATAH_AI.pick(c, player, windowId, offers, ctx);
      for (const o of offers) if (isKatahOffer(o)) throw new NotPortedError(U, `CustodesKatah.ai_pick (${sidOf(o)} in ${windowId})`);
      return { use: false };
    },
    isKatahOffer,
    ruleDeciders: [
      rule('OrkDetachments11e', (o) => sidOf(o).startsWith(ORK_RULE_PREFIX)),
      // CustodesDetachments.ai_decide, then CustodesEnhancements.ai_decide (cus11e_rule_enh_ is under the same prefix).
      rule('CustodesDetachments', (o) => Boolean(get(o, 'cus11e_rule', false)) || sidOf(o).startsWith(CUS_RULE_PREFIX)),
      rule('SWDetachments11e', (o) => sidOf(o).startsWith(SW_RULE_PREFIX)),
      rule('SMDetachmentsA', (o) => sidOf(o).startsWith(SM_RULE_PREFIX)),
      rule('SMDetachmentsB', (o) => sidOf(o).startsWith(SM_RULE_PREFIX)),
    ],
    isOrkRuleOffer,
    codexForStrat: (strat) => {
      const marker = codexMarker(strat);
      for (const [m, name] of MARKERS) {
        if (marker !== m) continue;
        const ai = CODEX_STRAT_AI.get(m);
        if (ai !== undefined) return ai;
        throw new NotPortedError(U, `${name}.ai_kind / ai_score (${String(get(strat, 'id', '?'))})`);
      }
      return null;
    },
    abilityScore: (c, player, sid, tid, windowId, ctx) => {
      for (const s of ABILITY_SCORERS) {
        const v = s(c, player, sid, tid, windowId, ctx);
        if (v !== null) return v;
      }
      throw new NotPortedError(U, `datasheet ability ai_score (${sid} in ${windowId})`);
    },
  };
}
