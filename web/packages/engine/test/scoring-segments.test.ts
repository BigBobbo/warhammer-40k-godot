// SCORING against every recorded Godot game (item 2.16 exit oracle, measured
// per phase): from Godot's own state right after it entered SCORING (initial
// snapshot + recorded writes), every SCORING action Godot took (END_SCORING,
// end-of-turn redeploy declines, …) is dispatched through the engine's real
// registry and context, and the state must hash like Godot's after each action
// on BOTH hashes (state + extended: board, mission_manager, secondary_missions,
// managers) — this includes secondary and 11e primary scoring, the End of Turn
// hooks, flag resets, the player switch / round advance, the Round-3 reserves
// destruction and the game end with its winner.
//
// Why not `--segments=SCORING`: that enters SCORING by completing FIGHT, whose
// exit (Y6) is not ported yet, so the entry hash fails on fight flags / the
// end_of_phase stratagem expiry, before any SCORING code runs.
//
// HARNESS GAP (reported to the coordinator): Godot iterates state.units in the
// fixture save's order (P1 then P2, split units appended); bundles store sorted
// keys. The test restores the fixture order (fixtureUnitOrder) — without it 7
// of the 190 segments differ only in ordered lists (kills_per_round._N_counted).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { actionPhase, toReplaySource } from '../src/replay/source.ts';
import { applyStateChanges, applyStrictOps, cloneValue } from '../src/core/diff.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { dispatch } from '../src/core/pipeline.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { primeSecondaryRng } from '../src/missions/secondary/recover.ts';
import { stateHash, extendedStateHash } from '../src/replay/replayer.ts';
import { Phase } from '../src/state/schema.ts';

const FIX = new URL('./fixtures/', import.meta.url);
const REPO = new URL('../../../../', import.meta.url);

function fixtureUnitOrder(fixture: string): string[] {
  for (const dir of ['40k/tools/parity/fixtures/', '40k/tests/saves/']) {
    const u = new URL(`${dir}${fixture}.w40ksave`, REPO);
    if (existsSync(u)) return Object.keys(JSON.parse(gunzipSync(Buffer.from(readFileSync(u, 'utf8'), 'base64')).toString()).units);
  }
  throw new Error(`fixture ${fixture} not found`);
}

function reorderUnits(st: any, order: string[]): void {
  const out: any = {};
  for (const k of order) if (Object.hasOwn(st.units, k)) out[k] = st.units[k];
  for (const k of Object.keys(st.units)) if (!Object.hasOwn(out, k)) out[k] = st.units[k];
  st.units = out;
}

const files = [...readdirSync(new URL('replay/', FIX)).filter((f) => f.endsWith('.json.gz')).map((f) => new URL(`replay/${f}`, FIX)), new URL('replay-bundle-asym-1001.json.gz', FIX)];

let total = 0;
let offeredTotal = 0;
let recordedOffered = 0;
let scoringActions = 0;
for (const url of files) {
  const name = url.pathname.split('/').pop()!;
  test(`SCORING actions reproduce Godot exactly: ${name}`, () => {
    const raw = JSON.parse(gunzipSync(readFileSync(url)).toString());
    const src = toReplaySource(raw, name);
    const order = fixtureUnitOrder(String(raw.fixture ?? 'asym_2000_predeploy'));
    const g = cloneValue(src.initialState);
    const apply = (k: number): void => {
      for (const b of src.steps[k].batches ?? []) applyStateChanges(g, b.changes);
      if (src.steps[k].residual?.length) applyStrictOps(g, src.steps[k].residual!);
    };
    let segments = 0;
    for (let k = 0; k < src.steps.length; k++) {
      apply(k);
      const s = src.steps[k];
      if (!(s.kind === 'phase' && s.phase === Phase.SCORING)) continue;
      segments++;
      const eng: any = cloneValue(g);
      reorderUnits(eng, order);
      // After END_SCORING the engine goes on into COMMAND (ported, Y2), past the hash point checked here:
      // an AI when-drawn answer there (Phase 4) is out of scope, so a no-op responder leaves it pending.
      const ctx = engineContextFor(src, { seeds: new SeedSource({ testModeSeed: src.rng!.testModeSeed, counter: s.rngCounterAfter }), services: { SecondaryInteractionResponder: () => {} } });
      primeSecondaryRng(ctx, src, k + 1, src.rng!.testModeSeed);
      const godot = cloneValue(g);
      for (let j = k + 1; j < src.steps.length && src.steps[j].kind === 'action'; j++) {
        const st = src.steps[j];
        if (actionPhase(st) !== Phase.SCORING) {
          // Exporter 2.1.0: the action that completed FIGHT inside process_action, recorded after
          // SCORING's entry (Godot applies its diffs after the transition). Part of the entry
          // state, not a SCORING action: Godot's writes on both sides, nothing dispatched.
          for (const b of st.batches ?? []) {
            applyStateChanges(godot, b.changes);
            applyStateChanges(eng, b.changes);
          }
          continue;
        }
        for (const b of st.batches ?? []) applyStateChanges(godot, b.changes);
        // The registered handler's availableActions (ScoringPhase.get_available_actions, the AI
        // driver's duck-type): every action it offers here validates.
        if (eng.meta.phase === Phase.SCORING) {
          const h = ctx.registry.get(Phase.SCORING) as unknown as { availableActions: (c: unknown, s: unknown) => any[]; validate: (c: unknown, s: unknown, a: unknown) => { valid: boolean; errors?: string[] } };
          const offered = h.availableActions(ctx, eng);
          assert.ok(offered.length > 0, `${name} step ${j}: nothing offered`);
          for (const a of offered) {
            const v = h.validate(ctx, eng, a);
            assert.ok(v.valid, `${name} step ${j}: offered ${a.type} does not validate: ${JSON.stringify(v.errors)}`);
          }
          offeredTotal += offered.length;
          if (offered.some((a) => a.type === st.action!.type)) recordedOffered++;
          scoringActions++;
        }
        let seen = false;
        const r = dispatch(ctx, eng, cloneValue(st.action!), {
          observer: {
            actionTaken: (x: any) => {
              seen = true;
              const where = `${name} R${s.battleRound} P${s.activePlayer} step ${j} ${st.action!.type}`;
              assert.equal(stateHash(x), st.hashAfter, `${where}: state hash`);
              assert.equal(extendedStateHash(x), st.extendedHashAfter, `${where}: extended hash`);
            },
          },
        });
        assert.ok(r.success, `${name} step ${j}: ${r.error}`);
        assert.ok(seen);
      }
    }
    assert.ok(segments >= 9, `${name}: ${segments} SCORING segments`);
    total += segments;
  });
}

test('every recorded game was measured', () => {
  assert.ok(total >= 190, `${total} segments`);
  console.log(`[scoring-segments] availableActions: ${offeredTotal} offered actions validated over ${scoringActions} SCORING states; recorded action type offered at ${recordedOffered}`);
  assert.ok(offeredTotal >= scoringActions);
  assert.equal(recordedOffered, scoringActions, 'the action Godot took is among the offered types at every SCORING state');
});
