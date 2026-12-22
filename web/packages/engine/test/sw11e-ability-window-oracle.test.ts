// Oracle: the Space Wolves cards in every recorded AI stratagem window of the
// recorded Space Marines / Space Wolves games (test/fixtures/replay-astartes,
// session R1), and the AI's Space Wolves rule picks.
//
// (Session Z3b wrote this as test/sw11e-window-oracle.test.ts; session Y5b wrote a
// different oracle, the SW codex stratagem cards, under that name. Both are kept.)
//
// Every bundle records each synchronous AI window decision with the offers
// Godot built (ai_window_decisions). From Godot's state before the step in
// which the window opened (plus, for a window opened at a phase change, the
// codex exit / transition / Command-entry hooks), the TS Space Wolves modules
// must build the same datasheet-ability cards (SWAbilities11e.window_offers,
// "sw11e_ab_*": StratagemManager.get_all_window_offers) and detachment rule
// cards (SWDetachments11e.window_offers, "sw11e_rule_*": get_window_offers).
// The AI's pick of a rule card is SWDetachments11e.ai_decide
// (AIDecisionMaker.decide_window_stratagem :26969); an ability card is scored
// with the stratagems by AIDecisionMaker (Phase 4), so only the card set is
// compared, and a recorded ability use is applied (SWAbilities11e.use) to
// continue within the same step.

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
import * as D from '../src/codex/space_wolves/detachments.ts';
import { statesAt } from './support/stratagem-goldens.ts';

type Dict = { [key: string]: any };

const DIR = new URL('./fixtures/replay-astartes/', import.meta.url);
const files = readdirSync(DIR).filter((f) => f.endsWith('.json.gz')).sort().map((f) => new URL(f, DIR));

/** Key-sorted JSON (the bundle exporter writes dictionaries with sorted keys). */
function canon(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canon);
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.keys(v as Dict).sort().map((k) => [k, canon((v as Dict)[k])]));
  return v;
}
const json = (v: unknown): string => JSON.stringify(canon(sanitizeForJson(v)));

for (const url of files) {
  const name = url.pathname.split('/').pop()!;
  test(`Space Wolves window cards match Godot: ${name}`, (t) => {
    const raw = JSON.parse(gunzipSync(readFileSync(url)).toString());
    const src = fromBundle(raw, name);
    const ctx = engineContextFor(src);
    const decisions: Dict[] = raw.ai_window_decisions ?? [];
    const states = statesAt(raw, decisions.map((d) => ({ actions: Number(d.next_action_index), events: Number(d.phase_events_before) })));
    let key = '';
    let cur: Dict = {};
    const n = { windows: 0, ability: 0, rule: 0, uses: 0, picks: 0 };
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
            ctx.codex.concatApplied('on_command_phase_start', env, (c) => tx.apply('phase_enter', c as Change[]), Number(d.active_player));
          }
        }
      }
      const env = { ctx, state: cur };
      const player = Number(d.player);
      const wid = String(d.window_id);
      const wctx: Dict = structuredClone(d.ctx ?? {});
      const offers: Dict[] = d.offers ?? [];
      const where = `${name} seq ${d.seq} ${wid} P${player}`;
      const recA = offers.filter((o) => String(o.stratagem_id).startsWith('sw11e_ab_'));
      const recR = offers.filter((o) => String(o.stratagem_id).startsWith('sw11e_rule_'));
      const actx = { ...structuredClone(wctx), window_id: wid };
      assert.equal(json(ctx.codex.concatOf('window_offers', ['SWAbilities11e'], env, player, wid, actx)), json(recA), `${where}: ability cards`);
      assert.equal(json(ctx.codex.concatOf('window_offers', ['SWDetachments11e'], env, player, wid, wctx)), json(recR), `${where}: rule cards`);
      n.windows++;
      n.ability += recA.length;
      n.rule += recR.length;
      const decision: Dict = d.decision ?? {};
      const sid = String(decision.stratagem_id ?? '');
      if (decision.use && D.isRuleOfferId(sid)) {
        const pick = D.aiDecide(cur, offers);
        assert.deepEqual({ sid: pick.stratagem_id, target: pick.target_unit_id, context: pick.context }, { sid, target: decision.target_unit_id, context: decision.context ?? {} }, `${where}: rule pick`);
        n.picks++;
        const r = D.useRuleOffer(env, player, sid, String(decision.target_unit_id), { ...wctx, window_id: wid, ...(decision.context ?? {}) });
        assert.ok(r.success, `${where}: use_rule_offer ${r.error}`);
        applyChanges(cur, r.diffs);
      } else if (decision.use && sid.startsWith('sw11e_ab_')) {
        const r = ctx.codex.firstOf('use', ['SWAbilities11e'], env, player, sid, String(decision.target_unit_id), { ...wctx, window_id: wid, ...(decision.context ?? {}) }) as Dict;
        assert.ok(r?.success, `${where}: SWAbilities11e.use ${r?.error}`);
        applyChanges(cur, r.diffs ?? []);
        n.uses++;
      }
    }
    t.diagnostic(`${decisions.length} AI windows; Space Wolves cards compared: ${JSON.stringify(n)}`);
  });
}
