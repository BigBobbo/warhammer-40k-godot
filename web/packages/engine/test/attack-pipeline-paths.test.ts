// The attack pipeline's other entry points (checklist 2.6) against
// test/fixtures/godot-attack-pipeline-goldens-11e.json.gz, written by
//   godot --headless --path 40k -s tools/parity/export_attack_pipeline_goldens_11e.gd -- --require-clean --out=<file>
// (gzip -9 -n). Each case is a program of RulesEngine calls on one board with
// one seeded RNG: the test makes the same calls on the TS entry points, in the
// same order, and checks every result (deep-equal, as recorded after the
// call), every RNG draw, the final PCG state and the board's in-place writes.
// Sections: until_wounds, staged_reroll (staged ranged + Command Re-roll on a
// hit and a wound die), melee_interactive, melee_staged, melee_saves_auto,
// swing_back, snap (15.09 targets + assignments + resolve), overwatch
// (resolve_overwatch_shooting), preview (preview_attack).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { GodotRng } from '../src/rng/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import * as A from '../src/attack/index.ts';
import { recording, boardDelta, caseEnv } from './support/attack-goldens.ts';

type O = { [k: string]: any };
const FIXTURE = process.env.ATTACK_PIPELINE_GOLDENS ?? new URL('./fixtures/godot-attack-pipeline-goldens-11e.json.gz', import.meta.url).pathname;
const raw = readFileSync(FIXTURE);
const G = JSON.parse((FIXTURE.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8')) as O;

/** JSON round trip: what the fixture can hold (Infinity -> null, no undefined). */
const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'number' && !Number.isFinite(x) ? null : x)));

test('fixture header: 11e, clean Godot commit, every RNG log complete', () => {
  assert.equal(G.format, 'w40k-attack-pipeline-goldens-11e');
  assert.equal(G.edition, 11);
  assert.match(G.godot_version, /^4\.4/);
  if (!process.env.ATTACK_PIPELINE_GOLDENS) assert.match(G.git_commit, /^[0-9a-f]{40}$/, 'exported from a clean tree');
  assert.deepEqual(G.stats.rng_logs_incomplete, []);
});

for (const section of ['until_wounds', 'staged_reroll', 'melee_interactive', 'melee_staged', 'melee_saves_auto', 'swing_back', 'snap', 'overwatch', 'preview']) {
  test(`attack pipeline paths: ${section}`, () => {
    const cases = (G.cases as O[]).filter((c) => c.section === section);
    assert.ok(cases.length > 0);
    const failures: string[] = [];
    for (const c of cases) {
      try {
        const board = cloneValue(c.input.board) as O;
        const env = caseEnv(c, board);
        const before = cloneValue(board) as O;
        delete before.board;
        const rec = recording(new GodotRng(BigInt(c.seed)));
        const rng = rec.rng;
        const action = cloneValue(c.input.action) as O;
        let hc: O = {};
        let wc: O = {};
        let wres: O = {};
        for (let i = 0; i < c.steps.length; i++) {
          const s = c.steps[i];
          let got: unknown;
          switch (s.call) {
            case 'resolve_shoot_until_wounds': got = A.resolveShootUntilWounds(env, action, board, rng); break;
            case 'resolve_shoot_hits': got = A.resolveShootHits(env, action, board, rng); hc = (got as O).hit_context ?? {}; break;
            case 'resolve_shoot_wounds': got = A.resolveShootWounds(env, hc, board, rng); wc = (got as O).wound_context ?? {}; break;
            case 'reroll_hit_die': got = A.rerollHitDie(hc, s.args[0], rng); break;
            case 'reroll_wound_die': got = A.rerollWoundDie(env, wc, s.args[0], board, rng); break;
            case 'resolve_melee_attacks_interactive': got = A.resolveMeleeAttacksInteractive(env, action, board, rng); break;
            case 'resolve_melee_hits': got = A.resolveMeleeHits(env, action, board, rng); hc = (got as O).hit_context ?? {}; break;
            case 'resolve_melee_wounds': got = A.resolveMeleeWounds(env, hc, board, rng); wc = (got as O).wound_context ?? {}; wres = (got as O).wound_result ?? {}; break;
            case 'resolve_melee_saves_auto': got = A.resolveMeleeSavesAuto(env, hc, wres, board, rng); break;
            case 'resolve_melee_attacks': got = A.resolveMeleeAttacks(env, action, board, rng); break;
            case 'snap_shooting_targets_11e': got = A.snapShootingTargets11e(env, s.args[0], board); break;
            case 'build_snap_assignments_11e': got = A.buildSnapAssignments11e(env, s.args[0], s.args[1], board); break;
            case 'resolve_shoot': got = A.resolveShoot(env, cloneValue(s.args[0]) as O, board, rng); break;
            case 'resolve_overwatch_shooting': got = A.resolveOverwatchShooting(env, s.args[0], s.args[1], board, rng, s.args[2]); break;
            case 'preview_attack': got = A.previewAttack(env, s.args[0], s.args[1], s.args[2], board, s.args[3]); break;
            default: throw new Error(`unknown call ${s.call}`);
          }
          assert.deepEqual(plain(got), s.result, `${c.key}: step ${i} ${s.call}`);
        }
        if (c.rng) {
          assert.deepEqual(rec.calls, c.rng.calls, `${c.key}: draws`);
        } else assert.deepEqual(rec.calls, [], `${c.key}: no draws`);
        const after = cloneValue(board) as O;
        delete after.board;
        assert.deepEqual(boardDelta(before, after), c.board_delta, `${c.key}: board_delta`);
      } catch (e) {
        failures.push(String((e as Error).message).split('\n').slice(0, 30).join('\n'));
      }
    }
    assert.deepEqual(failures.slice(0, 3), [], `${failures.length} of ${cases.length} ${section} cases differ`);
  });
}

test('mid-attack save: the staged programs give the same results when every pause payload goes through phase_state as JSON', () => {
  const failures: string[] = [];
  const cases = (G.cases as O[]).filter((c) => c.section === 'staged_reroll' || c.section === 'melee_staged');
  for (const c of cases) {
    try {
      const board = cloneValue(c.input.board) as O;
      const env = caseEnv(c, board);
      const rec = recording(new GodotRng(BigInt(c.seed)));
      const action = cloneValue(c.input.action) as O;
      const melee = c.section === 'melee_staged';
      let pending: O | null = null;
      for (let i = 0; i < c.steps.length; i++) {
        const s = c.steps[i];
        let got: O;
        switch (s.call) {
          case 'resolve_shoot_hits':
          case 'resolve_melee_hits':
            got = melee ? A.resolveMeleeHits(env, action, board, rec.rng) : A.resolveShootHits(env, action, board, rec.rng);
            pending = A.pauseAttack(A.pauseAfterHits(got, melee))[0].value as O;
            break;
          case 'reroll_hit_die':
            got = A.rerollHitDie(pending!.hit_context, s.args[0], rec.rng);
            if (got.success) pending = A.pauseAttack(A.pauseAfterHits(got, melee))[0].value as O; // a refused re-roll keeps the pause
            break;
          case 'resolve_shoot_wounds':
          case 'resolve_melee_wounds':
            got = melee ? A.resolveMeleeWounds(env, pending!.hit_context, board, rec.rng) : A.resolveShootWounds(env, pending!.hit_context, board, rec.rng);
            pending = A.pauseAttack(A.pauseAfterWounds(got, melee))[0].value as O;
            break;
          case 'reroll_wound_die':
            got = A.rerollWoundDie(env, pending!.wound_context, s.args[0], board, rec.rng);
            break;
          default:
            throw new Error(s.call);
        }
        assert.deepEqual(plain(got), s.result, `${c.key}: step ${i} ${s.call}`);
      }
      assert.deepEqual(rec.calls, c.rng.calls, `${c.key}: draws`);
    } catch (e) {
      failures.push(String((e as Error).message).split('\n').slice(0, 20).join('\n'));
    }
  }
  assert.deepEqual(failures.slice(0, 3), [], `${failures.length} of ${cases.length} cases differ after a JSON round trip`);
});
