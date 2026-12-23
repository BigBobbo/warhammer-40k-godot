// Custodes codex stratagems (checklist 3.3, session Z4) against
// 40k/tools/parity/export_custodes_stratagem_goldens.gd: CustodesCodex11e + its
// four groups called directly on sampled replay-bundle states ("base") and on
// the same states with keyword / flag pokes ("kw"). Per sample and player:
// eligible targets of every Custodes row in every generated window ctx (the
// non-recorded ones must be empty), validate reasons, AI kind + score, and per
// eligible target the apply (diffs, follow-up, RNG draws via the shared test
// seed counter, MissionManager / UnitAbilityManager writes), the engine hooks
// on the applied state, then clear. Exact, except: Godot writes MissionManager
// and UnitAbilityManager in place where the port returns diffs (compared on the
// resulting manager state), and its in-place clears are compared as the flags
// of the units that changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { applyStateChanges } from '../src/core/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { REPO_40K } from './support/save-roundtrip.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { CUSTODES_DISPATCHER } from '../src/codex/stratagem-dispatchers.ts';
import { splitCodexApply, codexApplyAsList } from '../src/codex/dispatcher.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import type { HookEnv } from '../src/codex/hooks.ts';
import { missionState } from '../src/missions/state.ts';
import { uamLedgers, uamState } from '../src/abilities/unit.ts';
import { headId } from '../src/codex/common.ts';
import { friendlyHeads } from '../src/codex/custodes/stratagems/common.ts';
import * as Movement from '../src/codex/custodes/stratagems/movement.ts';
import * as Fight from '../src/codex/custodes/stratagems/fight.ts';
import { DATA, makeCtx, readFixture, statesAt } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { oracleBundleUrl } from './support/bundle-path.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

const GOLDEN = new URL('./fixtures/godot-custodes-stratagem-goldens.json.gz', import.meta.url);
const D = CUSTODES_DISPATCHER;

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

/** Godot writes Vector2 positions; the port {x, y}: compare diffs value-normalised. */
function vecNorm(v: unknown): unknown {
  return norm(v);
}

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

function flagsMap(s: Obj): Obj {
  const out: Obj = {};
  for (const uid of Object.keys(s.units ?? {})) out[uid] = cloneValue(s.units[uid].flags ?? {});
  return out;
}

function flagChanges(before: Obj, s: Obj): Obj {
  const out: Obj = {};
  for (const uid of Object.keys(s.units ?? {})) {
    const f = s.units[uid].flags ?? {};
    if (!Object.hasOwn(before, uid) || JSON.stringify(norm(before[uid])) !== JSON.stringify(norm(f))) out[uid] = cloneValue(f);
  }
  return out;
}

const isManagerPath = (p: string): boolean => p.startsWith('mission_manager') || p.startsWith('unit_ability_manager') || p.startsWith('unit_ability_ledgers');

function checkSample(sample: Obj, base: Obj, strats: Obj[], reasons: string[], seed: number, t: Tally): void {
  const ctx = makeEnvCtx();
  const where = `${sample.at.file}@${sample.at.actions}:${sample.at.events} ${sample.variant}`;
  const loaded = cloneValue(base);
  applyStateChanges(loaded, cloneValue(sample.pokes ?? []));
  // Godot restores this exact state before every apply (the weapon queries of
  // the eligibility pass stamp loadout keys on the live units in place).
  const pristine = cloneValue(loaded);
  for (const pk of Object.keys(sample.players)) {
    const p = Number(pk);
    const rec = sample.players[pk];
    const ctxs: Obj[] = rec.ctxs;
    const env: HookEnv = { ctx, state: loaded };
    // eligible
    const recorded = new Map<string, Obj[]>();
    for (const e of rec.eligible) recorded.set(`${e.s}:${e.ctx}`, e.targets);
    for (let si = 0; si < strats.length; si++) {
      for (let ci = 0; ci < ctxs.length; ci++) {
        const got = D.eligibleTargets(env, strats[si], p, ctxs[ci].w, cloneValue(ctxs[ci].ctx));
        same(got, recorded.get(`${si}:${ci}`) ?? [], `${where} P${p} eligible ${strats[si].csv_id} @ ${ctxs[ci].w} ${JSON.stringify(ctxs[ci].ctx).slice(0, 120)}`);
        t.eligible++;
      }
    }
    // validate
    for (const v of rec.validate) {
      const c = v.ctx < 0 ? {} : { ...cloneValue(ctxs[v.ctx].ctx), window_id: ctxs[v.ctx].w };
      for (let i = 0; i < v.targets.length; i++) {
        const r = D.validate(env, strats[v.s], p, v.targets[i], c);
        assert.equal(r.reason ?? '', reasons[v.reasons[i]], `${where} P${p} validate ${strats[v.s].csv_id} ${v.targets[i]} ctx#${v.ctx}`);
        t.validate++;
      }
    }
    // ai
    for (const a of rec.ai) {
      assert.equal(D.aiKind(strats[a.s]), a.kind);
      const sc = a.ctx < 0 ? D.aiScore(env, strats[a.s], p, a.t, '', {}) : D.aiScore(env, strats[a.s], p, a.t, ctxs[a.ctx].w, cloneValue(ctxs[a.ctx].ctx));
      assert.ok(Math.abs(sc - Number(a.score)) < 1e-12, `${where} P${p} ai ${strats[a.s].csv_id} ${a.t}: ${sc} vs ${a.score}`);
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
      const res = splitCodexApply(codexApplyAsList(D.apply(e2, st, ap.t, actx)));
      assert.equal(ctx.seeds.counter, ap.counter_after, `${label} rng draws`);
      t.rng++;
      same(res.diffs.filter((d) => !isManagerPath(String(d.path))).map(vecNorm), (ap.diffs as Obj[]).map(vecNorm), `${label} diffs`);
      same(res.followup, ap.followup, `${label} followup`);
      applyStateChanges(s, res.diffs as unknown[]);
      const ms = missionState(s);
      same({ objective_control_state: ms.objective_control_state, sticky_objectives: ms.sticky_objectives }, ap.mm, `${label} mission manager`);
      same({ once_per_battle_used: uamState(s).once_per_battle_used, once_per_battle_order: uamLedgers(s).once_per_battle_order }, ap.uam, `${label} unit ability manager`);
      if (ap.reactive_charge !== undefined) {
        const s0 = cloneValue(s);
        ctx.seeds = new SeedSource({ testModeSeed: seed, counter: ap.reactive_charge.counter_before });
        const owner = Number(s0.units[ap.t]?.owner ?? 0);
        const rc = Movement.resolveReactiveCharge({ ctx, state: s0 }, owner, res.followup);
        assert.equal(ctx.seeds.counter, ap.reactive_charge.counter_after, `${label} reactive charge draws`);
        same(rc, ap.reactive_charge.result, `${label} reactive charge`);
      }
      if (ap.forced_shoot !== undefined) {
        same(Movement.forcedShootAssignments(e2, String(res.followup.unit_id ?? ''), String(res.followup.forced_target_id ?? '')), ap.forced_shoot, `${label} forced shoot`);
      }
      if (ap.hooks !== undefined) {
        checkHooks(e2, s, ap.hooks, label, seed);
        t.hooks++;
      }
      const before = flagsMap(s);
      applyStateChanges(s, D.clear(e2, st, ap.t) as unknown[]);
      same(flagChanges(before, s), ap.clear_flags, `${label} clear`);
      t.applies++;
    }
  }
}

function checkHooks(env: HookEnv, s: Obj, h: Obj, label: string, seed: number): void {
  const cx = env.ctx.codex;
  for (const row of h.pairs as Obj[]) {
    const x = s.units[row.a];
    const y = s.units[row.t];
    const l = `${label} hooks ${row.a} -> ${row.t}`;
    same([0, -1, -2, 1].map((ap) => cx.fold('modify_ap', env, ap, x, y)), row.ap, `${l} ap`);
    const hl: unknown[] = [];
    const hr: unknown[] = [];
    assert.equal(cx.fold('apply_hit_bits', env, 0, x, y, true, hl), row.hit_melee, `${l} hit melee`);
    assert.equal(cx.fold('apply_hit_bits', env, 0, x, y, false, hr), row.hit_ranged, `${l} hit ranged`);
    same([hl, hr], row.hit_ledgers, `${l} hit ledgers`);
    const wl: unknown[] = [];
    const wl2: unknown[] = [];
    same([cx.fold('apply_wound_bits', env, 0, x, y, true, wl, 4, 0), cx.fold('apply_wound_bits', env, 0, x, y, true, wl2, 4, 9), cx.fold('apply_wound_bits', env, 0, x, y, false, [], 4, 9)], row.wound, `${l} wound`);
    same([wl, wl2], row.wound_ledgers, `${l} wound ledgers`);
    same([cx.sum('bonus_attacks_per_model', env, x, y, {}, true, false), cx.sum('bonus_attacks_per_model', env, x, y, {}, false, false), cx.sum('bonus_attacks_per_model', env, x, y, {}, false, true)], row.bonus, `${l} bonus attacks`);
    assert.equal(cx.sum('ranged_strength_bonus', env, x, y, s), row.strength, `${l} strength`);
    assert.equal(cx.any('melee_lethal_hits', env, x, y), row.lethal, `${l} lethal`);
    same([cx.any('ignores_bs_worsening', env, x, false), cx.any('ignores_bs_worsening', env, x, true)], row.ignores_bs, `${l} ignores bs`);
    same(['hit', 'wound', 'damage'].map((st) => cx.any('single_reroll_available', env, x, st)), row.single, `${l} single re-roll`);
    assert.equal(cx.any('blocks_snap_shooting_at', env, y), row.snap_block, `${l} snap block`);
    same([0, 1, -1].map((b) => cx.sum('charge_roll_modifier', env, x, b)), row.charge, `${l} charge modifier`);
    same(['advance_and_charge', 'advance_and_shoot', 'fall_back_and_shoot', 'fall_back_and_charge'].map((w) => cx.any('grants', env, x, w)), row.grants, `${l} grants`);
  }
  for (const id of Object.keys(h.units)) {
    const u = h.units[id];
    assert.equal(cx.sum('pile_in_inches', env, id), Number(u.pile_in), `${label} pile in ${id}`);
    assert.equal(cx.any('consolidation_objective_override', env, id), u.consolidation, `${label} consolidation ${id}`);
    same(Fight.fodRoll(s, id, 0), u.fod, `${label} fod ${id}`);
    assert.equal(cx.any('may_select_advanced_unit_to_shoot', env, s.units[id]), u.advanced_shoot, `${label} advanced shoot ${id}`);
  }
  const p = Number(s.units[(h.restrict_in as string[])[0] ?? Object.keys(h.units)[0]]?.owner ?? 0);
  same(friendlyHeads(s, p), h.restrict_in, `${label} friendly heads`);
  same(cx.fold('restrict_fight_candidates', env, p, [...h.restrict_in]), h.restrict, `${label} restrict fight candidates`);
  for (const w of Object.keys(h.has_window)) assert.equal(cx.any('player_has_window_stratagem', env, p, w), h.has_window[w], `${label} has window ${w}`);
  env.ctx.seeds = new SeedSource({ testModeSeed: seed, counter: h.charge_dice.counter_before });
  same(cx.concat('roll_charge_dice', env), h.charge_dice.rolls, `${label} charge dice`);
  assert.equal(env.ctx.seeds.counter, h.charge_dice.counter_after, `${label} charge dice draws`);
  const head = headId(s, Object.keys(h.units)[0]);
  const live = s.units[head];
  env.ctx.seeds = new SeedSource({ testModeSeed: seed, counter: h.auto_reroll.counter_before });
  const rng = env.ctx.seeds.make();
  const rr = {
    hit: cx.first('auto_single_reroll_hit', env, { is_hit: false, final_roll: 1 }, 1, live, 3, 0, 6, rng, 1, false),
    wound: cx.first('auto_single_reroll_wound', env, { is_wound: false }, 1, live, 0, 4, 6, rng),
    damage: cx.first('auto_single_reroll_damage', env, { value: 1, rolled: true }, 'D6', live, rng),
  };
  assert.equal(env.ctx.seeds.counter, h.auto_reroll.counter_after, `${label} auto re-roll draws`);
  same(rr, { hit: h.auto_reroll.hit, wound: h.auto_reroll.wound, damage: h.auto_reroll.damage }, `${label} auto re-rolls`);
  same(live.flags ?? {}, h.auto_reroll.flags_after, `${label} auto re-roll spend`);
  for (const oh of h.has_attacked as Obj[]) {
    const before = flagsMap(s);
    applyStateChanges(s, cx.each('on_unit_has_attacked', env, oh.attacker) as unknown[]);
    same(flagChanges(before, s), oh.flags, `${label} has attacked ${oh.attacker}`);
  }
}

const SOURCES: Array<[string, Obj[]]> = [];
if (golden !== null) {
  const byFile = new Map<string, Obj[]>();
  for (const sm of golden.samples as Obj[]) byFile.set(sm.at.file, [...(byFile.get(sm.at.file) ?? []), sm]);
  SOURCES.push(...byFile);
}

for (const [file, samples] of SOURCES) {
  test(`Custodes stratagem goldens: ${file} (${samples.length} samples) matches Godot`, () => {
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
      const url = oracleBundleUrl(file); // the 2.0.0 recording the golden was exported against
      assert.ok(url !== null, `bundle ${file} missing`);
      const states = statesAt(readFixture(url), samples.map((sm) => ({ actions: sm.at.actions, events: sm.at.events })));
      for (const sm of samples) checkSample(sm, states.get(`${sm.at.actions}:${sm.at.events}`)!, strats, reasons, seed, t);
    }
    assert.ok(t.eligible > 0);
    console.log(`${file}: ${samples.length} samples, ${t.eligible} eligible, ${t.validate} validate, ${t.ai} ai, ${t.applies} applies (${t.hooks} with hooks, ${t.rng} RNG checks)`);
  });
}

test('Custodes stratagem goldens: coverage', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = golden as Obj;
  const strats: Obj[] = g.strats;
  assert.equal(strats.length, 41, 'every Custodes codex row');
  assert.deepEqual(strats.map((s) => s.csv_id).sort(), D.allRegisteredIds().sort());
  const applied = new Set<number>();
  for (const sm of g.samples as Obj[]) for (const pk of Object.keys(sm.players)) for (const ap of sm.players[pk].applies) applied.add(ap.s);
  const missing = strats.filter((_s, i) => !applied.has(i)).map((s) => s.csv_id);
  // The AI's panel-stratagem scores (UNLEASH THE LIONS, GILDED CHAMPION, HONOURED INTERRED) are recorded for every own unit.
  const panelAi = new Set<number>();
  for (const sm of g.samples as Obj[]) for (const pk of Object.keys(sm.players)) for (const a of sm.players[pk].ai) if (a.ctx < 0) panelAi.add(a.s);
  assert.deepEqual([...panelAi].map((i) => strats[i].csv_id).sort(), ['gilded-champion-auric-champions', 'honoured-interred-might-of-the-moritoi', 'unleash-the-lions-lions-of-the-emperor']);
  // INDOMITABLE GUARDIANS needs a live Fight phase ("eligible to fight"): not reachable by the exporter.
  assert.deepEqual(missing, ['indomitable-guardians-shadowkeepers'], `never applied: ${missing.join(', ')}`);
});

test('Custodes AI sweep: every registered row has Godot\'s ai_kind and an ai_score the goldens check (the AI asks every row; a missing one stops the cf games)', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = golden as Obj;
  const strats: Obj[] = g.strats;
  for (const grp of D.groups) {
    assert.equal(typeof grp.aiScore, 'function', `${grp.name} answers aiScore`);
    for (const id of grp.ids) assert.ok(grp.aiKind !== undefined && Object.hasOwn(grp.aiKind, id), `${grp.name}: ${id} has an ai_kind`);
  }
  const scored = new Map<number, number>();
  for (const sm of g.samples as Obj[]) for (const pk of Object.keys(sm.players)) for (const a of sm.players[pk].ai) scored.set(a.s, (scored.get(a.s) ?? 0) + 1);
  const unscored = strats.filter((_s, i) => !scored.has(i)).map((s) => String(s.csv_id));
  // INDOMITABLE GUARDIANS: a live Fight phase only (as in the coverage test) — its ai_score is never recorded.
  assert.deepEqual(unscored, ['indomitable-guardians-shadowkeepers'], `rows with no Godot ai_score sample: ${unscored.join(', ')}`);
  // UNLEASH THE LIONS (the cf AI-driver stop on heads without these groups): Godot scores it 0.0 for every unit.
  const utl = strats.findIndex((s) => s.csv_id === 'unleash-the-lions-lions-of-the-emperor');
  assert.ok((scored.get(utl) ?? 0) > 100, 'UNLEASH THE LIONS scored for every own unit in the samples');
});

test('Custodes groups declare `ported` (dispatcher guard): every group lists its whole IDS, together exactly the golden rows', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = golden as Obj;
  const groups = D.groups;
  assert.deepEqual(groups.map((x) => x.name), ['CustodesCodexFight', 'CustodesCodexShooting', 'CustodesCodexMovement', 'CustodesCodexOther']);
  for (const grp of groups) {
    assert.ok(grp.ported !== undefined, `${grp.name} declares ported`);
    assert.deepEqual([...grp.ported!], [...grp.ids], `${grp.name}: ported = its IDS, in order`);
    for (const id of grp.ported!) assert.equal(grp.implemented[id], true, `${grp.name}: ${id} is implemented in Godot`);
  }
  const declared = groups.flatMap((x) => [...x.ported!]).sort();
  assert.equal(new Set(declared).size, declared.length, 'no row declared twice');
  assert.deepEqual(declared, (g.strats as Obj[]).map((s) => String(s.csv_id)).sort(), 'the declared rows are the golden rows');
});

test('Custodes dispatcher guard: FURY OF THE EMPEROR withheld from `ported` raises at its unit_declares_charge offer instead of offering nothing', { skip: golden === null ? 'golden not exported' : false }, () => {
  const fury = (golden as Obj).strats.find((s: Obj) => s.csv_id === 'fury-of-the-emperor-lions-of-the-emperor');
  assert.ok(fury, 'FURY row in the goldens');
  const grp = D.groups.find((x) => x.name === 'CustodesCodexOther')! as { ported?: readonly string[] };
  const saved = grp.ported;
  try {
    grp.ported = saved!.filter((id) => id !== fury.csv_id);
    assert.throws(() => D.eligibleTargets({} as HookEnv, fury, 1, 'unit_declares_charge', {}), (e: unknown) => e instanceof Error && e.name === 'UnportedRuleError' && /FURY OF THE EMPEROR/.test(e.message) && /fury-of-the-emperor-lions-of-the-emperor/.test(e.message));
  } finally {
    grp.ported = saved;
  }
});
