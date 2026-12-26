/* eslint-disable @typescript-eslint/no-explicit-any -- assertions over untyped engine-state JSON */
// Calc live table -> engine state, on live tables the Combat Calc itself built
// (test/fixtures/calc-live-*.json.gz from scripts/gen-calc-fixtures.ts: the
// calc's list fixtures, its importer, converter, formations and auto-deploy).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { DeploymentZones, TerrainLayouts } from '@w40k/engine/data';
import { checkAttachedUnitCoherency, checkUnitCoherency } from '@w40k/engine/rules/coherency';
import { Phase, UnitStatus, loadSave, serializeGameState, validateStateSchema, computeStateHash } from '@w40k/engine/state';
import { calcTableToState } from '../src/calc-table.ts';
import type { CalcLiveTable } from '../src/calc-table.ts';

const gen = (n: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`./generated/${n}`, import.meta.resolve('@w40k/engine/data'))), 'utf8'));
const deps = { zones: new DeploymentZones(gen('zones-deployment.json')), layouts: new TerrainLayouts(gen('terrain-layouts.json')) };
const fixture = (name: string): CalcLiveTable & { sides: Record<'A' | 'B', { zone: number[][] }> } => JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(fileURLToPath(new URL(`./fixtures/calc-live-${name}.json.gz`, import.meta.url))))));
const FIXTURES = ['orks-vs-custodes', 'ironhands-vs-wolves'];

function inPoly(x: number, y: number, poly: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

for (const name of FIXTURES) {
  test(`calc live table ${name}: every unit placed where the calc drew it, leaders attached, coherent, a valid engine state`, () => {
    const t = fixture(name);
    const { state, warnings, unitIds } = calcTableToState(t, deps);
    assert.deepEqual(warnings, []);
    assert.equal(state.meta.phase, Phase.COMMAND);
    assert.equal(state.meta.battle_round, t.round);
    assert.equal(state.meta.active_player, t.sides[t.active].player);
    assert.equal(state.board.terrain_layout?.name ?? state.board.terrain_layout, state.board.terrain_layout?.name ?? t.layout);
    let units = 0;
    for (const X of ['A', 'B'] as const) {
      const side = t.sides[X];
      assert.equal(Object.values(state.units).filter((u: any) => u.owner === side.player).length, Object.keys(side.army.units).length, `${X}: every game unit is in the state`);
      for (const cu of side.units) {
        const tk = `${X}:${cu.key}`;
        const tok = t.tokens[tk];
        const ids = unitIds[tk];
        assert.ok(ids && ids.length === cu.members.length, tk);
        const drawn = tok.models!.length;
        let alive = 0;
        for (const id of ids) {
          const u = state.units[id];
          assert.equal(u.status, UnitStatus.DEPLOYED, `${tk} ${id}`);
          for (const m of u.models) {
            if (!m.alive) continue;
            alive++;
            const x = m.position.x / 40, y = m.position.y / 40;
            assert.ok(x >= 0 && x <= 44 && y >= 0 && y <= 60, `${id} on the board`);
            assert.ok(inPoly(x, y, side.zone), `${id} ${m.id} (${x.toFixed(1)}, ${y.toFixed(1)}) inside ${X}'s deployment zone`);
          }
        }
        assert.equal(alive, drawn, `${tk}: the engine has the models the calc draws`);
        const [bg, ...leaders] = ids;
        for (const l of leaders) assert.equal(state.units[l].attached_to, bg);
        if (leaders.length) assert.deepEqual(state.units[bg].attachment_data.attached_characters, leaders);
        // An attached unit is coherent as one unit (03.03; the calc puts leaders in the middle of the front row).
        if (leaders.length) assert.equal(checkAttachedUnitCoherency(bg, state.units).coherent, true, `${tk}: the attached unit is in coherency by the engine's rules`);
        else assert.equal(checkUnitCoherency(state.units[bg]).coherent, true, `${tk} ${bg}: in coherency by the engine's rules`);
        units += ids.length;
      }
    }
    assert.ok(units > 10);
    assert.deepEqual(validateStateSchema(state), [], 'engine state schema');
    const text = serializeGameState(state, { compression: false });
    const back = loadSave(text);
    assert.equal(back.ok, true, back.ok ? '' : back.error);
    if (back.ok) {
      // The save format stores positions as float32 Vector2 (Godot): equal up to float32 rounding, then stable.
      const b = back.state as any;
      for (const [id, u] of Object.entries(state.units) as Array<[string, any]>) {
        u.models.forEach((m: any, i: number) => {
          const bm = b.units[id].models[i];
          if (m.position === null) assert.equal(bm.position, null);
          else assert.ok(Math.abs(Number(bm.position.x) - m.position.x) < 1e-3 && Math.abs(Number(bm.position.y) - m.position.y) < 1e-3, `${id} ${i}`);
        });
      }
      const again = loadSave(serializeGameState(b, { compression: false }));
      assert.equal(again.ok && computeStateHash(again.state as never), computeStateHash(b), 'a second round trip is exact');
    }
  });
}

test('calc live table: lost models, units not in the game, battle-shock, embarked units, reserves, VP/CP', () => {
  const t = fixture('orks-vs-custodes');
  const boyz = 'A:u1'; // Warboss leading 20 Boyz
  const kept = t.tokens[boyz].models!.filter((m, i) => m.leader || i % 4 !== 0); // some Boyz lost
  const keptBoyz = kept.filter((m) => !m.leader).length;
  assert.ok(keptBoyz < 20);
  t.tokens[boyz] = { ...t.tokens[boyz], models: kept };
  t.out = ['B:u6'];
  t.shock = ['B:u1'];
  t.tokens['A:u3'] = { x: 0, y: 0, in: 'A:u5' }; // Meganobz in the Battlewagon
  delete t.tokens['A:u4']; // Flash Gitz not on the table
  t.vp = { A: 12, B: 7 };
  t.cp = { A: 3 };
  const { state, warnings, unitIds } = calcTableToState(t, deps);
  assert.deepEqual(warnings, []);
  const [bg, boss] = unitIds[boyz];
  const boyzAlive = state.units[bg].models.filter((m: any) => m.alive).length;
  assert.equal(boyzAlive, keptBoyz);
  assert.ok(state.units[bg].models.filter((m: any) => !m.alive).every((m: any) => m.position === null && m.current_wounds === 0));
  assert.equal(state.units[boss].models[0].alive, true);
  for (const id of unitIds['B:u6']) assert.equal(state.units[id], undefined);
  assert.equal(state.units[unitIds['B:u1'][0]].flags.battle_shocked, true);
  const nobz = unitIds['A:u3'][0], wagon = unitIds['A:u5'][0];
  assert.equal(state.units[nobz].embarked_in, wagon);
  assert.deepEqual(state.units[wagon].transport_data.embarked_units, [nobz]);
  assert.equal(state.units[unitIds['A:u4'][0]].status, UnitStatus.IN_RESERVES);
  assert.equal(state.players['1'].vp, 12);
  assert.equal(state.players['2'].vp, 7);
  assert.equal(state.players['1'].cp, 3);
});

test('calc live table: an oval base whose engine length is the short side is turned 90° (the calc runs the long axis along x)', () => {
  const t = fixture('ironhands-vs-wolves');
  const { state, unitIds } = calcTableToState(t, deps);
  const bikes = unitIds['B:u4'].flatMap((id) => state.units[id].models);
  assert.ok(bikes.every((m: any) => m.base_type === 'oval' && m.base_dimensions.length < m.base_dimensions.width));
  assert.ok(bikes.every((m: any) => Math.abs(m.rotation - Math.PI / 2) < 1e-12), 'calc facing 0 + 90°');
  assert.equal(checkAttachedUnitCoherency(unitIds['B:u4'][0], state.units).coherent, true);
});

test('calc live table: rotation degrees -> radians; a clashing unit id gets the _P2 suffix; unresolved members are reported', () => {
  const t = fixture('orks-vs-custodes');
  const tk = Object.keys(t.tokens)[0];
  t.tokens[tk] = { ...t.tokens[tk], models: t.tokens[tk].models!.map((m) => ({ ...m, rot: 90 })) };
  // Side B also has a U_BOYZ_A (a clash) and a member the converter could not resolve.
  t.sides.B.army.units.U_BOYZ_A = { ...structuredClone(t.sides.A.army.units.U_BOYZ_A) };
  t.sides.B.units.push({ key: 'u99', members: [{ gameId: 'U_BOYZ_A', name: 'Boyz', leader: false, models: 20 }] }, { key: 'u98', members: [{ gameId: null, name: 'Mystery', leader: false, models: 1 }] });
  const { state, warnings, unitIds } = calcTableToState(t, deps);
  const id = unitIds[tk][0];
  assert.ok(Math.abs(state.units[id].models[0].rotation - Math.PI / 2) < 1e-12);
  assert.deepEqual(unitIds['B:u99'], ['U_BOYZ_A_P2']);
  assert.equal(state.units.U_BOYZ_A_P2.status, UnitStatus.IN_RESERVES, 'no token: in reserves');
  assert.ok(warnings.some((w) => w.includes('Mystery')));
});

test('a what-if root from a calc table is a new game: the fixed rules profile (rulesProfileChange); calcTableToState stays profile-free; a loaded calc file too', async () => {
  const { calcTableSource } = await import('../src/calc-table.ts');
  const { loadStartFile } = await import('../src/files.ts');
  const { FIXED_DEFECT_IDS } = await import('@w40k/engine/engine');
  const t = fixture('orks-vs-custodes');
  assert.equal((calcTableToState(t, deps).state.meta as { rules_profile?: unknown }).rules_profile, undefined, 'calcTableToState: no profile (the exit harness / bench choose theirs)');
  const { source } = calcTableSource('calc-live', 'Calc live table', t, deps);
  const root = source.stateAt(source.timeline()[0]?.index ?? 0) as { meta: { rules_profile?: { fixed?: string[] } } };
  assert.deepEqual(root.meta.rules_profile?.fixed, [...FIXED_DEFECT_IDS], 'the root plays the fixes a new game plays');
  assert.ok(root.meta.rules_profile?.fixed?.includes('SIM-1'));
  const file = await loadStartFile(new TextEncoder().encode(JSON.stringify(t)), 'table.json', { calcDeps: async () => deps });
  assert.equal(file.ok && file.kind, 'calc');
  if (file.ok && file.kind === 'calc') assert.deepEqual((file.state.meta as { rules_profile?: { fixed?: string[] } }).rules_profile?.fixed, [...FIXED_DEFECT_IDS], 'a calc table loaded as a file: the same');
});
