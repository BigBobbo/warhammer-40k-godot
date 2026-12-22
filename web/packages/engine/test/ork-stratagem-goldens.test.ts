// Checklist 3.2 (Codex: Orks 11e stratagems): the TS port of
// scripts/stratagems/ork_codex/* against Godot's own answers, recorded by
// 40k/tools/parity/export_ork_stratagem_goldens.gd over 6 fixture saves × 4
// variants (keyword sets, flags, casualties, objective control): every
// stratagem's eligible_targets / validate / ai_score / apply (diffs, follow-up,
// RNG counter) / clear (flags after), the post-apply hook answers
// (fod_roll_modifier, where_dya_fink_*), the dispatcher meta (cp_cost_for,
// variant_label, allows_battle_shocked_target, ai_kind) and the public helpers
// the phases call (heal_unit_diffs incl. revive placement, controlled
// objectives, objective labels, engagement pairs, GUN-CRAZY weapons in range).
// Exact: no tolerance on floats, reasons or diffs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goldenAvailable, readGoldens, runGoldens } from './support/ork-stratagem-goldens.ts';

const g = goldenAvailable() ? readGoldens() : null;

type M = ReturnType<typeof runGoldens>['mismatches'][number];

/**
 * Mismatches root-caused to OTHER checklist items (verified in Godot with a
 * debug script; see the session report). Each must keep explaining its
 * mismatches exactly; any other mismatch fails. Remove an entry when its item
 * lands (the test then reports it as unused).
 */
const UPSTREAM: Array<{ id: string; item: string; why: string; match: (m: M) => boolean }> = [
  {
    id: '2.2-los-stompa',
    item: '2.2 targeting / visibility (src/rules/visibility.ts, geometry/los.ts)',
    why: 'mirror_orks_2000_postdeploy: Godot RulesEngine._check_line_of_sight(U_STOMPA_A m1 -> U_DEFFKILLA_WARTRIKE_A_P2 m1) = false, TS unitSightLine has_los = true on the same 44 terrain features; GUN-CRAZY SHOW-OFFS then sees weapons in range and MOB MENTALITY a visible unit',
    match: (m) => {
      // GUN-CRAZY SHOW-OFFS (weapons in range) and MOB MENTALITY (visible unit) target lists / options:
      // TS differs from Godot only by an extra Stompa entry.
      if (!m.where.startsWith('mirror_orks_2000_postdeploy/') || m.call.f !== 'targets') return false;
      if (!['gun-crazy-show-offs-wreckas', 'mob-mentality-green-tide'].includes(m.call.s)) return false;
      const stompa = (x: { unit_id?: string; id?: string }): boolean => ['U_STOMPA_A', 'U_STOMPA_A_P2'].includes(String(x.unit_id ?? x.id ?? ''));
      const strip = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (_k, x) => (Array.isArray(x) ? x.filter((e) => !(e && typeof e === 'object' && stompa(e))) : x)));
      return JSON.stringify(m.actual) !== JSON.stringify(strip(m.actual)) && JSON.stringify(strip(m.actual)) === JSON.stringify(strip(m.expected)) && JSON.stringify(m.expected) === JSON.stringify(strip(m.expected));
    },
  },
  {
    id: '3.3-custodes-fnp',
    item: '3.3 Custodes (CustodesKatah.fnp_vs hook, not registered yet)',
    why: "ork11e_ab_charge/casualties: FLYIN' HEADBUTT's 5 mortal wounds on U_CONTEMPTOR-ACHILLUS_DREADNOUGHT_H; Godot RulesEngine.get_unit_fnp_vs = 5 (CustodesKatah.fnp_vs = 5, Ka'tah), TS has no Custodes FNP hook yet: same dice, Godot keeps 2 more wounds",
    match: (m) => m.where.startsWith('ork11e_ab_charge/casualties apply flyin-headbutt-flyboyz') && m.where.endsWith('[diffs]') && m.call.c?.secondary_id === 'U_CONTEMPTOR-ACHILLUS_DREADNOUGHT_H',
  },
];
const upstreamHits = new Map<string, number>();

test('ork stratagem goldens: fixture present and complete', () => {
  assert.ok(g !== null, 'test/fixtures/godot-ork-stratagem-goldens.json.gz missing (run 40k/tools/parity/export_ork_stratagem_goldens.gd)');
  assert.equal(g.header.format, 'w40k-ork-stratagem-goldens');
  assert.equal(Object.keys(g.strats).length, 40, 'the 40 custom:ork11e CSV rows');
  assert.ok(g.fixtures.length >= 6, `${g.fixtures.length} fixtures`);
});

for (const fx of (g?.fixtures ?? []) as Array<{ fixture: string }>) {
  test(`ork stratagem goldens: ${fx.fixture} — every call matches Godot exactly`, () => {
    const r = runGoldens(g!, { fixtures: [fx.fixture], maxMismatches: 1000 });
    const total = Object.values(r.calls).reduce((a, b) => a + b, 0);
    assert.ok(total > 1000, `only ${total} calls`);
    for (const kind of ['targets', 'v', 'ai', 'apply', 'meta', 'h:unit', 'h:pair', 'h:objlabel', 'h:gun']) assert.ok((r.calls[kind] ?? 0) > 0, `no ${kind} calls`);
    const show = (xs: typeof r.mismatches): string => xs.slice(0, 5).map((m) => `${m.where}\n  ctx ${JSON.stringify(m.call.c)}\n  exp ${JSON.stringify(m.expected)?.slice(0, 600)}\n  got ${JSON.stringify(m.actual)?.slice(0, 600)}`).join('\n');
    assert.equal(r.errors.length, 0, `errors:\n${show(r.errors)}`);
    const own = r.mismatches.filter((m) => {
      const u = UPSTREAM.find((x) => x.match(m));
      if (u) upstreamHits.set(u.id, (upstreamHits.get(u.id) ?? 0) + 1);
      return u === undefined;
    });
    assert.equal(own.length, 0, `${own.length} mismatches of ${total} calls:\n${show(own)}`);
  });
}

test('ork stratagem goldens: coverage — every stratagem applied, dice drawn, follow-ups, revives', () => {
  const applied = new Set<string>();
  let rng = 0;
  let follow = 0;
  let revived = 0;
  for (const fx of g!.fixtures) for (const v of fx.variants) for (const c of v.calls) {
    if (c.f === 'apply') {
      applied.add(c.s);
      if (c.rng[1] > c.rng[0]) rng++;
      if (!Array.isArray(c.r) && c.r.followup && Object.keys(c.r.followup).length > 0) follow++;
    }
    if (c.f === 'h' && c.n === 'unit') revived += c.r.heal.revived;
  }
  const missing = Object.keys(g!.strats).filter((s) => !applied.has(s));
  assert.deepEqual(missing, [], 'stratagems never applied by the goldens');
  assert.ok(rng > 0, 'no apply drew dice');
  assert.ok(follow > 0, 'no follow-up recorded');
  assert.ok(revived > 0, 'no revive placement recorded');
});

test('ork stratagem goldens: every upstream exception still explains a mismatch', () => {
  for (const u of UPSTREAM) assert.ok((upstreamHits.get(u.id) ?? 0) > 0, `${u.id} (${u.item}) explains no mismatch any more: remove it`);
  console.log(`upstream exceptions: ${UPSTREAM.map((u) => `${u.id} x${upstreamHits.get(u.id) ?? 0}`).join(', ')}`);
});
