// EffectPrimitives vocabulary (40k/autoloads/EffectPrimitives.gd:47-346): effect
// type names, unit flag names, durations, the effect -> flag map and the
// instant-effect list, in Godot's declaration order. Written once from Godot's
// own constant dump (src/data/generated/abilities-tables.json, oracle
// export_data_goldens.gd); test/effects-vocabulary.test.ts fails if either side
// drifts. The classification helpers (EffectPrimitives.gd:975-1010) live here too.

/** One _EFFECT_FLAG_MAP descriptor: the flag to set and where its value comes from. */
export interface FlagDescriptor {
  readonly flag: string;
  /** The effect dictionary key the value is read from (missing key -> true). */
  readonly value_from?: string;
  /** A fixed value (default true). */
  readonly value?: unknown;
}

export const DURATION_END_OF_PHASE = 'end_of_phase';
export const DURATION_END_OF_TURN = 'end_of_turn';
export const DURATION_END_OF_BATTLE_ROUND = 'end_of_battle_round';
export const GRANT_INVULN = 'grant_invuln';
export const GRANT_COVER = 'grant_cover';
export const GRANT_STEALTH = 'grant_stealth';
export const GRANT_FNP = 'grant_fnp';
export const GRANT_FNP_PSYCHIC_MORTAL = 'grant_fnp_psychic_mortal';
export const GRANT_KEYWORD = 'grant_keyword';
export const GRANT_PRECISION = 'grant_precision';
export const GRANT_LETHAL_HITS = 'grant_lethal_hits';
export const GRANT_SUSTAINED_HITS = 'grant_sustained_hits';
export const GRANT_DEVASTATING_WOUNDS = 'grant_devastating_wounds';
export const GRANT_IGNORES_COVER = 'grant_ignores_cover';
export const GRANT_LANCE = 'grant_lance';
export const GRANT_TWIN_LINKED = 'grant_twin_linked';
export const GRANT_RAPID_FIRE = 'grant_rapid_fire';
export const GRANT_BLAST = 'grant_blast';
export const PLUS_ONE_HIT = 'plus_one_hit';
export const PLUS_ONE_HIT_RANGED = 'plus_one_hit_ranged';
export const GRANT_RAPID_FIRE_1 = 'grant_rapid_fire_1';
export const GRANT_HAZARDOUS = 'grant_hazardous';
export const MINUS_ONE_HIT = 'minus_one_hit';
export const PLUS_ONE_WOUND = 'plus_one_wound';
export const MINUS_ONE_WOUND = 'minus_one_wound';
export const MINUS_ONE_WOUND_DEFENSE = 'minus_one_wound_defense';
export const MINUS_ONE_HIT_DEFENSE_MELEE = 'minus_one_hit_defense_melee';
export const REROLL_HITS = 'reroll_hits';
export const REROLL_WOUNDS = 'reroll_wounds';
export const REROLL_SAVES = 'reroll_saves';
export const IMPROVE_AP = 'improve_ap';
export const WORSEN_AP = 'worsen_ap';
export const PLUS_DAMAGE = 'plus_damage';
export const MINUS_DAMAGE = 'minus_damage';
export const PLUS_ATTACKS = 'plus_attacks';
export const PLUS_ATTACKS_BELOW_HALF = 'plus_attacks_below_half';
export const PLUS_ATTACKS_VS_PSYKER = 'plus_attacks_vs_psyker';
export const PLUS_MOVE = 'plus_move';
export const PLUS_STRENGTH_MELEE = 'plus_strength_melee';
export const PLUS_WOUNDS = 'plus_wounds';
export const PLUS_OC = 'plus_oc';
export const COUNTS_AS_10 = 'counts_as_10';
export const REMOVE_BATTLE_SHOCK = 'remove_battle_shock';
export const STICKY_OBJECTIVE_CONTROL = 'sticky_objective_control';
export const DEADLY_DEMISE_MOVE = 'deadly_demise_move';
export const SWING_BACK_BEFORE_REMOVE = 'swing_back_before_remove';
export const CRIT_HIT_ON = 'crit_hit_on';
export const CRIT_WOUND_ON = 'crit_wound_on';
export const FALL_BACK_AND_SHOOT = 'fall_back_and_shoot';
export const FALL_BACK_AND_CHARGE = 'fall_back_and_charge';
export const ADVANCE_AND_CHARGE = 'advance_and_charge';
export const ADVANCE_AND_SHOOT = 'advance_and_shoot';
export const REROLL_CHARGE = 'reroll_charge';
export const REROLL_ADVANCE = 'reroll_advance';
export const PLUS_CHARGE = 'plus_charge';
export const FLAT_ADVANCE = 'flat_advance';
export const AUTO_ADVANCE_6 = 'auto_advance_6';
export const MORTAL_WOUNDS = 'mortal_wounds';
export const MORTAL_WOUNDS_TOUGHNESS = 'mortal_wounds_toughness_based';
export const REROLL_LAST_ROLL = 'reroll_last_roll';
export const FIGHT_NEXT = 'fight_next';
export const OVERWATCH_SHOOT = 'overwatch_shoot';
export const COUNTER_CHARGE = 'counter_charge';
export const AUTO_PASS_SHOCK = 'auto_pass_battle_shock';
export const ARRIVE_FROM_RESERVES = 'arrive_from_reserves';
export const DISCARD_SECONDARY = 'discard_and_draw_secondary';
export const FLAG_INVULN = 'effect_invuln';
export const FLAG_INVULN_SOURCE = 'effect_invuln_source';
export const FLAG_COVER = 'effect_cover';
export const FLAG_STEALTH = 'effect_stealth';
export const FLAG_FNP = 'effect_fnp';
export const FLAG_FNP_PSYCHIC_MORTAL = 'effect_fnp_psychic_mortal';
export const FLAG_PRECISION_MELEE = 'effect_precision_melee';
export const FLAG_PRECISION_RANGED = 'effect_precision_ranged';
export const FLAG_LETHAL_HITS = 'effect_lethal_hits';
export const FLAG_SUSTAINED_HITS = 'effect_sustained_hits';
export const FLAG_LETHAL_HITS_MELEE = 'effect_lethal_hits_melee';
export const FLAG_SUSTAINED_HITS_MELEE = 'effect_sustained_hits_melee';
export const FLAG_DEVASTATING_WOUNDS = 'effect_devastating_wounds';
export const FLAG_IGNORES_COVER = 'effect_ignores_cover';
export const FLAG_LANCE = 'effect_lance';
export const FLAG_TWIN_LINKED = 'effect_twin_linked';
export const FLAG_GRANT_RAPID_FIRE = 'effect_grant_rapid_fire';
export const FLAG_GRANT_BLAST = 'effect_grant_blast';
export const FLAG_PLUS_ONE_HIT = 'effect_plus_one_hit';
export const FLAG_PLUS_ONE_HIT_RANGED = 'effect_plus_one_hit_ranged';
export const FLAG_GRANT_RAPID_FIRE_1 = 'effect_grant_rapid_fire_1';
export const FLAG_GRANT_HAZARDOUS = 'effect_grant_hazardous';
export const FLAG_MINUS_ONE_HIT = 'effect_minus_one_hit';
export const FLAG_PLUS_ONE_WOUND = 'effect_plus_one_wound';
export const FLAG_MINUS_ONE_WOUND = 'effect_minus_one_wound';
export const FLAG_MINUS_ONE_WOUND_DEFENSE = 'effect_minus_one_wound_defense';
export const FLAG_MINUS_ONE_HIT_DEFENSE_MELEE = 'effect_minus_one_hit_defense_melee';
export const FLAG_REROLL_HITS = 'effect_reroll_hits';
export const FLAG_REROLL_WOUNDS = 'effect_reroll_wounds';
export const FLAG_REROLL_SAVES = 'effect_reroll_saves';
export const FLAG_IMPROVE_AP = 'effect_improve_ap';
export const FLAG_IMPROVE_AP_MELEE = 'effect_improve_ap_melee';
export const FLAG_IMPROVE_AP_RANGED = 'effect_improve_ap_ranged';
export const FLAG_WORSEN_AP = 'effect_worsen_ap';
export const FLAG_PLUS_DAMAGE = 'effect_plus_damage';
export const FLAG_MINUS_DAMAGE = 'effect_minus_damage';
export const FLAG_CRIT_HIT_ON = 'effect_crit_hit_on';
export const FLAG_CRIT_WOUND_ON = 'effect_crit_wound_on';
export const FLAG_FALL_BACK_AND_SHOOT = 'effect_fall_back_and_shoot';
export const FLAG_FALL_BACK_AND_CHARGE = 'effect_fall_back_and_charge';
export const FLAG_ADVANCE_AND_CHARGE = 'effect_advance_and_charge';
export const FLAG_ADVANCE_AND_SHOOT = 'effect_advance_and_shoot';
export const FLAG_REROLL_CHARGE = 'effect_reroll_charge';
export const FLAG_REROLL_ADVANCE = 'effect_reroll_advance';
export const FLAG_COUNTS_AS_10 = 'effect_counts_as_10';
export const FLAG_PLUS_CHARGE = 'effect_plus_charge';
export const FLAG_FLAT_ADVANCE = 'effect_flat_advance';
export const FLAG_AUTO_ADVANCE_6 = 'effect_auto_advance_6';
export const FLAG_PLUS_ATTACKS = 'effect_plus_attacks';
export const FLAG_PLUS_ATTACKS_BELOW_HALF = 'effect_plus_attacks_below_half';
export const FLAG_PLUS_ATTACKS_VS_PSYKER = 'effect_plus_attacks_vs_psyker';
export const FLAG_PLUS_MOVE = 'effect_plus_move';
export const FLAG_PLUS_STRENGTH_MELEE = 'effect_plus_strength_melee';
export const FLAG_PLUS_OC = 'effect_plus_oc';
export const FLAG_SWING_BACK_BEFORE_REMOVE = 'effect_swing_back_before_remove';
export const FLAG_STICKY_OBJECTIVE_CONTROL = 'effect_sticky_objective_control';
export const FLAG_CAREEN_PENDING_MOVE = 'effect_careen_pending_move';
export const FLAG_PSYCHIC_VEIL = 'effect_psychic_veil';
export const FLAG_DEFIANT_TO_THE_LAST = 'effect_defiant_to_the_last';
export const WEAPON_FILTER_SUFFIX = '_weapon_filter';

/**
 * EffectPrimitives._EFFECT_FLAG_MAP (EffectPrimitives.gd:270): effect type -> flag
 * descriptors. GRANT_PRECISION maps to the marker "use_scope" (its scope picks the flag).
 */
export const EFFECT_FLAG_MAP: { readonly [type: string]: readonly FlagDescriptor[] | 'use_scope' } = Object.freeze({
  grant_invuln: [{ flag: 'effect_invuln', value_from: 'value' }],
  grant_cover: [{ flag: 'effect_cover', value: true }],
  grant_stealth: [{ flag: 'effect_stealth', value: true }],
  grant_fnp: [{ flag: 'effect_fnp', value_from: 'value' }],
  grant_fnp_psychic_mortal: [{ flag: 'effect_fnp_psychic_mortal', value_from: 'value' }],
  grant_precision: 'use_scope',
  grant_lethal_hits: [{ flag: 'effect_lethal_hits', value: true }],
  grant_sustained_hits: [{ flag: 'effect_sustained_hits', value: true }],
  grant_devastating_wounds: [{ flag: 'effect_devastating_wounds', value: true }],
  grant_ignores_cover: [{ flag: 'effect_ignores_cover', value: true }],
  grant_lance: [{ flag: 'effect_lance', value: true }],
  grant_twin_linked: [{ flag: 'effect_twin_linked', value: true }],
  grant_rapid_fire: [{ flag: 'effect_grant_rapid_fire', value_from: 'value' }],
  grant_blast: [{ flag: 'effect_grant_blast', value: true }],
  plus_one_hit: [{ flag: 'effect_plus_one_hit', value: true }],
  plus_one_hit_ranged: [{ flag: 'effect_plus_one_hit_ranged', value: true }],
  grant_rapid_fire_1: [{ flag: 'effect_grant_rapid_fire_1', value: true }],
  grant_hazardous: [{ flag: 'effect_grant_hazardous', value: true }],
  minus_one_hit: [{ flag: 'effect_minus_one_hit', value: true }],
  plus_one_wound: [{ flag: 'effect_plus_one_wound', value: true }],
  minus_one_wound: [{ flag: 'effect_minus_one_wound', value: true }],
  minus_one_wound_defense: [{ flag: 'effect_minus_one_wound_defense', value: true }],
  minus_one_hit_defense_melee: [{ flag: 'effect_minus_one_hit_defense_melee', value: true }],
  reroll_hits: [{ flag: 'effect_reroll_hits', value_from: 'scope' }],
  reroll_wounds: [{ flag: 'effect_reroll_wounds', value_from: 'scope' }],
  reroll_saves: [{ flag: 'effect_reroll_saves', value_from: 'scope' }],
  improve_ap: [{ flag: 'effect_improve_ap', value_from: 'value' }],
  worsen_ap: [{ flag: 'effect_worsen_ap', value_from: 'value' }],
  plus_damage: [{ flag: 'effect_plus_damage', value_from: 'value' }],
  minus_damage: [{ flag: 'effect_minus_damage', value_from: 'value' }],
  crit_hit_on: [{ flag: 'effect_crit_hit_on', value_from: 'value' }],
  crit_wound_on: [{ flag: 'effect_crit_wound_on', value_from: 'value' }],
  fall_back_and_shoot: [{ flag: 'effect_fall_back_and_shoot', value: true }],
  fall_back_and_charge: [{ flag: 'effect_fall_back_and_charge', value: true }],
  advance_and_charge: [{ flag: 'effect_advance_and_charge', value: true }],
  advance_and_shoot: [{ flag: 'effect_advance_and_shoot', value: true }],
  reroll_charge: [{ flag: 'effect_reroll_charge', value: true }],
  reroll_advance: [{ flag: 'effect_reroll_advance', value: true }],
  counts_as_10: [{ flag: 'effect_counts_as_10', value: true }],
  plus_charge: [{ flag: 'effect_plus_charge', value_from: 'value' }],
  flat_advance: [{ flag: 'effect_flat_advance', value: true }],
  auto_advance_6: [{ flag: 'effect_auto_advance_6', value: true }],
  plus_attacks: [{ flag: 'effect_plus_attacks', value_from: 'value' }],
  plus_attacks_below_half: [{ flag: 'effect_plus_attacks_below_half', value_from: 'value' }],
  plus_attacks_vs_psyker: [{ flag: 'effect_plus_attacks_vs_psyker', value_from: 'value' }],
  swing_back_before_remove: [{ flag: 'effect_swing_back_before_remove', value: true }],
  sticky_objective_control: [{ flag: 'effect_sticky_objective_control', value_from: 'objective_id' }],
  plus_move: [{ flag: 'effect_plus_move', value_from: 'value' }],
  plus_strength_melee: [{ flag: 'effect_plus_strength_melee', value_from: 'value' }],
  plus_oc: [{ flag: 'effect_plus_oc', value_from: 'value' }],
});

/** EffectPrimitives._INSTANT_EFFECTS (EffectPrimitives.gd:330): effects executed at once, with no flag. */
export const INSTANT_EFFECTS: readonly string[] = Object.freeze(['mortal_wounds', 'mortal_wounds_toughness_based', 'reroll_last_roll', 'fight_next', 'overwatch_shoot', 'counter_charge', 'auto_pass_battle_shock', 'arrive_from_reserves', 'discard_and_draw_secondary', 'remove_battle_shock', 'deadly_demise_move']);
