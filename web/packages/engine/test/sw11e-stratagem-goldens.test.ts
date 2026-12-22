// Space Wolves codex stratagems (checklist 3.8, session Y5b) against
// 40k/tools/parity/export_sw_stratagem_goldens.gd: SWCodex11e + its three
// groups called directly on the Godot SW tests' saves (tests/saves/sw11e_*,
// the SW player given all three detachments) and on sampled replay-astartes
// bundle states ("base"), and on the same states with keyword / flag pokes
// ("kw"). Per sample and player: eligible targets of every SW row in every
// generated window ctx (the non-recorded ones must be empty), validate
// reasons (SWCodex11e.validate, with its is_sw_army gate), AI kind + score
// (panel WOLF TOTEMS included), and per eligible target the apply (diffs,
// follow-up, RNG draws via the shared test seed counter), the SWCodex11e
// engine hooks on the applied state (hit / wound bits + ledgers, -1 D, FNP vs
// mortal wounds, HEROIC RESOLVE ending once its attacker has attacked), then
// clear. Exact; Godot's in-place writes (clear, on_unit_has_attacked) are
// compared as the flags + keywords of the units that changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { applyStateChanges } from '../src/core/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import type { HookEnv } from '../src/codex/hooks.ts';
import { isSwArmy } from '../src/codex/astartes/common.ts';
import * as SW from '../src/codex/space_wolves/codex.ts';
import { getFactionStratagemsForPlayer, loadFactionStratagems } from '../src/stratagems/registry.ts';
import { DATA, makeCtx, readFixture, statesAt } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { REPO_40K } from './support/save-roundtrip.ts';
import { oracleBundleUrl } from './support/bundle-path.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

const GOLDEN = new URL('./fixtures/godot-sw-stratagem-goldens.json.gz', import.meta.url);
const D = SW.SW_DISPATCHER;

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
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'number' && Number.isFinite(v) && !Number.isInteger(v)) return Number(v.toPrecision(12));
  if (typeof v === 'number' && !Number.isFinite(v)) return String(v);
  return v;
}
const same = (a: unknown, b: unknown, msg: string): void => assert.deepEqual(norm(a), norm(b), msg);

const golden: Obj | null = existsSync(GOLDEN) ? readFixture(GOLDEN) : null;

function makeEnvCtx() {
  return makeCtx({ codex: registerCodexModules(), data: { ...DATA, loadout: loadoutCtx() } });
}

interface Tally {
  eligible: number;
  validate: number;
  ai: number;
  applies: number;
  hooks: number;
  rng: number;
}

function unitStateMap(s: Obj): Obj {
  const out: Obj = {};
  for (const uid of Object.keys(s.units ?? {})) out[uid] = { flags: cloneValue(s.units[uid].flags ?? {}), keywords: cloneValue(s.units[uid].meta?.keywords ?? []) };
  return out;
}

function unitStateChanges(before: Obj, s: Obj): Obj {
  const out: Obj = {};
  const now = unitStateMap(s);
  for (const uid of Object.keys(now)) {
    if (!Object.hasOwn(before, uid) || JSON.stringify(norm(before[uid])) !== JSON.stringify(norm(now[uid]))) out[uid] = now[uid];
  }
  return out;
}

function checkSample(sample: Obj, base: Obj, strats: Obj[], reasons: string[], seed: number, t: Tally): void {
  const ctx = makeEnvCtx();
  const where = `${sample.at.file}@${sample.at.actions}:${sample.at.events} ${sample.variant}`;
  const loaded = cloneValue(base);
  applyStateChanges(loaded, cloneValue(sample.at.detachment_pokes ?? []));
  applyStateChanges(loaded, cloneValue(sample.pokes ?? []));
  // GameState.load_from_snapshot -> StratagemManager reloads both players' faction rows from `factions`.
  loaded.stratagem_manager = loaded.stratagem_manager ?? {};
  loaded.stratagem_manager.player_faction_stratagems = Object.fromEntries([1, 2].map((p) => [String(p), loadFactionStratagems(ctx, loaded, p).map((s) => String(s.id))]));
  const pristine = cloneValue(loaded);
  for (const pk of Object.keys(sample.players)) {
    const p = Number(pk);
    const rec = sample.players[pk];
    const ctxs: Obj[] = rec.ctxs;
    const env: HookEnv = { ctx, state: loaded };
    assert.equal(isSwArmy(loaded, p), rec.is_sw_army, `${where} P${p} is_sw_army`);
    same(getFactionStratagemsForPlayer(ctx, loaded, p).map((s) => String(s.csv_id ?? '')), rec.faction_csv_ids, `${where} P${p} faction stratagems`);
    // eligible
    const recorded = new Map<string, Obj[]>();
    for (const e of rec.eligible) recorded.set(`${e.s}:${e.ctx}`, e.targets);
    for (let si = 0; si < strats.length; si++) {
      for (let ci = 0; ci < ctxs.length; ci++) {
        const got = SW.eligibleTargets(env, strats[si], p, ctxs[ci].w, cloneValue(ctxs[ci].ctx));
        same(got, recorded.get(`${si}:${ci}`) ?? [], `${where} P${p} eligible ${strats[si].csv_id} @ ${ctxs[ci].w} ${JSON.stringify(ctxs[ci].ctx).slice(0, 120)}`);
        t.eligible++;
      }
    }
    // validate
    for (const v of rec.validate) {
      const c = v.ctx < 0 ? {} : { ...cloneValue(ctxs[v.ctx].ctx), window_id: ctxs[v.ctx].w };
      for (let i = 0; i < v.targets.length; i++) {
        const r = SW.validate(env, strats[v.s], p, v.targets[i], c);
        assert.equal(r.reason ?? '', reasons[v.reasons[i]], `${where} P${p} validate ${strats[v.s].csv_id} ${v.targets[i]} ctx#${v.ctx}`);
        t.validate++;
      }
    }
    // ai
    for (const a of rec.ai) {
      assert.equal(D.aiKind(strats[a.s]), a.kind);
      const w = a.ctx < 0 ? '' : ctxs[a.ctx].w;
      const c = a.ctx < 0 ? {} : cloneValue(ctxs[a.ctx].ctx);
      const sc = D.aiScore(env, strats[a.s], p, a.t, w, c);
      assert.ok(Math.abs(sc - Number(a.score)) < 1e-12, `${where} P${p} ai ${strats[a.s].csv_id} ${a.t} @ ${w}: ${sc} vs ${a.score}`);
      t.ai++;
    }
    // applies
    for (const ap of rec.applies) {
      const st = strats[ap.s];
      const label = `${where} P${p} apply ${st.csv_id} -> ${ap.t} ${JSON.stringify(ap.actx).slice(0, 160)}`;
      const s = cloneValue(pristine);
      const actx = cloneValue(ap.actx);
      ctx.seeds = new SeedSource({ testModeSeed: seed, counter: ap.counter_before });
      const e2: HookEnv = { ctx, state: s };
      assert.equal(D.cpCostFor(st, actx), ap.cp_cost, `${label} cp`);
      assert.equal(D.variantLabel(st, String(actx.variant_id ?? '')), ap.label, `${label} variant label`);
      const r = SW.apply(e2, st, ap.t, actx);
      const res = Array.isArray(r) ? { diffs: r, followup: {} } : r;
      assert.equal(ctx.seeds.counter, ap.counter_after, `${label} rng draws`);
      t.rng++;
      same(res.diffs, ap.diffs, `${label} diffs`);
      same(res.followup, ap.followup, `${label} followup`);
      applyStateChanges(s, cloneValue(res.diffs) as unknown[]);
      if (ap.hooks !== undefined) {
        checkHooks(e2, s, ap.hooks, label);
        t.hooks++;
      }
      const before = unitStateMap(s);
      applyStateChanges(s, D.clear(e2, st, ap.t) as unknown[]);
      same(unitStateChanges(before, s), ap.clear_units, `${label} clear`);
      t.applies++;
    }
  }
}

function checkHooks(env: HookEnv, s: Obj, h: Obj, label: string): void {
  for (const row of h.pairs as Obj[]) {
    const x = s.units[row.a];
    const y = s.units[row.t];
    const l = `${label} hooks ${row.a} -> ${row.t}`;
    const hl: unknown[] = [];
    const hr: unknown[] = [];
    same([SW.applyHitBits(env, 0, x, y, true, hl), SW.applyHitBits(env, 0, x, y, false, hr), SW.applyHitBits(env, 4, x, y, true, [])], row.hit, `${l} hit bits`);
    same([hl, hr], row.hit_ledgers, `${l} hit ledgers`);
    const wl: unknown[] = [];
    const wr: unknown[] = [];
    same([SW.applyWoundBits(env, 0, x, y, true, wl), SW.applyWoundBits(env, 0, x, y, false, wr), SW.applyWoundBits(env, 8, x, y, true, [])], row.wound, `${l} wound bits`);
    same([wl, wr], row.wound_ledgers, `${l} wound ledgers`);
  }
  for (const id of Object.keys(h.units)) {
    assert.equal(SW.damageMinus(s.units[id]), h.units[id].damage_minus, `${label} damage_minus ${id}`);
    assert.equal(SW.fnpVsMortal(s.units[id]), h.units[id].fnp_vs_mortal, `${label} fnp_vs_mortal ${id}`);
  }
  for (const oh of h.has_attacked as Obj[]) {
    const before = unitStateMap(s);
    applyStateChanges(s, SW.onUnitHasAttacked(env, oh.attacker) as unknown[]);
    same(unitStateChanges(before, s), oh.units, `${label} has attacked ${oh.attacker}`);
  }
}

const SOURCES: Array<[string, Obj[]]> = [];
if (golden !== null) {
  const byFile = new Map<string, Obj[]>();
  for (const sm of golden.samples as Obj[]) byFile.set(sm.at.file, [...(byFile.get(sm.at.file) ?? []), sm]);
  SOURCES.push(...byFile);
}

for (const [file, samples] of SOURCES) {
  test(`SW stratagem goldens: ${file} (${samples.length} samples) matches Godot`, () => {
    const g = golden as Obj;
    const strats: Obj[] = g.strats;
    const reasons: string[] = g.reasons;
    const seed = Number(g.test_seed);
    const t: Tally = { eligible: 0, validate: 0, ai: 0, applies: 0, hooks: 0, rng: 0 };
    if (file.startsWith('save:')) {
      const r = loadSave(readFileSync(new URL(`tests/saves/${file.slice(5)}`, REPO_40K)), { codec: nodeGzipCodec });
      assert.ok(r.ok, `save ${file} loads`);
      for (const sm of samples) checkSample(sm, (r as Obj).state, strats, reasons, seed, t);
    } else {
      // The goldens address snapshots of the 2.0.0 recordings (replay-legacy-2.0 wins over the 2.1.0 re-recordings).
      const url = oracleBundleUrl(file);
      assert.ok(url !== null, `bundle ${file} missing`);
      const states = statesAt(readFixture(url), samples.map((sm) => ({ actions: sm.at.actions, events: sm.at.events })));
      for (const sm of samples) checkSample(sm, states.get(`${sm.at.actions}:${sm.at.events}`)!, strats, reasons, seed, t);
    }
    assert.ok(t.eligible > 0);
    console.log(`${file}: ${samples.length} samples, ${t.eligible} eligible, ${t.validate} validate, ${t.ai} ai, ${t.applies} applies (${t.hooks} with hooks, ${t.rng} RNG checks)`);
  });
}

test('SW stratagem goldens: coverage + pinned bit values', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = golden as Obj;
  const strats: Obj[] = g.strats;
  assert.equal(strats.length, 12, 'every Space Wolves codex row');
  assert.deepEqual(strats.map((s) => s.csv_id).sort(), D.allRegisteredIds().sort());
  assert.deepEqual([...g.registered].sort(), D.allRegisteredIds().sort(), 'SWCodex11e.all_registered_ids');
  assert.deepEqual([...g.implemented].sort(), D.allImplementedIds().sort(), 'SWCodex11e.all_implemented_ids');
  assert.deepEqual(g.pinned, { HIT_REROLL_ONES: SW.HIT_REROLL_ONES, WOUND_REROLL_ONES: SW.WOUND_REROLL_ONES, WOUND_REROLL_ONES_TWOS: SW.WOUND_REROLL_ONES_TWOS }, 'RulesEngine bit values');
  const applied = new Set<number>();
  for (const sm of g.samples as Obj[]) for (const pk of Object.keys(sm.players)) for (const ap of sm.players[pk].applies) applied.add(ap.s);
  const missing = strats.filter((_s, i) => !applied.has(i)).map((s) => s.csv_id);
  assert.deepEqual(missing, [], `never applied: ${missing.join(', ')}`);
});
