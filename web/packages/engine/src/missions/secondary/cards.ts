// The 11e secondary card table (SecondaryMissionData.gd), Godot's own post-load
// dump shipped in src/data/generated/missions-cards.json. Godot preloads the
// table as a script constant; the port imports it statically the same way
// (static data, not game state).

import cardsJson from '../../data/generated/missions-cards.json' with { type: 'json' };
import { SecondaryMissions } from '../../data/missions/missions.ts';
import type { MissionCardsData } from '../../data/missions/missions.ts';
import type { Dict } from '../util.ts';

export const SECONDARY_CARDS = new SecondaryMissions(cardsJson as unknown as MissionCardsData);

// SecondaryMissionData timing / effect constants.
export const TIMING_END_OF_YOUR_TURN = 'end_of_your_turn';
export const TIMING_END_OF_EITHER_TURN = 'end_of_either_turn';
export const TIMING_END_OF_OPPONENT_TURN = 'end_of_opponent_turn';
export const TIMING_WHILE_ACTIVE = 'while_active';
export const EFFECT_MANDATORY_SHUFFLE_BACK = 'mandatory_shuffle_back';
export const EFFECT_SHUFFLE_BACK = 'shuffle_back';

/** SecondaryMissionData.get_mission_by_id (the stored dict; do not mutate). */
export function missionById(id: string): Dict {
  return SECONDARY_CARDS.getMissionById(id);
}
