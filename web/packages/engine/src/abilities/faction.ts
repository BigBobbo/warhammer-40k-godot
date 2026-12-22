// FactionAbilityManager, the generic part (FactionAbilityManager.gd:216-267,
// 662-942 detachment detection, 2377-2538 forced battle-shock / ka'tah query /
// Command-phase start). Manager state is state.faction_ability_manager
// (Godot's save dump: active_effects, player_abilities, player_detachment, …),
// written through diffs.
//
// 10e-only paths (Combat Doctrines of FAM, Get Stuck In, Mob Mentality, the
// Freebooter Krew enhancements, Taktiks, Prey, Plant the Waaagh! Banner) are
// not ported (plan §10.1): at 11e their state stays empty, so their clear
// steps in on_command_phase_start are no-ops; when their state is NOT empty
// (a 10e save) the port throws UnportedRuleError instead of guessing.

import type { Change } from '../core/diff.ts';
import type { Tx } from '../core/tx.ts';
import type { EngineContext } from '../engine/context.ts';
import { str as gdStr } from '../compat/format.ts';
import { unported } from '../phases/unported.ts';
import { namesFromFaction, detKey } from '../data/army/army-detachments.ts';
import { abilityName } from './unit.ts';

type Dict = { [key: string]: any };
type State = { [key: string]: any };

const has = (o: unknown, k: string): boolean => o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
const get = <T = any>(o: unknown, k: string, d: unknown): T => (has(o, k) ? (o as Dict)[k] : d) as T;
const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);

/** FactionAbilityManager.FACTION_ABILITIES keys (FactionAbilityManager.gd:127): the "Faction" abilities it tracks. */
export const FACTION_ABILITY_NAMES: readonly string[] = ["Martial Ka'tah", 'Waaagh!'];

const FAM = 'faction_ability_manager';

function fam(state: State): Dict {
  return isDict(state[FAM]) ? state[FAM] : {};
}

/** FactionAbilityManager.detect_faction_abilities(player): the "Faction"-type tracked abilities of alive units; caches player_abilities. */
export function detectFactionAbilities(state: State, tx: Tx, player: number): string[] {
  const out: string[] = [];
  const units = state.units ?? {};
  for (const uid of Object.keys(units)) {
    const u = units[uid] as Dict;
    if (get(u, 'owner', 0) != player) continue;
    if (!get<Dict[]>(u, 'models', []).some((m) => get(m, 'alive', true))) continue;
    for (const ab of get<unknown[]>(get(u, 'meta', {}), 'abilities', [])) {
      const name = abilityName(ab);
      const type = isDict(ab) ? gdStr(get(ab, 'type', '')) : '';
      if (type === 'Faction' && FACTION_ABILITY_NAMES.includes(name) && !out.includes(name)) out.push(name);
    }
  }
  const cur = get<Dict>(fam(state), 'player_abilities', {});
  if (JSON.stringify(get(cur, String(player), null)) !== JSON.stringify(out)) tx.apply('mid_action', [{ op: 'set', path: `${FAM}.player_abilities.${player}`, value: out }]);
  return out;
}

/** FactionAbilityManager.get_player_faction_abilities. */
export function getPlayerFactionAbilities(state: State, player: number): string[] {
  return get<string[]>(get(fam(state), 'player_abilities', {}), String(player), []);
}

/** FactionAbilityManager.player_has_ability. */
export function playerHasAbility(state: State, player: number, name: string): boolean {
  return getPlayerFactionAbilities(state, player).includes(name);
}

/** FactionAbilityManager.detect_player_detachment: factions[p].detachment, cached when not "". */
export function detectPlayerDetachment(state: State, tx: Tx, player: number): string {
  const det = gdStr(get(get(state.factions ?? {}, String(player), {}), 'detachment', ''));
  if (det !== '' && get(get(fam(state), 'player_detachment', {}), String(player), '') !== det) {
    tx.apply('mid_action', [{ op: 'set', path: `${FAM}.player_detachment.${player}`, value: det }]);
  }
  return det;
}

/** FactionAbilityManager.get_player_detachment (the cached primary). */
export function getPlayerDetachment(state: State, player: number): string {
  return gdStr(get(get(fam(state), 'player_detachment', {}), String(player), ''));
}

/** FactionAbilityManager.get_player_detachments: every detachment taken, the cached primary first. */
export function getPlayerDetachments(state: State, player: number): string[] {
  let names: string[] = namesFromFaction(get(state.factions ?? {}, String(player), {}));
  const cached = getPlayerDetachment(state, player);
  if (cached !== '') {
    if (names.length === 0) names = [cached];
    else if (detKey(names[0]) !== detKey(cached)) names = [cached, ...names.slice(1).filter((n) => detKey(n) !== detKey(cached))];
  }
  return names;
}

/** FactionAbilityManager.player_has_detachment. */
export function playerHasDetachment(state: State, player: number, name: string): boolean {
  const key = detKey(name);
  return getPlayerDetachments(state, player).some((d) => detKey(d) === key);
}

/** FactionAbilityManager.unit_has_katah: the "Martial Ka'tah" ability by name. */
export function unitHasKatah(state: State, unitId: string): boolean {
  const u = get<Dict>(state.units ?? {}, unitId, {});
  if (Object.keys(u).length === 0) return false;
  return get<unknown[]>(get(u, 'meta', {}), 'abilities', []).some((a) => abilityName(a) === "Martial Ka'tah");
}

/** The dice FactionAbilityManager.force_battle_shock_test draws (`RulesEngine.make_rng().rng.randi_range(1, 6)`). */
export interface RangeRng {
  randi_range(from: number, to: number): number;
}

/**
 * FactionAbilityManager.force_battle_shock_test(unit_id, roll_modifier, source):
 * 2D6 (+modifier) vs the unit's effective Leadership (CommandPhase
 * ._get_effective_leadership, passed in by the caller: 2.11), a free re-roll
 * of a failure when a codex grants one (hook battle_shock_reroll_source),
 * battle-shock on the unit and its attached characters on a failure.
 */
export function forceBattleShockTest(ctx: EngineContext, state: State, tx: Tx, unitId: string, leadership: number, rng: RangeRng, rollModifier = 0, _source = ''): Dict {
  const unit = get<Dict>(state.units ?? {}, unitId, {});
  if (Object.keys(unit).length === 0) return { success: false, error: 'unit not found' };
  const ld = leadership;
  if (get(get(unit, 'flags', {}), 'ork11e_mob_mentality', false)) return { success: true, passed: true, auto_passed: true, total: 0, leadership: ld, dice: [], diffs: [] };
  let d1 = rng.randi_range(1, 6);
  let d2 = rng.randi_range(1, 6);
  let total = d1 + d2 + rollModifier;
  let passed = total >= ld;
  const src = passed ? '' : gdStr(ctx.codex.first('battle_shock_reroll_source', { ctx, state }, unitId) ?? '');
  if (src !== '') {
    d1 = rng.randi_range(1, 6);
    d2 = rng.randi_range(1, 6);
    total = d1 + d2 + rollModifier;
    passed = total >= ld;
  }
  const diffs: Change[] = [];
  if (!passed) {
    diffs.push({ op: 'set', path: `units.${unitId}.flags.battle_shocked`, value: true });
    for (const cid of get<unknown[]>(get(unit, 'attachment_data', {}), 'attached_characters', [])) {
      if (Object.keys(get<Dict>(state.units ?? {}, gdStr(cid), {})).length > 0) diffs.push({ op: 'set', path: `units.${gdStr(cid)}.flags.battle_shocked`, value: true });
    }
    tx.apply('mid_action', diffs);
  }
  return { success: true, passed, total, leadership: ld, dice: [d1, d2], diffs, rerolled_by: src };
}

/**
 * FactionAbilityManager._clear_plant_waaagh_banner_effects(player)
 * (FactionAbilityManager.gd:635-660): the Plant the Waaagh! Banner flags end
 * at the start of the owner's next Command phase (Godot erases them in place;
 * here the removes are returned).
 */
export function clearPlantWaaaghBannerEffects(ctx: EngineContext, state: State, player: number): Change[] {
  const out: Change[] = [];
  for (const uid of Object.keys(state.units ?? {})) {
    const u = state.units[uid] as Dict;
    if (get(u, 'owner', 0) != player) continue;
    const f = get<Dict>(u, 'flags', {});
    if (!get(f, 'plant_waaagh_banner_active', false)) continue;
    const rm = (k: string): void => {
      if (has(f, k)) out.push({ op: 'remove', path: `units.${uid}.flags.${k}` });
    };
    rm('plant_waaagh_banner_active');
    rm('waaagh_active');
    rm('effect_advance_and_charge');
    if (get(f, 'effect_invuln_source', '') === "Da Boss Iz Watchin'") {
      rm('effect_invuln');
      rm('effect_invuln_source');
    }
    if (get(f, 'effect_oc_source', '') === "Da Boss Iz Watchin'") {
      rm('effect_oc_override');
      rm('effect_oc_source');
    }
    ctx.logger.info(`FactionAbilityManager: Plant the Waaagh! Banner effects cleared from ${gdStr(get(get(u, 'meta', {}), 'name', uid))} (${uid})`);
  }
  return out;
}

/**
 * FactionAbilityManager.on_command_phase_start(player), 11e path: detect
 * abilities and detachment, the codex War Cry expiry and keyword grants
 * (hooks), and the 10e clears (no-ops unless a 10e effect is present).
 */
export function onCommandPhaseStart(ctx: EngineContext, state: State, tx: Tx, player: number): void {
  detectFactionAbilities(state, tx, player);
  detectPlayerDetachment(state, tx, player);
  const env = { ctx, state };
  tx.apply('mid_action', ctx.codex.each('expire_war_cry_if_due', env));
  tx.apply('mid_action', clearPlantWaaaghBannerEffects(ctx, state, player));
  if (gdStr(get(get(fam(state), 'active_doctrine', {}), String(player), '')) !== '') unported('2.8 10e FactionAbilityManager', '_clear_doctrine_effects (10e Combat Doctrines)');
  tx.apply('mid_action', ctx.codex.concat('apply_keyword_grants', env, player) as Change[]);
  if (playerHasDetachment(state, player, 'Freebooter Krew')) unported('2.8 10e FactionAbilityManager', 'Freebooter Krew loot objective / Bionik Workshop (10e)');
  for (const uid of Object.keys(state.units ?? {})) {
    if (Math.trunc(Number(get(get(state.units[uid], 'flags', {}), 'taktik_from_player', 0))) === player) unported('2.8 10e FactionAbilityManager', '_clear_taktik_effects (10e Taktiks)');
  }
}
