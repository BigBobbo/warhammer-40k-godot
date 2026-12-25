// CustodesKatah.gd (744 lines) — Codex: Adeptus Custodes (11e) ARMY RULES
// (WP-C3), checklist 3.3: Martial Ka'tah (readied step, the six ka'tah cards
// offered in the stratagem windows of their WHEN, use, effects, expiry),
// Master of Ka'tahs, Aegis of the Emperor / Daughters of the Abyss / Psychic
// Null FNP, Aquila Commander, the Anathema Psykana WARLORD rule, the Favoured
// Ka'tah API (answered by detachments.ts) and the AI pick.
//
// Godot applies the diffs of on_command_phase_start / on_battle_round_start /
// use_katah itself and returns them; here every function returns its diffs and
// the call site applies them once. on_phase_exit is in index.ts (session U).

import type { Change } from '../../core/diff.ts';
import type { HookEnv } from '../hooks.ts';
import { playerDetachments } from '../../data/army/army-detachments.ts';
import {
  activePlayer,
  attachedGroupIds,
  battleRound,
  currentPhase,
  gbool,
  gint,
  gstr,
  hasAbility,
  hasKeyword,
  headId,
  isAlive,
  isMonsterOrVehicle,
  isOnBattlefieldPlaced,
  playerCp,
  removeFlagDiffs,
  setFlagDiffs,
  unit,
  unitDistanceInches,
  unitName,
  units,
} from '../common.ts';
import type { Dict } from '../common.ts';
import { anyEnemyWithinInches, arrOr, dictOr, engagedEnemyIds, gdFormat, isDict, gameLog, katahGroupUnion, logInfo, nearestEnemyInches, withScratch } from './common.ts';
import type { Scratch } from './common.ts';
import { favouredKatah, favouredKatahExtraEffect, favouredKatahSecondary, favouredKatahText, allowsAnathemaPsykanaWarlord } from './detachments.ts';

export const ABILITY_KATAH = "Martial Ka'tah";
export const ABILITY_MASTER = "Master of Ka'tahs";
export const ABILITY_AEGIS = 'Aegis of the Emperor';
export const ABILITY_AQUILA = 'Aquila Commander';
export const ABILITY_DAUGHTERS = 'Daughters of the Abyss';
export const KW_CUSTODES = 'ADEPTUS CUSTODES';
export const KW_ANATHEMA = 'ANATHEMA PSYKANA';

export const FLAG_READIED = 'cus11e_readied';
export const FLAG_MASTER_ROUND = 'cus11e_master_of_katahs_round';
export const FLAG_AQUILA_ROUND = 'cus11e_aquila_round';
export const FLAG_AQUILA_CP_ROUND = 'cus11e_aquila_cp_round';
export const FLAG_LAST_KATAH = 'cus11e_katah_last';
export const OFFER_PREFIX = 'cus11e_katah_';
export const MASTER_VARIANT = 'master_of_katahs';

export const AEGIS_FNP = 5;
export const DAUGHTERS_FNP = 3;
export const PSYCHIC_NULL_FNP = 5;
export const PSYCHIC_NULL_RANGE_IN = 6.0;
export const FIGHT_START_RANGE_IN = 6.0;

export const KATAH_ORDER = ['conservai', 'calistus', 'salvus', 'dacatarai', 'kaptaris', 'rendax'] as const;

interface KatahSpec {
  name: string;
  window: string;
  phase: number;
  own_turn: boolean;
  expires: 'turn' | 'phase';
  when: string;
  target: string;
  effect: string;
  short: string;
}

/** CustodesKatah.gd:94-143. Phases: GameStateData.Phase ints. */
export const KATAHS: { readonly [id: string]: KatahSpec } = Object.freeze({
  conservai: {
    name: 'CONSERVAI', window: 'command_phase_main', phase: 6, own_turn: true, expires: 'turn',
    when: 'Your Command phase.',
    target: 'One friendly readied unit.',
    effect: 'Until the end of the turn: being engaged / battle-shocked does not prevent your unit from being eligible to start an action. Starting an action does not prevent your unit from being eligible to shoot.',
    short: 'can start actions while engaged / battle-shocked, and still shoot after starting one (this turn)',
  },
  calistus: {
    name: 'CALISTUS', window: 'unit_selected_to_move', phase: 7, own_turn: true, expires: 'phase',
    when: 'Your Movement phase, when a friendly readied unit is selected to move.',
    target: 'That readied unit.',
    effect: 'When your unit makes a normal / advance / fall-back move, your unit can move through all types of model.',
    short: 'normal / advance / fall-back moves can move through all models (this phase)',
  },
  salvus: {
    name: 'SALVUS', window: 'unit_selected_to_shoot', phase: 8, own_turn: true, expires: 'phase',
    when: 'Your Shooting phase, when a friendly readied unit is selected to shoot.',
    target: 'That readied unit.',
    effect: "Your unit can ignore modifiers to your unit's: BS. Hit rolls and wound rolls.",
    short: 'ignores modifiers to its BS, hit rolls and wound rolls (this phase)',
  },
  dacatarai: {
    name: 'DACATARAI', window: 'fight_phase_start', phase: 10, own_turn: false, expires: 'phase',
    when: 'Start of the Fight phase.',
    target: 'One friendly readied unit.',
    effect: "Your unit's melee attacks that target an enemy unit (excluding MONSTER / VEHICLE units) can re-roll hit rolls of 1.",
    short: 'melee attacks vs non-MONSTER/VEHICLE units re-roll hit rolls of 1 (this phase)',
  },
  kaptaris: {
    name: 'KAPTARIS', window: 'fight_phase_start', phase: 10, own_turn: false, expires: 'phase',
    when: 'Start of the Fight phase.',
    target: 'One friendly readied unit.',
    effect: 'Melee attacks that target your unit have -1 to hit rolls.',
    short: 'melee attacks that target it have -1 to hit (this phase)',
  },
  rendax: {
    name: 'RENDAX', window: 'unit_selected_to_fight', phase: 10, own_turn: false, expires: 'phase',
    when: 'Fight phase, when a friendly readied unit is selected to fight.',
    target: 'One friendly readied unit.',
    effect: "Your unit's melee attacks have [LETHAL HITS: MONSTER/VEHICLE].",
    short: 'melee attacks have [LETHAL HITS: MONSTER/VEHICLE] (this phase)',
  },
});

const hasK = (id: string): boolean => Object.prototype.hasOwnProperty.call(KATAHS, id);

// --- identity (:149-176) ------------------------------------------------------------------

export const offerId = (katahId: string): string => OFFER_PREFIX + katahId;
export const flagFor = (katahId: string): string => OFFER_PREFIX + katahId;

export function isKatahOfferId(sid: string): boolean {
  return sid.startsWith(OFFER_PREFIX) && hasK(sid.slice(OFFER_PREFIX.length));
}

export function katahIdFromOffer(sid: string): string {
  return isKatahOfferId(sid) ? sid.slice(OFFER_PREFIX.length) : '';
}

export function isKatahOffer(offer: Dict): boolean {
  return gstr(offer.kind ?? '') === 'katah' || isKatahOfferId(gstr(offer.stratagem_id ?? ''));
}

export function stripKatahOffers(offers: unknown[]): Dict[] {
  return offers.filter((o): o is Dict => isDict(o) && !isKatahOffer(o));
}

export function onlyKatahOffers(offers: unknown[]): Dict[] {
  return offers.filter((o): o is Dict => isDict(o) && isKatahOffer(o));
}

export function katahDisplayName(katahId: string): string {
  return hasK(katahId) ? KATAHS[katahId].name : katahId.toUpperCase();
}

export function katahShort(katahId: string): string {
  return hasK(katahId) ? KATAHS[katahId].short : '';
}

// --- readied state (:182-240) ----------------------------------------------------------------

export function hasMartialKatah(u: Dict): boolean {
  return hasKeyword(u, KW_CUSTODES) && hasAbility(u, ABILITY_KATAH);
}

export function groupHasMartialKatah(state: Dict, unitId: string): boolean {
  for (const gid of attachedGroupIds(state, unitId)) if (hasMartialKatah(unit(state, gid))) return true;
  return false;
}

export function isReadied(state: Dict, unitId: string): boolean {
  for (const gid of attachedGroupIds(state, unitId)) if (gbool(dictOr(unit(state, gid).flags)[FLAG_READIED] ?? false)) return true;
  return false;
}

export function unitDictReadied(u: Dict): boolean {
  return gbool(dictOr(u.flags)[FLAG_READIED] ?? false);
}

/** Ready the whole (Attached) unit (also SUPERHUMAN FOCUS, WP-C5). */
export function readyDiffs(state: Dict, unitId: string): Change[] {
  return setFlagDiffs(attachedGroupIds(state, unitId), FLAG_READIED, true);
}

export function unreadyDiffs(state: Dict, unitId: string): Change[] {
  return setFlagDiffs(attachedGroupIds(state, unitId), FLAG_READIED, false);
}

export function activeKatahs(u: Dict): string[] {
  const flags = dictOr(u.flags);
  return KATAH_ORDER.filter((k) => gbool(flags[flagFor(k)] ?? false));
}

export function katahActive(u: Dict, katahId: string): boolean {
  return gbool(dictOr(u.flags)[flagFor(katahId)] ?? false);
}

export function masterComponent(state: Dict, unitId: string): string {
  for (const gid of attachedGroupIds(state, unitId)) {
    const gu = unit(state, gid);
    if (isAlive(gu) && hasAbility(gu, ABILITY_MASTER)) return gid;
  }
  return '';
}

export function masterAvailable(state: Dict, unitId: string): boolean {
  if (masterComponent(state, unitId) === '' || isReadied(state, unitId)) return false;
  const rnd = battleRound(state);
  for (const gid of attachedGroupIds(state, unitId)) if (gint(dictOr(unit(state, gid).flags)[FLAG_MASTER_ROUND], -1) === rnd) return false;
  return true;
}

// --- phase hooks (:249-323) -------------------------------------------------------------------

/** Readied step at the start of `player`'s Command phase (+ the previous turn's Conservai expires). */
export function onCommandPhaseStart(env: HookEnv, player: number): Change[] {
  const state = env.state;
  const all = units(state);
  const diffs: Change[] = [...removeFlagDiffs(state, Object.keys(all), flagFor('conservai'))];
  const readied: string[] = [];
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) !== player || !isAlive(u) || !hasMartialKatah(u)) continue;
    readied.push(uid);
    if (!gbool(dictOr(u.flags)[FLAG_READIED] ?? false)) diffs.push({ op: 'set', path: `units.${uid}.flags.${FLAG_READIED}`, value: true } as Change);
  }
  if (readied.length > 0) {
    logInfo(env, gdFormat("[CustodesKatah] Martial Ka'tah: start of P%d's Command phase — %d unit(s) readied: %s", [player, readied.length, gdStrArr(readied)]));
    gameLog(env, player, gdFormat("Martial Ka'tah: %d unit(s) readied", [readied.length]));
  }
  return diffs;
}

/** Godot str() of an Array of Strings: ["a", "b"]. */
function gdStrArr(a: readonly string[]): string {
  return `[${a.map((x) => `"${x}"`).join(', ')}]`;
}

/** End of a phase: the phase-scoped ka'tah effects expire (Conservai lasts the turn). */
export function onPhaseExit(state: Dict): Change[] {
  const ids = Object.keys(units(state));
  const out: Change[] = [];
  for (const kid of KATAH_ORDER) if (KATAHS[kid].expires === 'phase') out.push(...removeFlagDiffs(state, ids, flagFor(kid)));
  return out;
}

/** AQUILA COMMANDER: +1CP at the start of the battle round when the WARLORD has it (once per round). */
export function onBattleRoundStart(env: HookEnv, round: number): Change[] {
  const state = env.state;
  const diffs: Change[] = [];
  for (const p of [1, 2]) {
    const wid = warlordId(state, p);
    if (wid === '') continue;
    const w = unit(state, wid);
    if (!isAlive(w) || !hasAbility(w, ABILITY_AQUILA)) continue;
    if (gint(dictOr(w.flags)[FLAG_AQUILA_ROUND], -1) === round) {
      logInfo(env, gdFormat('[CustodesKatah] Aquila Commander: P%d already resolved for battle round %d', [p, round]));
      continue;
    }
    const cpBefore = playerCp(state, p);
    diffs.push({ op: 'set', path: `players.${p}.cp`, value: cpBefore + 1 } as Change);
    diffs.push({ op: 'set', path: `units.${wid}.flags.${FLAG_AQUILA_ROUND}`, value: round } as Change);
    diffs.push({ op: 'set', path: `units.${wid}.flags.${FLAG_AQUILA_CP_ROUND}`, value: round } as Change);
    // Common.log_info + Common.game_log (CustodesKatah.gd:313-314): the debug line and the Game Log entry
    gameLog(env, p, `Aquila Commander (${unitName(state, wid)}, Warlord): +1CP`, gdFormat("[CustodesKatah] Aquila Commander: P%d's WARLORD %s — +1CP at the start of battle round %d (%d -> %d)", [p, unitName(state, wid), round, cpBefore, cpBefore + 1]));
  }
  return diffs;
}

export function warlordId(state: Dict, player: number): string {
  const all = units(state);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) === player && gbool(dictOr(u.meta).is_warlord ?? false)) return uid;
  }
  return '';
}

// --- ka'tah windows (:331-494) ---------------------------------------------------------------

/** The ka'tah cards `player` may use in `windowId` now (StratagemManager offer shape + kind "katah"). */
export function windowOffers(env: HookEnv, player: number, windowId: string, ctx: Dict): Dict[] {
  const state = env.state;
  const offers: Dict[] = [];
  if (player <= 0) return offers;
  const phase = currentPhase(state);
  const ownTurn = player === activePlayer(state);
  for (const kid of KATAH_ORDER) {
    const spec = KATAHS[kid];
    if (spec.window !== windowId || spec.phase !== phase) continue;
    if (spec.own_turn && !ownTurn) continue;
    const targets: Dict[] = [];
    for (const uid of windowCandidates(state, player, kid, windowId, ctx)) {
      const entry = targetEntry(env, player, kid, uid, ctx);
      if (Object.keys(entry).length > 0) targets.push(entry);
    }
    if (targets.length === 0) continue;
    offers.push(offer(env, player, kid, targets));
  }
  if (offers.length > 0) logInfo(env, `[CustodesKatah] window ${windowId} (P${player}): ka'tah offers [${offers.map((o) => `"${o.name} x${o.targets.length}"`).join(', ')}]`);
  return offers;
}

function windowCandidates(state: Dict, player: number, kid: string, windowId: string, ctx: Dict): string[] {
  const out: string[] = [];
  switch (windowId) {
    case 'unit_selected_to_move':
      if (!['normal', 'advance', 'fall_back'].includes(gstr(ctx.move_type ?? 'normal'))) return out;
      out.push(gstr(ctx.unit_id ?? ''));
      break;
    case 'unit_selected_to_shoot':
    case 'unit_selected_to_fight':
      out.push(gstr(ctx.unit_id ?? ''));
      break;
    case 'command_phase_main':
    case 'fight_phase_start':
      for (const uid of Object.keys(units(state))) {
        const head = headId(state, uid);
        if (out.includes(head)) continue;
        if (gint(unit(state, head).owner, 0) !== player) continue;
        if (windowId === 'fight_phase_start') {
          // Perf (bit-identical): the pure per-head filters below first, then an early-exit range test
          // (nearest_enemy_inches(...) > 6 is "no enemy within 6"); same heads, same order.
          const hu = unit(state, head);
          if (!isOnBattlefieldPlaced(hu) || !groupHasMartialKatah(state, head) || katahActive(hu, kid)) continue;
          if (!anyEnemyWithinInches(state, katahGroupUnion(state, head), FIGHT_START_RANGE_IN)) continue;
        }
        out.push(head);
      }
      break;
  }
  const filtered: string[] = [];
  for (const uid of out) {
    if (uid === '') continue;
    const head = headId(state, uid);
    if (filtered.includes(head)) continue;
    const u = unit(state, head);
    if (gint(u.owner, 0) !== player || !isOnBattlefieldPlaced(u)) continue;
    if (!groupHasMartialKatah(state, head)) continue;
    if (katahActive(u, kid)) continue;
    filtered.push(head);
  }
  return filtered;
}

function targetEntry(env: HookEnv, player: number, kid: string, unitId: string, ctx: Dict): Dict {
  const state = env.state;
  let label = unitName(state, unitId);
  const chars = arrOr(dictOr(unit(state, unitId).attachment_data).attached_characters);
  if (chars.length > 0) label = [label, ...chars.map((c) => unitName(state, gstr(c)))].join(' + ');
  const entry: Dict = { unit_id: unitId, label };
  if (isReadied(state, unitId)) {
    // readied: the plain card
  } else if (masterAvailable(state, unitId)) {
    entry.variants = [{ id: MASTER_VARIANT, label: `Master of Ka'tahs: ready ${label}, then use ${katahDisplayName(kid)}`, cp_cost: 0 }];
    entry.require_variant = true;
  } else return {};
  const secondary = favouredKatahSecondaryFor(env, player, kid, unitId, ctx);
  if (Object.keys(secondary).length > 0) entry.secondary = secondary;
  return entry;
}

function offer(env: HookEnv, player: number, kid: string, targets: Dict[]): Dict {
  const spec = KATAHS[kid];
  let text = `WHEN: ${spec.when}\nTARGET: ${spec.target}\nEFFECT: ${spec.effect}`;
  let name = spec.name;
  if (favouredKatahFor(env.state, player) === kid) {
    name += " (Favoured Ka'tah)";
    const extra = favouredKatahText(env.state, player, kid);
    if (extra !== '') text += `\nFAVOURED KA'TAH: ${extra}`;
  }
  return {
    stratagem_id: offerId(kid),
    name,
    cp_cost: 0,
    effect_text: text,
    type: "Martial Ka'tah ability — the unit is no longer readied",
    kind: 'katah',
    katah_id: kid,
    targets,
  };
}

/**
 * Use ka'tah `sid` for `unitId` in the window of `ctx` (ctx.window_id;
 * ctx.variant_id = "master_of_katahs"; ctx.secondary_id for a Favoured Ka'tah
 * pick). Re-validates against the live offers. {success, diffs, stratagem_name, error}.
 */
export function useKatah(env: HookEnv, player: number, sid: string, unitId: string, ctx: Dict): Dict {
  const state = env.state;
  const kid = katahIdFromOffer(sid);
  const windowId = gstr(ctx.window_id ?? '');
  if (kid === '') return { success: false, error: `${sid} is not a ka'tah ability`, diffs: [] };
  const head = headId(state, unitId);
  let offered: Dict = {};
  for (const o of windowOffers(env, player, windowId, ctx)) {
    if (gstr(o.stratagem_id ?? '') !== sid) continue;
    for (const t of arrOr(o.targets)) if (gstr(dictOr(t).unit_id ?? '') === head) offered = dictOr(t);
  }
  if (Object.keys(offered).length === 0) return { success: false, error: `${unitName(state, head)} cannot use ${katahDisplayName(kid)} in ${windowId} (not readied, or not its window)`, diffs: [] };
  const variant = gstr(ctx.variant_id ?? '');
  let viaMaster = false;
  if (gbool(offered.require_variant ?? false)) {
    if (variant !== MASTER_VARIANT) return { success: false, error: `${unitName(state, head)} is not readied — use Master of Ka'tahs to ready it`, diffs: [] };
    viaMaster = true;
  } else if (variant === MASTER_VARIANT) return { success: false, error: `${unitName(state, head)} is already readied`, diffs: [] };
  const { diffs } = withScratch(state, (s: Scratch) => {
    const group = attachedGroupIds(s.state, head);
    const own: Change[] = [];
    if (viaMaster) {
      own.push(...setFlagDiffs(group, FLAG_MASTER_ROUND, battleRound(s.state)));
      logInfo(env, gdFormat("[CustodesKatah] Master of Ka'tahs (%s): %s is readied (once per battle round)", [unitName(s.state, masterComponent(s.state, head)), unitName(s.state, head)]));
    }
    own.push(...unreadyDiffs(s.state, head));
    own.push(...setFlagDiffs(group, flagFor(kid), true));
    own.push(...setFlagDiffs(group, FLAG_LAST_KATAH, kid));
    s.apply(own);
    favouredKatahExtraEffectFor(env, s, player, kid, head, ctx);
  });
  const label = gstr(offered.label ?? unitName(state, head));
  let msg = `Martial Ka'tah: ${label} uses ${katahDisplayName(kid)} — ${katahShort(kid)}`;
  if (viaMaster) msg = `Master of Ka'tahs: ${label} is readied. ${msg}`;
  gameLog(env, player, msg, gdFormat('[CustodesKatah] P%d %s (%s, %d diff(s))', [player, msg, windowId, diffs.length]));
  return { success: true, diffs, stratagem_name: `${katahDisplayName(kid)} (ka'tah)`, katah_id: kid, via_master: viaMaster };
}

// --- effects (:500-547) -------------------------------------------------------------------------

/** CALISTUS: normal / advance / fall-back moves through all models. */
export function movesThroughAllModels(u: Dict, moveMode: string): boolean {
  return katahActive(u, 'calistus') && ['NORMAL', 'ADVANCE', 'FALL_BACK'].includes(moveMode.toUpperCase());
}

export function salvusActive(u: Dict): boolean {
  return katahActive(u, 'salvus');
}

/**
 * SALVUS: remove the harmful entries of an 11e ModifierStack (BS worsening,
 * negative hit / wound modifiers) IN PLACE (Godot mutates `stack.entries`);
 * returns the sources removed.
 */
export function salvusFilterStack(env: HookEnv, u: Dict, stack: unknown): string[] {
  const removed: string[] = [];
  if (stack === null || stack === undefined || !salvusActive(u)) return removed;
  const st = stack as { entries: Dict[] };
  const kept: Dict[] = [];
  for (const e of st.entries) {
    const t = gstr(e.type ?? '');
    const v = gint(e.value ?? 0);
    if ((t === 'bs' && v > 0) || ((t === 'hit_roll' || t === 'wound_roll') && v < 0)) removed.push(gstr(e.source ?? t));
    else kept.push(e);
  }
  st.entries = kept;
  if (removed.length > 0) logInfo(env, `[CustodesKatah] SALVUS: ignoring ${gdStrArr(removed)} for ${gstr(u.id ?? '?')}`);
  return removed;
}

/** DACATARAI (attacker) / KAPTARIS (target) on one melee batch. */
export function meleeHitEffects(attacker: Dict, target: Dict): Dict {
  return {
    reroll_ones: katahActive(attacker, 'dacatarai') && !isMonsterOrVehicle(target),
    minus_one: katahActive(target, 'kaptaris'),
  };
}

export function rendaxLethalHits(attacker: Dict, target: Dict): boolean {
  return katahActive(attacker, 'rendax') && isMonsterOrVehicle(target);
}

export function conservaiActive(u: Dict): boolean {
  return katahActive(u, 'conservai');
}

// --- FNP (:557-593) -------------------------------------------------------------------------------

function betterFnp(a: number, b: number): number {
  if (a <= 0) return b;
  if (b <= 0) return a;
  return Math.min(a, b);
}

/** Best army-rule FNP vs one wound loss (0 = none). */
export function fnpVs(state: Dict, u: Dict, isPsychic: boolean, isMortal: boolean): number {
  let best = 0;
  if (isMortal && hasKeyword(u, KW_CUSTODES) && hasAbility(u, ABILITY_AEGIS)) best = betterFnp(best, AEGIS_FNP);
  if (isPsychic) {
    if (hasKeyword(u, KW_ANATHEMA) && hasAbility(u, ABILITY_DAUGHTERS)) best = betterFnp(best, DAUGHTERS_FNP);
    if (hasKeyword(u, KW_CUSTODES) && psychicNullCovers(state, u)) best = betterFnp(best, PSYCHIC_NULL_FNP);
  }
  return best;
}

export function psychicNullCovers(state: Dict, u: Dict): boolean {
  return psychicNullSource(state, u) !== '';
}

export function psychicNullSource(state: Dict, u: Dict): string {
  const owner = gint(u.owner, 0);
  const all = units(state);
  for (const sid of Object.keys(all)) {
    const s = dictOr(all[sid]);
    if (gint(s.owner, 0) !== owner || !isOnBattlefieldPlaced(s)) continue;
    if (!(hasKeyword(s, KW_ANATHEMA) && hasAbility(s, ABILITY_DAUGHTERS))) continue;
    if (sid === gstr(u.id ?? '')) return sid;
    if (unitDistanceInches(u, s) <= PSYCHIC_NULL_RANGE_IN + 0.001) return sid;
  }
  return '';
}

// --- Anathema Psykana (:602-618) --------------------------------------------------------------------

/** "" when the model may be the player's WARLORD, else the reason it may not. */
export function warlordBlockReason(u: Dict, detachment: unknown): string {
  if (!hasKeyword(u, KW_ANATHEMA)) return '';
  const dets: unknown[] = Array.isArray(detachment) ? detachment : [gstr(detachment)];
  for (const d of dets) if (allowsAnathemaPsykanaWarlord(gstr(d))) return '';
  const meta = dictOr(u.meta);
  const nm = gstr(Object.hasOwn(meta, 'display_name') ? meta.display_name : Object.hasOwn(meta, 'name') ? meta.name : u.id ?? 'this model');
  return `Anathema Psykana: an ANATHEMA PSYKANA model cannot be your WARLORD (${nm})`;
}

export function playerDetachment(state: Dict, player: number): string {
  return gstr(dictOr(dictOr(state.factions)[String(player)]).detachment ?? '');
}

/** ArmyDetachments11e.player_detachments(player, state). */
export function custodesPlayerDetachments(state: Dict, player: number): string[] {
  return playerDetachments(player, dictOr(state.factions));
}

// --- FAVOURED KA'TAH API (:646-677): answered by detachments.ts ------------------------------------

export function favouredKatahFor(state: Dict, player: number): string {
  const k = favouredKatah(state, player);
  return hasK(k) ? k : '';
}

function favouredKatahSecondaryFor(env: HookEnv, player: number, katahId: string, unitId: string, ctx: Dict): Dict {
  if (favouredKatahFor(env.state, player) !== katahId) return {};
  const s = favouredKatahSecondary(env, player, katahId, unitId, ctx);
  return isDict(s) ? s : {};
}

function favouredKatahExtraEffectFor(env: HookEnv, s: Scratch, player: number, katahId: string, unitId: string, ctx: Dict): void {
  if (favouredKatahFor(s.state, player) !== katahId) return;
  favouredKatahExtraEffect(env, s, player, katahId, unitId, ctx);
}

// --- AI (:695-744) ------------------------------------------------------------------------------------

/** At most ONE ka'tah use among `offers`, or {use: false}. */
export function aiPick(env: HookEnv, player: number, windowId: string, offers: unknown[], ctx: Dict): Dict {
  let best: Dict = { use: false };
  let bestScore = 0.0;
  for (const o0 of offers) {
    if (!isDict(o0) || !isKatahOffer(o0)) continue;
    const kid = gstr(o0.katah_id ?? katahIdFromOffer(gstr(o0.stratagem_id ?? '')));
    for (const t0 of arrOr(o0.targets)) {
      const t = dictOr(t0);
      const uid = gstr(t.unit_id ?? '');
      const viaMaster = gbool(t.require_variant ?? false);
      const sc = aiScore(env, player, kid, uid, windowId, ctx);
      const need = viaMaster ? 1.5 : 1.0;
      if (sc < need || sc <= bestScore) continue;
      bestScore = sc;
      const c: Dict = {};
      if (viaMaster) c.variant_id = MASTER_VARIANT;
      const sec = t.secondary ?? {};
      if (isDict(sec) && arrOr(sec.options).length > 0) c.secondary_id = gstr(dictOr(arrOr(sec.options)[0]).id ?? '');
      best = {
        use: true,
        stratagem_id: gstr(o0.stratagem_id ?? ''),
        target_unit_id: uid,
        context: c,
        reason: gdFormat('%s for %s (score %.1f%s)', [katahDisplayName(kid), unitName(env.state, uid), sc, viaMaster ? ", Master of Ka'tahs" : '']),
      };
    }
  }
  return best;
}

function aiScore(env: HookEnv, _player: number, kid: string, uid: string, _windowId: string, ctx: Dict): number {
  const state = env.state;
  const u = unit(state, uid);
  const engaged = engagedEnemyIds(state, uid);
  let engagedMv = false;
  for (const eid of engaged) if (isMonsterOrVehicle(unit(state, eid))) engagedMv = true;
  switch (kid) {
    case 'conservai':
      return 0.0;
    case 'calistus':
      return gstr(ctx.move_type ?? '') === 'fall_back' ? 1.5 : 0.0;
    case 'salvus':
      return nearestEnemyInches(state, katahGroupUnion(state, uid)) > 18.0 ? 1.2 : 0.0;
    case 'rendax':
      return engagedMv ? 2.0 : 0.0;
    case 'dacatarai':
      if (engaged.length === 0 || engagedMv) return 0.0;
      return gint(u.owner, 0) === activePlayer(state) ? 1.5 : 1.0;
    case 'kaptaris':
      if (engaged.length === 0 || engagedMv) return 0.0;
      return gint(u.owner, 0) !== activePlayer(state) ? 1.5 : 1.0;
  }
  return 0.0;
}
