// The 11e mission card tables (SecondaryMissionData.gd, PrimaryMissionData11e.gd):
// Godot's own post-load dump, src/data/generated/missions-cards.json, read from
// ctx.data.missionCards (EngineDataTables; replay / sim contexts load it with
// the other generated tables, src/replay/node-data.ts). Static data, never
// game state.

import type { EngineData } from '../../engine/context.ts';
import { PrimaryMissions, SecondaryMissions } from '../../data/missions/missions.ts';
import type { MissionCardsData } from '../../data/missions/missions.ts';
import type { Dict } from '../util.ts';

/** Anything with the engine's data tables (an EngineContext, or {data}). */
export interface HasMissionData {
  readonly data: EngineData;
}

// SecondaryMissionData timing / effect constants.
export const TIMING_END_OF_YOUR_TURN = 'end_of_your_turn';
export const TIMING_END_OF_EITHER_TURN = 'end_of_either_turn';
export const TIMING_END_OF_OPPONENT_TURN = 'end_of_opponent_turn';
export const TIMING_WHILE_ACTIVE = 'while_active';
export const EFFECT_MANDATORY_SHUFFLE_BACK = 'mandatory_shuffle_back';
export const EFFECT_SHUFFLE_BACK = 'shuffle_back';

const secondary = new WeakMap<object, SecondaryMissions>();
const primary = new WeakMap<object, PrimaryMissions>();

/** ctx.data.missionCards (MissionCardsData); throws when the table is not loaded (no Godot fallback exists). */
export function missionCardsData(ctx: HasMissionData): MissionCardsData {
  const d = ctx.data.missionCards as MissionCardsData | undefined;
  if (d === undefined || d === null) throw new Error('missions: ctx.data.missionCards (src/data/generated/missions-cards.json) is not loaded');
  return d;
}

/** SecondaryMissionData over ctx.data.missionCards. */
export function secondaryCards(ctx: HasMissionData): SecondaryMissions {
  const d = missionCardsData(ctx);
  let s = secondary.get(d);
  if (s === undefined) secondary.set(d, (s = new SecondaryMissions(d)));
  return s;
}

/** PrimaryMissionData11e over ctx.data.missionCards. */
export function primaryCards(ctx: HasMissionData): PrimaryMissions {
  const d = missionCardsData(ctx);
  let s = primary.get(d);
  if (s === undefined) primary.set(d, (s = new PrimaryMissions(d)));
  return s;
}

/** SecondaryMissionData.get_mission_by_id (the stored dict; do not mutate). */
export function missionById(ctx: HasMissionData, id: string): Dict {
  return secondaryCards(ctx).getMissionById(id);
}
