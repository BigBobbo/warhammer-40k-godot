// Codex: Orks (11e) — the 15 detachment rules and the rule choices the army
// rules / detachment rules offer through the stratagem-window framework
// (checklist 3.2, 40k/scripts/codex/orks/OrkDetachments11e.gd, 1340 lines,
// WP-O34). Statement-for-statement port; section markers name the Godot lines.
//
//   basics (detachments, Attached-unit group keyword checks)    :1-347
//   BATTLELINE grants (Kult of Speed / Taktikal / Runt Swarm)    :349-390
//   combat modifiers (RulesEngine hooks)                         :392-574
//   movement / shooting / charge eligibility                     :576-664
//   'Ard as Nails (Brute Bosses)                                 :666-685
//   Try Dat Button! (Dread Mob)                                  :687-804
//   Unpredictable Genius (Madcap Meks)                           :806-998
//   Wurrband psychic abilities (Roar of Mork / Visions)          :1000-1182
//   rule offers (StratagemManager / BasePhase / AI hooks)         :1184-1296
//   lifecycle (has shot / has fought / phase end)                :1298-1340
//
// Godot wrote GameState in place (`_apply` -> PhaseManager.apply_state_changes)
// AND returned the same diffs. Here nothing is written in place: every
// function returns the diffs Godot applied, in Godot's order; the caller
// applies them (a use_rule_offer / codex hook result is "applied in place" in
// Godot — the window/stratagem layer must tx.apply them). Where Godot read its
// own writes back mid-function, the TS code runs on a private working copy.
//
// "enabled()" is `GameConstants.edition >= 11`: always true in the engine.
//
// The AI auto-pick that Godot takes INSIDE an action (Hop Splat's victim when
// the shooter is an AI seat or the atomic SHOOT asks for `ai_pick`) is a
// pending decision: `ctx.decider.decide(state, {kind: 'ork11e_hop_splat_victim',
// player, data: {shooter_id, target_unit_id, options, default}})`. The
// default (what Godot's ai_pick_hop_splat picks) is used when no decider is
// injected or it answers with something that is not one of the options, so
// recorded games replay unchanged; Phase 4's AI (or a human prompt) answers it.
//
// Cross-module calls (OrkArmyRules11e: War Cry + the psychic budget, and
// CommandPhase's effective Leadership) are injected through
// `setOrkDetachmentsDeps` until their owners land; an unset dependency throws
// UnportedRuleError (orkUnported) only on the path that needs it.

import { gameLog } from '../../core/game-log.ts';
import { appliedView, cloneValue, applyChanges, owned } from '../../core/diff.ts';
import type { Change } from '../../core/diff.ts';
import type { CodexHooks, HookEnv } from '../hooks.ts';
import { gdFormat, str as gdStr } from '../../compat/format.ts';
import {
  activePlayer,
  attachedGroupIds,
  gbool,
  gint,
  gstr,
  hasKeyword,
  headId,
  isAlive,
  isBattleShocked,
  isOnBattlefield,
  isRiledUp,
  points,
  unit,
  unitDistanceInchesById,
  unitName,
  withinInches,
} from '../common.ts';
import type { Dict } from '../common.ts';
import { detKey, detachmentsOf as detsOfState, groupHas as enhGroupHas, has as enhHas, holder as enhHolder } from './enhancements.ts';
import { chargeRerollSource as enhChargeRerollSourceImpl, fallBackAllowsCharge as enhFallBackAllowsChargeImpl, psychicReroll as enhPsychicRerollImpl } from './enhancements.ts';
import { orkUnported } from './abilities.ts';
import { applyMortalWounds } from '../../damage/mortal-wounds.ts';
import { hazardRolls } from '../../damage/hazardous.ts';
import { modelInObjectiveRange } from '../../missions/objectiveRange.ts';
import { stateTerrainPieces } from '../../missions/util.ts';
import { isPsychicWeapon } from '../../attack/ranged.ts';
import type { AttackEnv } from '../../attack/env.ts';
import { isUnitEngaged } from '../../rules/engagement.ts';
import { forceBattleShockTest } from '../../abilities/faction.ts';
import { Tx } from '../../core/tx.ts';
import type { DiceRng } from '../../rules/dice.ts';
import { godotDefect } from '../../engine/defects.ts';

export { detKey };

// ---------------------------------------------------------------------------
// Detachment keys (normalised: lower case, folded apostrophes)  :49-81
// ---------------------------------------------------------------------------

export const WAR_HORDE = 'war horde';
export const MADCAP_MEKS = 'madcap meks';
export const WURRBAND = 'wurrband';
export const RUNT_SWARM = 'runt swarm';
export const WRECKAS = 'wreckas';
export const BRUTE_BOSSES = 'brute bosses';
export const BULLY_BOYZ = 'bully boyz';
export const DA_BIG_HUNT = 'da big hunt';
export const DREAD_MOB = 'dread mob';
export const SHOOTA_BOYZ = 'shoota boyz';
export const FLYBOYZ = 'flyboyz';
export const KULT_OF_SPEED = 'kult of speed';
export const BLITZ_BRIGADE = 'blitz brigade';
export const GREEN_TIDE = 'green tide';
export const TAKTIKAL_BRIGADE = 'taktikal brigade';

export const RULE_NAMES: { readonly [det: string]: string } = Object.freeze({
  [WAR_HORDE]: 'Get Stuck In',
  [MADCAP_MEKS]: 'Unpredictable Genius',
  [WURRBAND]: 'Powers of da Waaagh!',
  [RUNT_SWARM]: 'Sneaky Little Gitz',
  [WRECKAS]: "Wreckin' and Lootin'",
  [BRUTE_BOSSES]: "'Ard as Nails",
  [BULLY_BOYZ]: 'Displays of Savagery',
  [DA_BIG_HUNT]: 'Da Hunt is On',
  [DREAD_MOB]: 'Try Dat Button!',
  [SHOOTA_BOYZ]: 'Dakka! Dakka! Dakka!',
  [FLYBOYZ]: 'Skyborne Loons',
  [KULT_OF_SPEED]: 'Adrenaline Junkies',
  [BLITZ_BRIGADE]: 'Unstoppable Momentum',
  [GREEN_TIDE]: 'Mob-handed Brutality',
  [TAKTIKAL_BRIGADE]: 'Suspiciously Well Organised',
});

/** Detachment BATTLELINE grants (keyword of the datasheet that gains it). Insertion order = Godot's dict order. */
export const BATTLELINE_GRANTS: { readonly [det: string]: string } = Object.freeze({ [KULT_OF_SPEED]: 'WARBIKERS', [TAKTIKAL_BRIGADE]: 'STORMBOYZ', [RUNT_SWARM]: 'GRETCHIN' });

// --- rule offers :87-98 --------------------------------------------------------
export const RULE_PREFIX = 'ork11e_rule_';
export const RULE_TRY_DAT_BUTTON = 'ork11e_rule_try_dat_button';
export const RULE_HOP_SPLAT = 'ork11e_rule_hop_splat';
export const RULE_ROAR_OF_MORK = 'ork11e_rule_roar_of_mork';
export const RULE_VISIONS = 'ork11e_rule_visions_of_violence';
export const WINDOW_FIGHT_START = 'ork11e_fight_phase_start';
export const WINDOW_HOP_SPLAT = 'ork11e_hop_splat';
/** OrkArmyRules11e.RULE_WAR_CRY / WINDOW_WAR_CRY (OrkArmyRules11e.gd:38-40). */
export const RULE_WAR_CRY = 'ork11e_rule_war_cry';
export const WINDOW_WAR_CRY = 'ork11e_war_cry';

// --- flags :100-121 --------------------------------------------------------------
export const F_TDB = 'ork11e_tdb';
export const F_UG = 'ork11e_ug';
export const F_UG_LIFTED_BY = 'ork11e_ug_lifted_by';
export const F_VISIONS_FF = 'ork11e_visions_ff';
export const F_BATTLELINE_GRANT = 'ork11e_battleline_grant';

export const ARD_AS_NAILS_PASS = 3;
export const ARD_AS_NAILS_MODE = 'ard_as_nails';

export const TRY_DAT_ROWS: ReadonlyArray<{ row: number; label: string; a: number; s: number; ap: number }> = Object.freeze([
  { row: 0, label: '+1 A', a: 1, s: 0, ap: 0 },
  { row: 1, label: '+2 S', a: 0, s: 2, ap: 0 },
  { row: 2, label: '+1 AP', a: 0, s: 0, ap: 1 },
]);

export const UG_RESULTS: { readonly [r: number]: string } = Object.freeze({
  1: "Dat's Weird: the target has a 4+ invulnerable save until your unit has shot",
  2: 'Hop Splat: one other enemy unit within 3" of the target suffers D3 mortal wounds',
  3: 'Hop Splat: one other enemy unit within 3" of the target suffers D3 mortal wounds',
  4: 'Seekerz: those attacks have +1 to hit rolls',
  5: 'Lifted: the target has FLY and cannot have the benefit of cover until your unit has shot',
  6: 'Runtified: the target has -1 T until your unit has shot',
});

// ---------------------------------------------------------------------------
// Injected cross-module dependencies (owners: OrkArmyRules11e port, 2.11 CommandPhase)
// ---------------------------------------------------------------------------

export interface OrkDetachmentsDeps {
  /** OrkArmyRules11e.can_use_psychic(unit_id, ability) -> {ok, code?, reason?}. */
  canUsePsychic?(env: HookEnv, unitId: string, ability: string): Dict;
  /** OrkArmyRules11e.record_psychic_use(unit_id, ability) -> diffs (Godot: applied by the caller's _apply). */
  recordPsychicUse?(env: HookEnv, unitId: string, ability: string): Change[];
  /** OrkArmyRules11e.report_psychic_block(unit_id, ability, reason): player-facing feedback only. */
  reportPsychicBlock?(env: HookEnv, unitId: string, ability: string, reason: string): void;
  /** OrkArmyRules11e.war_cry_offers(player, window_id, ctx). */
  warCryOffers?(env: HookEnv, player: number, windowId: string, ctx: Dict): Dict[];
  /** OrkArmyRules11e.use_war_cry(player) -> {success, diffs, ...}. */
  useWarCry?(env: HookEnv, player: number): Dict;
  /** CommandPhase._get_effective_leadership(unit_id) (2.11). */
  effectiveLeadership?(env: HookEnv, unitId: string): number;
  /** OrkEnhancements11e.on_targets_confirmed (Supa-glowy Fing) -> the diffs of its in-place write. */
  enhOnTargetsConfirmed?(env: HookEnv, shooterId: string, assignments: unknown[]): Change[];
}

let deps: OrkDetachmentsDeps = {};

/** Plug in the cross-module dependencies (merged over the current ones). */
export function setOrkDetachmentsDeps(d: OrkDetachmentsDeps): void {
  deps = { ...deps, ...d };
}

function need<K extends keyof OrkDetachmentsDeps>(k: K, site: string): NonNullable<OrkDetachmentsDeps[K]> {
  const f = deps[k];
  if (f === undefined) orkUnported(site, 'OrkDetachments11e dependency not injected (setOrkDetachmentsDeps)');
  return f as NonNullable<OrkDetachmentsDeps[K]>;
}

// ===========================================================================
// Basics :134-347
// ===========================================================================

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
const isEmpty = (d: Dict): boolean => Object.keys(d).length === 0;

function log(env: HookEnv, msg: string): void {
  env.ctx.logger.info('OrkDetachments11e: ' + msg);
}

/** GameEventLog.add_player_entry (UI log, not state): core gameLog (the logger line as before + a game_log event). */
function event(env: HookEnv, player: number, msg: string): void {
  gameLog(env.ctx, player, msg, `[GameEventLog P${player}] ${msg}`);
}

/** ToastManager.show_toast (UI): a debug line. */
function toast(env: HookEnv, msg: string): void {
  env.ctx.logger.debug(`[Toast] ${msg}`);
}

/** _board_or_state(board): the board when it has units, else the live state. */
function bs(env: HookEnv, board?: Dict): Dict {
  return board !== undefined && board !== null && Object.prototype.hasOwnProperty.call(board, 'units') ? board : env.state;
}

/** RulesEngine.make_rng() (OrkDetachments11e._rng ignores its seed argument; see GODOT DEFECT Z1-D1). */
function makeRng(env: HookEnv): DiceRng {
  return env.ctx.seeds.make() as unknown as DiceRng;
}

function d6(rng: DiceRng): number {
  return Math.trunc(rng.rollD6(1)[0]);
}

function d3(rng: DiceRng): number {
  return Math.ceil(d6(rng) / 2.0);
}

/** detachment_of(player, board): the primary detachment's key ("" when unknown). */
export function detachmentOf(env: HookEnv, player: number, board?: Dict): string {
  if (player <= 0) return '';
  let factions = dictOr(bs(env, board).factions);
  if (isEmpty(factions)) factions = dictOr(env.state.factions);
  return detKey(gstr(dictOr(factions[String(player)]).detachment ?? ''));
}

export function unitDetachment(env: HookEnv, u: Dict, board?: Dict): string {
  if (isEmpty(dictOr(u))) return '';
  return detachmentOf(env, gint(u.owner, 0), board);
}

/** detachments_of(player, board): every detachment `player` selected (11e multi-detachment), primary first. */
export function detachmentsOf(env: HookEnv, player: number, board?: Dict): string[] {
  if (player <= 0) return [];
  return detsOfState(bs(env, board), player);
}

export function hasDet(env: HookEnv, player: number, det: string, board?: Dict): boolean {
  return detachmentsOf(env, player, board).includes(det);
}

export function unitHasDet(env: HookEnv, u: Dict, det: string, board?: Dict): boolean {
  if (isEmpty(dictOr(u))) return false;
  return hasDet(env, gint(u.owner, 0), det, board);
}

export function unitDetachments(env: HookEnv, u: Dict, board?: Dict): string[] {
  if (isEmpty(dictOr(u))) return [];
  return detachmentsOf(env, gint(u.owner, 0), board);
}

export function ruleName(det: string): string {
  return gstr(RULE_NAMES[det] ?? '');
}

/** group_units(u, board): the unit and its Attached-unit components (dicts); the caller's dict stands for its own unit. */
export function groupUnits(env: HookEnv, u: Dict, board?: Dict): Dict[] {
  const uid = gstr(u?.id ?? '');
  if (uid === '') return [u];
  const all = dictOr(bs(env, board).units);
  const out: Dict[] = [];
  for (const gid of attachedGroupIds(env.state, uid)) {
    const gu = gstr(gid) === uid ? u : dictOr(all[gstr(gid)]);
    if (!isEmpty(dictOr(gu))) out.push(gu);
  }
  if (out.length === 0) out.push(u);
  return out;
}

export function groupKw(env: HookEnv, u: Dict, kw: string, board?: Dict): boolean {
  for (const gu of groupUnits(env, u, board)) if (hasKeyword(gu, kw)) return true;
  return false;
}

export function groupAnyKw(env: HookEnv, u: Dict, kws: readonly string[], board?: Dict): boolean {
  for (const kw of kws) if (groupKw(env, u, kw, board)) return true;
  return false;
}

export function groupRiledUp(env: HookEnv, u: Dict, board?: Dict): boolean {
  for (const gu of groupUnits(env, u, board)) if (isRiledUp(gu)) return true;
  return false;
}

function groupFlag(env: HookEnv, u: Dict, flag: string, board?: Dict): boolean {
  for (const gu of groupUnits(env, u, board)) if (gbool(dictOr(gu.flags)[flag] ?? false)) return true;
  return false;
}

function aliveModels(u: Dict): number {
  let n = 0;
  for (const m of u?.models ?? []) if (gbool(dictOr(m).alive ?? true)) n += 1;
  return n;
}

function groupAliveModels(env: HookEnv, u: Dict, board?: Dict): number {
  let n = 0;
  for (const gu of groupUnits(env, u, board)) n += aliveModels(gu);
  return n;
}

/** _phase_name(): the current phase as a name ("shooting", …) or its int as a string. */
export function phaseName(env: HookEnv): string {
  const ph = gint(dictOr(env.state.meta).phase, -1);
  if (ph === 8) return 'shooting';
  if (ph === 10) return 'fight';
  if (ph === 7) return 'movement';
  if (ph === 6) return 'command';
  if (ph === 9) return 'charge';
  return String(ph);
}

/** _stamp(): "round:active_player:phase". */
export function stamp(env: HookEnv): string {
  const meta = dictOr(env.state.meta);
  return `${gint(meta.battle_round, 1)}:${gint(meta.active_player, 1)}:${gint(meta.phase, -1)}`;
}

function isTarget(u: Dict): boolean {
  return hasKeyword(u, 'MONSTER') || hasKeyword(u, 'VEHICLE');
}

function groupIsMv(env: HookEnv, u: Dict, board?: Dict): boolean {
  for (const gu of groupUnits(env, u, board)) if (isTarget(gu)) return true;
  return false;
}

/**
 * mortal_wounds_to_unit(unit_id, mortal_wounds, rng): 06.02 — the bodyguard
 * first, spilling to the Attached unit's characters. Each component goes
 * through RulesEngine.apply_mortal_wounds on a fresh snapshot of `env.state`
 * (GODOT DEFECT Z1-D3, copied: FNP vs mortal wounds only for the first
 * component — Godot passes the rng to it alone, so a spilled-over character's
 * FNP is never rolled).
 * Nothing is applied: the caller applies `diffs`.
 */
export function mortalWoundsToUnit(env: HookEnv, unitId: string, mortalWounds: number, rng: DiceRng | null): { diffs: Change[]; casualties: number; wounds_applied: number } {
  const out = { diffs: [] as Change[], casualties: 0, wounds_applied: 0 };
  if (mortalWounds <= 0) return out;
  let remaining = mortalWounds;
  let first = true;
  const head = headId(env.state, unitId);
  for (const gid of attachedGroupIds(env.state, head)) {
    if (remaining <= 0) break;
    const u = unit(env.state, gid);
    if (isEmpty(u) || !isAlive(u)) continue;
    let pool = 0;
    for (const m of u.models ?? []) if (gbool(m.alive ?? true)) pool += gint(m.current_wounds ?? m.wounds ?? 1);
    const board = cloneValue(env.state);
    // GODOT DEFECT Z1-D3: Godot hands the rng to the first component only (a spilled-over CHARACTER's FNP is
    // never rolled); godotDefect false = fixed: every component rolls its FNP (24.12, 06.02 spill order).
    const res = applyMortalWounds({ ctx: env.ctx, state: board }, gid, remaining, board, first || !godotDefect(env.ctx, 'Z1-D3') ? rng : null);
    first = false;
    out.diffs.push(...res.diffs);
    out.casualties += gint(res.casualties, 0);
    const applied = gint(res.wounds_applied, 0);
    out.wounds_applied += Math.min(applied, pool);
    remaining = Math.max(0, applied - pool);
  }
  return out;
}

function battleShockDiffs(env: HookEnv, u: Dict): Change[] {
  const diffs: Change[] = [];
  for (const gu of groupUnits(env, u)) diffs.push({ op: 'set', path: `units.${gstr(gu.id ?? '')}.flags.battle_shocked`, value: true } as Change);
  return diffs;
}

// ===========================================================================
// BATTLELINE grants :349-390
// ===========================================================================

/**
 * apply_keyword_grants(player): BATTLELINE into meta.keywords of every unit
 * the player's detachments grant it to. Idempotent. Godot writes in place
 * (army load / Command phase start) and returns the diffs; here only the
 * diffs (the caller applies them). Later grants see earlier ones, as in Godot.
 */
export function applyKeywordGrants(env: HookEnv, player: number): Change[] {
  const work: Dict = { ...env.state, units: cloneValue(dictOr(env.state.units)) };
  const wenv: HookEnv = { ctx: env.ctx, state: work };
  const diffs: Change[] = [];
  for (const det of detachmentsOf(wenv, player)) {
    if (Object.prototype.hasOwnProperty.call(BATTLELINE_GRANTS, det)) diffs.push(...applyGrant(wenv, player, det));
  }
  return diffs;
}

function applyGrant(wenv: HookEnv, player: number, det: string): Change[] {
  const diffs: Change[] = [];
  const kw = BATTLELINE_GRANTS[det];
  const all = dictOr(wenv.state.units);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) !== player || !hasKeyword(u, kw)) continue;
    if (!isDict(u.meta)) u.meta = {};
    if (!Array.isArray(u.meta.keywords)) u.meta.keywords = [];
    const kws: unknown[] = u.meta.keywords;
    if (kws.includes('BATTLELINE')) continue;
    kws.push('BATTLELINE');
    if (!isDict(u.flags)) u.flags = {};
    u.flags[F_BATTLELINE_GRANT] = ruleName(det);
    diffs.push({ op: 'set', path: `units.${uid}.meta.keywords`, value: owned(cloneValue(kws)) } as Change);
    diffs.push({ op: 'set', path: `units.${uid}.flags.${F_BATTLELINE_GRANT}`, value: ruleName(det) } as Change);
    log(wenv, `${ruleName(det)} — ${unitName(wenv.state, uid)} (${uid}) gains BATTLELINE`);
  }
  return diffs;
}

// ===========================================================================
// Combat modifiers (RulesEngine hooks) :392-574
// ===========================================================================

/** melee_sustained_hits(attacker, board): {value, source} (first detachment that applies). */
export function meleeSustainedHits(env: HookEnv, attacker: Dict, board?: Dict): { value: number; source: string } {
  for (const det of unitDetachments(env, attacker, board)) {
    if (det === WAR_HORDE) {
      if (groupKw(env, attacker, 'ORKS', board)) return { value: 1, source: 'Get Stuck In (War Horde)' };
    } else if (det === BULLY_BOYZ) {
      if (groupAnyKw(env, attacker, ['MEGANOBZ', 'NOBZ'], board)) return { value: 1, source: 'Displays of Savagery (Bully Boyz)' };
    } else if (det === GREEN_TIDE) {
      if (groupKw(env, attacker, 'BOYZ', board)) return { value: 1, source: 'Mob-handed Brutality (Green Tide)' };
    }
  }
  return { value: 0, source: '' };
}

/** Mob-handed Brutality: charged ORKS INFANTRY melee [LETHAL HITS] vs non-MONSTER/VEHICLE. */
export function meleeLethalHitsSource(env: HookEnv, attacker: Dict, target: Dict, board?: Dict): string {
  if (!unitHasDet(env, attacker, GREEN_TIDE, board)) return '';
  if (!(groupKw(env, attacker, 'ORKS', board) && groupKw(env, attacker, 'INFANTRY', board))) return '';
  if (!groupFlag(env, attacker, 'charged_this_turn', board)) return '';
  if (groupIsMv(env, target, board)) return '';
  return 'Mob-handed Brutality (Green Tide)';
}

/** +N AP: Da Hunt is On (BEAST SNAGGA vs enemy MONSTER/VEHICLE) + Try Dat Button! (5-6). */
export function attackApBonus(env: HookEnv, attacker: Dict, target: Dict, board?: Dict): number {
  let bonus = 0;
  if (unitHasDet(env, attacker, DA_BIG_HUNT, board) && groupKw(env, attacker, 'BEAST SNAGGA', board) && groupIsMv(env, target, board) && gint(attacker.owner, 0) !== gint(target.owner, -1)) {
    bonus += 1;
  }
  bonus += gint(tdb(attacker).ap, 0);
  return bonus;
}

/** strength_bonus(attacker, weapon_id, board): Try Dat Button! (+2 S) and Powers of da Waaagh! ([PSYCHIC] +1 S, +1 per 5 models). */
export function strengthBonus(env: HookEnv, attacker: Dict, weaponId: string, board?: Dict): { value: number; sources: string[] } {
  let value = 0;
  const sources: string[] = [];
  const tdbS = gint(tdb(attacker).s, 0);
  if (tdbS > 0) {
    value += tdbS;
    sources.push(gdFormat('Try Dat Button! +%d S', [tdbS]));
  }
  if (unitHasDet(env, attacker, WURRBAND, board) && groupKw(env, attacker, 'ORKS', board) && groupKw(env, attacker, 'PSYKER', board) && weaponId !== '') {
    if (!('tables' in env)) orkUnported('OrkDetachments11e.strength_bonus', 'RulesEngine.is_psychic_weapon needs the attack env (weapon tables)');
    if (isPsychicWeapon(env as AttackEnv, weaponId, bs(env, board))) {
      const models = groupAliveModels(env, attacker, board) + embarkedModels(env, attacker, board);
      const pw = 1 + Math.trunc(models / 5);
      value += pw;
      sources.push(gdFormat('Powers of da Waaagh! +%d S (%d models)', [pw, models]));
    }
  }
  return { value, sources };
}

function embarkedModels(env: HookEnv, u: Dict, board?: Dict): number {
  const uid = gstr(u?.id ?? '');
  if (uid === '') return 0;
  let n = 0;
  const all = dictOr(bs(env, board).units);
  for (const oid of Object.keys(all)) {
    const o = dictOr(all[oid]);
    if (gdStr(o.embarked_in ?? '') === uid) n += aliveModels(o);
  }
  return n;
}

/** +N Attacks per model — Try Dat Button! (1-2: +1 A). */
export function attacksBonusPerModel(_env: HookEnv, attacker: Dict): number {
  return gint(tdb(attacker).a, 0);
}

/** +1 to hit source: Skyborne Loons (riled-up ORKS AIRCRAFT / DEFFKOPTAS, ranged) and Unpredictable Genius 4 (Seekerz). */
export function hitPlusOneSource(env: HookEnv, attacker: Dict, target: Dict, isMelee: boolean, board?: Dict): string {
  if (isMelee) return '';
  if (unitHasDet(env, attacker, FLYBOYZ, board) && groupKw(env, attacker, 'ORKS', board) && groupAnyKw(env, attacker, ['AIRCRAFT', 'DEFFKOPTAS'], board) && groupRiledUp(env, attacker, board)) {
    return 'Skyborne Loons (riled up)';
  }
  const ug = ugOf(attacker);
  if (gint(ug.result, 0) === 4 && gstr(ug.target ?? '') === gstr(target?.id ?? '')) return 'Unpredictable Genius — Seekerz';
  return '';
}

/** Wreckin' and Lootin': re-roll hit rolls of 1 in your Shooting phase near an objective. */
export function hitRerollOnesSource(env: HookEnv, attacker: Dict, target: Dict, isMelee: boolean, board?: Dict): string {
  if (isMelee || !unitHasDet(env, attacker, WRECKAS, board)) return '';
  if (!groupAnyKw(env, attacker, ['BREAKA BOYZ', 'FLASH GITZ', 'TANKBUSTAS'], board)) return '';
  const meta = dictOr(env.state.meta);
  if (gint(meta.active_player, 0) !== gint(attacker.owner, -1)) return '';
  if (gint(meta.phase, -1) !== 8) return '';
  if (unitWithinRangeOfObjective(env, attacker, board)) return "Wreckin' and Lootin' (unit within range of an objective)";
  if (unitWithinRangeOfObjective(env, target, board)) return "Wreckin' and Lootin' (target within range of an objective)";
  return '';
}

/** A unit (or its Attached unit) within range of an objective (MissionManager.model_in_objective_range). */
export function unitWithinRangeOfObjective(env: HookEnv, u: Dict, board?: Dict): boolean {
  const src = bs(env, board);
  let objectives: Dict[] = dictOr(src.board).objectives ?? [];
  if (objectives.length === 0) objectives = dictOr(env.state.board).objectives ?? [];
  if (objectives.length === 0) return false;
  const features = stateTerrainPieces(env.state);
  for (const gu of groupUnits(env, u, board)) {
    for (const m of gu.models ?? []) {
      if (!gbool(m.alive ?? true) || m.position === null || m.position === undefined) continue;
      for (const obj of objectives) if (modelInObjectiveRange(m, obj, features)) return true;
    }
  }
  return false;
}

/** Unpredictable Genius 6 (Runtified): the target's T for this shooter's attacks. */
export function targetToughness(env: HookEnv, attacker: Dict, target: Dict, toughness: number): number {
  const ug = ugOf(attacker);
  if (gint(ug.result, 0) === 6 && gstr(ug.target ?? '') === gstr(target?.id ?? '')) {
    const t = Math.max(1, toughness - 1);
    log(env, `Unpredictable Genius — Runtified: ${gstr(target?.id ?? '')} T ${toughness} -> ${t} against ${gstr(attacker?.id ?? '')}'s attacks`);
    return t;
  }
  return toughness;
}

/** Unpredictable Genius 1 (Dat's Weird): the target's invulnerable save vs this shooter (0 = none): the better of the two. */
export function targetInvuln(env: HookEnv, attacker: Dict, target: Dict, currentInvuln: number): number {
  const ug = ugOf(attacker);
  if (gint(ug.result, 0) === 1 && gstr(ug.target ?? '') === gstr(target?.id ?? '')) {
    const best = currentInvuln <= 0 || currentInvuln > 4 ? 4 : currentInvuln;
    if (best !== currentInvuln) log(env, `Unpredictable Genius — Dat's Weird: ${gstr(target?.id ?? '')} has a 4+ invulnerable save against ${gstr(attacker?.id ?? '')}'s attacks`);
    return best;
  }
  return currentInvuln;
}

/** Unpredictable Genius 5 (Lifted): this shooter's attacks deny cover (ModifierStack reads the flag itself). */
export function attacksDenyCover(attacker: Dict): boolean {
  return gint(ugOf(attacker).result, 0) === 5;
}

/** Dakka! Dakka! Dakka!: +3" Range for a riled-up ORKS INFANTRY unit's ranged weapons. */
export function rangeBonusInches(env: HookEnv, actor: Dict, weaponProfile: Dict = {}): number {
  if (isEmpty(dictOr(actor)) || !unitHasDet(env, actor, SHOOTA_BOYZ)) return 0.0;
  if (!isEmpty(dictOr(weaponProfile))) {
    const wtype = gstr(weaponProfile.type ?? 'Ranged').toLowerCase();
    if (wtype === 'melee' || gdStr(weaponProfile.range ?? '').toLowerCase() === 'melee') return 0.0;
  }
  if (groupKw(env, actor, 'ORKS') && groupKw(env, actor, 'INFANTRY') && groupRiledUp(env, actor)) return 3.0;
  return 0.0;
}

// ===========================================================================
// Movement / shooting / charge eligibility :576-664
// ===========================================================================

/** [ASSAULT] on every ranged weapon: Dakka! Dakka! Dakka! (ORKS INFANTRY), Adrenaline Junkies (advanced / fell back SPEED FREEKS). */
export function rangedAttacksHaveAssault(env: HookEnv, u: Dict): boolean {
  for (const det of unitDetachments(env, u)) {
    if (det === SHOOTA_BOYZ) {
      if (groupKw(env, u, 'ORKS') && groupKw(env, u, 'INFANTRY')) return true;
    } else if (det === KULT_OF_SPEED) {
      if (groupKw(env, u, 'SPEED FREEKS')) {
        const flags = dictOr(u.flags);
        if (gbool(flags.advanced ?? false) || gbool(flags.fell_back ?? false)) return true;
      }
    }
  }
  return false;
}

/** unit_ranged_assault_11e: every Codex: Orks [ASSAULT] grant as the 11e Assault shooting type reads it (riled up included). */
export function unitRangedAssault11e(env: HookEnv, u: Dict): boolean {
  if (isEmpty(dictOr(u))) return false;
  if (rangedAttacksHaveAssault(env, u)) return true;
  return groupKw(env, u, 'ORKS') && groupRiledUp(env, u);
}

/** Adrenaline Junkies: advancing never prevents a SPEED FREEKS charge. */
export function advanceAllowsCharge(env: HookEnv, u: Dict): boolean {
  return unitHasDet(env, u, KULT_OF_SPEED) && groupKw(env, u, 'SPEED FREEKS');
}

// OrkEnhancements11e.fall_back_allows_charge / charge_reroll_source / psychic_reroll (Godot: Enh.*).
const enhFallBackAllowsCharge = (env: HookEnv, u: Dict): boolean => enhFallBackAllowsChargeImpl(env.state, u);
const enhChargeRerollSource = (env: HookEnv, u: Dict): string => enhChargeRerollSourceImpl(env.state, u);
const enhPsychicReroll = (env: HookEnv, unitId: string, roll: number, rng: DiceRng): number => enhPsychicRerollImpl(env, unitId, roll, rng);

/** Fall back and still charge: enhancements, Adrenaline Junkies (SPEED FREEKS), Suspiciously Well Organised (BOYZ / KOMMANDOS / STORMBOYZ). */
export function fallBackAllowsCharge(env: HookEnv, u: Dict): boolean {
  if (enhFallBackAllowsCharge(env, u)) return true;
  for (const det of unitDetachments(env, u)) {
    if (det === KULT_OF_SPEED) {
      if (groupKw(env, u, 'SPEED FREEKS')) return true;
    } else if (det === TAKTIKAL_BRIGADE) {
      if (groupAnyKw(env, u, ['BOYZ', 'KOMMANDOS', 'STORMBOYZ'])) return true;
    }
  }
  return false;
}

/** Sneaky Little Gitz: a GRETCHIN unit's advance / fall back keeps it eligible to start an action. */
export function moveKeepsActionEligibility(env: HookEnv, u: Dict): boolean {
  return unitHasDet(env, u, RUNT_SWARM) && groupKw(env, u, 'GRETCHIN');
}

/** Unstoppable Momentum: a WAGON's advance roll becomes a 6 (6 when it applies, else 0). */
export function advanceRollOverride(env: HookEnv, u: Dict): number {
  if (unitHasDet(env, u, BLITZ_BRIGADE) && groupKw(env, u, 'WAGON')) return 6;
  return 0;
}

/** Player-facing Game Log line for a changed advance roll. */
export function reportAdvanceRollChanged(env: HookEnv, unitId: string, oldRoll: number): Change[] {
  const u = unit(env.state, unitId);
  event(env, gint(u.owner, 0), `Unstoppable Momentum — ${unitName(env.state, unitId)}'s advance roll ${oldRoll} is changed to a 6`);
  return [];
}

/** Unstoppable Momentum (WAGON re-roll charges), then the enhancements' Competitive Streak. */
export function chargeRerollSource(env: HookEnv, u: Dict): string {
  if (unitHasDet(env, u, BLITZ_BRIGADE) && groupKw(env, u, 'WAGON')) return 'Unstoppable Momentum';
  return gstr(enhChargeRerollSource(env, u));
}

/** Skyborne Loons: ORKS AIRCRAFT do not count towards the strategic reserves points. */
export function reservesPointsValue(env: HookEnv, u: Dict): number {
  const pts = gint(dictOr(u.meta).points, 0);
  if (unitHasDet(env, u, FLYBOYZ) && hasKeyword(u, 'ORKS') && hasKeyword(u, 'AIRCRAFT')) return 0;
  return pts;
}

// ===========================================================================
// 'Ard as Nails (Brute Bosses) :666-685
// ===========================================================================

export function ardAsNailsApplies(env: HookEnv, u: Dict): boolean {
  return unitHasDet(env, u, BRUTE_BOSSES) && hasKeyword(u, 'WARBOSS');
}

export function ardAsNailsRollModifier(env: HookEnv, u: Dict): { mod: number; note: string } {
  if (groupRiledUp(env, u)) return { mod: 1, note: '+1 riled up' };
  return { mod: 0, note: 'not riled up' };
}

// ===========================================================================
// Try Dat Button! (Dread Mob) :687-804
// ===========================================================================

function tdb(u: Dict): Dict {
  const v = dictOr(u?.flags)[F_TDB];
  return isDict(v) ? v : {};
}

export function tryDatEligible(env: HookEnv, u: Dict): boolean {
  return unitHasDet(env, u, DREAD_MOB) && groupKw(env, u, 'ORKS') && groupKw(env, u, 'WALKER') && !groupKw(env, u, 'TITANIC') && isOnBattlefield(u, env.state);
}

function tryDatOffers(env: HookEnv, player: number, windowId: string, ctx: Dict): Dict[] {
  const uid = gstr(ctx.unit_id ?? '');
  const u = unit(env.state, uid);
  if (isEmpty(u) || gint(u.owner, 0) !== player || !tryDatEligible(env, u)) return [];
  if (windowId === 'unit_selected_to_shoot' && activePlayer(env.state) !== player) return [];
  if (gstr(tdb(u).stamp ?? '') === stamp(env)) return [];
  const twoHint = aiWantsTwoDice(env, u) ? 'two' : 'one';
  return [
    {
      stratagem_id: RULE_TRY_DAT_BUTTON,
      name: 'TRY DAT BUTTON!',
      cp_cost: 0,
      rule: true,
      type: 'Detachment rule — Dread Mob (free)',
      effect_text:
        'Roll one D6 or two D6 (duplicate results are re-rolled). This unit\'s attacks have: 1-2 +1 A; 3-4 +2 S; 5-6 +1 AP. If you rolled two D6, this unit makes one hazard roll when it has attacked.',
      targets: [
        {
          unit_id: uid,
          label: unitName(env.state, uid),
          require_variant: true,
          ai_variant: twoHint,
          variants: [
            { id: 'one', label: 'Roll one D6', cp_cost: 0 },
            { id: 'two', label: 'Roll two D6 (then one hazard roll)', cp_cost: 0 },
          ],
        },
      ],
    },
  ];
}

function aiWantsTwoDice(env: HookEnv, u: Dict): boolean {
  let wounds = 0;
  for (const gu of groupUnits(env, u)) for (const m of gu.models ?? []) if (gbool(m.alive ?? true)) wounds += gint(m.current_wounds ?? m.wounds ?? 1);
  return wounds >= 8;
}

function tdbRow(d: number): number {
  return Math.min(2, Math.max(0, Math.trunc((d - 1) / 2)));
}

/** roll_try_dat(two, rng): one die, or two dice re-rolled until they land on different rows. */
export function rollTryDat(two: boolean, rng: DiceRng): { rolls: number[]; rerolled: number[]; rows: string[]; a: number; s: number; ap: number; two: boolean } {
  const rolls: number[] = [];
  const rerolls: number[] = [];
  const first = d6(rng);
  rolls.push(first);
  if (two) {
    let second = d6(rng);
    let guard = 0;
    while (tdbRow(second) === tdbRow(first) && guard < 50) {
      rerolls.push(second);
      second = d6(rng);
      guard += 1;
    }
    rolls.push(second);
  }
  let a = 0;
  let s = 0;
  let ap = 0;
  const rows: string[] = [];
  for (const r of rolls) {
    const row = TRY_DAT_ROWS[tdbRow(r)];
    rows.push(row.label);
    a = Math.max(a, row.a);
    s = Math.max(s, row.s);
    ap = Math.max(ap, row.ap);
  }
  return { rolls, rerolled: rerolls, rows, a, s, ap, two };
}

function useTryDat(env: HookEnv, player: number, unitId: string, ctx: Dict): Dict {
  const u = unit(env.state, unitId);
  if (isEmpty(u) || !tryDatEligible(env, u) || gint(u.owner, 0) !== player) return { success: false, error: `Try Dat Button! cannot be used on ${unitId}`, diffs: [] };
  const variant = gstr(ctx.variant_id ?? '');
  if (variant !== 'one' && variant !== 'two') return { success: false, error: 'Try Dat Button!: choose one D6 or two D6', diffs: [] };
  const r = rollTryDat(variant === 'two', makeRng(env));
  const value = { phase: phaseName(env), stamp: stamp(env), rolls: r.rolls, rows: r.rows, a: r.a, s: r.s, ap: r.ap, two: r.two };
  const diffs: Change[] = [];
  for (const gu of groupUnits(env, u)) diffs.push({ op: 'set', path: `units.${gstr(gu.id ?? '')}.flags.${F_TDB}`, value: owned(cloneValue(value)) } as Change);
  const rrNote = r.rerolled.length > 0 ? ` (re-rolled duplicate ${gdStr(r.rerolled)})` : '';
  const msg = `TRY DAT BUTTON! — ${unitName(env.state, unitId)} rolled ${gdStr(r.rolls)}${rrNote}: ${r.rows.join(', ')}${r.two ? ' — one hazard roll after it has attacked' : ''}`;
  log(env, msg);
  event(env, player, msg);
  toast(env, msg);
  return { success: true, diffs, stratagem_name: 'Try Dat Button!', message: msg, roll: r };
}

/** When the unit has attacked: the two-dice hazard roll, then the effect ends. */
function finishTryDat(env: HookEnv, unitId: string, reason: string): Change[] {
  const u = unit(env.state, unitId);
  const t = tdb(u);
  if (isEmpty(t)) return [];
  const diffs: Change[] = [];
  const ids = groupUnits(env, u).map((gu) => gstr(gu.id ?? ''));
  if (gbool(t.two ?? false) && reason !== 'phase_end' && isAlive(u)) {
    const rng = makeRng(env);
    const hz = hazardRolls(u, 1, rng);
    const mw = gint(hz.mortal_wounds, 0);
    const msg = `TRY DAT BUTTON! — ${unitName(env.state, unitId)} makes its hazard roll: ${gdStr(hz.rolls)} — ${mw > 0 ? `failed, ${mw} mortal wound${mw === 1 ? '' : 's'}` : 'passed'}`;
    log(env, msg);
    event(env, gint(u.owner, 0), msg);
    if (mw > 0) diffs.push(...mortalWoundsToUnit(env, unitId, mw, rng).diffs);
  }
  for (const gid of ids) diffs.push({ op: 'remove', path: `units.${gid}.flags.${F_TDB}` } as Change);
  log(env, `Try Dat Button! effect on ${unitId} ended (${reason})`);
  return diffs;
}

// ===========================================================================
// Unpredictable Genius (Madcap Meks) :806-998
// ===========================================================================

function ugOf(u: Dict): Dict {
  const v = dictOr(u?.flags)[F_UG];
  return isDict(v) ? v : {};
}

export function ugEligible(env: HookEnv, u: Dict): boolean {
  return unitHasDet(env, u, MADCAP_MEKS) && groupAnyKw(env, u, ['BIG MEK', 'MEK GUNZ', 'MORKANAUT', 'WAZBOM BLASTAJET']);
}

/** Other enemy units within 3" of the target, closest first (StableSort: ties keep state order). */
export function hopSplatOptions(env: HookEnv, shooter: Dict, targetId: string): string[] {
  const out: string[] = [];
  const owner = gint(shooter.owner, 0);
  const all = dictOr(env.state.units);
  const targetGroup = attachedGroupIds(env.state, targetId);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) === owner || targetGroup.includes(uid)) continue;
    if (!isOnBattlefield(u, env.state) || gdStr(u.attached_to ?? '') !== '') continue;
    if (withinInches(env.state, uid, targetId, 3.0)) out.push(uid);
  }
  const dist = new Map(out.map((id) => [id, unitDistanceInchesById(env.state, id, targetId)]));
  return out.map((id, i) => ({ id, i })).sort((a, b) => (dist.get(a.id)! < dist.get(b.id)! ? -1 : dist.get(b.id)! < dist.get(a.id)! ? 1 : a.i - b.i)).map((x) => x.id);
}

export interface UgResult {
  applied: boolean;
  result: number;
  diffs: Change[];
  hop_splat_options: string[];
  target: string;
}

/**
 * ug_on_targets_confirmed(shooter_id, assignments, rng_seed, ai_pick): the
 * Unpredictable Genius D6 once a shooter's targets are confirmed. Diffs (not
 * applied) in Godot's order: the Supa-glowy Fing selection (GODOT DEFECT Z1-D2:
 * Godot wrote it in place WITHOUT returning it, a hidden write outside the
 * action's changes — here it heads `diffs` so the caller applies it),
 * the result flag (+ Lifted FLY), then a Hop Splat resolved inside the action.
 */
export function ugOnTargetsConfirmed(env: HookEnv, shooterId: string, assignments: unknown[], _rngSeed = -1, aiPick = false): UgResult {
  const out: UgResult = { applied: false, result: 0, diffs: [], hop_splat_options: [], target: '' };
  out.diffs.push(...enhOnTargetsConfirmed(env, shooterId, assignments));
  const shooter = unit(env.state, shooterId);
  if (isEmpty(shooter) || !ugEligible(env, shooter)) return out;
  if (activePlayer(env.state) !== gint(shooter.owner, 0)) return out;
  if (assignments.length === 0) return out;
  let targetId = '';
  for (const a of assignments) {
    const tid = gstr(dictOr(a).target_unit_id ?? '');
    if (tid === '') continue;
    if (targetId === '') targetId = tid;
    else if (tid !== targetId) {
      log(env, `Unpredictable Genius — ${shooterId} split its attacks over several units: no roll`);
      return out;
    }
  }
  if (targetId === '') return out;
  if (gstr(ugOf(shooter).stamp ?? '') === stamp(env) && gstr(ugOf(shooter).target ?? '') === targetId) return out;
  // GODOT DEFECT Z1-D1: _rng(rng_seed) ignores the action's seed (RulesEngine.make_rng()); copied.
  const rng = makeRng(env);
  const roll = d6(rng);
  out.applied = true;
  out.result = roll;
  out.target = targetId;
  const diffs: Change[] = [];
  diffs.push({ op: 'set', path: `units.${shooterId}.flags.${F_UG}`, value: { result: roll, target: targetId, stamp: stamp(env) } } as Change);
  const target = unit(env.state, targetId);
  const tname = unitName(env.state, targetId);
  const msg = `UNPREDICTABLE GENIUS — ${unitName(env.state, shooterId)} rolled ${roll}: ${gstr(UG_RESULTS[roll] ?? '')}`;
  if (roll === 5) {
    const kws: unknown[] = dictOr(target.meta).keywords ?? [];
    if (!kws.includes('FLY')) {
      diffs.push({ op: 'set', path: `units.${targetId}.meta.keywords`, value: owned([...cloneValue(kws), 'FLY']) } as Change);
      diffs.push({ op: 'set', path: `units.${targetId}.flags.${F_UG_LIFTED_BY}`, value: shooterId } as Change);
    }
  }
  out.diffs.push(...diffs);
  log(env, msg + ` (target ${tname})`);
  event(env, gint(shooter.owner, 0), msg + ` (target: ${tname})`);
  toast(env, msg);
  if (roll === 2 || roll === 3) {
    // Godot applied the result diffs before resolving Hop Splat (they touch no wounds: same reads).
    const opts = hopSplatOptions(env, shooter, targetId);
    const owner = gint(shooter.owner, 0);
    if (opts.length === 0) event(env, owner, `Hop Splat: no other enemy unit within 3" of ${tname} — no effect`);
    else if (opts.length === 1 || aiPick || env.ctx.seats.isAi(owner)) {
      const pick = opts.length === 1 ? opts[0] : decideHopSplat(env, owner, shooterId, targetId, opts);
      out.diffs.push(...resolveHopSplat(env, shooterId, pick, rng));
    } else out.hop_splat_options = opts;
  }
  return out;
}

/** The OrkEnhancements11e.on_targets_confirmed slice (Supa-glowy Fing): no holder -> nothing; else the injected port. */
function enhOnTargetsConfirmed(env: HookEnv, shooterId: string, assignments: unknown[]): Change[] {
  if (shooterId === '') return [];
  if (enhHolder(env.state, shooterId, 'supa_glowy_fing') === '') return [];
  return need('enhOnTargetsConfirmed', 'OrkEnhancements11e.on_targets_confirmed')(env, shooterId, assignments);
}

/** The pending decision that replaces Godot's in-action AI pick (see the header). */
function decideHopSplat(env: HookEnv, player: number, shooterId: string, targetId: string, options: string[]): string {
  const dflt = aiPickHopSplat(env, options);
  const d = env.ctx.decider;
  if (d === null || d === undefined) return dflt;
  const ans = d.decide(env.state, { kind: 'ork11e_hop_splat_victim', player, data: { shooter_id: shooterId, target_unit_id: targetId, options: [...options], default: dflt } });
  return typeof ans === 'string' && options.includes(ans) ? ans : dflt;
}

/** ai_pick_hop_splat(options): points per model per wound left, highest first. */
export function aiPickHopSplat(env: HookEnv, options: readonly unknown[]): string {
  let best = '';
  let bestScore = -Infinity;
  for (const o of options) {
    const u = unit(env.state, gstr(o));
    let w = 99;
    for (const m of u.models ?? []) if (gbool(m.alive ?? true)) w = Math.min(w, gint(m.current_wounds ?? m.wounds ?? 1));
    const score = points(u) / Math.max(1.0, aliveModels(u)) / Math.max(1, w);
    if (score > bestScore) {
      bestScore = score;
      best = gstr(o);
    }
  }
  return best !== '' ? best : gstr(options[0]);
}

/** Hop Splat: the chosen unit suffers D3 mortal wounds (diffs, not applied). */
export function resolveHopSplat(env: HookEnv, shooterId: string, victimId: string, rng: DiceRng | null = null): Change[] {
  if (victimId === '') return [];
  const r = rng ?? makeRng(env);
  const n = d3(r);
  const res = mortalWoundsToUnit(env, victimId, n, r);
  const cas = gint(res.casualties, 0);
  const msg = `Hop Splat — ${unitName(env.state, victimId)} suffers ${n} mortal wound${n === 1 ? '' : 's'} (${cas} model${cas === 1 ? '' : 's'} destroyed)`;
  log(env, msg);
  event(env, gint(unit(env.state, shooterId).owner, 0), msg);
  toast(env, msg);
  return res.diffs;
}

/** The Hop Splat choice window (several candidates, human shooter). */
export function hopSplatWindowEntry(env: HookEnv, shooterId: string, targetId: string, options: unknown[]): Dict {
  const owner = gint(unit(env.state, shooterId).owner, 0);
  return {
    player: owner,
    window_id: WINDOW_HOP_SPLAT,
    ctx: {
      phase: 'shooting',
      unit_id: shooterId,
      target_unit_id: targetId,
      hop_splat_options: options,
      header: `HOP SPLAT! — pick the enemy unit within 3" of ${unitName(env.state, targetId)} that suffers D3 mortal wounds`,
      decider_prompt: 'pick a unit (Decline = the closest)',
    },
  };
}

function hopSplatOffers(env: HookEnv, player: number, ctx: Dict): Dict[] {
  const shooterId = gstr(ctx.unit_id ?? '');
  if (gint(unit(env.state, shooterId).owner, 0) !== player) return [];
  const targets: Dict[] = [];
  for (const o of ctx.hop_splat_options ?? []) {
    const u = unit(env.state, gstr(o));
    if (isEmpty(u) || !isAlive(u)) continue;
    targets.push({ unit_id: gstr(o), label: gdFormat('%s (%.1f")', [unitName(env.state, gstr(o)), unitDistanceInchesById(env.state, gstr(o), gstr(ctx.target_unit_id ?? ''))]) });
  }
  if (targets.length === 0) return [];
  return [
    {
      stratagem_id: RULE_HOP_SPLAT,
      name: 'HOP SPLAT! (Unpredictable Genius)',
      cp_cost: 0,
      rule: true,
      type: 'Detachment rule — Madcap Meks',
      effect_text: 'Select one other enemy unit within 3" of the target. That unit suffers D3 mortal wounds.',
      targets,
    },
  ];
}

/** Resume of the Hop Splat window: a decline picks the closest candidate. */
export function hopSplatAfterWindow(env: HookEnv, ctx: Dict, windowResult: Dict): Change[] {
  if (gbool(windowResult.used ?? false)) return [];
  const opts: unknown[] = ctx.hop_splat_options ?? [];
  if (opts.length === 0) return [];
  const shooterId = gstr(ctx.unit_id ?? '');
  event(env, gint(unit(env.state, shooterId).owner, 0), `Hop Splat: no unit picked — the closest, ${unitName(env.state, gstr(opts[0]))}, is hit`);
  return resolveHopSplat(env, shooterId, gstr(opts[0]));
}

/** _finish_ug(shooter_id, reason): the result flag and every Lifted FLY this shooter granted (diffs). */
export function finishUg(env: HookEnv, shooterId: string, reason: string): Change[] {
  const u = unit(env.state, shooterId);
  const diffs: Change[] = [];
  if (!isEmpty(ugOf(u))) diffs.push({ op: 'remove', path: `units.${shooterId}.flags.${F_UG}` } as Change);
  const all = dictOr(env.state.units);
  for (const tid of Object.keys(all)) {
    const t = dictOr(all[tid]);
    if (gdStr(dictOr(t.flags)[F_UG_LIFTED_BY] ?? '') !== shooterId) continue;
    const kws: unknown[] = cloneValue((dictOr(t.meta).keywords ?? []) as unknown[]);
    const i = kws.indexOf('FLY');
    if (i >= 0) kws.splice(i, 1);
    diffs.push({ op: 'set', path: `units.${tid}.meta.keywords`, value: kws } as Change);
    diffs.push({ op: 'remove', path: `units.${tid}.flags.${F_UG_LIFTED_BY}` } as Change);
  }
  if (diffs.length > 0) log(env, `Unpredictable Genius effects of ${shooterId} ended (${reason})`);
  return diffs;
}

// ===========================================================================
// Wurrband psychic abilities :1000-1182
// ===========================================================================

function wurrbandPsykers(env: HookEnv, player: number): string[] {
  const out: string[] = [];
  if (!hasDet(env, player, WURRBAND)) return out;
  const all = dictOr(env.state.units);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) !== player) continue;
    if (!(hasKeyword(u, 'ORKS') && hasKeyword(u, 'PSYKER'))) continue;
    if (!isOnBattlefield(u, env.state)) continue;
    out.push(uid);
  }
  return out;
}

function psykerBlocked(env: HookEnv, uid: string, ability: string): boolean {
  const u = unit(env.state, uid);
  if (groupBattleShocked(env, u)) return true;
  const chk = need('canUsePsychic', 'OrkArmyRules11e.can_use_psychic')(env, uid, ability);
  if (!gbool(chk.ok ?? true)) {
    if (gstr(chk.code ?? '') === 'budget') need('reportPsychicBlock', 'OrkArmyRules11e.report_psychic_block')(env, uid, ability, gstr(chk.reason ?? ''));
    return true;
  }
  return false;
}

export function groupBattleShocked(env: HookEnv, u: Dict): boolean {
  for (const gu of groupUnits(env, u)) if (isBattleShocked(gu)) return true;
  return false;
}

export function roarOfMorkTargets(env: HookEnv, psykerId: string): string[] {
  const out: string[] = [];
  const p = unit(env.state, psykerId);
  const owner = gint(p.owner, 0);
  const all = dictOr(env.state.units);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) === owner || !isOnBattlefield(u, env.state)) continue;
    if (gdStr(u.attached_to ?? '') !== '') continue;
    if (groupIsMv(env, u)) continue;
    let d = Infinity;
    for (const gid of attachedGroupIds(env.state, psykerId)) d = Math.min(d, unitDistanceInchesById(env.state, gstr(gid), uid));
    if (d <= 12.0 + 0.001) out.push(uid);
  }
  return out;
}

function roarOffers(env: HookEnv, player: number, _ctx: Dict): Dict[] {
  if (activePlayer(env.state) !== player) return [];
  const targets: Dict[] = [];
  for (const uid of wurrbandPsykers(env, player)) {
    if (psykerBlocked(env, uid, 'Roar of Mork')) continue;
    const enemies = roarOfMorkTargets(env, uid);
    if (enemies.length === 0) continue;
    const opts = enemies.map((eid) => ({ id: eid, label: gdFormat('%s (%.1f")', [unitName(env.state, eid), unitDistanceInchesById(env.state, uid, eid)]) }));
    targets.push({
      unit_id: uid,
      label: unitName(env.state, uid),
      secondary: { kind: 'unit', prompt: 'ROAR OF MORK: select one enemy unit (not MONSTER/VEHICLE) within 12" — it makes a battle-shock roll', options: opts },
    });
  }
  if (targets.length === 0) return [];
  return [
    {
      stratagem_id: RULE_ROAR_OF_MORK,
      name: 'ROAR OF MORK (psychic level 1)',
      cp_cost: 0,
      rule: true,
      type: 'Wurrband psychic ability (free)',
      effect_text:
        'Psychic roll (D6): on a 1 this unit is battle-shocked. Select one enemy unit (excluding MONSTER/VEHICLE) within 12": it makes a battle-shock roll, -1 for every 10 models in this unit.',
      targets,
    },
  ];
}

/** CommandPhase._has_battle_shock_immunity (CommandPhase.gd:437): FEARLESS / ATSKNF keyword or ability. */
export function hasBattleShockImmunity(keywords: readonly unknown[], abilities: readonly unknown[]): boolean {
  for (const kw of keywords) {
    const k = gdStr(kw).toUpperCase();
    if (k === 'FEARLESS' || k === 'AND THEY SHALL KNOW NO FEAR') return true;
  }
  for (const ab of abilities) {
    const n = (isDict(ab) ? gdStr(ab.name ?? '') : gdStr(ab)).toUpperCase();
    if (n === 'FEARLESS' || n === 'AND THEY SHALL KNOW NO FEAR') return true;
  }
  return false;
}

function useRoar(env: HookEnv, player: number, psykerId: string, ctx: Dict): Dict {
  const p = unit(env.state, psykerId);
  if (isEmpty(p) || gint(p.owner, 0) !== player) return { success: false, error: `Roar of Mork: unknown psyker ${psykerId}`, diffs: [] };
  const chk = need('canUsePsychic', 'OrkArmyRules11e.can_use_psychic')(env, psykerId, 'Roar of Mork');
  if (!gbool(chk.ok ?? true)) return { success: false, error: gstr(chk.reason ?? ''), diffs: [] };
  const enemyId = gstr(ctx.secondary_id ?? '');
  if (enemyId === '' || !roarOfMorkTargets(env, psykerId).includes(enemyId)) return { success: false, error: 'Roar of Mork: pick an enemy unit (not MONSTER/VEHICLE) within 12"', diffs: [] };
  // Godot applies these mid-function (_apply) and reads on: a working copy.
  const work = cloneValue(env.state);
  const wenv: HookEnv = { ctx: env.ctx, state: work };
  const diffs: Change[] = [...need('recordPsychicUse', 'OrkArmyRules11e.record_psychic_use')(env, psykerId, 'Roar of Mork')];
  const rng = makeRng(env);
  let roll = d6(rng);
  roll = enhPsychicReroll(env, psykerId, roll, rng);
  const lines: string[] = [`ROAR OF MORK — ${unitName(env.state, psykerId)} psychic roll: ${roll}`];
  if (roll === 1) {
    diffs.push(...battleShockDiffs(env, p));
    lines.push(`on a 1 ${unitName(env.state, psykerId)} is battle-shocked`);
  }
  applyChanges(work, diffs);
  const models = groupAliveModels(wenv, unit(work, psykerId));
  const mod = -Math.trunc(models / 10);
  const e = unit(work, enemyId);
  const immune = hasBattleShockImmunity(dictOr(e.meta).keywords ?? [], dictOr(e.meta).abilities ?? []);
  if (immune) lines.push(`${unitName(work, enemyId)} is immune to battle-shock`);
  else {
    const ld = need('effectiveLeadership', '2.11 CommandPhase._get_effective_leadership')(wenv, enemyId);
    const tx = new Tx(work);
    const frng = env.ctx.seeds.make();
    const r = forceBattleShockTest(env.ctx, work, tx, enemyId, ld, { randi_range: (a: number, b: number) => frng.randiRange(a, b) }, mod, 'Roar of Mork');
    diffs.push(...((r.diffs ?? []) as Change[]));
    lines.push(
      `${unitName(work, enemyId)} battle-shock roll ${gdStr(r.dice ?? [])}${mod !== 0 ? ` ${mod} (${models} models)` : ''} = ${gint(r.total, 0)} vs Ld ${gint(r.leadership, 0)}: ${gbool(r.passed ?? true) ? 'passed' : 'FAILED — battle-shocked'}`,
    );
  }
  const msg = lines.join('; ');
  log(env, msg);
  event(env, player, msg);
  toast(env, msg);
  return { success: true, diffs, stratagem_name: 'Roar of Mork', message: msg };
}

/** fight_start_window_entries(active_player): the Visions of Violence window, active player first. */
export function fightStartWindowEntries(env: HookEnv, activeP: number): Dict[] {
  const out: Dict[] = [];
  const other = activeP === 1 ? 2 : 1;
  for (const p of [activeP, other]) {
    if (wurrbandPsykers(env, p).length === 0) continue;
    out.push({ player: p, window_id: WINDOW_FIGHT_START, ctx: { phase: 'fight', header: 'Start of the Fight phase — Visions of Violence?', decider_prompt: 'use a psychic ability?' } });
  }
  return out;
}

function visionsOffers(env: HookEnv, player: number, _ctx: Dict): Dict[] {
  const targets: Dict[] = [];
  for (const uid of wurrbandPsykers(env, player)) {
    if (psykerBlocked(env, uid, 'Visions of Violence')) continue;
    if (gbool(dictOr(unit(env.state, uid).flags)[F_VISIONS_FF] ?? false)) continue;
    targets.push({ unit_id: uid, label: unitName(env.state, uid) });
  }
  if (targets.length === 0) return [];
  return [
    {
      stratagem_id: RULE_VISIONS,
      name: 'VISIONS OF VIOLENCE (psychic level 1)',
      cp_cost: 0,
      rule: true,
      type: 'Wurrband psychic ability (free)',
      effect_text: 'Psychic roll (D6): on a 1 this unit is battle-shocked. This unit has Fights First.',
      targets,
    },
  ];
}

function useVisions(env: HookEnv, player: number, psykerId: string): Dict {
  const p = unit(env.state, psykerId);
  if (isEmpty(p) || gint(p.owner, 0) !== player) return { success: false, error: `Visions of Violence: unknown psyker ${psykerId}`, diffs: [] };
  const chk = need('canUsePsychic', 'OrkArmyRules11e.can_use_psychic')(env, psykerId, 'Visions of Violence');
  if (!gbool(chk.ok ?? true)) return { success: false, error: gstr(chk.reason ?? ''), diffs: [] };
  const diffs: Change[] = [...need('recordPsychicUse', 'OrkArmyRules11e.record_psychic_use')(env, psykerId, 'Visions of Violence')];
  const vrng = makeRng(env);
  let roll = d6(vrng);
  roll = enhPsychicReroll(env, psykerId, roll, vrng);
  const lines: string[] = [`VISIONS OF VIOLENCE — ${unitName(env.state, psykerId)} psychic roll: ${roll}`];
  if (roll === 1) {
    diffs.push(...battleShockDiffs(env, p));
    lines.push('on a 1 it is battle-shocked');
  }
  for (const gu of groupUnits(env, p)) {
    const gid = gstr(gu.id ?? '');
    if (!gbool(dictOr(gu.flags).fights_first ?? false)) {
      diffs.push({ op: 'set', path: `units.${gid}.flags.fights_first`, value: true } as Change);
      diffs.push({ op: 'set', path: `units.${gid}.flags.${F_VISIONS_FF}`, value: true } as Change);
    }
  }
  lines.push(`${unitName(env.state, psykerId)} has Fights First this phase`);
  const msg = lines.join('; ');
  log(env, msg);
  event(env, player, msg);
  toast(env, msg);
  return { success: true, diffs, stratagem_name: 'Visions of Violence', message: msg };
}

// ===========================================================================
// Rule offers :1184-1296
// ===========================================================================

export function isRuleOfferId(sid: string): boolean {
  return gstr(sid).startsWith(RULE_PREFIX);
}

/** StratagemManager.get_window_offers hook: the free rule choices for this window. */
export function windowOffers(env: HookEnv, player: number, windowId: string, ctx: Dict): Dict[] {
  switch (windowId) {
    case 'unit_selected_to_shoot':
    case 'unit_selected_to_fight':
      return tryDatOffers(env, player, windowId, ctx);
    case 'movement_phase_end':
      return roarOffers(env, player, ctx);
    case WINDOW_FIGHT_START:
      return visionsOffers(env, player, ctx);
    case WINDOW_HOP_SPLAT:
      return hopSplatOffers(env, player, ctx);
    case WINDOW_WAR_CRY:
      return need('warCryOffers', 'OrkArmyRules11e.war_cry_offers')(env, player, windowId, ctx);
  }
  return [];
}

/**
 * StratagemManager.use_stratagem hook for an Ork rule offer (no CP, no
 * stratagem bookkeeping). Godot dispatched on is_rule_offer_id before calling
 * it; the registry's `first` combination does not, so a non-Ork id returns
 * undefined (the next codex's use_rule_offer answers). `diffs` were applied
 * in place in Godot: the caller applies them.
 */
export function useRuleOffer(env: HookEnv, player: number, sid: string, targetUnitId: string, ctx: Dict): Dict | undefined {
  if (!isRuleOfferId(sid)) return undefined;
  let res: Dict;
  switch (sid) {
    case RULE_TRY_DAT_BUTTON:
      res = useTryDat(env, player, targetUnitId, ctx);
      break;
    case RULE_ROAR_OF_MORK:
      res = useRoar(env, player, targetUnitId, ctx);
      break;
    case RULE_VISIONS:
      res = useVisions(env, player, targetUnitId);
      break;
    case RULE_HOP_SPLAT: {
      const shooterId = gstr(ctx.unit_id ?? '');
      if (!((ctx.hop_splat_options ?? []) as unknown[]).map(gstr).includes(targetUnitId)) {
        res = { success: false, error: `Hop Splat: ${targetUnitId} is not within 3" of the target`, diffs: [] };
      } else res = { success: true, diffs: resolveHopSplat(env, shooterId, targetUnitId), stratagem_name: 'Hop Splat!' };
      break;
    }
    case RULE_WAR_CRY:
      res = need('useWarCry', 'OrkArmyRules11e.use_war_cry')(env, player);
      break;
    default:
      res = { success: false, error: `unknown Codex: Orks rule offer ${sid}`, diffs: [] };
  }
  if (gbool(res.success ?? false)) {
    res.reopen_window = sid !== RULE_HOP_SPLAT;
    res.rule_use = true;
  }
  return res;
}

/**
 * AIDecisionMaker.decide_window_stratagem hook (Phase 4 AI calls it): the AI
 * answers rule offers first; {} = none worth using. Synchronous.
 */
export function aiDecide(env: HookEnv, _player: number, _windowId: string, offers: readonly Dict[], _ctx: Dict): Dict {
  for (const offer of offers) {
    const sid = gstr(offer.stratagem_id ?? '');
    if (!isRuleOfferId(sid)) continue;
    const targets: Dict[] = offer.targets ?? [];
    if (targets.length === 0) continue;
    if (sid === RULE_TRY_DAT_BUTTON) {
      const t = targets[0];
      return { use: true, stratagem_id: sid, target_unit_id: gstr(t.unit_id ?? ''), context: { variant_id: gstr(t.ai_variant ?? 'one') }, name: gstr(offer.name ?? sid) };
    }
    if (sid === RULE_HOP_SPLAT) {
      const ids = targets.map((x) => gstr(x.unit_id ?? ''));
      return { use: true, stratagem_id: sid, target_unit_id: aiPickHopSplat(env, ids), context: {}, name: gstr(offer.name ?? sid) };
    }
    if (sid === RULE_ROAR_OF_MORK) {
      for (const t of targets) {
        const pick = aiRoarPick(env, dictOr(t.secondary).options ?? []);
        if (pick !== '') return { use: true, stratagem_id: sid, target_unit_id: gstr(t.unit_id ?? ''), context: { secondary_id: pick }, name: gstr(offer.name ?? sid) };
      }
    } else if (sid === RULE_VISIONS) {
      for (const t of targets) {
        const uid = gstr(t.unit_id ?? '');
        if (aiVisionsWorthIt(env, uid)) return { use: true, stratagem_id: sid, target_unit_id: uid, context: {}, name: gstr(offer.name ?? sid) };
      }
    }
    // RULE_WAR_CRY: the AI calls its Waaagh! in its own Command phase (AIDecisionMaker).
  }
  return {};
}

function aiRoarPick(env: HookEnv, options: readonly Dict[]): string {
  let best = '';
  let bestScore = -1.0;
  for (const o of options) {
    const eid = gstr(o.id ?? '');
    const e = unit(env.state, eid);
    if (isEmpty(e) || groupBattleShocked(env, e)) continue;
    const score = points(e) + 1.0;
    if (score > bestScore) {
      bestScore = score;
      best = eid;
    }
  }
  return best;
}

function aiVisionsWorthIt(env: HookEnv, uid: string): boolean {
  for (const gid of attachedGroupIds(env.state, uid)) if (isUnitEngaged(gstr(gid), env.state)) return true;
  return false;
}

/** Strip rule offers from a list (AI stratagem scoring keeps to real ones). */
export function isRuleOffer(offer: Dict): boolean {
  return gbool(offer.rule ?? false) || isRuleOfferId(gstr(offer.stratagem_id ?? ''));
}

// ===========================================================================
// Lifecycle :1298-1340
// ===========================================================================

/** "When this unit has shot": Try Dat Button!'s two-dice hazard roll, then its and Unpredictable Genius's effects end. */
export function onUnitHasShot(env: HookEnv, unitId: string): Change[] {
  const diffs: Change[] = [];
  const t = finishTryDat(env, unitId, 'has shot');
  diffs.push(...t);
  // _finish_ug reads the state after Try Dat Button!'s diffs were applied (in place in Godot).
  diffs.push(...finishUg({ ctx: env.ctx, state: t.length > 0 ? appliedView(env.state, t) : env.state }, unitId, 'has shot'));
  return diffs;
}

/** FightPhase activation end ("when this unit has fought"). */
export function onUnitHasFought(env: HookEnv, unitId: string): Change[] {
  return finishTryDat(env, unitId, 'has fought');
}

/**
 * on_phase_end(phase_name): nothing outlives its phase. Called by
 * ShootingPhase / FightPhase._on_phase_exit with "shooting" / "fight" (a
 * String), never by BasePhase.exit_phase (which passes the int phase to the
 * Custodes hook that shares the name): an int phase is ignored here.
 * Godot applied _finish_ug mid-loop and then the whole list again (the second
 * application of those diffs is a no-op); the diffs are returned once.
 */
export function onPhaseEnd(env: HookEnv, phase: unknown): Change[] {
  if (typeof phase !== 'string') return [];
  // Only finishUg writes into `work` (applyChanges): copy the state only when it can run (perf; reads are the same either way).
  const mayWrite = phase === 'shooting' && Object.keys(dictOr(env.state.units)).some((uid) => Object.prototype.hasOwnProperty.call(dictOr(dictOr(dictOr(env.state.units)[uid]).flags), F_UG));
  const work = mayWrite ? cloneValue(env.state) : env.state;
  const wenv: HookEnv = { ctx: env.ctx, state: work };
  const diffs: Change[] = [];
  const all = dictOr(work.units);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    const flags = dictOr(u.flags);
    if (Object.prototype.hasOwnProperty.call(flags, F_TDB)) diffs.push({ op: 'remove', path: `units.${uid}.flags.${F_TDB}` } as Change);
    if (phase === 'shooting' && Object.prototype.hasOwnProperty.call(flags, F_UG)) {
      const ug = finishUg(wenv, uid, 'end of the Shooting phase');
      applyChanges(work, ug);
      diffs.push(...ug);
    }
    const flagsNow = dictOr(dictOr(dictOr(work.units)[uid]).flags);
    if (phase === 'fight' && gbool(flagsNow[F_VISIONS_FF] ?? false)) {
      diffs.push({ op: 'remove', path: `units.${uid}.flags.${F_VISIONS_FF}` } as Change);
      if (!gbool(flagsNow.charged_this_turn ?? false)) diffs.push({ op: 'remove', path: `units.${uid}.flags.fights_first` } as Change);
    }
    if (phase === 'fight' && gstr(flagsNow.ork11e_fod_source ?? '') === "'Ard as Nails") diffs.push({ op: 'remove', path: `units.${uid}.flags.ork11e_fod_source` } as Change);
  }
  if (diffs.length > 0) log(env, `end of the ${phase} phase: ${diffs.length} leftover rule flag op(s) cleared`);
  return diffs;
}

// ===========================================================================
// Registration
// ===========================================================================

/** Register the OrkDetachments11e implementations (source tags = the Godot function). */
export function registerOrkDetachments(codex: CodexHooks): CodexHooks {
  const S = 'OrkDetachments11e.';
  codex.register('advance_allows_charge', (env, u) => advanceAllowsCharge(env, u), S + 'advance_allows_charge');
  codex.register('advance_roll_override', (env, u) => advanceRollOverride(env, u), S + 'advance_roll_override');
  codex.register('apply_keyword_grants', (env, player) => applyKeywordGrants(env, player), S + 'apply_keyword_grants');
  codex.register('ard_as_nails_applies', (env, u) => ardAsNailsApplies(env, u), S + 'ard_as_nails_applies');
  codex.register('ard_as_nails_roll_modifier', (env, u) => ardAsNailsRollModifier(env, u), S + 'ard_as_nails_roll_modifier');
  codex.register('attack_ap_bonus', (env, a, t, board) => attackApBonus(env, a, t, board), S + 'attack_ap_bonus');
  codex.register('attacks_bonus_per_model', (env, a) => attacksBonusPerModel(env, a), S + 'attacks_bonus_per_model');
  codex.register('charge_reroll_source', (env, u) => chargeRerollSource(env, u), S + 'charge_reroll_source');
  codex.register('fall_back_allows_charge', (env, u) => fallBackAllowsCharge(env, u), S + 'fall_back_allows_charge');
  codex.register('fight_start_window_entries', (env, p) => fightStartWindowEntries(env, p), S + 'fight_start_window_entries');
  codex.register('hit_plus_one_source', (env, a, t, m, board) => hitPlusOneSource(env, a, t, m, board), S + 'hit_plus_one_source');
  codex.register('hit_reroll_ones_source', (env, a, t, m, board) => hitRerollOnesSource(env, a, t, m, board), S + 'hit_reroll_ones_source');
  codex.register('hop_splat_after_window', (env, c, wr) => hopSplatAfterWindow(env, c, wr), S + 'hop_splat_after_window');
  codex.register('hop_splat_window_entry', (env, sid, tid, opts) => hopSplatWindowEntry(env, sid, tid, opts) as never, S + 'hop_splat_window_entry');
  codex.register('is_rule_offer_id', (_env, sid) => isRuleOfferId(sid), S + 'is_rule_offer_id');
  codex.register('melee_lethal_hits_source', (env, a, t, board) => meleeLethalHitsSource(env, a, t, board), S + 'melee_lethal_hits_source');
  codex.register('melee_sustained_hits', (env, a, board) => meleeSustainedHits(env, a, board) as never, S + 'melee_sustained_hits');
  codex.register('move_keeps_action_eligibility', (env, u) => moveKeepsActionEligibility(env, u), S + 'move_keeps_action_eligibility');
  codex.register('on_phase_end', (env, phase) => onPhaseEnd(env, phase), S + 'on_phase_end');
  codex.register('on_unit_has_fought', (env, uid) => onUnitHasFought(env, uid), S + 'on_unit_has_fought');
  codex.register('on_unit_has_shot', (env, uid) => onUnitHasShot(env, uid), S + 'on_unit_has_shot');
  codex.register('range_bonus_inches', (env, a, wp) => rangeBonusInches(env, a, wp), S + 'range_bonus_inches');
  codex.register('ranged_attacks_have_assault', (env, u) => rangedAttacksHaveAssault(env, u), S + 'ranged_attacks_have_assault');
  codex.register('report_advance_roll_changed', (env, uid, old) => reportAdvanceRollChanged(env, uid, old), S + 'report_advance_roll_changed');
  codex.register('reserves_points_value', (env, u) => reservesPointsValue(env, u), S + 'reserves_points_value');
  codex.register('strength_bonus', (env, a, wid, board) => strengthBonus(env, a, wid, board) as never, S + 'strength_bonus');
  codex.register('target_invuln', (env, a, t, inv) => targetInvuln(env, a, t, inv), S + 'target_invuln');
  codex.register('target_toughness', (env, a, t, tough) => targetToughness(env, a, t, tough), S + 'target_toughness');
  codex.register('ug_on_targets_confirmed', (env, sid, asg, seed, ai) => ugOnTargetsConfirmed(env, sid, asg, seed ?? -1, ai ?? false) as never, S + 'ug_on_targets_confirmed');
  codex.register('unit_ranged_assault_11e', (env, u) => unitRangedAssault11e(env, u), S + 'unit_ranged_assault_11e');
  codex.register('use_rule_offer', (env, p, sid, tid, c) => useRuleOffer(env, p, sid, tid, c) as never, S + 'use_rule_offer');
  codex.register('window_offers', (env, p, wid, c) => windowOffers(env, p, wid, c) as never, S + 'window_offers');
  return codex;
}
