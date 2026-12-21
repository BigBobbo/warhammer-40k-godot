// Mission data is built by GDScript code, so the generated file is cut from
// Godot's own dump (test/fixtures/godot-data-missions.json.gz, written by
// 40k/tools/parity/datagoldens/missions.gd). Regenerate the golden first.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { parseGodotJsonText } from '../../state/godot-json.ts';
import type { MissionCardsData } from './missions.ts';

export const GOLDEN = 'web/packages/engine/test/fixtures/godot-data-missions.json.gz';

export function buildGenerated(repoRoot: string): Record<string, unknown> {
  const g = parseGodotJsonText(gunzipSync(readFileSync(join(repoRoot, GOLDEN))).toString('utf8')) as any;
  const p = g.primary;
  const s = g.secondary;
  const b = g.base;
  const data: MissionCardsData = {
    primary: {
      MAX_PRIMARY_VP_11E: p.MAX_PRIMARY_VP_11E,
      MAX_PRIMARY_VP_PER_TURN_11E: p.MAX_PRIMARY_VP_PER_TURN_11E,
      DISPOSITIONS: p.DISPOSITIONS,
      DISPOSITION_NAMES: p.DISPOSITION_NAMES,
      cards: p.cards,
    },
    secondary: { missions: s.missions, deck_11e: s.deck_11e, fixed_eligible_11e: s.fixed_eligible_11e },
    base: {
      MAX_PRIMARY_VP: b.MAX_PRIMARY_VP,
      MAX_COMBINED_VP: b.MAX_COMBINED_VP,
      MISSION_TYPES: b.MISSION_TYPES,
      missions: b.missions,
      implemented: b.implemented,
    },
  };
  return { 'missions-cards.json': data };
}
