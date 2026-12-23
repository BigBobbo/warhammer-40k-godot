// Godot's lazy loadout stamping of units off a transport (godot-ui-effects.ts nodeTokenStamper,
// token-stamping.ts §3), on the FORMATIONS / Firing Deck games g70-g73 (test/fixtures/replay-extra,
// R1): a unit that disembarks gets no board token (only a later full token rebuild makes one), so
// the replay's token refresh must not stamp it one hash point after it is set up, as it does for a
// deployed unit; Godot stamps it at its first read (the AI's next movement plan, a rebuild's draw,
// the Select-Shooter panel, ...).
//
// Oracle: Godot's own states. The walk applies every recorded batch from the initial state and
// checks its hash against Godot's at every step, so each state below IS Godot's. Before each
// action, the token refresh is run on a copy of the state Godot had then: every unit it stamps
// must be stamped in Godot's state at that action's hash point (the refresh is Godot's, so it can
// only stamp what Godot stamped). The plain refresh (applyTokenLoadoutStamping) fails that on the
// disembarked Burna Boyz of g71 / g72; the stamper does not, and stamps each disembarked unit
// exactly where Godot's recording does.
//
// Phase-completing actions (exporter 2.1.0) are recorded after the phase entry they caused, so
// the state before them in recording order is not the state Godot had before them: skipped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { applyTokenLoadoutStamping, formatReport, fromBundle, nodeTokenStamper, replay, stateHash, engineContextFor } from '../src/replay/index.ts';
import type { ReplaySource } from '../src/replay/index.ts';
import { parseGodotJson } from '../src/state/index.ts';
import { applyStateChanges } from '../src/core/diff.ts';
import type { State } from '../src/core/index.ts';

type Obj = { [k: string]: any };

const DIR = new URL('./fixtures/replay-extra/', import.meta.url);
const load = (id: string): ReplaySource => {
  const file = readdirSync(DIR).find((f) => f.startsWith(`${id}_`) && f.endsWith('.json.gz'))!;
  return fromBundle(parseGodotJson(gunzipSync(readFileSync(new URL(file, DIR))).toString('utf8')) as Obj, file);
};
const clone = <T>(v: T): T => structuredClone(v);

interface Walk {
  /** Units the refresh stamped ahead of Godot: `actionIndex:unitId`. */
  ahead: string[];
  /** Lazy stamps: `actionIndex|phase@step:unitId`. */
  lazy: string[];
  /** Units Godot's state shows leaving a transport (embarked_in set, then cleared), by any route. */
  leftTransport: Set<string>;
}

function walk(source: ReplaySource, refresh: 'plain' | 'stamper'): Walk {
  const st = clone((source as Obj).initialState) as State;
  const stamper = nodeTokenStamper();
  const out: Walk = { ahead: [], lazy: [], leftTransport: new Set() };
  const aboard = new Set<string>();
  for (const s of source.steps) {
    const pre = clone(st);
    for (const b of s.batches ?? []) applyStateChanges(st, b.changes as never);
    assert.equal(stateHash(st), s.hashAfter, `the walk is Godot's state at step ${s.step}`);
    for (const [uid, u] of Object.entries(st.units as Obj)) {
      if (u.embarked_in !== null && u.embarked_in !== undefined) aboard.add(uid);
      else if (aboard.delete(uid)) out.leftTransport.add(uid);
    }
    const where = s.kind === 'action' ? String(s.actionIndex) : `phase@${s.step}`;
    if (s.kind !== 'action' || s.phaseCompleting === true) {
      if (refresh === 'stamper') for (const id of stamper.atHashPoint(pre, s)) out.lazy.push(`${where}:${id}`);
      continue;
    }
    const copy = clone(pre);
    const stamped = refresh === 'plain' ? applyTokenLoadoutStamping(copy) : stamper.beforeAction(copy);
    if (refresh === 'stamper') for (const id of stamper.atHashPoint(copy, s)) out.lazy.push(`${where}:${id}`);
    for (const id of stamped) if ((st.units as Obj)[id]?._loadout_version === undefined) out.ahead.push(`${where}:${id}`);
  }
  return out;
}

for (const id of ['g70', 'g71', 'g72', 'g73']) {
  test(`${id}: the token refresh never stamps ahead of Godot; disembarked units are stamped where Godot did`, () => {
    const source = load(id);
    const w = walk(source, 'stamper');
    assert.deepEqual(w.ahead, []);
    // Every unit stamped lazily left a transport (CONFIRM_DISEMBARK, or the Orks assault
    // disembark at the end of the transport's move: g71 Gretchin, action 94).
    assert.ok(w.lazy.length > 0, 'lazy stamps seen');
    for (const e of w.lazy) assert.ok(w.leftTransport.has(e.split(':')[1]!), `${e}: a lazy stamp of a unit that never left a transport`);
  });
}

test('g71 / g72: the plain refresh stamps the disembarked Burna Boyz ahead of Godot (the stop Y3 found)', () => {
  const g71 = walk(load('g71'), 'plain');
  assert.equal(g71.ahead[0], '56:U_BURNA_BOYZ_A', 'g71: disembarked at action 55, Godot stamped it at 65');
  const g72 = walk(load('g72'), 'plain');
  assert.equal(g72.ahead[0], '59:U_BURNA_BOYZ_A', 'g72: disembarked at action 58, Godot stamped it at the CHARGE entry');
  const s71 = walk(load('g71'), 'stamper');
  assert.ok(s71.lazy.includes('65:U_BURNA_BOYZ_A'), `g71 lazy stamps: ${s71.lazy.join(', ')}`);
});

// Full engine replay of g71 / g72 with the stamper (as the replay CLI runs it). In this tree the
// movement phase cannot yet move a unit that just disembarked (Y3 cfe46b41, "No active move for
// unit"). With Y3 cfe46b41 (R1 measured, 2026-12-22): g71 replays 94/753 actions and stops at the
// unported Orks rule MovementPhase._ork11e_begin_assault_disembark (action 94); g72 replays
// 106/753 and stops at AI4's AIPlayer._on_secondary_requires_interaction (action 106), both past
// their lazy stamps (g71 action 65, g72 the CHARGE entry after action 93). Update EXPECTED then.
// With the AI installed on the context (AI4 web/packages/ai/scripts/replay-with-ai.ts, 687889fbd:
// installAi, recorded window decisions, this stamper) g72 reaches 365/753 and stops at the same
// Orks rule (action 365, Z1/Z2): the engine cannot import the AI, so that pin belongs in the ai
// package once Y3 and AI4 land.
// Measured on epic-bell after Y3 + Z1 + AI4 + R1 (2026-12-23): g71 replays 94/753 and stops at
// action 94 on the AI decider's READIED BRAWLERS placement (unported_rule: inject
// ctx.services.AIDecisionMaker.computeDisembarkPositions; Z1 ported the movement-side rule);
// g72 replays 106/753 and stops at AIPlayer._on_secondary_requires_interaction (beacon, P2).
const EXPECTED: { [id: string]: { actions: number; reason: string } } = {
  g71: { actions: 94, reason: 'unported_rule' },
  g72: { actions: 106, reason: 'unported_rule' },
};

for (const id of Object.keys(EXPECTED)) {
  test(`${id}: full engine replay with the token stamper stops where this tree stops`, () => {
    const source = load(id);
    const stamper = nodeTokenStamper();
    const r = replay(source, {
      mode: 'engine',
      ctx: engineContextFor(source),
      beforeAction: (s) => void stamper.beforeAction(s),
      uiEffectsAtHashPoint: (s, step) => void stamper.atHashPoint(s, step),
    });
    assert.equal(r.actionsReplayed, EXPECTED[id]!.actions, formatReport(r));
    assert.equal(r.stop?.reason, EXPECTED[id]!.reason, formatReport(r));
  });
}

// A segment replay starts from Godot's state mid-game (Z3, g72 SHOOTING#1): a fresh stamper does
// not know the Burna Boyz left their Battlewagon (action 58) and the token refresh would stamp them
// ahead of Godot (Godot: the CHARGE entry, step 109). seed(state) on the segment's first state
// marks them token-less; nothing else on the board is unstamped there.
test('g72: seed() on a mid-game state (the SHOOTING entry, step 107) keeps the disembarked Burna Boyz token-less', () => {
  const source = load('g72');
  const st = clone((source as Obj).initialState) as State;
  const states = new Map<number, State>();
  for (const s of source.steps) {
    if (s.step === 107 || s.step === 109) states.set(s.step, clone(st)); // Godot's state before the step
    for (const b of s.batches ?? []) applyStateChanges(st, b.changes as never);
    assert.equal(stateHash(st), s.hashAfter);
    if (s.step === 109) break;
  }
  const atShooting = states.get(107)!;
  assert.equal((atShooting.units as Obj).U_BURNA_BOYZ_A._loadout_version, undefined, 'unstamped in Godot at the SHOOTING entry');
  assert.deepEqual(nodeTokenStamper().beforeAction(clone(atShooting)), ['U_BURNA_BOYZ_A'], 'unseeded: stamped ahead of Godot');
  const seeded = nodeTokenStamper();
  assert.deepEqual(seeded.seed(atShooting), ['U_BURNA_BOYZ_A']);
  assert.deepEqual(seeded.beforeAction(clone(atShooting)), [], 'seeded: not stamped by the token refresh');
  const charge = source.steps[109]!;
  assert.equal(charge.kind, 'phase');
  assert.deepEqual(seeded.atHashPoint(clone(states.get(109)!), charge), ['U_BURNA_BOYZ_A'], 'stamped where Godot did: the CHARGE entry');
});
