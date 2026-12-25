// The Board planner's table as a CalcLiveTable (src/livetable.mjs): the input of @w40k/board/calc calcTableToState /
// calcBoardView (one-board S3 / S6). Oracle: the what-if's calc live-table fixtures
// (packages/whatif/test/fixtures/calc-live-*.json.gz), which packages/whatif/scripts/gen-calc-fixtures.ts recorded by
// running the calc's own modules in Chromium (list -> importArmy + suggested attachments -> armyToGame -> the roster
// index -> game id map -> boardUnit + coherentFormation -> the arena's autoDeploy). The same recipe through
// livetable.mjs must give the same table.
// Run: node --test web/apps/calc/tests/calc-livetable.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const A = await import('../src/adapter.mjs');
const AR = await import('../src/arena.mjs');
const B = await import('@w40k/geometry/board');
const LT = await import('../src/livetable.mjs');

const listText = (f) => readFileSync(fileURLToPath(new URL(`../fixtures/${f}`, import.meta.url)), 'utf8');
const whatifFixture = (name) => JSON.parse(gunzipSync(readFileSync(fileURLToPath(new URL(`../../../packages/whatif/test/fixtures/calc-live-${name}.json.gz`, import.meta.url)))).toString());

// gen-calc-fixtures.ts CASES
const CASES = [
  { name: 'orks-vs-custodes', A: 'gw-orks-1000.txt', B: 'nr-custodes-1995.txt', layout: 'take_and_hold_mirror_1', seed: 7, round: 1, active: 'A' },
  { name: 'ironhands-vs-wolves', A: 'bcp-iron-hands-2000.txt', B: 'gw-space-wolves-2000.txt', layout: 'disruption_vs_disruption_1', seed: 3, round: 2, active: 'B' },
];
const DAY = new Date(2026, 0, 1);

function load(text) {
  const army = A.importArmy(text);
  A.setAttachments(army, A.suggestAttachments(army));
  return army;
}

/** The generator's placement (autoDeploy, its seeded rnd) -> boardview-style placed tokens. */
function deploy(c, armies) {
  const layout = B.LAYOUTS.find((l) => l.id === c.layout);
  const dep = B.DEPLOYMENTS[layout.deployment];
  const pick = (X) => dep.zones.find((z) => z.player === (X === 'A' ? 1 : 2))?.poly ?? null;
  const geo = { zones: { A: pick('A'), B: pick('B') }, pieces: layout.pieces, objectives: layout.objectives };
  const sides = new Map(B.objectiveSides(layout, dep, 1).map((o) => [o.id, o]));
  const objs = layout.objectives.map((o) => ({ ...o, ...(sides.get(o.id) ?? {}) }));
  let s = c.seed >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const placed = [];
  for (const X of ['A', 'B']) {
    const army = armies[X];
    const tableUnits = army.units.map((cu) => {
      const bu = A.boardUnit(cu, army);
      return { key: `${X}:${cu.key}`, models: B.coherentFormation(bu.members), points: cu.points ?? 0, oc: bu.members.reduce((n, m) => n + (m.oc || 0) * m.count, 0) };
    });
    for (const p of AR.autoDeploy(tableUnits, X, { geo, objs }, rnd)) placed.push({ tk: p.key, x: p.x, y: p.y, rot: p.rot ?? 0, models: p.models });
  }
  return { layout, placed };
}

for (const c of CASES) {
  test(`live table ${c.name}: the what-if's recorded table, rebuilt through livetable.mjs`, () => {
    const armies = { A: load(listText(c.A)), B: load(listText(c.B)) };
    const { layout, placed } = deploy(c, armies);
    const t = LT.liveTable({ layout: c.layout, deployment: layout.deployment, round: c.round, active: c.active, armies, placed, day: DAY });
    const want = whatifFixture(c.name);
    assert.equal(t.layout, want.layout);
    assert.equal(t.deployment, want.deployment);
    assert.equal(t.round, want.round);
    assert.equal(t.active, want.active);
    assert.deepEqual(t.tokens, want.tokens, 'tokens: centre, facing and models as the board draws them');
    for (const X of ['A', 'B']) {
      const { zone: _zone, ...side } = want.sides[X]; // the fixture also records the zone polygon (its own tests' input)
      assert.deepEqual(t.sides[X], side, `side ${X}: player, army (Godot format), units -> game ids`);
    }
  });
}

test('live table options: embarked, out, shock, vp / cp, first turn, players', () => {
  const army = load(listText('gw-orks-1000.txt'));
  const other = load(listText('nr-custodes-1995.txt'));
  const k0 = army.units[0].key, k1 = army.units[1].key;
  const t = LT.liveTable({
    layout: 'take_and_hold_mirror_1', deployment: 'tipping_point', round: 3, active: 'B', firstTurn: 'B',
    armies: { A: army, B: other },
    placed: [{ tk: `A:${k0}`, x: 10, y: 5, rot: 90, models: [{ dx: 1, dy: 2, label: 'Boyz', rot: 90, fp: { r: 0.6 } }] }],
    embarked: { [`A:${k1}`]: `A:${k0}` }, out: ['B:u1'], shock: [`A:${k0}`], vp: { A: 10, B: 4 }, cp: { A: 2, B: 1 }, players: { A: 2, B: 1 }, day: DAY,
  });
  assert.deepEqual(t.tokens[`A:${k0}`], { x: 10, y: 5, rot: 90, models: [{ dx: 1, dy: 2, label: 'Boyz', leader: false, rot: 90 }] }, 'models without the calc-only footprint');
  assert.deepEqual(t.tokens[`A:${k1}`], { x: 0, y: 0, in: `A:${k0}` });
  assert.deepEqual([t.firstTurn, t.out, t.shock, t.vp, t.cp, t.sides.A.player, t.sides.B.player], ['B', ['B:u1'], [`A:${k0}`], { A: 10, B: 4 }, { A: 2, B: 1 }, 2, 1]);
  const bare = LT.liveTable({ layout: 'take_and_hold_mirror_1', deployment: 'tipping_point', armies: { A: army, B: other }, day: DAY });
  assert.deepEqual(Object.keys(bare).sort(), ['active', 'deployment', 'layout', 'round', 'sides', 'tokens'], 'no optional keys when not given');
});
