// ShootingPhase._plunder terrain pick (Plunder secondary action) uses Geometry2D.is_point_in_polygon
// (ShootingPhase.gd:2712), whose rule counts a point ON an edge or a vertex as inside. replay-extra g08
// R3 P2: U_ALLARUS_CUSTODIANS_A_L5 stands at (1360, 760), the corner of area-medium-27 and on an edge
// of area-short-line-33; Godot picks area-medium-27 (board order). A plain even-odd ray cast called the
// corner outside and picked area-short-line-33 (extended hash stop at action 484; found by Y1 / Z3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Phase } from '../src/state/schema.ts';
import { formatSegment, fromBundle, replaySegments } from '../src/replay/index.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { recordedMissions } from './support/recorded-missions.ts';
import { isPointInPolygonPx } from '../src/geometry/godot2d.ts';

type Obj = { [key: string]: any };
const FILE = 'g08_ovc_purge_the_foe_vs_purge_the_foe_1_4008.json.gz';

test('Geometry2D.is_point_in_polygon counts a vertex as inside (the Plunder pick)', () => {
  const medium27 = [{ x: 1600, y: 760 }, { x: 1360, y: 760 }, { x: 1360, y: 600 }, { x: 1600, y: 600 }];
  assert.equal(isPointInPolygonPx({ x: 1360, y: 760 }, medium27), true);
});

test('replay-extra g08: every SHOOTING segment is exact (the Plunder at action 484 picks area-medium-27)', () => {
  const source = fromBundle(readReplayFile(fileURLToPath(new URL(`./fixtures/replay-extra/${FILE}`, import.meta.url))) as Obj, FILE);
  const reps = replaySegments(source, Phase.SHOOTING, recordedMissions(source).options({ beforeAction: (s) => void applyTokenLoadoutStamping(s) }));
  assert.equal(reps.length, 10);
  for (const r of reps) assert.equal(r.status, 'exact', formatSegment(r));
});
