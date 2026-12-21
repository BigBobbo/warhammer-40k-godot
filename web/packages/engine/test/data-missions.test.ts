// Data layer (checklist 1.5): 11e mission cards against Godot's post-load
// tables and query results (PrimaryMissionData11e, SecondaryMissionData,
// MissionData). Oracle: export_data_goldens.gd section missions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertGoldenEqual, readGolden } from './support/godot-golden.ts';
import type { Golden } from './support/godot-golden.ts';
import { buildDomain, GENERATED_DIR, generatedText } from '../src/data/build.ts';
import { PrimaryMissions, SecondaryMissions, BaseMissions } from '../src/data/missions/index.ts';
import type { MissionCardsData } from '../src/data/missions/index.ts';

type G = { [k: string]: Golden };
const gold = readGolden('godot-data-missions.json.gz') as G;
const data = JSON.parse(readFileSync(GENERATED_DIR + 'missions-cards.json', 'utf8')) as MissionCardsData;

test('missions: committed generated data equals a fresh build', async () => {
  const files = (await buildDomain('missions'))!;
  for (const [name, value] of Object.entries(files)) assert.equal(readFileSync(GENERATED_DIR + name, 'utf8'), generatedText(value), `${name} is stale`);
});

test('missions: primary cards and queries', () => {
  const g = gold.primary as G;
  const pm = new PrimaryMissions(data);
  assertGoldenEqual(data.primary.cards, g.cards, 'cards');
  assert.equal(Object.keys(data.primary.cards).length, 25);
  for (const k of ['MAX_PRIMARY_VP_11E', 'MAX_PRIMARY_VP_PER_TURN_11E', 'DISPOSITIONS', 'DISPOSITION_NAMES'] as const) assertGoldenEqual(data.primary[k], g[k], k);
  const q = g.queries as G;
  for (const [k, id] of Object.entries(q.get_card as G)) {
    const [a, b] = k.split('|');
    assert.equal(pm.getCard(a, b).id ?? null, id, `get_card ${k}`);
  }
  for (const [id, deck] of Object.entries(q.get_card_by_id as G)) assert.equal(pm.getCardById(id).deck ?? null, deck, `by id ${id}`);
  for (const [d, [name, valid]] of Object.entries(q.dispositions as { [k: string]: [string, boolean] })) {
    assert.equal(pm.getDispositionName(d), name);
    assert.equal(pm.isValidDisposition(d), valid);
  }
  assertGoldenEqual(pm.getAllCards(), Object.values(g.cards as G), 'get_all_cards');
  assert.ok(pm.getAllCards().every((c) => PrimaryMissions.cardText(c).length > 0), 'every card has its 40kdc prose');
});

test('missions: secondary deck (11e) and resolved scoring', () => {
  const g = gold.secondary as G;
  const sm = new SecondaryMissions(data);
  assertGoldenEqual(data.secondary.missions, g.missions, 'secondary missions');
  assertGoldenEqual(sm.getMissionIdsForDeck11e(), g.deck_11e, 'deck_11e');
  assert.equal(sm.getMissionIdsForDeck11e().length, 18);
  assertGoldenEqual(sm.getFixedEligible11e(), g.fixed_eligible_11e, 'fixed');
  for (const [id, r] of Object.entries(g.resolved_11e as G) as [string, G][]) {
    const m = sm.getMissionById(id);
    assertGoldenEqual(SecondaryMissions.getScoring(m), r.scoring, `${id} scoring`);
    assertGoldenEqual(SecondaryMissions.getWhenDrawn(m), r.when_drawn, `${id} when_drawn`);
  }
  for (const [cat, ids] of Object.entries(g.by_category as G)) assertGoldenEqual(sm.getMissionsByCategory(cat).map((m) => m.id), ids, `category ${cat}`);
  assert.deepEqual(sm.getMissionById('no_such'), {});
});

test('missions: base missions (MissionData) and queries', () => {
  const g = gold.base as G;
  const bm = new BaseMissions(data);
  assertGoldenEqual(data.base.missions, g.missions, 'base missions');
  for (const k of ['MAX_PRIMARY_VP', 'MAX_COMBINED_VP', 'MISSION_TYPES'] as const) assertGoldenEqual(data.base[k], g[k], k);
  assertGoldenEqual(bm.getSimpleMissions(), g.simple, 'simple');
  assertGoldenEqual(bm.getImplementedMissionIds(), g.implemented, 'implemented');
  for (const [id, q] of Object.entries(g.queries as G) as [string, G][]) {
    assert.equal(bm.getMission(id).id ?? null, q.get_mission_id, `get_mission ${id}`);
    assert.equal(bm.getDisplayName(id), q.display_name);
    assert.equal(bm.getDescription(id), q.description);
    assertGoldenEqual(bm.getMaxVp(id), q.max_vp, `max_vp ${id}`);
  }
});
