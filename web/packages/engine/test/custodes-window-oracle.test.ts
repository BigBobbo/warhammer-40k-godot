// Oracle: the Custodes cards in every recorded AI stratagem window, and the
// AI's ka'tah / rule picks.
//
// Every bundle records each synchronous AI window decision with the offers
// Godot built (ai_window_decisions). From Godot's state before the step in
// which the window opened (plus, for a window opened at a phase change, the
// Custodes exit / transition / Command-entry hooks), the TS Custodes modules
// must build the same ka'tah cards (CustodesKatah.window_offers), detachment
// rule cards (CustodesDetachments.window_offers) and datasheet-ability cards
// (CustodesAbilities.window_offers), and pick what Godot's AI picked:
// AIDecisionMaker.decide_window_stratagem asks CustodesKatah.ai_pick first,
// then (ka'tah cards stripped) the Ork rules, then CustodesDetachments.ai_decide.
// A ka'tah / rule use is applied to continue within the same step.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { applyChanges } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { Tx } from '../src/core/tx.ts';
import { fromBundle } from '../src/replay/source.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { onCommandPhaseStart as famOnCommandPhaseStart } from '../src/abilities/faction.ts';
import { sanitizeForJson } from '../src/state/serializer.ts';
import * as K from '../src/codex/custodes/katah.ts';
import * as D from '../src/codex/custodes/detachments.ts';
import * as A from '../src/codex/custodes/abilities.ts';
import { statesAt } from './support/stratagem-goldens.ts';

type Dict = { [key: string]: any };

const DIR = new URL('./fixtures/replay/', import.meta.url);
// + the exporter 2.1.0 replay-astartes games with a Custodes army (g28 / g36 / g44 v Space Wolves,
// g32 v Space Marines): their ka'tah cards at every fight_phase_start / command_phase_main window
// (e.g. g28 #74: DACATARAI on four readied units).
const ASTARTES = new URL('./fixtures/replay-astartes/', import.meta.url);
const files = [
  ...readdirSync(DIR).filter((f) => /^g\d+_(cvc|cvo|ovc)_.*\.json\.gz$/.test(f)).map((f) => new URL(f, DIR)),
  new URL('./fixtures/replay-bundle-asym-1001.json.gz', import.meta.url),
  ...readdirSync(ASTARTES).filter((f) => /^g\d+_(cv[a-z]|[a-z]vc)_.*\.json\.gz$/.test(f)).map((f) => new URL(f, ASTARTES)),
];

/** Key-sorted JSON (the bundle exporter writes dictionaries with sorted keys). */
function canon(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canon);
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.keys(v as Dict).sort().map((k) => [k, canon((v as Dict)[k])]));
  return v;
}
const json = (v: unknown): string => JSON.stringify(canon(sanitizeForJson(v)));
const pickKeys = (d: Dict): Dict => ({ use: !!d.use, stratagem_id: d.stratagem_id ?? '', target_unit_id: d.target_unit_id ?? '', context: d.context ?? {} });

for (const url of files) {
  const name = url.pathname.split('/').pop()!;
  test(`Custodes window cards + AI picks match Godot: ${name}`, (t) => {
    const raw = JSON.parse(gunzipSync(readFileSync(url)).toString());
    const src = fromBundle(raw, name);
    const ctx = engineContextFor(src);
    const decisions: Dict[] = raw.ai_window_decisions ?? [];
    const states = statesAt(raw, decisions.map((d) => ({ actions: Number(d.next_action_index), events: Number(d.phase_events_before) })));
    let key = '';
    let cur: Dict = {};
    const n = { katah: 0, rule: 0, ability: 0, picks: 0 };
    for (const d of decisions) {
      const k = `${d.next_action_index}:${d.phase_events_before}`;
      if (k !== key) {
        key = k;
        cur = structuredClone(states.get(k)!);
      }
      {
        // a window opened inside a phase change (also later in the same step: END_MOVEMENT's
        // movement_phase_end window, then the Shooting phase_start windows under one key)
        const prev = Number(cur.meta.phase);
        const now = Number(d.phase);
        if (prev !== now) {
          // the window opened inside a phase change: Godot ran the exit / transition / entry hooks first
          const tx = new Tx(cur);
          const env = { ctx, state: cur };
          tx.apply('phase_exit', ctx.codex.each('on_phase_exit', env, prev));
          tx.apply('phase_exit', ctx.codex.each('on_phase_end', env, prev));
          ctx.codex.eachApplied('on_phase_transition', env, (c) => tx.apply('phase_transition', c), prev, now);
          cur.meta.phase = now;
          cur.meta.active_player = d.active_player;
          cur.meta.battle_round = d.battle_round;
          if (now === 6) {
            famOnCommandPhaseStart(ctx, cur, tx, Number(d.active_player));
            tx.apply('phase_enter', ctx.codex.concat('on_command_phase_start', env, Number(d.active_player)) as Change[]);
          }
        }
      }
      const env = { ctx, state: cur };
      const player = Number(d.player);
      const wid = String(d.window_id);
      const wctx: Dict = structuredClone(d.ctx ?? {});
      const offers: Dict[] = d.offers ?? [];
      const where = `${name} seq ${d.seq} ${wid} P${player}`;
      // the cards
      const recK = offers.filter((o) => o.kind === 'katah');
      const recR = offers.filter((o) => String(o.stratagem_id).startsWith('cus11e_rule_'));
      const recA = offers.filter((o) => String(o.stratagem_id).startsWith('cus11e_ab_'));
      assert.equal(json(K.windowOffers(env, player, wid, wctx)), json(recK), `${where}: ka'tah cards`);
      const myR = D.windowOffers(env, player, wid, wctx);
      assert.equal(json(myR), json(recR), `${where}: rule cards`);
      const actx = { ...structuredClone(wctx), window_id: wid };
      assert.equal(json(A.windowOffers(env, player, wid, actx)), json(recA), `${where}: ability cards`);
      n.katah += recK.length;
      n.rule += recR.length;
      n.ability += recA.length;
      // the AI pick
      const decision: Dict = d.decision ?? {};
      const sid = String(decision.stratagem_id ?? '');
      const kp = K.aiPick(env, player, wid, offers, wctx);
      if (decision.use && K.isKatahOfferId(sid)) {
        assert.deepEqual(pickKeys(kp), pickKeys(decision), `${where}: ka'tah pick`);
        n.picks++;
      } else {
        assert.equal(!!kp.use, false, `${where}: Godot did not use a ka'tah, TS ai_pick would (${json(kp)})`);
      }
      if (decision.use && D.isRuleOfferId(sid) && !sid.startsWith('ork11e_')) {
        assert.deepEqual(pickKeys(D.aiDecide(cur, player, wid, K.stripKatahOffers(offers), wctx)), pickKeys(decision), `${where}: rule pick`);
        n.picks++;
      }
      // continue the step with the use applied
      if (decision.use && K.isKatahOfferId(sid)) {
        const r = K.useKatah(env, player, sid, String(decision.target_unit_id), { ...wctx, window_id: wid, ...(decision.context ?? {}) });
        assert.ok(r.success, `${where}: use_katah ${r.error}`);
        applyChanges(cur, r.diffs);
      } else if (decision.use && sid.startsWith('cus11e_ab_')) {
        // a datasheet-ability use (e.g. Sword of the Throne on one Blade Champion) before the next window of the step
        const r = A.use(env, player, sid, String(decision.target_unit_id), { ...wctx, window_id: wid, ...(decision.context ?? {}) })!;
        assert.ok(r && r.success, `${where}: ability use ${r?.error}`);
        applyChanges(cur, r.diffs);
      } else if (decision.use && D.isRuleOfferId(sid) && !sid.startsWith('ork11e_')) {
        const r = D.useRuleOffer(env, player, sid, String(decision.target_unit_id), { ...wctx, window_id: wid, ...(decision.context ?? {}) })!;
        assert.ok(r.success, `${where}: use_rule_offer ${r.error}`);
        applyChanges(cur, r.diffs);
      }
    }
    t.diagnostic(`${decisions.length} AI windows; Custodes cards compared: ${JSON.stringify(n)}`);
    assert.ok(n.katah > 0, `ka'tah cards compared: ${json(n)}`);
  });
}
