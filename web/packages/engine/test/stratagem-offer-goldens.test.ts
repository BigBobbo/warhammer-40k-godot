// Parity: the stratagem framework (src/stratagems) and window offers against
// Godot's StratagemManager over real game states and generated cases.
// Oracle: test/fixtures/godot-stratagem-offer-goldens.json.gz, written by
// 40k/tools/parity/export_stratagem_offer_goldens.gd (see its header). The
// states are rebuilt here by the bundle's own diff replay; the rules queries
// that belong to unported items (engagement, snap targets, ranged weapons)
// and the two codex hooks that change core FIRE OVERWATCH eligibility are
// injected from the values Godot recorded with the sample ("facts").
//
// Every comparison is exact. Codex rows (Stratagems.csv rows marked
// custom:<codex>) and codex offers (`src: "codex"`) are Phase 3: they are
// excluded and counted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { Tx } from '../src/core/tx.ts';
import { applyStateChanges } from '../src/state/index.ts';
import type { StateChange } from '../src/state/index.ts';
import {
  canUseStratagem,
  counterOffensiveEligibleUnits,
  fireOverwatchOfferTargets11e,
  getAllWindowOffers,
  grenadeEligibleUnits,
  heroicInterventionEligibleUnits11e,
  isCodexMarkerRow,
  isCommandRerollAvailable,
  isCounterOffensiveAvailable,
  isEpicChallengeAvailable,
  isFireOverwatchAvailable,
  isHeroicInterventionAvailable,
  isTankShockAvailable,
  onBattleRoundStart,
  onPhaseEnd,
  onTurnStart,
  registry,
  useStratagem,
} from '../src/stratagems/index.ts';
import { factCtx, findFixture, readFixture, statesAt, walkBundle } from './support/stratagem-goldens.ts';
import type { Facts, Obj } from './support/stratagem-goldens.ts';

const GOLDEN_URL = new URL('./fixtures/godot-stratagem-offer-goldens.json.gz', import.meta.url);
const G = existsSync(GOLDEN_URL) ? readFixture(GOLDEN_URL) : null;

const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v));
/** Godot's golden writer (data_goldens_lib float_text) prints doubles with ~16 digits: compare untouched flag floats at 12. */
const approx = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'number' && !Number.isInteger(x) ? Number(x.toPrecision(12)) : x)));
const stripSrc = (offers: Obj[]): Obj[] => offers.filter((o) => o.src === 'core').map((o) => {
  const c = { ...o };
  delete c.src;
  return c;
});

test('golden header: exported from a clean Godot tree at edition 11', { skip: G === null }, () => {
  assert.equal(G!.header.format, 'w40k-stratagem-offer-goldens');
  assert.match(String(G!.header.git_commit), /^[0-9a-f]{40}$/);
  assert.equal(Number(G!.header.edition), 11);
});

interface Tally {
  compared: number;
  skippedCodex: number;
}

function compareValidate(ctx: ReturnType<typeof factCtx>, state: Obj, v: Obj, label: string, tally: Tally): void {
  const reasons: string[] = G!.reasons;
  const reg = registry(ctx, state).stratagems;
  for (const p of ['1', '2']) {
    const { targets, rows } = v[p];
    for (const key of Object.keys(rows)) {
      const [sid, window] = key.split('@');
      if (Object.hasOwn(reg, sid) && isCodexMarkerRow(reg[sid])) {
        tally.skippedCodex += rows[key].length;
        continue;
      }
      const context = window ? { window_id: window } : {};
      rows[key].forEach((ri: number, i: number) => {
        const got = canUseStratagem(ctx, state, Number(p), sid, targets[i], context).reason;
        assert.equal(got, reasons[ri], `${label} P${p} can_use(${sid}, "${targets[i]}", ${JSON.stringify(context)})`);
        tally.compared += 1;
      });
    }
  }
}

function compareEligible(ctx: ReturnType<typeof factCtx>, state: Obj, e: Obj, label: string): void {
  for (const p of ['1', '2']) {
    const P = Number(p);
    const g = e[p];
    assert.deepEqual(plain(heroicInterventionEligibleUnits11e(ctx, state, P)), plain(g.hi_11e), `${label} P${p} HI 11e rows`);
    assert.deepEqual(plain(counterOffensiveEligibleUnits(ctx, state, P, [], null)), plain(g.counter_offensive), `${label} P${p} counter-offensive rows`);
    assert.deepEqual(plain(grenadeEligibleUnits(ctx, state, P)), plain(g.grenade), `${label} P${p} grenade units`);
    assert.deepEqual(plain(fireOverwatchOfferTargets11e(ctx, state, P)), plain(g.fo_11e_rows), `${label} P${p} FO 11e rows`);
    const av = g.available;
    assert.deepEqual(isCommandRerollAvailable(ctx, state, P, ''), av.command_reroll, `${label} P${p} command re-roll available`);
    assert.deepEqual(isTankShockAvailable(ctx, state, P), av.tank_shock, `${label} P${p} tank shock available`);
    assert.deepEqual(isHeroicInterventionAvailable(ctx, state, P, ''), av.heroic_intervention, `${label} P${p} HI available`);
    assert.deepEqual(isCounterOffensiveAvailable(ctx, state, P), av.counter_offensive, `${label} P${p} counter-offensive available`);
    assert.deepEqual(isFireOverwatchAvailable(ctx, state, P), av.fire_overwatch, `${label} P${p} FO available`);
    for (const uid of Object.keys(g.epic_challenge)) assert.deepEqual(isEpicChallengeAvailable(ctx, state, P, uid), g.epic_challenge[uid], `${label} P${p} epic challenge ${uid}`);
  }
}

function compareOffers(ctx: ReturnType<typeof factCtx>, state: Obj, sample: Obj, sweep: boolean, label: string, tally: Tally): void {
  const expected = new Map<string, Obj>();
  for (const o of sample.offers) expected.set(`${o.player}:${o.window_id}`, o);
  const keys: Array<{ player: number; window_id: string; ctx: Obj }> = [];
  if (sweep) {
    for (const p of [1, 2]) for (const w of G!.windows as string[]) keys.push({ player: p, window_id: w, ctx: expected.get(`${p}:${w}`)?.ctx ?? { phase: phaseName(state) } });
  } else {
    for (const o of sample.offers) keys.push({ player: o.player, window_id: o.window_id, ctx: o.ctx });
  }
  for (const k of keys) {
    const exp = expected.get(`${k.player}:${k.window_id}`);
    const all: Obj[] = exp ? exp.offers : [];
    tally.skippedCodex += all.filter((o) => o.src !== 'core').length;
    const got = getAllWindowOffers(ctx, state, k.player, k.window_id, structuredClone(k.ctx));
    assert.deepEqual(plain(got), plain(stripSrc(all)), `${label} offers P${k.player} ${k.window_id}`);
    tally.compared += 1;
  }
}

function phaseName(state: Obj): string {
  return ({ 6: 'command', 7: 'movement', 8: 'shooting', 9: 'charge', 10: 'fight', 11: 'scoring', 1: 'deployment', 3: 'roll_off', 13: 'first_turn_rolloff', 12: 'morale' } as Obj)[Number(state.meta.phase)] ?? 'unknown';
}

for (const rec of (G?.bundles ?? []) as Obj[]) {
  test(`offer goldens: ${rec.file}`, () => {
    const url = findFixture(rec.file);
    assert.ok(url !== null, `bundle ${rec.file} not found under test/fixtures`);
    const b = readFixture(url!);
    const samples: Obj[] = rec.samples;
    const states = statesAt(b, samples.map((s) => s.at));
    const tally: Tally = { compared: 0, skippedCodex: 0 };
    for (const s of samples) {
      const label = `${rec.file} ${s.at.kind}@${s.at.actions}:${s.at.events}`;
      const state = structuredClone(states.get(`${s.at.actions}:${s.at.events}`)!);
      assert.ok(state, `${label}: state not rebuilt`);
      const ctx = factCtx(s.facts as Facts);
      if (s.validate) compareValidate(ctx, state, s.validate, label, tally);
      compareOffers(ctx, state, s, s.at.kind === 'phase', label, tally);
      if (s.eligible) compareEligible(ctx, state, s.eligible, label);
    }
    assert.ok(tally.compared > 0);
  });
}

test('offer goldens: generated cases (limits, CP, targets, use, expiry)', { skip: G === null || (G?.cases ?? []).length === 0 }, () => {
  const first = (G!.bundles as Obj[])[0];
  const b = readFixture(findFixture(first.file)!);
  // the exporter's base: the state right after the first Movement-phase event of battle round 2
  let base: Obj | null = null;
  walkBundle(b, (at, s) => {
    if (base !== null || at.events === 0) return;
    if (Number(s.meta.phase) === 7 && Number(s.meta.battle_round) === 2) {
      const ev = b.phase_events[at.events - 1];
      if (Number(ev.after_action_index) === at.actions - 1) base = structuredClone(s);
    }
  });
  assert.ok(base !== null, 'no movement phase in round 2');
  const tally: Tally = { compared: 0, skippedCodex: 0 };
  for (const c of G!.cases as Obj[]) {
    const state = structuredClone(base!);
    applyStateChanges(state, c.pokes as StateChange[]);
    const ctx = factCtx(c.facts as Facts);
    compareValidate(ctx, state, c.validate, `case ${c.id}`, tally);
    compareEligible(ctx, state, c.eligible, `case ${c.id}`);
    for (const [i, step] of (c.steps as Obj[]).entries()) {
      const label = `case ${c.id} step ${i} ${JSON.stringify(step.op)}`;
      const tx = new Tx(state);
      const op = step.op as unknown[];
      switch (op[0]) {
        case 'use': {
          const r = useStratagem(ctx, state, tx, Number(op[1]), String(op[2]), String(op[3]), op[4] as Obj);
          assert.deepEqual(
            plain({ success: r.success, error: r.error ?? '', cp_cost: r.cp_cost ?? -1, diffs: r.diffs, followup: r.followup ?? {} }),
            plain(step.result),
            `${label} result`,
          );
          break;
        }
        case 'offers':
          assert.deepEqual(plain(getAllWindowOffers(ctx, state, Number(op[1]), String(op[2]), op[3] as Obj)), plain(stripSrc(step.result)), `${label} offers`);
          break;
        case 'use_first_offer': {
          if (step.result.none) {
            assert.deepEqual(getAllWindowOffers(ctx, state, Number(op[1]), String(op[2]), { phase: 'movement' }), [], `${label} no offers`);
            break;
          }
          const [sid, tid, uctx] = step.used;
          const r = useStratagem(ctx, state, tx, Number(op[1]), sid, tid, uctx);
          assert.deepEqual(plain({ success: r.success, error: r.error ?? '', cp_cost: r.cp_cost ?? -1, diffs: r.diffs, followup: r.followup ?? {} }), plain(step.result), `${label} result`);
          break;
        }
        case 'phase_end':
          onPhaseEnd(ctx, state, tx, Number(op[1]));
          break;
        case 'turn_start':
          onTurnStart(ctx, state, tx, Number(op[1]));
          break;
        case 'round_start':
          onBattleRoundStart(ctx, state, tx, Number(op[1]));
          break;
        case 'poke':
          applyStateChanges(state, [{ op: 'set', path: String(op[1]), value: op[2] as never }]);
          break;
      }
      const after = step.after;
      const sm = state.stratagem_manager;
      assert.deepEqual([Number(state.players['1'].cp), Number(state.players['2'].cp)], after.cp, `${label} cp`);
      const noTs = (h: Obj): unknown => plain(Object.fromEntries(Object.entries(h).map(([k, rows]) => [k, (rows as Obj[]).map((r) => {
        const c = { ...r };
        delete c.timestamp;
        return c;
      })])));
      assert.deepEqual(noTs(sm.usage_history), plain(after.usage_history), `${label} usage_history`);
      assert.deepEqual(plain(sm.active_effects), plain(after.active_effects), `${label} active_effects`);
      for (const uid of Object.keys(after.flags)) assert.deepEqual(approx(state.units[uid].flags ?? {}), approx(after.flags[uid]), `${label} flags ${uid}`);
      tally.compared += 1;
    }
  }
  assert.ok(tally.compared > 0);
});
