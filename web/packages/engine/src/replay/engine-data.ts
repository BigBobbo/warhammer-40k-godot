// Kept for imports from item 2.14 (session Y5): the replay data tables are
// node-data.ts's full ctx.data set (a superset of the stratagem + ability
// tables this file used to load).
import type { EngineData } from '../engine/context.ts';
import { nodeEngineData } from './node-data.ts';

export function engineDataTables(): EngineData {
  return nodeEngineData();
}
