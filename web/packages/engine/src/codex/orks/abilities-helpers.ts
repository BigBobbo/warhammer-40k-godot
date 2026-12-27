// Codex: Orks (11e) datasheet abilities — shared helpers of the combat /
// activated parts (OrkAbilities11e.gd:326-640, 1793-1935):
//   display names, rng / logging, geometry (dist_in, within, each_model_within),
//   visibility / engagement / hidden / objective-range queries, enemy / friendly
//   heads, Madcap Artillery's weapon read, post-shot candidates.
// Godot reached RulesEngine / Measurement / TerrainManager / MissionManager
// through late-bound autoloads; here each is the engine port of that function,
// reading `env.state` (Godot's GameState.state) explicitly.

import { gameLog } from '../../core/game-log.ts';
import type { HookEnv } from '../hooks.ts';
import type { DiceRng } from '../../rules/dice.ts';
import type { GodotRng } from '../../rng/pcg32.ts';
import { modelDistancePxState, pxModelFromState } from '../../rules/state-geometry.ts';
import { modelDistancePxPrepared } from '../../geometry/measure.ts';
import type { PxModel } from '../../geometry/bases.ts';
import { inEngagementRange } from '../../rules/movetypes/common.ts';
import { isUnitEngaged } from '../../rules/engagement.ts';
import { createTargetingMemo, hasLosToTargetUnit, isModelHidden } from '../../rules/visibility.ts';
import { hasLoneOperative } from '../../rules/targeting.ts';
import { unitHas } from '../../rules/unit-abilities.ts';
import { modelInObjectiveRange } from '../../missions/objectiveRange.ts';
import { missionState } from '../../missions/state.ts';
import { stateTerrainPieces } from '../../missions/util.ts';
import { ensureLoadoutResolved, getModelWeaponIds } from '../../data/loadout/stamping.ts';
import type { LoadoutContext } from '../../data/loadout/stamping.ts';
import { cloneValue } from '../../core/diff.ts';
import { PX_PER_INCH, gbool, gint, gstr, hasKeyword, isAlive, isOnBattlefield, unit, units } from '../common.ts';
import type { Dict } from '../common.ts';
import { group, groupHasKeyword, groupHeadId, groupRiledUp, orkUnported } from './abilities.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

/** OrkAbilities11e.DISPLAY (:148-170). */
export const DISPLAY: { readonly [slug: string]: string } = Object.freeze({
  boss_ammo_runt: "Boss' Ammo Runt", ammo_runts: 'Ammo Runts', pulsa_rokkit: 'Pulsa Rokkit',
  bomb_squigs: 'Bomb Squigs', bomb_squig: 'Bomb Squig', rokkit_charge: 'Rokkit Charge',
  krushin_impetus: "Krushin' Impetus", intimidating_motivation: 'Intimidating Motivation',
  get_back_in_da_race: 'Get Back in da Race!', keep_huntin: "Keep Huntin'!",
  clever_know_wotz: 'Clever Know-wotz', makari: 'Makari, Hoist Dat Banner!',
  found_em: "Found 'Em!", drive_by_skorchin: "Drive-by Skorchin'", gut_hatch: 'Gut Hatch',
  supreme_kunnin: "Supreme Kunnin'", kunnin_infiltrator: "Kunnin' Infiltrator",
  aerial_manoover: 'Aerial Manoover', burna_bomb: 'Burna Bomb', boom_bomb: 'Boom Bomb',
  rokkit_barrage: 'Rokkit Barrage', squig_barrage: 'Squig Barrage', bust_em: "Bust 'Em",
  madcap_artillery: 'Madcap Artillery', thatll_learn_ya: "That'll Learn Ya",
  crude_surgery: 'Crude Surgery', catch_dat_red_bit: 'Catch Dat Red Bit',
  fix_dat_armour_up: 'Fix Dat Armour Up', push_dat_bit_back_in: 'Push Dat Bit Back In',
  full_throttle: 'Full Throttle', shokk_attack_engine: 'Shokk Attack Engine',
  shokk_boosta: 'Shokk-boosta', warpath: 'Warpath', da_jump: 'Da Jump',
  beastscent: 'Beastscent', mobbed: 'Mobbed', thievin_scavengers: "Thievin' Scavengers",
  idol_of_belligerence: 'Idol of Belligerence', pilin_out: "Pilin' Out",
  one_last_kill: 'One Last Kill', taktikal_know_wotz: 'Taktikal Know-wotz',
});

/** Godot String.capitalize(): snake_case / camelCase -> "Title Case Words". */
export function gdCapitalize(s: string): string {
  // GDScript capitalize: splits on "_" and camel boundaries, capitalises each word, joins with " ".
  const words: string[] = [];
  for (const part of s.split('_')) {
    if (part === '') continue;
    let cur = '';
    for (let i = 0; i < part.length; i++) {
      const c = part[i];
      const prev = i > 0 ? part[i - 1] : '';
      if (cur !== '' && c >= 'A' && c <= 'Z' && prev >= 'a' && prev <= 'z') {
        words.push(cur);
        cur = '';
      }
      cur += c;
    }
    if (cur !== '') words.push(cur);
  }
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
}

/** OrkAbilities11e.display(slug). */
export function display(slug: string): string {
  return Object.prototype.hasOwnProperty.call(DISPLAY, slug) ? DISPLAY[slug] : gdCapitalize(slug);
}

// --- rng / logging -----------------------------------------------------------

/** OrkAbilities11e._rng(): RulesEngine.make_rng() (ticks the shared test counter). */
export function makeRng(env: HookEnv): GodotRng {
  return env.ctx.seeds.make();
}

/**
 * A DiceRng whose RulesEngine.make_rng() happens on the first draw: Godot code
 * that passes a null rng (apply_mortal_wounds_to_unit -> mortal_wounds_after_fnp)
 * makes one only when it actually rolls (FNP present).
 */
export function lazyRng(env: HookEnv): DiceRng {
  let r: GodotRng | null = null;
  const get = (): GodotRng => (r ??= env.ctx.seeds.make());
  return {
    rollD6: (n) => get().rollD6(n),
    randiRange: (a, b) => get().randiRange(a, b),
    randi: () => get().randi(),
    randf: () => get().randf(),
    randfRange: (a, b) => get().randfRange(a, b),
  };
}

/** OrkCodexCommon.log_info (print + DebugLogger.info). */
export function logInfo(env: HookEnv, msg: string): void {
  env.ctx.logger.info(msg);
}

/** OrkAbilities11e._event_log (GameEventLog.add_player_entry: UI narration): core gameLog (the logger line as before + a game_log event). */
export function eventLog(env: HookEnv, player: number, text: string): void {
  gameLog(env.ctx, player, text, `[GameEventLog P${player}] ${text}`);
}

// --- geometry (:431-475) ---------------------------------------------------------

/** OrkAbilities11e._models_of: alive, placed models of every alive component (board overrides state units). */
export function modelsOf(state: Dict, unitId: string, board: Dict = {}): Dict[] {
  const out: Dict[] = [];
  const all = Object.keys(board).length > 0 ? dictOr(board.units) : units(state);
  for (const gid of group(state, unitId)) {
    const u = Object.prototype.hasOwnProperty.call(all, gid) ? dictOr(all[gid]) : unit(state, gid);
    for (const m of u.models ?? []) if (gbool(m.alive ?? true) && m.position !== null && m.position !== undefined) out.push(m);
  }
  return out;
}

/** Measurement.model_to_model_distance_inches. */
export function modelDistIn(a: Dict, b: Dict): number {
  return modelDistancePxState(a, b) / PX_PER_INCH;
}

/** OrkAbilities11e.dist_in: closest edge-to-edge distance between two Attached units. */
export function distIn(state: Dict, aId: string, bId: string, board: Dict = {}): number {
  // Perf (not in Godot; AI2, lever L3): each model's px geometry prepared once, and a pair whose lower
  // bound (centre distance minus both base circumradii, rules/charge.ts boundedPx proof) is already past
  // the running minimum by more than 0.05 px is not measured: it cannot lower it. Math.min is order-free
  // (a NaN pair has a NaN bound, so it is still measured), so the result is bit-identical
  // (test/orks-distin-exact.test.ts).
  const as = modelsOf(state, aId, board).map(boundedModelPx);
  const bs = as.length === 0 ? [] : modelsOf(state, bId, board).map(boundedModelPx);
  let best = Infinity;
  for (const pa of as) {
    for (const pb of bs) {
      if (Math.hypot(pa.px.pos.x - pb.px.pos.x, pa.px.pos.y - pb.px.pos.y) - pa.r - pb.r > best * PX_PER_INCH + 0.05) continue;
      best = Math.min(best, modelDistancePxPrepared(pa.px, pb.px) / PX_PER_INCH);
    }
  }
  return best;
}

/** A model's prepared px geometry and its base's circumradius (rules/charge.ts boundedPx, local copy). */
function boundedModelPx(m: Dict): { px: PxModel; r: number } {
  const px = pxModelFromState(m);
  const s = px.shape;
  const r = s.type === 'circular' ? s.radius : s.type === 'oval' ? Math.max(s.a, s.b) : Math.hypot(s.length / 2, s.width / 2);
  return { px, r };
}

export function within(state: Dict, aId: string, bId: string, inches: number, board: Dict = {}): boolean {
  return distIn(state, aId, bId, board) <= inches + 0.001;
}

/** OrkAbilities11e.each_model_within (Speednob Support). */
export function eachModelWithin(state: Dict, aId: string, bId: string, inches: number): boolean {
  const bm = modelsOf(state, bId);
  const am = modelsOf(state, aId);
  if (am.length === 0 || bm.length === 0) return false;
  for (const ma of am) {
    let best = Infinity;
    for (const mb of bm) best = Math.min(best, modelDistIn(ma, mb));
    if (best > inches + 0.001) return false;
  }
  return true;
}

/** OrkAbilities11e._own_models_within: one of the holder's OWN models within `inches` of the other Attached unit. */
export function ownModelsWithin(state: Dict, holderId: string, otherId: string, inches: number): boolean {
  for (const ma of unit(state, holderId).models ?? []) {
    if (!gbool(ma.alive ?? true) || ma.position === null || ma.position === undefined) continue;
    for (const mb of modelsOf(state, otherId)) if (modelDistIn(ma, mb) <= inches + 0.001) return true;
  }
  return false;
}

// --- board queries (:477-597) ------------------------------------------------------

/** RulesEngine._has_los_to_target_unit(head(from), head(to), state). */
export function visible(env: HookEnv, fromId: string, toId: string): boolean {
  return hasLosToTargetUnit(groupHeadId(env.state, fromId), groupHeadId(env.state, toId), env.state, { memo: createTargetingMemo(), env });
}

/** OrkAbilities11e._engaged: any alive component engaged (RulesEngine.is_unit_engaged). */
export function engaged(state: Dict, unitId: string): boolean {
  for (const gid of group(state, unitId)) if (isUnitEngaged(gid, state)) return true;
  return false;
}

function heads(state: Dict, player: number, enemy: boolean, pred?: (id: string) => boolean): string[] {
  const out: string[] = [];
  for (const uid of Object.keys(units(state))) {
    const u = unit(state, uid);
    if ((gint(u.owner, 0) === player) === enemy || !isOnBattlefield(u, state)) continue;
    if (groupHeadId(state, uid) !== uid) continue;
    if (pred !== undefined && !pred(uid)) continue;
    out.push(uid);
  }
  return out;
}

/** OrkAbilities11e._enemy_heads(player, pred). */
export function enemyHeads(state: Dict, player: number, pred?: (id: string) => boolean): string[] {
  return heads(state, player, true, pred);
}

/** OrkAbilities11e._friendly_heads(player, pred). */
export function friendlyHeads(state: Dict, player: number, pred?: (id: string) => boolean): string[] {
  return heads(state, player, false, pred);
}

export function isMonsterOrVehicleId(state: Dict, unitId: string): boolean {
  return groupHasKeyword(state, unitId, 'MONSTER') || groupHasKeyword(state, unitId, 'VEHICLE');
}

/** OrkAbilities11e._highest_toughness. */
export function highestToughness(state: Dict, unitId: string): number {
  let best = 0;
  for (const gid of group(state, unitId)) {
    const u = unit(state, gid);
    const unitT = gint(dictOr(dictOr(u.meta).stats).toughness ?? 4);
    for (const m of u.models ?? []) {
      if (!gbool(m.alive ?? true)) continue;
      let mt = dictOr(dictOr(m.meta).stats).toughness ?? null;
      if (mt === null) mt = m.toughness ?? null;
      best = Math.max(best, mt !== null && mt !== undefined ? gint(mt) : unitT);
    }
  }
  return best;
}

/** OrkAbilities11e.unit_is_hidden: every alive placed model hidden (TerrainManager.is_model_hidden). */
export function unitIsHidden(env: HookEnv, unitId: string): boolean {
  let any = false;
  const memo = createTargetingMemo();
  for (const gid of group(env.state, unitId)) {
    const u = unit(env.state, gid);
    for (const m of u.models ?? []) {
      if (!gbool(m.alive ?? true) || m.position === null || m.position === undefined) continue;
      any = true;
      if (!isModelHidden(m, u, env.state, { memo, env })) return false;
    }
  }
  return any;
}

function objectivesOf(state: Dict): Dict[] {
  const objs = dictOr(state.board).objectives;
  return Array.isArray(objs) ? (objs as Dict[]) : [];
}

/** OrkAbilities11e.unit_in_objective_range (MissionManager.model_in_objective_range). */
export function unitInObjectiveRange(state: Dict, unitId: string): boolean {
  const objs = objectivesOf(state);
  if (objs.length === 0) return false;
  const features = stateTerrainPieces(state);
  for (const m of modelsOf(state, unitId)) for (const obj of objs) if (modelInObjectiveRange(m, obj, features)) return true;
  return false;
}

/** OrkAbilities11e.controlled_objectives_in_range(unit_id, player). */
export function controlledObjectivesInRange(state: Dict, unitId: string, player: number): string[] {
  const out: string[] = [];
  const control = missionState(state).objective_control_state;
  const features = stateTerrainPieces(state);
  for (const obj of objectivesOf(state)) {
    const oid = gstr(obj.id ?? '');
    if (gint(control[oid] ?? 0) !== player) continue;
    for (const m of modelsOf(state, unitId)) {
      if (modelInObjectiveRange(m, obj, features)) {
        out.push(oid);
        break;
      }
    }
  }
  return out;
}

export function embarkedModelCount(state: Dict, transportId: string): number {
  let n = 0;
  for (const eid of dictOr(unit(state, transportId).transport_data).embarked_units ?? []) {
    for (const m of unit(state, gstr(eid)).models ?? []) if (gbool(m.alive ?? true)) n += 1;
  }
  return n;
}

export function embarkedUnits(state: Dict, transportId: string): string[] {
  const out: string[] = [];
  for (const eid of dictOr(unit(state, transportId).transport_data).embarked_units ?? []) if (isAlive(unit(state, gstr(eid)))) out.push(gstr(eid));
  return out;
}

export function weaponName(weaponProfile: Dict): string {
  return gstr(weaponProfile?.name ?? '').toLowerCase();
}

/** OrkAbilities11e._bearer_unit_id. */
export function bearerUnitId(actorId: string, bearer: unknown): string {
  const b = gstr(bearer);
  const at = b.indexOf('@');
  if (at > 0) return actorId;
  const c = b.indexOf(':');
  if (c > 0) return b.slice(0, c);
  return actorId;
}

/** OrkAbilities11e._batch_is_holder. */
export function batchIsHolder(actorId: string, holderId: string, bearerIds: readonly unknown[]): boolean {
  if (bearerIds.length === 0) return actorId === holderId;
  for (const b of bearerIds) if (bearerUnitId(actorId, b) !== holderId) return false;
  return true;
}

/** OrkAbilities11e._engaged_enemy_ids: enemy Attached-unit heads engaged with `unitId`'s unit. */
export function engagedEnemyIds(state: Dict, unitId: string): string[] {
  const out: string[] = [];
  const me = groupHeadId(state, unitId);
  const owner = gint(unit(state, unitId).owner, 0);
  for (const uid of Object.keys(units(state))) {
    const u = unit(state, uid);
    if (gint(u.owner, 0) === owner || !isOnBattlefield(u, state) || groupHeadId(state, uid) !== uid) continue;
    if (unitsEngaged(state, me, uid)) out.push(uid);
  }
  return out;
}

/** OrkAbilities11e._units_engaged (Measurement.is_in_engagement_range_shape_aware per model pair). */
export function unitsEngaged(state: Dict, aId: string, bId: string): boolean {
  for (const ma of modelsOf(state, aId)) for (const mb of modelsOf(state, bId)) if (inEngagementRange(ma, mb)) return true;
  return false;
}

export function modelEngagedWithUnit(state: Dict, model: Dict, bId: string): boolean {
  for (const mb of modelsOf(state, bId)) if (inEngagementRange(model, mb)) return true;
  return false;
}

/** OrkAbilities11e._models_engaged_with: models of `unitId`'s unit engaged with `enemyId`'s unit. */
export function modelsEngagedWith(state: Dict, unitId: string, enemyId: string): number {
  let n = 0;
  for (const gid of group(state, unitId)) {
    for (const m of unit(state, gid).models ?? []) {
      if (!gbool(m.alive ?? true) || m.position === null || m.position === undefined) continue;
      if (modelEngagedWithUnit(state, m, enemyId)) n += 1;
    }
  }
  return n;
}

/** OrkAbilities11e._target_lone_operative: a standalone unit with Lone Operative (RulesEngine.has_lone_operative). */
export function targetLoneOperative(env: HookEnv, unitId: string): boolean {
  const u = unit(env.state, unitId);
  if (u.attached_to !== null && u.attached_to !== undefined && gstr(u.attached_to) !== '') return false;
  if ((dictOr(u.attachment_data).attached_characters ?? []).length > 0) return false;
  return hasLoneOperative(u, { unitHas, env });
}

/** OrkAbilities11e._rile_value (AI ordering of riling targets). */
export function rileValue(state: Dict, unitId: string): number {
  let v = 0.0;
  const u = unit(state, unitId);
  if (gbool(dictOr(u.flags).battle_shocked ?? false)) v += 10.0;
  if (groupRiledUp(state, unitId)) v -= 5.0;
  let best = Infinity;
  for (const eid of enemyHeads(state, gint(u.owner, 0))) best = Math.min(best, distIn(state, unitId, eid));
  if (best < Infinity) v += Math.max(0.0, 12.0 - best) / 2.0;
  return v;
}

/** OrkAbilities11e._gretchin_alive: [gid, model index] of alive non-Runtherd GRETCHIN / GROTS models. */
export function gretchinAlive(state: Dict, unitId: string): Array<[string, number]> {
  const out: Array<[string, number]> = [];
  for (const gid of group(state, unitId)) {
    const u = unit(state, gid);
    if (!hasKeyword(u, 'GRETCHIN') && !hasKeyword(u, 'GROTS')) continue;
    const models: Dict[] = u.models ?? [];
    for (let i = 0; i < models.length; i++) {
      const m = models[i];
      if (!gbool(m.alive ?? true)) continue;
      const mt = gstr(m.model_type ?? m.name ?? '').toLowerCase();
      if (mt.includes('runtherd')) continue;
      out.push([gid, i]);
    }
  }
  return out;
}

/** OrkAbilities11e._post_shot_candidates: enemy heads hit by the shooter (ctx.hit_unit_ids), filtered per ability. */
export function postShotCandidates(state: Dict, slug: string, holderId: string, ctx: Dict): string[] {
  const owner = gint(unit(state, holderId).owner, 0);
  const out: string[] = [];
  for (const tid of ctx.hit_unit_ids ?? []) {
    const t = gstr(tid);
    const tu = unit(state, t);
    if (Object.keys(tu).length === 0 || gint(tu.owner, 0) === owner || !isAlive(tu)) continue;
    const h = groupHeadId(state, t);
    if (out.includes(h)) continue;
    if (slug === 'squig_barrage' && isMonsterOrVehicleId(state, h)) continue;
    out.push(h);
  }
  return out;
}

/**
 * OrkAbilities11e._madcap_effect: the effect named by the Mek Gunz' (identical)
 * ranged weapons, "" when they differ. Godot resolves the loadout IN PLACE on
 * the live unit first (RulesEngine._ensure_loadout_resolved: port-inventory
 * N17, lazy stamping into hashed state). GODOT DEFECT Z1-A1 (not copyable): the
 * engine never writes state from a query; the loadout is resolved on a copy
 * (an already-stamped unit reads the same weapon ids). The resolver is
 * `ctx.data.loadout` (a LoadoutContext); an unstamped unit without one throws.
 */
export function madcapEffect(env: HookEnv, unitId: string): string {
  let u = unit(env.state, unitId);
  const names: string[] = [];
  if (gint(u._loadout_version, 0) < 3) {
    const lc = env.ctx.data.loadout as LoadoutContext | undefined;
    if (lc === undefined) orkUnported('OrkAbilities11e._madcap_effect', `${unitId}: RulesEngine._ensure_loadout_resolved needs ctx.data.loadout (a LoadoutContext)`);
    u = cloneValue(u);
    ensureLoadoutResolved(u, lc);
  }
  for (const m of u.models ?? []) {
    if (!gbool(m.alive ?? true)) continue;
    for (const wid of getModelWeaponIds(u, m, 'Ranged')) names.push(gstr(wid).replaceAll('_', ' '));
  }
  let found = '';
  for (const nm of names) {
    const n = nm.toLowerCase();
    let e = '';
    if (n.includes('bubblechukka')) e = 'wobbled';
    else if (n.includes('kustom mega-kannon') || n.includes('kustom mega kannon')) e = 'zapped';
    else if (n.includes('smasha gun')) e = 'smashed';
    else if (n.includes('traktor kannon')) e = 'grounded';
    else continue;
    if (found !== '' && found !== e) return '';
    found = e;
  }
  return found;
}

/** OrkAbilities11e._has_ranged (AI). */
export function hasRanged(state: Dict, unitId: string): boolean {
  for (const gid of group(state, unitId)) for (const w of dictOr(unit(state, gid).meta).weapons ?? []) if (gstr(dictOr(w).type ?? '').toLowerCase() === 'ranged') return true;
  return false;
}

/** StableSort.sort(arr, less): a stable sort by `less` (scripts/util/StableSort.gd; JS sort is stable). */
export function stableSort<T>(arr: T[], less: (a: T, b: T) => boolean): T[] {
  return arr.sort((a, b) => (less(a, b) ? -1 : less(b, a) ? 1 : 0));
}

