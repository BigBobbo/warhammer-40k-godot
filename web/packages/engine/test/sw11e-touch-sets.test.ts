// SWAbilities11e.on_phase_transition diffed on its touch set (perf, session Z5): the in-place pass
// copies only the units it can write (../src/codex/common.ts inPlaceDiffsOn, touch set
// space_wolves/abilities-core.ts phaseTransitionTouch). Exactness: on every phase-event position
// of the Space Wolves replay games (R1's replay-astartes) and every sw11e save, for several
// (old, new) phase pairs, the diffs equal the full-copy inPlaceDiffs ones and the live state is
// left untouched.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { inPlaceDiffs, inPlaceDiffsOn } from '../src/codex/common.ts';
import type { HookEnv } from '../src/codex/hooks.ts';
import * as W from '../src/codex/space_wolves/abilities-core.ts';
import { loadSave, sanitizeForJson } from '../src/state/index.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { readFixture, walkBundle } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { phaseCtx } from './support/sm11e.ts';
import { REPO_40K } from './support/save-roundtrip.ts';

const PH_COMMAND = 6;
const PH_MOVEMENT = 7;
const PH_FIGHT = 10;
const DIR = new URL('./fixtures/replay-astartes/', import.meta.url);
// gNN_<p1>v<p2>_…: w = Space Wolves (m Space Marines, o Orks, c Custodes).
const SW_GAMES = readdirSync(DIR).filter((f) => { const m = /^g\d+_([a-z])v([a-z])_/.exec(f); return m !== null && (m[1] === 'w' || m[2] === 'w'); }).sort();

interface Tally {
  states: number;
  calls: number;
  nonEmpty: number;
}

function checkState(where: string, state: Obj, t: Tally, bad: string[]): void {
  const env: HookEnv = { ctx: phaseCtx(), state };
  const before = JSON.stringify(state);
  const cur = Number(state.meta?.phase ?? PH_COMMAND);
  const pairs: Array<[number, number]> = [[cur, cur >= PH_FIGHT ? PH_COMMAND : cur + 1], [PH_FIGHT, PH_COMMAND], [PH_COMMAND, PH_MOVEMENT]];
  t.states++;
  for (const [o, n] of pairs) {
    const want = JSON.stringify(inPlaceDiffs(state, (w) => W.onPhaseTransitionInPlace(env, w, o, n)));
    const got = JSON.stringify(inPlaceDiffsOn(state, W.phaseTransitionTouch(state), (w) => W.onPhaseTransitionInPlace(env, w, o, n)));
    if (got !== want) bad.push(`${where} ${o}->${n}: touch-set ${got.slice(0, 200)} != full ${want.slice(0, 200)}`);
    if (JSON.stringify(state) !== before) {
      bad.push(`${where} ${o}->${n}: the live state changed`);
      return;
    }
    t.calls++;
    if (want !== '[]') t.nonEmpty++;
  }
}

for (const file of SW_GAMES) {
  test(`SW touch sets: ${file} (every phase event) diff like the full copy`, () => {
    const b = readFixture(new URL(file, DIR));
    const events: Obj[] = b.phase_events;
    const t: Tally = { states: 0, calls: 0, nonEmpty: 0 };
    const bad: string[] = [];
    walkBundle(b, (at, s) => {
      // Just before each phase event (the transition the hook runs on).
      if (at.events < events.length && Number(events[at.events].after_action_index) === at.actions - 1) checkState(`${file}@${at.actions}:${at.events}`, structuredClone(s), t, bad);
    });
    assert.deepEqual(bad.slice(0, 8), [], `${bad.length} differ`);
    assert.ok(t.states > 20 && t.calls > 0);
    console.log(`${file}: ${t.states} states, ${t.calls} hook calls, ${t.nonEmpty} with diffs`);
  });
}

/**
 * Every branch of the pass reached: the units in id order get, in turn, each expiring flag (for
 * either player), Guile's marker, an Ork fod source, no flags dictionary at all, or nothing.
 */
function poke(base: Obj): Obj {
  const s = structuredClone(base);
  const active = Number(s.meta?.active_player ?? 1);
  const key = `${Number(s.meta?.battle_round ?? 1)}:${active}:${PH_MOVEMENT}`;
  Object.keys(s.units).sort().forEach((uid, k) => {
    const u = s.units[uid];
    const p = k % 2 === 0 ? active : 3 - active;
    const set: Obj[] = [
      { [W.F_STORM_CALLER]: true },
      { [W.F_HIGH_KING]: true, [W.F_NO_SNAP]: true },
      { [W.F_SUPPRESSED]: { player: p } },
      { [W.F_GIFTED]: { player: p, phase_key: k % 3 === 0 ? key : 'old' } },
      { [W.F_GUILE]: true, sw11e_doctrine_extra: ['tactical'] },
      { ork11e_fod_source: 'x' },
    ];
    if (k % 8 === 6) delete u.flags;
    else if (k % 8 !== 7) u.flags = { ...(u.flags ?? {}), ...set[k % 8] };
  });
  return s;
}

test('SW touch sets: the sw11e saves diff like the full copy', () => {
  const saves = readdirSync(new URL('tests/saves/', REPO_40K)).filter((f) => f.startsWith('sw11e_') && f.endsWith('.w40ksave')).sort();
  const t: Tally = { states: 0, calls: 0, nonEmpty: 0 };
  const bad: string[] = [];
  for (const f of saves) {
    const r = loadSave(readFileSync(new URL(`tests/saves/${f}`, REPO_40K)), { codec: nodeGzipCodec });
    assert.ok(r.ok, f);
    const base = sanitizeForJson((r as Obj).state) as Obj;
    checkState(f, base, t, bad);
    checkState(`${f} poked`, poke(base), t, bad);
  }
  assert.deepEqual(bad.slice(0, 8), [], `${bad.length} differ`);
  assert.ok(t.states >= 10 && t.nonEmpty >= 20, `${t.states} states, ${t.nonEmpty} non-empty`);
  console.log(`sw11e saves: ${t.states} states, ${t.calls} hook calls, ${t.nonEmpty} with diffs`);
});

test('SW touch sets: the games list holds the Space Wolves games', () => {
  assert.ok(SW_GAMES.length >= 5, SW_GAMES.join(', '));
});
