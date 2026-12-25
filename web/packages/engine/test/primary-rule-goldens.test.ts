// The 11e primary missions on real game boards, against Godot's own
// MissionManager (oracle 40k/tools/parity/export_primary_rule_goldens.gd, run
// over 6 recorded games: every snapshot, every one of the 25 cards given to
// both players): the rule evaluator (all rule types), the pending card-action
// prompts (labels included), Condemn eligibility, Booby Trap candidates, the
// mission-action gates, and the full end-of-turn / end-of-game / turn-start
// calls with their VP and 11e dump writes.
import { CARD_CTX, MISSION_CARDS } from './support/mission-cards.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createContext } from '../src/engine/index.ts';
import { PhaseRegistry } from '../src/core/index.ts';
import { Tx } from '../src/core/tx.ts';
import * as P from '../src/missions/primary/index.ts';
import { oracleBundleUrl } from './support/bundle-path.ts';
import { withGodotObjectiveOrder } from '../src/replay/source.ts';

type O = { [k: string]: any };

const G = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-primary-rule-goldens.json.gz', import.meta.url))).toString('utf8')) as O;
const CARDS = P.primaryCards(CARD_CTX).getAllCards();
const ctx = createContext({ data: { missionCards: MISSION_CARDS }, registry: new PhaseRegistry() });

/** The exporter's _setup: units in sorted-key order, the snapshot's manager dump, both players on `card`. */
function caseState(src: O, card: O, bundle: O): O {
  // The snapshot's objective_control_state in Godot's live key order (sorted-key JSON otherwise).
  const st = withGodotObjectiveOrder(structuredClone(src), bundle) as O;
  const units: O = {};
  for (const k of Object.keys(st.units ?? {}).sort()) units[k] = st.units[k];
  st.units = units;
  const mm = st.mission_manager ?? {};
  mm.player_primary_missions = { '1': structuredClone(card), '2': structuredClone(card) };
  mm.primary_state_11e = mm.primary_state_11e ?? {};
  for (const pk of ['1', '2']) if (!(pk in mm.primary_state_11e)) mm.primary_state_11e[pk] = P.blankPrimaryState11e();
  st.mission_manager = mm;
  return st;
}

function vp(st: O): unknown[] {
  return ['1', '2'].map((pk) => [st.players?.[pk]?.primary_vp ?? 0, st.players?.[pk]?.vp ?? 0]);
}

function mmKeys(st: O): O {
  const ms = P.mmView(st).d as O;
  const out: O = {};
  for (const k of G.mm_keys as string[]) out[k] = ms[k];
  return out;
}

test('primary rule goldens: format', () => {
  assert.equal(G.format, 'w40k-primary-rule-goldens');
  assert.equal(G.edition, 11);
  assert.equal(CARDS.length, 25);
  assert.ok(G.games.length >= 6);
});

for (const game of G.games as O[]) {
  test(`primary rule goldens: ${game.bundle}`, () => {
    const url = oracleBundleUrl(game.bundle); // goldens exported against the 2.0.0 bundle (snapshot indices)
    assert.ok(url !== null, `bundle ${game.bundle}`);
    const b = JSON.parse(gunzipSync(readFileSync(url!)).toString());
    const keys = Object.keys(b.snapshots).sort((x, y) => +x - +y);
    const srcs: [string, O][] = [['initial', b.initial_snapshot], ...keys.map((k): [string, O] => [k, b.snapshots[k]]), ['final', b.final_snapshot]];
    const byId = new Map(srcs.map(([id, s]) => [id, s]));
    let n = 0;
    for (const c of game.cases as O[]) {
      const src = byId.get(c.id)!;
      const where = `${game.bundle} ${c.id}`;
      const round = Math.trunc(Number(src.meta?.battle_round ?? 1));
      const active = Math.trunc(Number(src.meta?.active_player ?? 1));

      let st = caseState(src, CARDS[0], b);
      for (const p of [1, 2]) {
        const pk = String(p);
        assert.deepEqual(P.condemnEligibleUnits11e(st, p), c.condemn[pk], `${where} condemn P${p}`);
        assert.deepEqual(P.boobyTrapCandidates11e(P.mmView(st), p), c.booby[pk], `${where} booby P${p}`);
        const per: O = {};
        for (const uid of Object.keys(st.units)) {
          if (Math.trunc(Number(st.units[uid].owner ?? 0)) !== p) continue;
          let bits = '';
          for (const chk of ['sabotage', 'vanguard', 'gather_intel']) bits += P.canStartMissionAction11e(st, chk, uid, p) ? '1' : '0';
          if (bits !== '000') per[uid] = bits;
        }
        assert.deepEqual(per, c.checks[pk], `${where} mission-action gates P${p}`);
      }

      const pending: O = {};
      for (const card of CARDS) {
        const cid = String(card.id);
        st = caseState(src, card, b);
        const perP = [1, 2].map((p) => (card.rules as O[]).map((rule) => Math.trunc(P.evaluatePrimaryRule11e(P.mmView(st), p, rule, round))));
        assert.deepEqual(perP, c.rules[cid], `${where} rules ${cid}`);
        for (const p of [1, 2]) {
          const pa = P.getPendingCardAction11e(ctx, st, p);
          if (Object.keys(pa).length > 0) pending[`${cid}|${p}`] = pa;
        }
      }
      assert.deepEqual(pending, c.pending, `${where} pending card actions`);

      for (const card of CARDS) {
        const cid = String(card.id);
        st = caseState(src, card, b);
        P.scorePrimaryEot11e(ctx, st, new Tx(st), active);
        assert.deepEqual({ vp: vp(st), mm: mmKeys(st) }, c.eot[cid], `${where} eot ${cid}`);
        st = caseState(src, card, b);
        st.mission_manager.eog_primary_scored = false;
        P.scorePrimaryEog11e(ctx, st, new Tx(st));
        assert.deepEqual(vp(st), c.eog[cid], `${where} eog ${cid}`);
        if ((G.start_cards as string[]).includes(cid)) {
          st = caseState(src, card, b);
          P.onTurnStart11e(ctx, st, new Tx(st), active);
          const sk = mmKeys(st);
          sk.alive_at_turn_start_11e = P.mmView(st).d.alive_at_turn_start_11e;
          assert.deepEqual(sk, c.start[cid], `${where} turn start ${cid}`);
        }
      }
      n += 1;
    }
    assert.ok(n >= 30, `${game.bundle}: ${n} cases`);
  });
}
