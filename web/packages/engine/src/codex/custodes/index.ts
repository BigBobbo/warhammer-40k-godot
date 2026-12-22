// Codex: Adeptus Custodes (11e): the hook implementations ported so far,
// registered on a CodexHooks registry (ctx.codex) in Godot's call order.
// Coverage: everything the game runs from its start through the first Command
// phase entry, plus the setup-phase queries:
//   CustodesAbilities.on_phase_transition   (:752-809)  expiry / Sweeping Advance
//   CustodesKatah.on_phase_exit             (:268-281)  phase-scoped ka'tah flags
//   CustodesDetachments.on_phase_end        (:1201-1219) + CustodesEnhancements.on_phase_end (:1223-1233)
//   CustodesKatah.warlord_block_reason      (:599-610)  Anathema Psykana
//   CustodesKatah.player_detachments        (:615-617)
// Not yet: the Command phase (Martial Ka'tah readied step, Aquila Commander,
// FactionAbilityManager), Superior Creation, start-of-phase windows, combat hooks.

import type { Change } from '../../core/diff.ts';
import { playerDetachments } from '../../data/army/army-detachments.ts';
import { unported } from '../../phases/unported.ts';
import { ledgerClearDiffs } from '../ledgers.ts';
import type { CodexHooks } from '../hooks.ts';
import { PH, activePlayer, attachedGroupIds, gbool, gint, gstr, hasKeyword, headId, inPlaceDiffs, isOnBattlefieldPlaced, removeFlagDiffs, units } from '../common.ts';
import type { Dict } from '../common.ts';
import { ABILITY_NAMES } from './names.ts';

export * from './names.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

// --- CustodesAbilities names (:152-187) ---------------------------------------

/** CustodesAbilities.fold: lower case, apostrophes and a trailing "(…)" dropped, other non-alphanumerics -> one space, stripped. */
export function fold(name: string): string {
  let s = name.trim();
  const p = s.indexOf('(');
  if (p > 0) s = s.slice(0, p);
  s = s.toLowerCase().replace(/\u2019/g, '').replace(/\u2018/g, '').replace(/'/g, '');
  let out = '';
  for (const c of s) {
    const code = c.codePointAt(0)!;
    out += (code >= 97 && code <= 122) || (code >= 48 && code <= 57) ? c : ' ';
  }
  while (out.includes('  ')) out = out.replace(/ {2}/g, ' ');
  return out.trim();
}

/** CustodesAbilities.has: the unit's datasheet carries ability `slug`. */
export function has(u: Dict, slug: string): boolean {
  const want = ABILITY_NAMES[slug] ?? '';
  if (want === '' || !isDict(u) || Object.keys(u).length === 0) return false;
  for (const ab of dictOr(u.meta).abilities ?? []) {
    const n = typeof ab === 'string' ? ab : isDict(ab) ? gstr(ab.name ?? '') : '';
    if (fold(n) === want) return true;
  }
  return false;
}

// --- CustodesAbilities.on_phase_transition (:756-809) ----------------------------

export const F_MOMENT_SHACKLE = 'cus11e_ab_moment_shackle';
export const F_DETECTED = 'cus11e_ab_detected';
export const F_FIREBOMBED = 'cus11e_ab_firebombed';
export const F_MUST_INGRESS = 'cus11e_ab_must_ingress';
export const F_NO_CHARGE = 'cus11e_ab_no_charge';
export const F_DROPSHIP = 'cus11e_ab_dropship';
export const F_FIGHT_ELIGIBLE = 'cus11e_ab_fight_eligible';

const PHASE_SCOPED = [F_MOMENT_SHACKLE, F_DETECTED, F_MUST_INGRESS];
const END_OF_TURN = [F_NO_CHARGE, F_DROPSHIP];

/** In place on `work` (state with a private copy of units). */
export function abilitiesOnPhaseTransitionInPlace(work: Dict, oldPhase: number, newPhase: number): void {
  const all = units(work);
  const active = activePlayer(work);
  for (const uid of Object.keys(all)) {
    const flags = dictOr(dictOr(all[uid]).flags);
    if (Object.keys(flags).length === 0) continue;
    for (const f of PHASE_SCOPED) delete flags[f];
    if (oldPhase === PH.FIGHT) delete flags[F_FIGHT_ELIGIBLE];
    if (newPhase === PH.COMMAND) {
      for (const f of END_OF_TURN) delete flags[f];
      const fb = flags[F_FIREBOMBED];
      if (isDict(fb)) {
        if (gint(fb.player, 0) === active) fb.armed = true;
        else if (gbool(fb.armed ?? false)) delete flags[F_FIREBOMBED];
      }
    }
  }
  // Sweeping Advance: who is eligible to fight at the start of the Fight phase.
  if (newPhase === PH.FIGHT) {
    for (const uid of Object.keys(all)) {
      const u = dictOr(all[uid]);
      if (!has(u, 'sweeping_advance') || !isOnBattlefieldPlaced(u)) continue;
      // CustodesAbilities._engaged(head) needs the engagement checks (RulesEngine, checklist 2.2/2.7).
      unported('3.3 Custodes', 'CustodesAbilities.on_phase_transition Sweeping Advance (_engaged)', `${uid} entering the Fight phase`);
    }
  }
}

// --- CustodesKatah.on_phase_exit (:268-281) -----------------------------------------

/** KATAH_ORDER with each ka'tah's expiry (CustodesKatah.gd:92-140). */
export const KATAH_EXPIRES: ReadonlyArray<readonly [string, 'turn' | 'phase']> = [
  ['conservai', 'turn'],
  ['calistus', 'phase'],
  ['salvus', 'phase'],
  ['dacatarai', 'phase'],
  ['kaptaris', 'phase'],
  ['rendax', 'phase'],
];

export const KATAH_FLAG_PREFIX = 'cus11e_katah_';

export function katahOnPhaseExit(state: Dict): Change[] {
  const ids = Object.keys(units(state));
  const out: Change[] = [];
  for (const [kid, expires] of KATAH_EXPIRES) if (expires === 'phase') out.push(...removeFlagDiffs(state, ids, KATAH_FLAG_PREFIX + kid));
  return out;
}

// --- CustodesDetachments.on_phase_end (:1201-1219) + CustodesEnhancements.on_phase_end (:1223-1233) ---

export const F_MARTIAL_MASTERY = 'cus11e_martial_mastery';
export const F_SK_KAPTARIS = 'cus11e_sk_kaptaris_stamp';
export const F_CREEPING_DREAD = 'cus11e_creeping_dread';
export const F_EAGLES_EYE_ACTIVE = 'cus11e_eagles_eye_active';

/**
 * BasePhase.exit_phase -> CustodesDetachments.on_phase_end(int phase): the
 * Magna Imperator ledger clears, phase-scoped detachment flags expire, then
 * CustodesEnhancements.on_phase_end (Orb ledger, Eagle's Eye). A String phase
 * (OrkDetachments11e's call shape) is not this function's.
 */
export function detachmentsOnPhaseEnd(state: Dict, phase: unknown): Change[] {
  if (typeof phase !== 'number') return [];
  const out: Change[] = [...ledgerClearDiffs(state, 'magna_used')];
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const flags = dictOr(dictOr(all[uid]).flags);
    for (const f of [F_MARTIAL_MASTERY, F_SK_KAPTARIS, F_CREEPING_DREAD]) if (Object.prototype.hasOwnProperty.call(flags, f)) out.push({ op: 'remove', path: `units.${uid}.flags.${f}` } as Change);
  }
  out.push(...ledgerClearDiffs(state, 'orb_hits'));
  for (const uid of Object.keys(all)) {
    if (Object.prototype.hasOwnProperty.call(dictOr(dictOr(all[uid]).flags), F_EAGLES_EYE_ACTIVE)) out.push({ op: 'remove', path: `units.${uid}.flags.${F_EAGLES_EYE_ACTIVE}` } as Change);
  }
  return out;
}

// --- Anathema Psykana warlord rule, detachments (CustodesKatah.gd:599-617) ---------

export const KW_ANATHEMA = 'ANATHEMA PSYKANA';
const NULL_MAIDEN = 'null maiden vigil';

function detKey(name: string): string {
  return name.replace(/\u00a0/g, ' ').replace(/\u2019/g, "'").replace(/\u2018/g, "'").trim().toLowerCase();
}

/** "" when the model may be the player's WARLORD, else the reason it may not. */
export function warlordBlockReason(u: Dict, detachment: unknown): string {
  if (!hasKeyword(u, KW_ANATHEMA)) return '';
  const dets: unknown[] = Array.isArray(detachment) ? detachment : [gstr(detachment)];
  for (const d of dets) if (detKey(gstr(d)) === NULL_MAIDEN) return '';
  const meta = dictOr(u.meta);
  const nm = gstr(Object.hasOwn(meta, 'display_name') ? meta.display_name : Object.hasOwn(meta, 'name') ? meta.name : u.id ?? 'this model');
  return `Anathema Psykana: an ANATHEMA PSYKANA model cannot be your WARLORD (${nm})`;
}

/** ArmyDetachments11e.player_detachments(player, state). */
export function custodesPlayerDetachments(state: Dict, player: number): string[] {
  return playerDetachments(player, dictOr(state.factions));
}

/** Register the Custodes implementations (source tags = the Godot function). */
export function registerCustodes(codex: CodexHooks): CodexHooks {
  codex.register('on_phase_transition', (env, oldPhase, newPhase) => inPlaceDiffs(env.state, (w) => abilitiesOnPhaseTransitionInPlace(w, oldPhase, newPhase)), 'CustodesAbilities.on_phase_transition');
  codex.register('on_phase_exit', (env) => katahOnPhaseExit(env.state), 'CustodesKatah.on_phase_exit');
  codex.register('on_phase_end', (env, phase) => detachmentsOnPhaseEnd(env.state, phase), 'CustodesDetachments.on_phase_end');
  codex.register('warlord_block_reason', (_env, u, dets) => warlordBlockReason(u, dets), 'CustodesKatah.warlord_block_reason');
  codex.register('player_detachments', (env, player) => custodesPlayerDetachments(env.state, player), 'CustodesKatah.player_detachments');
  return codex;
}

// headId / attachedGroupIds are re-exported for the Custodes ports that follow (abilities' group()).
export { attachedGroupIds as group, headId };
