// (Was sw11e-window-oracle.test.ts on epic-bell; renamed at the Z5 merge: that name is Z3b's ability-card oracle.)
// Oracle: the Space Wolves codex stratagems in every recorded AI stratagem
// window of R1's Space Marines / Space Wolves games (test/fixtures/
// replay-astartes, g25-g32).
//
// Every bundle records each synchronous AI window decision with the offers
// Godot built (ai_window_decisions). From Godot's state before the step in
// which the window opened, the TS stratagem framework (getWindowOffers ->
// ctx.codex -> SW_DISPATCHER) must offer exactly the recorded Space Wolves
// cards (ids, names, CP, targets with labels), and every recorded SW use must
// go through useStratagem as in Godot: success, CP paid, the follow-up the
// phase executes (IMPETUOSITY surge_move / CO-ORDINATED STRIKE
// strategic_reserves), and a positive AI score for the target the AI picked
// (SWCodex11e.ai_score is what AIDecisionMaker ranks; the decision itself is
// Phase 4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { Tx } from '../src/core/tx.ts';
import { fromBundle } from '../src/replay/source.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { SW_DISPATCHER } from '../src/codex/space_wolves/codex.ts';
import { getStratagem, getWindowOffers, useStratagem } from '../src/stratagems/index.ts';
import { readFixture, statesAt } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';

const DIR = new URL('./fixtures/replay-astartes/', import.meta.url);
const files = readdirSync(DIR).filter((f) => f.endsWith('.json.gz')).sort();

/** Key-sorted JSON (the bundle exporter writes dictionaries with sorted keys). */
function canon(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canon);
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.keys(v as Obj).sort().map((k) => [k, canon((v as Obj)[k])]));
  return v;
}
const json = (v: unknown): string => JSON.stringify(canon(v));

const totals = { windows: 0, offers: 0, uses: 0 };

for (const file of files) {
  test(`Space Wolves window cards + recorded uses match Godot: ${file}`, (t) => {
    const raw = readFixture(new URL(file, DIR));
    const src = fromBundle(raw, file);
    const ctx = engineContextFor(src);
    const decisions: Obj[] = raw.ai_window_decisions ?? [];
    const states = statesAt(raw, decisions.map((d) => ({ actions: Number(d.next_action_index), events: Number(d.phase_events_before) })));
    const n = { windows: 0, offers: 0, uses: 0 };
    for (const d of decisions) {
      const state: Obj = structuredClone(states.get(`${d.next_action_index}:${d.phase_events_before}`)!);
      const player = Number(d.player);
      const wid = String(d.window_id);
      const wctx: Obj = structuredClone(d.ctx ?? {});
      const where = `${file} seq ${d.seq} ${wid} P${player}`;
      const isSw = (o: Obj): boolean => SW_DISPATCHER.handles(getStratagem(ctx, state, String(o.stratagem_id ?? '')));
      const rec = (d.offers as Obj[]).filter(isSw);
      const mine = (getWindowOffers(ctx, state, player, wid, wctx) as Obj[]).filter(isSw);
      assert.equal(json(mine), json(rec), `${where}: Space Wolves cards`);
      if (rec.length === 0) continue;
      n.windows += 1;
      n.offers += rec.length;
      const decision: Obj = d.decision ?? {};
      const sid = String(decision.stratagem_id ?? '');
      if (!decision.use || !rec.some((o) => o.stratagem_id === sid)) continue;
      // the recorded use
      const strat = getStratagem(ctx, state, sid);
      const target = String(decision.target_unit_id ?? '');
      const score = SW_DISPATCHER.aiScore({ ctx, state }, strat, player, target, wid, wctx);
      assert.ok(score > 0, `${where}: the AI picked ${decision.name} -> ${target}; SWCodex11e.ai_score = ${score}`);
      const cp0 = Number(state.players[String(player)].cp);
      const r = useStratagem(ctx, state, new Tx(state), player, sid, target, { ...wctx, window_id: wid, ...(decision.context ?? {}) }) as Obj;
      assert.ok(r.success, `${where}: use ${decision.name} -> ${target}: ${r.error ?? ''}`);
      assert.equal(Number(state.players[String(player)].cp), cp0 - Number(strat.cp_cost ?? 1), `${where}: CP paid`);
      const csv = String(strat.csv_id ?? '');
      const expect: Obj = {
        'impetuosity-saga-of-the-beastslayer': { type: 'surge_move', unit_id: target, source: 'IMPETUOSITY' },
        'co-ordinated-strike-saga-of-the-beastslayer': { type: 'strategic_reserves', unit_id: target, source: 'CO-ORDINATED STRIKE' },
      };
      if (Object.hasOwn(expect, csv)) assert.deepEqual(r.followup, expect[csv], `${where}: follow-up`);
      n.uses += 1;
    }
    totals.windows += n.windows;
    totals.offers += n.offers;
    totals.uses += n.uses;
    t.diagnostic(`${decisions.length} AI windows; with Space Wolves cards: ${JSON.stringify(n)}`);
  });
}

test('Space Wolves window oracle: the recorded SW uses were all replayed', () => {
  // g25 / g26 / g28 / g30: 6 IMPETUOSITY + 6 CO-ORDINATED STRIKE uses (counted from ai_window_decisions).
  assert.equal(totals.uses, 12, JSON.stringify(totals));
  assert.ok(totals.windows > 0 && totals.offers >= totals.windows, JSON.stringify(totals));
});
