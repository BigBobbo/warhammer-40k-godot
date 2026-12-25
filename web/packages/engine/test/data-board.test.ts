// Data layer (checklist 1.5): leader pairings, deployment zones, terrain layouts
// against Godot's real loaders (LeaderPairingsLoader, DeploymentZoneData,
// TerrainManager). Oracle: 40k/tools/parity/export_data_goldens.gd sections
// leaders, zones, terrain (regenerate: src/data/README.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertGoldenEqual, compareGolden, readGolden } from './support/godot-golden.ts';
import type { Golden } from './support/godot-golden.ts';
import { buildDomain, GENERATED_DIR, generatedText } from '../src/data/build.ts';
import { LeaderPairings } from '../src/data/leaders/index.ts';
import type { LeaderPairingsData } from '../src/data/leaders/index.ts';
import { DeploymentZones, DEPLOYMENT_TYPES } from '../src/data/zones/index.ts';
import type { DeploymentZoneFiles } from '../src/data/zones/index.ts';
import { TerrainLayouts } from '../src/data/terrain/index.ts';
import type { TerrainLayoutFiles } from '../src/data/terrain/index.ts';

type G = { [k: string]: Golden };
const generated = (name: string): any => JSON.parse(readFileSync(GENERATED_DIR + name, 'utf8'));

for (const domain of ['leaders', 'zones', 'terrain']) {
  test(`${domain}: committed generated data equals a fresh build`, async () => {
    const files = (await buildDomain(domain))!;
    for (const [name, value] of Object.entries(files)) {
      assert.equal(readFileSync(GENERATED_DIR + name, 'utf8'), generatedText(value), `${name} is stale: run npm run build:data`);
    }
  });
}

test('leaders: tables and every leader query match LeaderPairingsLoader', () => {
  const gold = readGolden('godot-data-leaders.json.gz') as G;
  const lp = new LeaderPairings(generated('leaders-pairings.json') as LeaderPairingsData);
  const d = gold.data as G;
  assertGoldenEqual(lp.data, d, 'leader tables');
  assert.equal(lp.totalPairings(), gold.total_pairings);
  const queries = gold.queries as G[];
  assert.ok(queries.length > 100);
  for (const q of queries) {
    const leader = q.leader as string;
    const attached = lp.getCanonicalAttachedNames(leader);
    assertGoldenEqual(attached, q.attached, `attached ${leader}`);
    assertGoldenEqual(lp.getCanonicalCanLeadKeywords(leader), q.keywords, `keywords ${leader}`);
    const bg = attached.length ? attached[0].toUpperCase() : 'Boyz';
    assert.equal(lp.canLeadCanonical(leader, bg), q.can_lead_first_upper, `can_lead ${leader}`);
  }
});

test('zones: every DeploymentZoneData query for every type (incl. unknown)', () => {
  const gold = readGolden('godot-data-zones.json.gz') as G;
  const dz = new DeploymentZones(generated('zones-deployment.json') as DeploymentZoneFiles);
  const types = gold.types as G;
  assert.ok(Object.keys(types).length >= 8);
  for (const [t, g] of Object.entries(types) as [string, G][]) {
    assertGoldenEqual(dz.getZones(t), g.zones, `${t} zones`);
    assertGoldenEqual(dz.getZonesPx(t), g.zones_px, `${t} zones_px`);
    assertGoldenEqual(dz.getObjectives(t), g.objectives, `${t} objectives`);
    assertGoldenEqual(dz.getObjectivesPx(t), g.objectives_px, `${t} objectives_px`);
    assert.equal(dz.getDisplayName(t), g.display_name);
  }
  assertGoldenEqual(DEPLOYMENT_TYPES, gold.deployment_types, 'DEPLOYMENT_TYPES');
});

test('terrain: registry, matchups and load_terrain_layout of every layout file', () => {
  const gold = readGolden('godot-data-terrain.json.gz') as G;
  const tl = new TerrainLayouts(generated('terrain-layouts.json') as TerrainLayoutFiles);
  assertGoldenEqual(tl.metadata, gold.layout_metadata, 'layout metadata');
  assertGoldenEqual(tl.getAllLayoutIds(), gold.layout_ids_11e, 'layout ids');
  for (const [k, ids] of Object.entries(gold.matchups as G)) {
    const [a, b] = k.split('|');
    assertGoldenEqual(tl.getLayoutsForMatchup(a, b).map((m) => m.id), ids, `matchup ${k}`);
  }
  for (const [id, rec] of Object.entries(gold.recommended as G)) assertGoldenEqual(tl.getRecommendedDeployments(id), rec, `recommended ${id}`);
  const loads = gold.loads as G;
  let pieces = 0;
  for (const [id, g] of Object.entries(loads) as [string, G][]) {
    const got = tl.load(id);
    assertGoldenEqual(got, g, `load ${id}`);
    pieces += got.terrain_features.length;
  }
  assert.ok(Object.keys(loads).length >= 47 && pieces > 2000, `${Object.keys(loads).length} layouts, ${pieces} pieces`);
  // The comparer sees a one-ulp float32 change in a nested Vector2.
  const one = tl.load('take_and_hold_mirror_1');
  const p0 = one.terrain_features[0].polygon.data;
  p0[0] = new (p0[0].constructor as any)(p0[0].x + 0.001, p0[0].y);
  assert.equal(compareGolden(one, loads.take_and_hold_mirror_1).diffs.length, 1);
});
