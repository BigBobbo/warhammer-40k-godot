// Codex: Space Marines stratagem AI (session Z5): SMCodex11e.ai_kind / ai_score, the
// functions AIDecisionMaker reaches through _codex_for_strat (decide_window_stratagem,
// the shooting reactive dialog, the S-panel heuristic), against Godot over real states.
// Oracle: test/fixtures/godot-sm11e-ai-score-goldens.json.gz
// (40k/tools/parity/export_sm11e_ai_score_goldens.gd): for every registered SM row x every
// generated window ctx, eligible_targets (the offer targets) and ai_kind + ai_score of each
// target; and ai_score(strat, p, unit, "", {phase}) of every row x every own unit (panel).
// The AI package's CODEX_STRAT_AI delegates custom:sm11e rows to this dispatcher.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { applyStateChanges } from '../src/core/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import { loadSave } from '../src/state/serializer.ts';
import { sanitizeForJson } from '../src/state/index.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import type { HookEnv } from '../src/codex/hooks.ts';
import { SM_DISPATCHER } from '../src/codex/space_marines/codex.ts';
import * as SMA from '../src/codex/space_marines/abilities-a-cards.ts';
import * as SMB from '../src/codex/space_marines/abilities-b-cards.ts';
import * as SMC from '../src/codex/space_marines/abilities-c.ts';
import { loadFactionStratagems } from '../src/stratagems/registry.ts';
import { readFixture, statesAt } from './support/stratagem-goldens.ts';
import { phaseCtx } from './support/sm11e.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { REPO_40K } from './support/save-roundtrip.ts';

const GOLDEN = new URL('./fixtures/godot-sm11e-ai-score-goldens.json.gz', import.meta.url);
const D = SM_DISPATCHER;
/** SMAbilitiesA / B / C: window_offers + ai_score (the datasheet ability cards). */
const AB: { [m: string]: { windowOffers(env: HookEnv, p: number, w: string, ctx: Obj): Obj[]; aiScore(env: HookEnv, p: number, sid: string, tid: string, w: string, ctx: Obj): number } } = {
  A: SMA,
  B: SMB,
  C: SMC,
};
const golden: Obj | null = existsSync(GOLDEN) ? readFixture(GOLDEN) : null;

/** JSON-normalised (Godot 3.0 == JS 3; key order ignored for objects). */
function norm(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(norm);
  if (v !== null && typeof v === 'object') {
    const o = v as Obj;
    if (o._type === 'Vector2') return norm({ x: Math.fround(Number(o.x)), y: Math.fround(Number(o.y)) });
    const out: Obj = {};
    for (const k of Object.keys(o).sort()) out[k] = norm(o[k]);
    return out;
  }
  if (typeof v === 'number' && Number.isFinite(v) && !Number.isInteger(v)) return Number(v.toPrecision(12));
  return v;
}
const close = (a: number, b: number): boolean => Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(b));

interface Tally {
  eligible: number;
  ai: number;
  panel: number;
  nonzero: number;
  abilityOffers: number;
  abilityScores: number;
}

function checkSample(sample: Obj, base: Obj, strats: Obj[], t: Tally, bad: string[]): void {
  // The live engine context (replay/context.ts engineContextFor): every codex module, the stratagem rules, the CommandPhase service.
  const ctx = phaseCtx();
  const where = `${sample.at.file}@${sample.at.actions}:${sample.at.events} ${sample.variant}`;
  const state = cloneValue(base);
  applyStateChanges(state, cloneValue(sample.at.detachment_pokes ?? []));
  applyStateChanges(state, cloneValue(sample.pokes ?? []));
  // GameState.load_from_snapshot -> StratagemManager reloads both players' faction rows from `factions`.
  state.stratagem_manager = state.stratagem_manager ?? {};
  state.stratagem_manager.player_faction_stratagems = Object.fromEntries([1, 2].map((p) => [String(p), loadFactionStratagems(ctx, state, p).map((s) => String(s.id))]));
  const env: HookEnv = { ctx, state };
  for (const pk of Object.keys(sample.players)) {
    const p = Number(pk);
    const rec: Obj = sample.players[pk];
    const ctxs: Obj[] = rec.ctxs;
    for (const e of rec.eligible as Obj[]) {
      const c = ctxs[e.ctx];
      const got = D.eligibleTargets(env, strats[e.s], p, c.w, cloneValue(c.ctx));
      if (JSON.stringify(norm(got)) !== JSON.stringify(norm(e.targets))) bad.push(`${where} P${p} eligible ${strats[e.s].csv_id} @ ${c.w} ${JSON.stringify(c.ctx).slice(0, 120)}: TS ${JSON.stringify(got)} != Godot ${JSON.stringify(e.targets)}`);
      t.eligible++;
    }
    for (const a of rec.ai as Obj[]) {
      const st = strats[a.s];
      const c = ctxs[a.ctx];
      const kind = D.aiKind(st);
      const sc = D.aiScore(env, st, p, a.t, c.w, cloneValue(c.ctx));
      if (kind !== a.kind || !close(sc, Number(a.score))) bad.push(`${where} P${p} ${st.csv_id} -> ${a.t} @ ${c.w}: TS ${kind} ${sc} != Godot ${a.kind} ${a.score}`);
      if (Number(a.score) !== 0) t.nonzero++;
      t.ai++;
    }
    // Ability cards: each module's offers per window ctx (in order), then each target's score.
    const recAb = new Map<string, Obj[]>();
    for (const ab of (rec.abilities ?? []) as Obj[]) recAb.set(`${ab.m}:${ab.ctx}`, [...(recAb.get(`${ab.m}:${ab.ctx}`) ?? []), ab]);
    for (const [key, abs] of recAb) {
      const [m, ci] = key.split(':');
      const c = ctxs[Number(ci)];
      const wctx = { ...cloneValue(c.ctx), window_id: c.w };
      const got = AB[m].windowOffers(env, p, c.w, cloneValue(wctx));
      if (JSON.stringify(norm(got)) !== JSON.stringify(norm(abs.map((a) => a.offer)))) {
        bad.push(`${where} P${p} SMAbilities${m} offers @ ${c.w} ${JSON.stringify(c.ctx).slice(0, 100)}: TS ${JSON.stringify(got).slice(0, 300)} != Godot ${JSON.stringify(abs.map((a) => a.offer)).slice(0, 300)}`);
        continue;
      }
      // Godot's offers_suppressed (ScenarioRunner) = ctx.settings.offersSuppressed: no cards at all.
      const suppressed: HookEnv = { ctx: { ...ctx, settings: { ...ctx.settings, offersSuppressed: true } }, state };
      if (AB[m].windowOffers(suppressed, p, c.w, cloneValue(wctx)).length !== 0) bad.push(`${where} P${p} SMAbilities${m} @ ${c.w}: offers while offersSuppressed`);
      for (const ab of abs) {
        t.abilityOffers++;
        (ab.targets as string[]).forEach((tid, i) => {
          const sc = Number(AB[m].aiScore(env, p, ab.sid, tid, c.w, cloneValue(wctx)));
          if (!close(sc, Number(ab.scores[i]))) bad.push(`${where} P${p} SMAbilities${m} ${ab.sid} -> ${tid} @ ${c.w}: TS ${sc} != Godot ${ab.scores[i]}`);
          t.abilityScores++;
        });
      }
    }
    for (const row of rec.panel as Obj[]) {
      const st = strats[row.s];
      if (D.aiKind(st) !== row.kind) bad.push(`${where} P${p} ${st.csv_id} kind: TS ${D.aiKind(st)} != Godot ${row.kind}`);
      (rec.own as string[]).forEach((uid, i) => {
        const sc = D.aiScore(env, st, p, uid, '', { phase: rec.phase });
        const want = Number(row.scores[i]);
        if (!close(sc, want)) bad.push(`${where} P${p} panel(${rec.phase}) ${st.csv_id} -> ${uid}: TS ${sc} != Godot ${want}`);
        if (want !== 0) t.nonzero++;
        t.panel++;
      });
    }
  }
}

const SOURCES: Array<[string, Obj[]]> = [];
if (golden !== null) {
  const byFile = new Map<string, Obj[]>();
  for (const sm of golden.samples as Obj[]) byFile.set(sm.at.file, [...(byFile.get(sm.at.file) ?? []), sm]);
  SOURCES.push(...byFile);
}

for (const [file, samples] of SOURCES) {
  test(`SM stratagem AI goldens: ${file} (${samples.length} samples) matches Godot`, () => {
    const g = golden as Obj;
    const strats: Obj[] = g.strats;
    const t: Tally = { eligible: 0, ai: 0, panel: 0, nonzero: 0, abilityOffers: 0, abilityScores: 0 };
    const bad: string[] = [];
    if (file.startsWith('save:')) {
      const r = loadSave(readFileSync(new URL(`tests/saves/${file.slice(5)}`, REPO_40K)), { codec: nodeGzipCodec });
      assert.ok(r.ok, `save ${file} loads`);
      // Canonical (JSON) form: a raw loadSave keeps GodotPackedVector2Array terrain polygons, which the geometry readers see as empty.
      const base = sanitizeForJson((r as Obj).state) as Obj;
      for (const sm of samples) checkSample(sm, base, strats, t, bad);
    } else {
      // Exported against R1's 2.1.0 corpus (test/fixtures/replay-astartes).
      const url = new URL(`./fixtures/replay-astartes/${file}`, import.meta.url);
      const states = statesAt(readFixture(url), samples.map((sm) => ({ actions: sm.at.actions, events: sm.at.events })));
      for (const sm of samples) checkSample(sm, states.get(`${sm.at.actions}:${sm.at.events}`)!, strats, t, bad);
    }
    assert.deepEqual(bad.slice(0, 12), [], `${bad.length} of ${t.ai + t.panel} scores differ`);
    console.log(`${file}: ${samples.length} samples, ${t.eligible} eligible, ${t.ai} window scores, ${t.panel} panel scores (${t.nonzero} non-zero), ${t.abilityOffers} ability offers / ${t.abilityScores} scores`);
  });
}

test('SM stratagem AI goldens: every registered SM row is scored, through real offers and the panel', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = golden as Obj;
  const strats: Obj[] = g.strats;
  assert.deepEqual(strats.map((s) => s.csv_id).sort(), D.allRegisteredIds().sort(), 'every Space Marines codex row');
  assert.deepEqual([...g.registered].sort(), D.allRegisteredIds().sort(), 'SMCodex11e.all_registered_ids');
  assert.deepEqual([...g.implemented].sort(), D.allImplementedIds().sort(), 'SMCodex11e.all_implemented_ids');
  assert.equal(strats.filter((s) => s.synthesized).length, 0, 'every row comes from Stratagems.csv');
  const offered = new Set<number>();
  const scored = new Set<number>();
  for (const sm of g.samples as Obj[]) {
    for (const pk of Object.keys(sm.players)) {
      for (const a of sm.players[pk].ai) {
        offered.add(a.s);
        if (Number(a.score) !== 0) scored.add(a.s);
      }
      for (const row of sm.players[pk].panel) if ((row.scores as number[]).some((x) => Number(x) !== 0)) scored.add(row.s);
    }
  }
  const neverOffered = strats.filter((_s, i) => !offered.has(i)).map((s) => s.csv_id);
  const neverScored = strats.filter((_s, i) => !scored.has(i)).map((s) => s.csv_id);
  console.log(`SM AI goldens: ${strats.length} rows, ${offered.size} offered, ${scored.size} with a non-zero score; never offered: ${neverOffered.join(', ') || '-'}; never non-zero: ${neverScored.join(', ') || '-'}`);
  let ai = 0;
  let panel = 0;
  for (const sm of g.samples as Obj[]) for (const pk of Object.keys(sm.players)) {
    ai += sm.players[pk].ai.length;
    for (const row of sm.players[pk].panel) panel += row.scores.length;
  }
  let abOffers = 0;
  const abModules = new Set<string>();
  for (const sm of g.samples as Obj[]) for (const pk of Object.keys(sm.players)) for (const ab of sm.players[pk].abilities ?? []) {
    abOffers++;
    abModules.add(ab.m);
  }
  assert.ok(ai > 30000 && panel > 100000 && abOffers > 300, `${ai} window scores, ${panel} panel scores, ${abOffers} ability offers`);
  assert.deepEqual([...abModules].sort(), ['A', 'B', 'C'], 'ability offers from SMAbilitiesA, B and C');
  assert.ok(offered.size >= 43 && scored.size >= 46, `offered ${offered.size} of ${strats.length}: never ${neverOffered.join(', ')}`);
});
