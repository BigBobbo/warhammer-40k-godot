// eval/damage.ts vs Godot's AIDecisionMaker damage math, exact (===) on every number.
// Oracle: 40k/tools/parity/export_ai_damage_goldens.gd -> fixtures/godot-ai-damage.json.gz
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readGolden, num, sameNumber } from './support/golden.ts';
import * as D from '../src/eval/damage.ts';
import { createAiMemory } from '../src/memory.ts';
import { takeParamReads } from '../src/params.ts';
import type { AbilityEffectsTable } from '../src/eval/abilities.ts';

const G = readGolden('godot-ai-damage.json.gz');
const here = dirname(fileURLToPath(import.meta.url));
const FX: AbilityEffectsTable = JSON.parse(readFileSync(join(here, '..', '..', 'engine', 'src', 'data', 'generated', 'abilities-tables.json'), 'utf8')).ABILITY_EFFECTS;
type U = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const ctx = () => ({ mem: createAiMemory(), abilityEffects: FX });
const eq = (a: number, b: unknown, msg: string) => assert.ok(sameNumber(a, num(b)), `${msg}: TS ${a} vs Godot ${String(b)}`);

// Oval / rectangular bases go through double cos/sin (_model_radius_toward_px).
// Godot gets those from glibc, which on an FMA CPU dispatches to its FMA ifunc
// variant: last-bit results that depend on the CPU, and differ from V8's
// Math.cos/sin on ~3% of inputs. Only there, and only for a closest-model
// DISTANCE, a difference of at most 4e-15" is accepted (a few ulp of a ~100 px
// radius, divided by 40 px/in); every such case is listed and their number is
// capped. Everything else must be bit-exact.
const trigSlack: string[] = [];
const nonCircular = (u: U) => (u.models ?? []).some((m: U) => m.base_type === 'oval' || m.base_type === 'rectangular');
function eqDist(a: number, b: unknown, trig: boolean, msg: string): void {
  const g = num(b);
  if (sameNumber(a, g)) return;
  assert.ok(trig && Number.isFinite(a) && Math.abs(a - g) <= 4e-15, `${msg}: TS ${a} vs Godot ${String(b)}`);
  trigSlack.push(`${msg}: TS ${a} vs Godot ${g}`);
}

function shift(t: U, dy: number): U {
  const u = structuredClone(t);
  for (const m of u.models) m.position = { x: m.position.x, y: m.position.y + dy };
  return u;
}

test('golden header: 11e, clean tree, coverage', () => {
  assert.equal(G.edition, 11);
  assert.ok(!String(G.git_commit).endsWith('-dirty'), String(G.git_commit));
  assert.ok(G.armies.length >= 17);
  assert.ok(G.estimate_count >= 40000, String(G.estimate_count));
});

test('parsers: _parse_average_damage, _get_weapon_range_inches, rapid fire / melta / anti / sustained', () => {
  for (const p of G.parse) {
    const sl = String(p.s).toLowerCase();
    eq(D.parseAverageDamage(p.s), p.avg, `avg(${JSON.stringify(p.s)})`);
    eq(D.getWeaponRangeInches({ range: p.s }), p.range, `range(${JSON.stringify(p.s)})`);
    assert.equal(D.parseRapidFireValue(sl), p.rapid, `rapid(${p.s})`);
    assert.equal(D.parseMeltaValue(sl), p.melta, `melta(${p.s})`);
    assert.deepEqual(D.parseAntiKeywordData(sl), p.anti, `anti(${p.s})`);
    eq(D.parseSustainedHitsValue(sl), p.sustained, `sustained(${p.s})`);
  }
});

test('target classification, invuln, wounds per model', () => {
  const c = ctx();
  for (const [tid, g] of Object.entries(G.classify) as [string, U][]) {
    const t = G.targets[tid];
    assert.equal(D.classifyTargetType(t), g.type, tid);
    assert.equal(D.getTargetInvulnerableSave(c, t), g.invuln, tid);
    assert.equal(D.getTargetWoundsPerModel(t), g.wpm, tid);
  }
});

for (const army of G.armies) {
  test(`every weapon of ${army.name} vs the target set (estimate, efficiency, melee, distance, carriers, role)`, () => {
    const c = ctx();
    for (const s of army.shooters) {
      const u = army.units[s.unit_id];
      const weapons: U[] = u.meta.weapons ?? [];
      weapons.forEach((w, i) => {
        assert.equal(D.weaponCarrierCount(u, w), s.weapons[i].carriers, `${s.unit_id} ${w.name} carriers`);
        assert.equal(D.classifyWeaponRole(c, w), s.weapons[i].role, `${s.unit_id} ${w.name} role`);
      });
      for (const [tid, rows] of Object.entries(s.results) as [string, U[]][]) {
        rows.forEach((row, gi) => {
          const t = shift(G.targets[tid], G.gaps_px[gi]);
          const snap = { units: { [s.unit_id]: u, [tid]: t }, meta: { battle_round: 2 }, board: {} };
          const at = `${army.name} ${s.unit_id} vs ${tid} gap ${G.gaps_px[gi]}`;
          eqDist(D.getClosestModelDistanceInches(u, t), row.dist, nonCircular(u) || nonCircular(t), `${at} distance`);
          weapons.forEach((w, i) => {
            eq(D.estimateWeaponDamage(c, w, t, snap, u), row.est[i], `${at} ${w.name} estimate`);
            eq(D.calculateEfficiencyMultiplier(c, w, t), row.eff[i], `${at} ${w.name} efficiency`);
          });
          eq(D.estimateMeleeDamage(c, u, t, snap), row.melee, `${at} melee`);
        });
      }
    }
  });
}

test('Benefit of Cover from terrain (ruins / woods / obstacle / barricade, PackedVector2Array polygons)', () => {
  const c = ctx();
  for (const block of G.terrain) {
    const sh = block.shooter;
    for (const k of block.cases) {
      const t = shift(G.targets[k.target], k.dy);
      const snap = { units: { S_T: sh, [k.target]: t }, board: { terrain_features: k.features } };
      const at = `${k.target} dy ${k.dy} ${JSON.stringify(k.features).slice(0, 60)}`;
      assert.equal(D.targetHasBenefitOfCover(t, sh, snap), k.cover, `${at} cover`);
      sh.meta.weapons.forEach((w: U, i: number) => eq(D.estimateWeaponDamage(c, w, t, snap, sh), k.est[i], `${at} ${w.name}`));
    }
  }
  assert.ok(G.terrain[0].cases.some((k: U) => k.cover) && G.terrain[0].cases.some((k: U) => !k.cover), 'both outcomes exercised');
});

test('leader offensive multiplier path', () => {
  const c = ctx();
  const { body, leader } = G.leader;
  for (const r of G.leader.rows) {
    const t = shift(G.targets[r.target], 200);
    eq(D.estimateWeaponDamage(c, body.meta.weapons[0], t, { units: { S_BODY: body, S_LEADER: leader, [r.target]: t } }, body), r.est, r.target);
  }
});

test('ai_config overrides: same results and the same _param_reads (names, order, values)', () => {
  const c = ctx();
  c.mem.config.configOverrides = new Map(Object.entries(G.overrides.config));
  const armies = new Map<string, U>(G.armies.map((a: U) => [a.name, a]));
  for (const r of G.overrides.rows) {
    const u = armies.get(r.army)!.units[r.unit_id];
    const t = shift(G.targets[r.target], 20);
    const snap = { units: { [r.unit_id]: u, [r.target]: t } };
    takeParamReads(c.mem);
    const est = (u.meta.weapons ?? []).map((w: U) => D.estimateWeaponDamage(c, w, t, snap, u));
    const melee = D.estimateMeleeDamage(c, u, t, snap);
    const at = `${r.army} ${r.unit_id} vs ${r.target}`;
    est.forEach((v: number, i: number) => eq(v, r.est[i], `${at} est ${i}`));
    eq(melee, r.melee, `${at} melee`);
    assert.deepEqual([...takeParamReads(c.mem)], Object.entries(r.reads), `${at} param reads`);
  }
});

test('trig slack stays rare (CPU-dependent glibc cos/sin last bit)', () => {
  console.log(`closest-distance values within 4e-15\" but not bit-equal (non-circular bases): ${trigSlack.length}`);
  for (const t of trigSlack) console.log('  ' + t);
  assert.ok(trigSlack.length <= 5, `${trigSlack.length} distances differ in the last bits`);
});
