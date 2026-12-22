// ctx.data.missionCards for tests (the generated table the engine reads from ctx).
import { readFileSync } from 'node:fs';
import type { MissionCardsData } from '../../src/data/missions/missions.ts';

export const MISSION_CARDS = JSON.parse(readFileSync(new URL('../../src/data/generated/missions-cards.json', import.meta.url), 'utf8')) as MissionCardsData;
/** A {data} carrier for missionById / secondaryCards / primaryCards. */
export const CARD_CTX = { data: { missionCards: MISSION_CARDS } };
