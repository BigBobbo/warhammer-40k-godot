// Codex: Space Marines prompts (session Z5).
//   FORMATION GRANTS  FormationsDeclarationDialog._build_sm11e_grant_section
//                     (FormationsDeclarationDialog.gd:222-280): THUNDERHAWK INSERTION
//                     (Marneus Calgar) / CEREBREX LOGIC ENGINE (Caanok Var). Godot shows one
//                     row per holder and ability — "<Ability> (<holder>): select …" — with a
//                     unit picker and Apply; here the picker's units are the row's options
//                     (one SM11E_FORMATION_GRANT offer each), first in the form under the
//                     section heading "CODEX: SPACE MARINES — BATTLE FORMATIONS ABILITIES".
//   CARDS             the SM detachment-rule / enhancement cards (sm11e_rule_*: Shadow
//                     Masters, Combined Deployment, Auspex Triangulation, Damocles-class
//                     Uplink, …) and datasheet ability cards (sm11e_ab_*) are StratagemDialog
//                     cards. Their buttons follow StratagemDialog._create_window_offer_card
//                     (StratagemDialog.gd:578-645): a plain "Use on <unit>" unless the target
//                     requires a variant, one button per variant ("<variant>" for a free rule /
//                     ability card, "<variant> (N CP)" otherwise, "Upgrade on …" beside a plain
//                     use), each followed by the secondary unit / objective pick when the target
//                     has one (Main._on_window_stratagem_selected, Main.gd:16420-16446).
// SM Combat Doctrines are the shared Astartes block (./space-wolves.ts doctrines prompt).

import { smAbilitiesC } from '@w40k/engine/codex';
import type { PromptOption } from '../prompt.ts';
import { unitLabel } from '../model.ts';
import type { Dict, State } from '../model.ts';
import type { CodexPrompts, OfferArgs } from './index.ts';

export const GRANT = 'SM11E_FORMATION_GRANT';
/** FormationsDeclarationDialog.gd:236 section heading. */
export const GRANT_SECTION = 'CODEX: SPACE MARINES — BATTLE FORMATIONS ABILITIES';

/** The row text after the holder (FormationsDeclarationDialog.gd:248-249). */
export function grantInstruction(slug: string): string {
  return slug === 'thunderhawk_insertion' ? 'select a GRAVIS/PHOBOS/TACTICUS unit — it has Deep Strike' : 'select an INFANTRY unit — it has Scouts 6"';
}

/** One candidate of a grant row: group "<Ability> (<holder>): <instruction>", label the unit (the picker item). */
export function grantOption(state: State, option: PromptOption): PromptOption {
  const a = option.action as Dict;
  const holder = String(a.holder_id ?? '');
  const slug = String(a.slug ?? '');
  const uid = String(a.unit_id ?? '');
  return {
    ...option,
    id: `sm11e-grant:${holder}:${slug}:${uid}`,
    label: unitLabel(state, uid),
    detail: GRANT_SECTION,
    group: `${smAbilitiesC.display(slug)} (${unitLabel(state, holder)}): ${grantInstruction(slug)}`,
    highlight: [uid, holder],
  };
}

/** StratagemDialog.variant_display_label (StratagemDialog.gd:114): a leading "+N CP:" is dropped. */
export function variantDisplayLabel(label: string): string {
  const out = label.replace(/^\s*\+\s*\d+\s*CP\s*:\s*/, '').trim();
  return out !== '' ? out : label;
}

/** The buttons of one SM card target, then the secondary pick of each (see the header). */
export function smCardOptions(a: OfferArgs): PromptOption[] {
  const { state, offer, target: t } = a;
  const uid = String(t.unit_id ?? '');
  const label = String(t.label ?? (uid !== '' ? unitLabel(state, uid) : 'Use'));
  const variants = ((t.variants ?? []) as Dict[]).filter((v) => String(v.id ?? '') !== '');
  const variantOnly = t.require_variant === true && ((t.variants ?? []) as Dict[]).length > 0;
  const hasUpgrade = !variantOnly && ((t.variants ?? []) as Dict[]).length > 0;
  const free = offer.is_ability === true || offer.rule === true;
  const cp = Number(offer.cp_cost ?? 1);
  const buttons: Array<[string, string]> = [];
  if (!variantOnly) buttons.push(['', `${uid !== '' ? `Use on ${label}` : 'Use'}${hasUpgrade ? ` (${cp} CP)` : ''}`]);
  for (const v of variants) {
    const vCost = Number(v.cp_cost ?? offer.cp_cost ?? 1);
    const text = variantDisplayLabel(String(v.label ?? v.id));
    if (hasUpgrade) buttons.push([String(v.id), uid !== '' ? `Upgrade on ${label} (${vCost} CP): ${text}` : `Upgrade (${vCost} CP): ${text}`]);
    else if (free) buttons.push([String(v.id), text]);
    else buttons.push([String(v.id), `${text} (${vCost} CP)`]);
  }
  const sec = t.secondary !== null && typeof t.secondary === 'object' ? (((t.secondary as Dict).options ?? []) as Dict[]) : [];
  const out: PromptOption[] = [];
  for (const [vid, text] of buttons) {
    if (sec.length === 0) out.push(a.make(vid, text));
    else for (const o of sec) out.push(a.make(vid, `${text} → ${String(o.label ?? o.id ?? '')}`, o));
  }
  return out;
}

export const SPACE_MARINES_PROMPTS: CodexPrompts = {
  faction: 'Space Marines',
  offerOptions: (a) => (String(a.offer.stratagem_id ?? '').startsWith('sm11e_') ? smCardOptions(a) : null),
  formationOption: (state, o) => (o.action.type === GRANT ? grantOption(state, o) : null),
};
