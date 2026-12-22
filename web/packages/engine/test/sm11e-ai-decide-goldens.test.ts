// Oracle: 40k/tools/parity/export_sm11e_ai_decide_goldens.gd (session Z5). The
// Space Marines / Space Wolves free rule-card choosers AIDecisionMaker
// .decide_window_stratagem calls (SWDetachments11e / SMDetachmentsA /
// SMDetachmentsB .ai_decide) and the offers they choose from, on every SM / SW
// test fixture (as saved, and with every SM player taking all SMDetachmentsA + B
// detachments), each window the modules answer, with the window's phase and the
// deciding player set; SHADOW MASTERS also with the shooter's group moved into
// dense terrain. The AI package plugs these functions into RULE_AI
// (ai/src/reactive/codex/astartes.ts).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as DetA from '../src/codex/space_marines/detachments-a.ts';
import * as DetB from '../src/codex/space_marines/detachments-b.ts';
import * as SWDet from '../src/codex/space_wolves/detachments.ts';
import { smDetachmentsAAiDecide, smDetachmentsBAiDecide, swDetachmentsAiDecide } from '../src/codex/index.ts';
import { sanitizeForJson } from '../src/state/serializer.ts';
import { readFixture } from './support/stratagem-goldens.ts';
import { loadFixture, smCtx } from './support/sm11e.ts';
import type { Obj } from './support/sm11e.ts';

const GOLD = readFixture(new URL('./fixtures/godot-sm11e-ai-decide-goldens.json.gz', import.meta.url));

/** Godot JSON numbers are floats ("0.0"); compare numbers by value, everything else structurally. */
function same(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as Obj).sort();
    const kb = Object.keys(b as Obj).sort();
    return same(ka, kb) && ka.every((k) => same((a as Obj)[k], (b as Obj)[k]));
  }
  return a === b;
}

test('SM ai_decide goldens: header and coverage', () => {
  assert.equal(GOLD.header.format, 'w40k-sm11e-ai-decide-goldens');
  assert.equal(GOLD.header.edition, 11);
  assert.ok(!String(GOLD.header.git_commit).endsWith('-dirty'), 'exported from a clean tree');
  const picks = new Set<string>();
  for (const fx of GOLD.fixtures as Obj[]) for (const c of fx.cases as Obj[]) for (const k of ['sw', 'a', 'b']) if (c[k].stratagem_id) picks.add(String(c[k].stratagem_id));
  for (const sid of [DetA.RULE_SHADOW, DetA.RULE_COMBINED, DetA.RULE_EXECUTE, DetA.RULE_EXHORTATION, DetA.RULE_AUSPEX, DetA.RULE_DAMOCLES, 'sw11e_rule_enh_howlmaw']) {
    assert.ok(picks.has(sid), `the golden has a ${sid} pick`);
  }
  // SHADOW MASTERS both ways: picked (could be hidden) and offered but declined (in the open).
  const shadow = (GOLD.fixtures as Obj[]).flatMap((fx) => (fx.cases as Obj[]).filter((c) => (c.offers as Obj[]).some((o) => o.stratagem_id === DetA.RULE_SHADOW)));
  assert.ok(shadow.some((c) => c.a.stratagem_id === DetA.RULE_SHADOW) && shadow.some((c) => c.a.stratagem_id !== DetA.RULE_SHADOW), 'SHADOW MASTERS picked and declined');
});

for (const fx of GOLD.fixtures as Obj[]) {
  if ((fx.cases as Obj[]).length === 0) continue;
  test(`SM ai_decide goldens: ${fx.fixture} (${fx.variant})`, () => {
    // The engine's canonical state form (NetworkManager._sanitize_for_json, as dispatch and the replay
    // bundles hold it): the save's PackedVector2Array terrain polygons become [{x, y}] lists, which the
    // terrain kernels read (Godot's TerrainManager holds them decoded, which is what is_model_hidden reads).
    const base = sanitizeForJson(loadFixture(fx.fixture)) as Obj;
    for (const p of Object.keys(fx.set_detachments ?? {})) {
      base.factions[p].detachments = [...fx.set_detachments[p]];
      base.factions[p].detachment = fx.set_detachments[p][0];
    }
    const ctx = smCtx();
    const bad: string[] = [];
    for (const c of fx.cases as Obj[]) {
      const state: Obj = structuredClone(base);
      state.meta.phase = c.phase;
      state.meta.active_player = c.active_player;
      if (c.move) {
        for (const gid of c.move.unit_ids as string[]) {
          for (const m of state.units[gid]?.models ?? []) if (m.alive !== false && m.position != null) m.position = { x: c.move.x, y: c.move.y };
        }
      }
      const env = { ctx, state };
      const tag = `P${c.player} ${c.window} ${c.ctx.phase}${c.ctx.unit_id ? ` ${c.ctx.unit_id}` : ''}${c.move ? ` @(${c.move.x},${c.move.y})` : ''}`;
      const offers = [...SWDet.windowOffers(state, c.player, c.window), ...DetA.windowOffers(env, c.player, c.window, c.ctx), ...DetB.windowOffers(state, c.player, c.window, c.ctx)];
      if (!same(offers, c.offers)) bad.push(`${tag}: offers TS ${JSON.stringify(offers)} != Godot ${JSON.stringify(c.offers)}`);
      // The decisions on Godot's own offer list (the module functions and the package exports the AI uses).
      const sw = swDetachmentsAiDecide(state, c.offers);
      const a = smDetachmentsAAiDecide(env, c.player, c.window, c.offers, c.ctx);
      const b = smDetachmentsBAiDecide(c.player, c.window, c.offers, c.ctx);
      if (!same(sw, c.sw)) bad.push(`${tag}: SWDetachments11e.ai_decide TS ${JSON.stringify(sw)} != Godot ${JSON.stringify(c.sw)}`);
      if (!same(a, c.a)) bad.push(`${tag}: SMDetachmentsA.ai_decide TS ${JSON.stringify(a)} != Godot ${JSON.stringify(c.a)}`);
      if (!same(b, c.b)) bad.push(`${tag}: SMDetachmentsB.ai_decide TS ${JSON.stringify(b)} != Godot ${JSON.stringify(c.b)}`);
      // The live state is only read.
      assert.equal(JSON.stringify(env.state.units), JSON.stringify(state.units), `${tag}: ai_decide does not write`);
    }
    assert.deepEqual(bad.slice(0, 10), [], `${bad.length} of ${fx.cases.length} cases differ`);
  });
}
