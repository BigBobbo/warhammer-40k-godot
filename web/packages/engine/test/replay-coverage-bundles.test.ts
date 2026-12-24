// Coverage bundles in test/fixtures/replay-extra/ (session R1, for Y5): Godot recordings of
// paths the batch corpus (replay/, replay-astartes/) never reaches, exporter 2.1.0, each
// re-exported IDENTICAL (compare_bundles.py). batch-matrix.json rows:
//   g70-g73 (milestone y5_formations_firing_deck): Orks Blitz Brigade with three Battlewagons
//     (Firing Deck 11) vs Custodes, from a fixture that starts at FORMATIONS
//     (make_formations_fixture.py): leader attachments, transport embarkations, reserves,
//     CONFIRM_FORMATIONS, the ROLL_OFF phase, then deployment; embarked units shoot through
//     the Firing Deck (units.<transport>.flags.firing_deck_weapons, an unrecorded write).
//   g79, g80 (milestone purgation_sweep, AI1): Null Maiden Vigil Custodes (two Witchseeker
//     Squads) vs Orks; the Custodes AI uses PURGATION SWEEP on a Witchseeker [TORRENT] shot.
//   g83 (milestone y1_lions_allarus_on_table, Y1): Custodes Lions of the Emperor P1 with the
//     Allarus (3 models) deployed on the table at the first Command phase, which is P1's.
//   g74-g77 (milestone ovc_whatif): more Orks-vs-Custodes games (the corpus fixtures);
//     g74 and g76 are manifest-only (replay-extra/MANIFEST.json, sha256; size).
// Every committed bundle must match its MANIFEST sha256 and replay hash-exact in recorded
// mode, and the coverage each was recorded for must actually be in it (a re-record that
// lost it fails here, not silently).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { parseGodotJson } from '../src/state/index.ts';
import { formatReport, fromBundle, replay } from '../src/replay/index.ts';

type Obj = { [key: string]: any };

const DIR = new URL('./fixtures/replay-extra/', import.meta.url);
const FORMATIONS = ['g70', 'g71', 'g72', 'g73'];
const WHATIF = ['g75', 'g77'];
const PURGATION: { [id: string]: number } = { g79: 3, g80: 1 };
const LIONS = ['g83'];
const MANIFEST_ONLY = ['g74', 'g76'];
const files = readdirSync(DIR).filter((f) => f.endsWith('.json.gz'));
const MANIFEST = JSON.parse(readFileSync(new URL('MANIFEST.json', DIR), 'utf8')) as Obj;
const entry = (id: string): Obj => {
  const e = MANIFEST.bundles.filter((b: Obj) => b.id.startsWith(`${id}_`));
  assert.equal(e.length, 1, `exactly one ${id}_* entry in replay-extra/MANIFEST.json`);
  return e[0];
};

test('replay-extra MANIFEST lists g70-g77, committed exactly where a file is present', () => {
  assert.equal(MANIFEST.format, 'w40k-replay-batch-manifest');
  for (const id of [...FORMATIONS, ...WHATIF, ...Object.keys(PURGATION), ...LIONS]) assert.equal(entry(id).committed, true, id);
  for (const id of MANIFEST_ONLY) {
    const e = entry(id);
    assert.equal(e.committed, false, id);
    assert.ok(!files.includes(e.file), `${e.file} is manifest-only`);
    assert.match(e.sha256, /^[0-9a-f]{64}$/);
  }
});
const fileFor = (id: string): string => {
  const f = files.filter((x) => x.startsWith(`${id}_`));
  assert.equal(f.length, 1, `exactly one ${id}_*.json.gz in test/fixtures/replay-extra/`);
  return f[0]!;
};
const load = (file: string): Obj =>
  parseGodotJson(gunzipSync(readFileSync(new URL(file, DIR))).toString('utf8')) as Obj;

for (const id of [...FORMATIONS, ...WHATIF, ...Object.keys(PURGATION), ...LIONS]) {
  test(`coverage bundle ${id}: exporter 2.1.0 from a clean commit, recorded mode hash-exact`, (t) => {
    const file = fileFor(id);
    const e = entry(id);
    assert.equal(e.file, file);
    assert.equal(createHash('sha256').update(readFileSync(new URL(file, DIR))).digest('hex'), e.sha256, 'MANIFEST sha256');
    const B = load(file);
    assert.equal(B.git_commit, e.git_commit);
    assert.equal(B.exporter_version, '2.1.0');
    assert.equal(B.status, 'completed');
    assert.equal(B.dirty_allowed, false);
    assert.ok(!String(B.git_commit).endsWith('-dirty'), String(B.git_commit));
    const r = replay(fromBundle(B, file), { mode: 'recorded' });
    t.diagnostic(formatReport(r));
    assert.equal(r.stop, null, formatReport(r));
    assert.equal(r.actionsReplayed, B.actions.length);
    assert.equal(r.phaseChangesMatched, B.phase_events.length);
  });
}

const count = (B: Obj, type: string): number => B.actions.filter((a: Obj) => a.action.type === type).length;

for (const id of FORMATIONS) {
  test(`coverage bundle ${id}: starts in FORMATIONS, plays ROLL_OFF, shoots through a Firing Deck`, () => {
    const B = load(fileFor(id));
    assert.equal(B.initial_snapshot.meta.phase, 0, 'initial phase FORMATIONS');
    assert.equal(B.actions[0].phase, 0, 'the first action is a FORMATIONS declaration');
    for (const type of ['DECLARE_LEADER_ATTACHMENT', 'DECLARE_TRANSPORT_EMBARKATION', 'DECLARE_RESERVES']) {
      assert.ok(count(B, type) > 0, `${type} recorded`);
    }
    assert.equal(count(B, 'CONFIRM_FORMATIONS'), 2, 'both players confirm formations');
    assert.ok(count(B, 'ROLL_OFF_DEPLOYMENT') > 0 && count(B, 'ROLL_OFF_FIRST_TURN') > 0, 'roll-offs recorded');
    const fd = B.actions.filter((a: Obj) =>
      a.action.type === 'SHOOT' && (a.unrecorded_diffs ?? []).some((d: Obj) => /^units\.[^.]+\.flags\.firing_deck_weapons$/.test(d.path) && d.op === 'set'));
    assert.ok(fd.length > 0, 'at least one SHOOT loans embarked weapons onto a transport (Firing Deck)');
  });
}

for (const [id, n] of Object.entries(PURGATION)) {
  test(`coverage bundle ${id}: the Custodes AI uses PURGATION SWEEP on a Witchseeker Squad ${n} time(s)`, () => {
    const B = load(fileFor(id));
    const decisions = (B.ai_window_decisions ?? []).filter((d: Obj) => d.decision?.name === 'PURGATION SWEEP' && d.decision?.use === true && /^U_WITCHSEEKERS_/.test(String(d.decision?.target_unit_id)));
    assert.equal(decisions.length, n, 'AI window decisions naming PURGATION SWEEP');
    const shots = B.actions.filter((a: Obj) => a.action.type === 'SHOOT' && JSON.stringify(a).includes('cus11e_purgation_sweep'));
    assert.ok(shots.length >= n, 'SHOOT actions carrying the Purgation Sweep flag');
    for (const a of shots) assert.match(String(a.action.actor_unit_id), /^U_WITCHSEEKERS_/, `action ${a.index}: a Witchseeker Squad shoots`);
  });
}

test('coverage bundle g83: Lions of the Emperor Allarus (2+ models) on the table at the first Command phase, the Custodes player\'s', () => {
  const B = load(fileFor('g83'));
  const first = B.phase_events.find((e: Obj) => e.phase === 6);
  assert.equal(first.active_player, 1, 'the first Command phase is P1 (Custodes)');
  const deploy = B.actions.findIndex((a: Obj) => a.action.type === 'DEPLOY_UNIT' && a.action.unit_id === 'U_ALLARUS_CUSTODIANS_A');
  assert.ok(deploy >= 0 && deploy <= first.after_action_index, 'the Allarus is deployed before the first Command phase');
  const allarus = B.initial_snapshot.units.U_ALLARUS_CUSTODIANS_A;
  assert.equal(allarus.owner, 1);
  assert.ok(allarus.models.length >= 2);
  assert.ok(!B.actions.slice(0, first.after_action_index + 1).some((a: Obj) => /RESERVE/.test(a.action.type) && JSON.stringify(a.action).includes('U_ALLARUS_CUSTODIANS_A')), 'not placed in reserves');
  assert.match(JSON.stringify(B.initial_snapshot.factions ?? B.initial_snapshot.players ?? {}), /Lions of the Emperor/);
});

// test/fixtures/replay-coverage/ (rows g101-g236, rule coverage; README.md there): 28 committed, 108
// manifest-only, each committed one hash-exact in recorded mode.
const COV_DIR = new URL('./fixtures/replay-coverage/', import.meta.url);
const COV_MANIFEST = JSON.parse(readFileSync(new URL('MANIFEST.json', COV_DIR), 'utf8')) as Obj;
const covFiles = readdirSync(COV_DIR).filter((f) => f.endsWith('.json.gz'));

test('replay-coverage: 136 rows in its MANIFEST, 28 committed, 108 manifest-only', () => {
  assert.equal(COV_MANIFEST.bundles.length, 136);
  for (const b of COV_MANIFEST.bundles) assert.equal(covFiles.includes(b.file), b.committed === true, b.file);
  assert.equal(covFiles.length, 28);
});

for (const e of COV_MANIFEST.bundles.filter((b: Obj) => b.committed)) {
  test(`replay-coverage ${String(e.id).slice(0, 4)}: exporter 2.1.0 from a clean commit, recorded mode hash-exact`, (t) => {
    const raw = readFileSync(new URL(e.file, COV_DIR));
    assert.equal(createHash('sha256').update(raw).digest('hex'), e.sha256, 'MANIFEST sha256');
    const B = parseGodotJson(gunzipSync(raw).toString('utf8')) as Obj;
    assert.equal(B.git_commit, e.git_commit);
    assert.equal(B.exporter_version, '2.1.0');
    assert.equal(B.status, 'completed');
    assert.equal(B.dirty_allowed, false);
    const r = replay(fromBundle(B, e.file), { mode: 'recorded' });
    t.diagnostic(formatReport(r));
    assert.equal(r.stop, null, formatReport(r));
    assert.equal(r.actionsReplayed, B.actions.length);
    assert.equal(r.phaseChangesMatched, B.phase_events.length);
  });
}
