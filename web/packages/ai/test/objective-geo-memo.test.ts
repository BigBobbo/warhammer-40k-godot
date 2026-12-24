// AiContext missions.modelInObjectiveRange / modelGapToObjectiveRangePx per-model memo
// (context.ts geoMemo): the answers carried across calls (and AI decisions) must equal the
// engine's uncached MissionManager queries (Object.is) for every base shape, rotation and
// objective kind (terrain-hosted with and without source_pieces, open ground), and a model,
// objective or terrain edit made IN PLACE (no new object) must be seen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PhaseRegistry, createContext, type EngineContext, type State } from '@w40k/engine/core';
import { modelGapToObjectiveRangePx, modelInObjectiveRange, stateTerrainPieces } from '@w40k/engine/missions';
import { createAiContext } from '../src/context.ts';
import { createAiMemory } from '../src/memory.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- synthetic JSON boards
type Obj = { [k: string]: any };

const data = loadAiData();
const engine: EngineContext = createContext({ registry: new PhaseRegistry([]) });
const sq = (x: number, y: number, h: number): Obj[] => [{ x: x - h, y: y - h }, { x: x + h, y: y - h }, { x: x + h, y: y + h }, { x: x - h, y: y + h }];

function board(): Obj {
  const models: Obj[] = [];
  const shapes: Obj[] = [
    { base_mm: 32 },
    { base_mm: 40, base_type: 'circular' },
    { base_mm: 60, base_type: 'oval', base_dimensions: { length: 90, width: 52 }, rotation: 0.7 },
    { base_mm: 100, base_type: 'rectangular', base_dimensions: { length: 120, width: 92 }, rotation: -1.3 },
    { base_mm: 25, base_type: 'oval', base_dimensions: {} },
  ];
  let i = 0;
  for (let x = 380; x <= 1040; x += 37.5) {
    for (let y = 380; y <= 1000; y += 41.25) {
      models.push({ id: `m${i}`, alive: true, position: { x, y }, ...structuredClone(shapes[i % shapes.length]) });
      i += 1;
    }
  }
  return {
    meta: { phase: 7, battle_round: 2, active_player: 1 },
    board: {
      terrain_features: [
        { id: 'a1', piece_class: 'area', type: 'ruins', position: { x: 520, y: 520 }, polygon: sq(520, 520, 110) },
        { id: 'a2', piece_class: 'area', type: 'woods', position: { x: 880, y: 820 }, polygon: sq(880, 820, 90) },
        { id: 'f1', piece_class: 'feature', type: 'barricade', position: { x: 880, y: 820 }, polygon: sq(880, 820, 20) },
      ],
    },
    units: { u: { id: 'u', owner: 1, meta: { name: 'U', keywords: ['INFANTRY'] }, flags: {}, models } },
  };
}

const objectivesOf = (): Obj[] => [
  { id: 'o_hosted', position: { x: 520, y: 520 }, source_pieces: ['a1'] },
  { id: 'o_inside', position: { x: 880, y: 820 } },
  { id: 'o_open', position: { x: 700, y: 300 } },
];

function check(c: ReturnType<typeof createAiContext>, s: Obj, objectives: Obj[], label: string): number {
  const f = stateTerrainPieces(s as State);
  let n = 0;
  for (const m of s.units.u.models as Obj[]) {
    for (const o of objectives) {
      const gap = c.missions.modelGapToObjectiveRangePx(m, o);
      assert.ok(Object.is(gap, modelGapToObjectiveRangePx(m, o, f)), `${label}: gap ${m.id} -> ${o.id}`);
      assert.equal(c.missions.modelInObjectiveRange(m, o), modelInObjectiveRange(m, o, f), `${label}: in range ${m.id} -> ${o.id}`);
      n += 1;
    }
  }
  return n;
}

test('objective geo memo: equal to the uncached engine queries, and every in-place edit is seen', () => {
  const s = board();
  const objectives = objectivesOf();
  const c = createAiContext({ mem: createAiMemory(), data, abilityEffects: ABILITY_EFFECTS, engine, state: s as State });
  const n = check(c, s, objectives, 'first');
  assert.ok(n > 600, `pairs checked: ${n}`);
  check(c, s, objectives, 'repeat (memo hits)');
  const ms = s.units.u.models as Obj[];
  // Model edits in place: position, rotation, base size / type / dimensions.
  for (const [k, m] of ms.entries()) {
    if (k % 3 === 0) m.position.x += 13.5;
    if (k % 5 === 1) m.position.y -= 47;
    if (k % 7 === 2) m.rotation = (m.rotation ?? 0) + 0.9;
    if (k % 11 === 3) m.base_mm = 50;
    if (k % 13 === 4 && m.base_dimensions) m.base_dimensions.length = 140;
    if (k % 17 === 5 && m.base_dimensions) m.base_dimensions.width = 30;
    if (k % 19 === 6) m.base_type = m.base_type === 'oval' ? 'circular' : 'oval';
    if (k % 23 === 7) m.position = { x: m.position.x - 200, y: m.position.y };
    if (k % 29 === 8) delete m.rotation;
  }
  check(c, s, objectives, 'after model edits');
  // Objective edits in place: moved marker, source_pieces dropped / changed.
  objectives[0].position.x += 160;
  delete objectives[0].source_pieces;
  objectives[1].source_pieces = ['a1'];
  objectives[2].position = { x: 520, y: 520 };
  check(c, s, objectives, 'after objective edits');
  // Terrain replaced (the board's terrain is replaced, never edited in place).
  s.board.terrain_features = [{ id: 'a1', piece_class: 'area', type: 'ruins', position: { x: 700, y: 700 }, polygon: sq(700, 700, 250) }];
  check(c, s, objectives, 'after terrain change');
  // A model without a usable position is never cached.
  ms[0].position = null;
  assert.ok(Object.is(c.missions.modelGapToObjectiveRangePx(ms[0], objectives[0]), modelGapToObjectiveRangePx(ms[0], objectives[0], stateTerrainPieces(s as State))));
});
