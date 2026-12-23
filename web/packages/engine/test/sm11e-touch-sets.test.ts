// SM phase-transition hooks diffed on their touch sets (perf, session Z5): SMAbilitiesA / B /
// C.on_phase_transition and SMDetachmentsA.refresh_adept_of_the_codex copy only the
// units they can write (../src/codex/common.ts inPlaceDiffsOn). Exactness: on every phase-event
// position of the SM replay games (R1's replay-astartes) and every sm11e save, for several
// (old, new) phase pairs, the diffs equal the full-copy inPlaceDiffs ones and the live state is
// left untouched.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { inPlaceDiffs, inPlaceDiffsOn } from '../src/codex/common.ts';
import type { HookEnv } from '../src/codex/hooks.ts';
import * as A from '../src/codex/space_marines/abilities-a-core.ts';
import * as B from '../src/codex/space_marines/abilities-b.ts';
import * as SMC from '../src/codex/space_marines/abilities-c.ts';
import * as DA from '../src/codex/space_marines/detachments-a.ts';
import { loadSave, sanitizeForJson } from '../src/state/index.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { readFixture, walkBundle } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { phaseCtx } from './support/sm11e.ts';
import { REPO_40K } from './support/save-roundtrip.ts';

const PH_COMMAND = 6;
const PH_FIGHT = 10;
const DIR = new URL('./fixtures/replay-astartes/', import.meta.url);
// gNN_<p1>v<p2>_…: m = Space Marines (w Space Wolves, o Orks, c Custodes).
const SM_GAMES = readdirSync(DIR).filter((f) => { const m = /^g\d+_([a-z])v([a-z])_/.exec(f); return m !== null && (m[1] === 'm' || m[2] === 'm'); }).sort();

interface Tally {
  states: number;
  calls: number;
  nonEmpty: number;
}

function checkState(where: string, state: Obj, t: Tally, bad: string[]): void {
  const env: HookEnv = { ctx: phaseCtx(), state };
  const before = JSON.stringify(state);
  const cur = Number(state.meta?.phase ?? PH_COMMAND);
  const pairs: Array<[number, number]> = [[cur, cur >= PH_FIGHT ? PH_COMMAND : cur + 1], [PH_FIGHT, PH_COMMAND], [PH_COMMAND, PH_COMMAND + 1]];
  t.states++;
  for (const [o, n] of pairs) {
    const cases: Array<[string, () => unknown, () => unknown]> = [
      ['SMAbilitiesA.on_phase_transition', () => inPlaceDiffs(state, (w) => A.onPhaseTransitionInPlace(env, w, o, n)), () => inPlaceDiffsOn(state, A.phaseTransitionTouch(state), (w) => A.onPhaseTransitionInPlace(env, w, o, n))],
      ['SMAbilitiesB.on_phase_transition', () => inPlaceDiffs(state, B.phaseTransitionMutator(env, o, n, [])), () => inPlaceDiffsOn(state, B.phaseTransitionTouch(state), B.phaseTransitionMutator(env, o, n, []))],
      ['SMAbilitiesC.on_phase_transition', () => inPlaceDiffs(state, SMC.phaseTransitionMutator(env, o, n)), () => inPlaceDiffsOn(state, SMC.phaseTransitionTouch(env), SMC.phaseTransitionMutator(env, o, n))],
      ['SMDetachmentsA.refresh_adept_of_the_codex', () => inPlaceDiffs(state, (w) => DA.refreshAdeptOfTheCodexInPlace(env, w)), () => inPlaceDiffsOn(state, DA.adeptOfTheCodexTouch(state), (w) => DA.refreshAdeptOfTheCodexInPlace(env, w))],
    ];
    for (const [name, full, on] of cases) {
      const want = JSON.stringify(full());
      const got = JSON.stringify(on());
      if (got !== want) bad.push(`${where} ${name} ${o}->${n}: touch-set ${got.slice(0, 200)} != full ${want.slice(0, 200)}`);
      if (JSON.stringify(state) !== before) {
        bad.push(`${where} ${name} ${o}->${n}: the live state changed`);
        return;
      }
      t.calls++;
      if (want !== '[]') t.nonEmpty++;
    }
  }
}

for (const file of SM_GAMES) {
  test(`SM touch sets: ${file} (every phase event) diff like the full copy`, () => {
    const b = readFixture(new URL(file, DIR));
    const events: Obj[] = b.phase_events;
    const t: Tally = { states: 0, calls: 0, nonEmpty: 0 };
    const bad: string[] = [];
    walkBundle(b, (at, s) => {
      // Just before each phase event (the transition the hooks run on).
      if (at.events < events.length && Number(events[at.events].after_action_index) === at.actions - 1) checkState(`${file}@${at.actions}:${at.events}`, structuredClone(s), t, bad);
    });
    assert.deepEqual(bad.slice(0, 8), [], `${bad.length} differ`);
    assert.ok(t.states > 20 && t.calls > 0);
    console.log(`${file}: ${t.states} states, ${t.calls} hook calls, ${t.nonEmpty} with diffs`);
  });
}

test('SM touch sets: the sm11e saves diff like the full copy', () => {
  const saves = readdirSync(new URL('tests/saves/', REPO_40K)).filter((f) => f.startsWith('sm11e_') && f.endsWith('.w40ksave')).sort();
  const t: Tally = { states: 0, calls: 0, nonEmpty: 0 };
  const bad: string[] = [];
  for (const f of saves) {
    const r = loadSave(readFileSync(new URL(`tests/saves/${f}`, REPO_40K)), { codec: nodeGzipCodec });
    assert.ok(r.ok, f);
    checkState(f, sanitizeForJson((r as Obj).state) as Obj, t, bad);
  }
  assert.deepEqual(bad.slice(0, 8), [], `${bad.length} differ`);
  assert.ok(t.states >= 20 && t.nonEmpty > 0, `${t.states} saves, ${t.nonEmpty} non-empty`);
  console.log(`sm11e saves: ${t.states} states, ${t.calls} hook calls, ${t.nonEmpty} with diffs`);
});

test('SM touch sets: the games list holds the Space Marines games', () => {
  assert.ok(SM_GAMES.length >= 5, SM_GAMES.join(', '));
});
