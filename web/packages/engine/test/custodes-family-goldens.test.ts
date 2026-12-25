// The Custodes codex families other than the stratagems against Godot
// (40k/tools/parity/export_custodes_family_goldens.gd): CustodesAbilities (A),
// CustodesDetachments (D), CustodesEnhancements (E), CustodesKatah (K) called
// directly over real game states (the Custodes test saves + replay-bundle
// samples, "base" and "rich" variants — rich: every unit carries every Custodes
// datasheet ability, the enhancements round-robin, both players every Custodes
// detachment). Compared per sample:
//   windows  each family's window_offers for every generated window ctx (both
//            directions: the port offers nothing where Godot offered nothing),
//            the AI on those offers (D/E ai_decide, K ai_pick, A ai_score),
//            and every recorded use (A.use, D/E.use_rule_offer, K.use_katah):
//            result, RNG draws, state delta (units' flags / models), CP
//   units    the side-effect-free per-unit queries
//   pairs    the attacker x target queries (3 nearest enemies, ranged + melee)
//   players  the per-player queries
// Godot's D-module thin delegates to the enhancements (fnp, fall back / advance
// grants, snap block, consolidation, ingress) are the TS D / E exports.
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
import { attachedGroupIds, headId } from '../src/codex/common.ts';
import * as A from '../src/codex/custodes/abilities.ts';
import * as D from '../src/codex/custodes/detachments.ts';
import * as E from '../src/codex/custodes/enhancements.ts';
import * as K from '../src/codex/custodes/katah.ts';
import { DATA, makeCtx, readFixture, statesAt } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { REPO_40K } from './support/save-roundtrip.ts';
import { oracleBundleUrl } from './support/bundle-path.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

const GOLDEN = new URL('./fixtures/godot-custodes-family-goldens.json.gz', import.meta.url);
const golden: Obj | null = existsSync(GOLDEN) ? readFixture(GOLDEN) : null;

function norm(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(norm);
  if (v !== null && typeof v === 'object') {
    const o = v as Obj;
    if (o._type === 'Vector2') return norm({ x: Math.fround(Number(o.x)), y: Math.fround(Number(o.y)) });
    const out: Obj = {};
    for (const k of Object.keys(o).sort()) if (o[k] !== undefined) out[k] = norm(o[k]);
    return out;
  }
  if (typeof v === 'number' && Number.isFinite(v) && !Number.isInteger(v)) return Number(v.toPrecision(12));
  if (typeof v === 'number' && !Number.isFinite(v)) return String(v);
  return v;
}
const same = (a: unknown, b: unknown, msg: string): void => assert.deepEqual(norm(a), norm(b), msg);
const isEmptyU = (u: Obj): boolean => u === undefined || u === null || Object.keys(u).length === 0;

type S = Obj;
type UnitQ = (st: S, env: HookEnv, u: Obj, id: string) => unknown;
/** Godot UNIT_Q key -> the TS call (state, unit dict, unit id). */
const UNIT_Q: { [key: string]: UnitQ } = {
  'A.unit_toughness': (s, _e, _u, id) => A.unitToughness(s, id),
  'A.captain_general_source': (s, _e, _u, id) => A.captainGeneralSource(s, id),
  'A.made_ingress_this_turn': (s, _e, _u, id) => A.madeIngressThisTurn(s, id),
  'A.defence_mods/r': (s, _e, u) => A.defenceMods(s, u, false),
  'A.defence_mods/m': (s, _e, u) => A.defenceMods(s, u, true),
  'A.defence_mods_now': (s, _e, u) => A.defenceModsNow(s, u),
  'A.incoming_wound_penalty/4v4': (s, _e, u) => A.incomingWoundPenalty(s, u, 4, 4),
  'A.incoming_wound_penalty/8v4': (s, _e, u) => A.incomingWoundPenalty(s, u, 8, 4),
  'A.incoming_wound_penalty_source/8v4': (s, _e, u) => A.incomingWoundPenaltySource(s, u, 8, 4),
  'A.ignores_ld_modifiers': (s, _e, _u, id) => A.ignoresLdModifiers(s, id),
  'A.move_modifier': (s, _e, u) => A.moveModifier(s, u),
  'A.charge_reroll_source': (s, _e, u) => A.chargeRerollSource(s, u),
  'A.advance_reroll_source': (s, _e, u) => A.advanceRerollSource(s, u),
  'A.advance_allows_charge': (_s, _e, u) => A.advanceAllowsCharge(u),
  'A.blocks_charge': (_s, _e, u) => A.blocksCharge(u),
  'A.detection_range_bonus': (s, _e, u) => A.detectionRangeBonus(s, u),
  'A.corner_the_quarry_source': (s, _e, _u, id) => A.cornerTheQuarrySource(s, id),
  'A.corner_the_quarry_hazard_modifier': (s, _e, _u, id) => A.cornerTheQuarryHazardModifier(s, id),
  'A.is_supreme_commander': (_s, _e, u) => A.isSupremeCommander(u),
  'A.needs_mark': (s, _e, _u, id) => A.needsMark(s, id),
  'A.group': (s, _e, _u, id) => attachedGroupIds(s, id),
  'A.head_id': (s, _e, _u, id) => headId(s, id),
  'D.unit_detachment': (s, _e, u) => (isEmptyU(u) ? '' : D.detachmentOf(s, Number(u.owner ?? 0))),
  'D.group_is_mv': (s, _e, u) => D.groupIsMv(s, u),
  'D.is_custodes': (s, _e, u) => D.isCustodes(s, u),
  'D.within_objective_range': (s, _e, u) => D.withinObjectiveRange(s, u),
  'D.below_starting_strength': (_s, _e, u) => D.belowStartingStrength(u),
  'D.below_half_strength': (_s, _e, u) => D.belowHalfStrength(u),
  'D.invuln_save/r': (s, _e, u) => D.invulnSave(s, u, false),
  'D.invuln_save/m': (s, _e, u) => D.invulnSave(s, u, true),
  'D.unit_fnp': (_s, _e, u) => D.unitFnp(u),
  'D.oc_bonus': (s, _e, u) => D.ocBonus(s, u),
  'D.has_fights_first': (s, _e, u) => D.hasFightsFirst(s, u),
  'D.charge_reroll_source': (s, _e, u) => D.chargeRerollSource(s, u),
  'D.fall_back_allows_charge': (s, _e, u) => D.fallBackAllowsCharge(s, u),
  'D.fall_back_allows_shoot': (s, _e, u) => D.fallBackAllowsShoot(s, u),
  'D.advance_allows_charge': (s, _e, u) => D.advanceAllowsCharge(s, u),
  'D.move_bonus_inches': (s, _e, u) => D.moveBonusInches(s, u),
  'D.advance_roll_bonus': (s, _e, u) => D.advanceRollBonus(s, u),
  'D.charge_roll_bonus': (s, _e, u) => D.chargeRollBonus(s, u),
  'D.fight_move_cap/3': (_s, e, _u, id) => D.fightMoveCap(e, id, 3.0),
  'D.move_keeps_action_eligibility': (s, _e, u) => D.moveKeepsActionEligibility(s, u),
  'D.can_ingress_first_round': (s, _e, u) => D.canIngressFirstRound(s, u),
  'D.blocks_snap_shooting': (s, _e, u) => !isEmptyU(u) && E.blocksSnapShooting(s, u),
  'D.any_consolidation_mode': (s, _e, _u, id) => id !== '' && E.anyConsolidationMode(s, id),
  'D.battle_shock_roll_modifier': (s, _e, _u, id) => D.battleShockRollModifier(s, id),
  'D.range_bonus_inches': (s, _e, u) => D.rangeBonusInches(s, u),
  'D.katah_active/conservai': (s, _e, u) => D.katahActive(s, u, 'conservai'),
  'D.katah_active/salvus': (s, _e, u) => D.katahActive(s, u, 'salvus'),
  'D.katah_active/rendax': (s, _e, u) => D.katahActive(s, u, 'rendax'),
  'E.unit_enhancements': (_s, _e, u) => E.unitEnhancements(u),
  'E.ranged_attacks_bonus': (s, _e, u) => E.rangedAttacksBonus(s, u),
  'E.fnp': (_s, _e, u) => E.fnp(u),
  'E.invuln_save': (s, _e, u) => E.invulnSave(s, u),
  'E.advance_roll_bonus': (s, _e, u) => E.advanceRollBonus(s, u),
  'E.charge_roll_bonus': (s, _e, u) => E.chargeRollBonus(s, u),
  'E.charge_reroll_source': (s, _e, u) => E.chargeRerollSource(s, u),
  'E.blocks_snap_shooting': (s, _e, u) => E.blocksSnapShooting(s, u),
  'E.fall_back_allows_shoot': (s, _e, u) => E.fallBackAllowsShoot(s, u),
  'E.advance_allows_charge': (s, _e, u) => E.advanceAllowsCharge(s, u),
  'E.fight_move_cap/3': (s, _e, _u, id) => E.fightMoveCap(s, id, 3.0),
  'E.any_consolidation_mode': (s, _e, _u, id) => E.anyConsolidationMode(s, id),
  'E.can_ingress_first_round': (s, _e, u) => E.canIngressFirstRound(s, u),
  'E.melee_profile_bonus': (_s, _e, u) => E.meleeProfileBonus(u),
  'K.has_martial_katah': (_s, _e, u) => K.hasMartialKatah(u),
  'K.group_has_martial_katah': (s, _e, _u, id) => K.groupHasMartialKatah(s, id),
  'K.is_readied': (s, _e, _u, id) => K.isReadied(s, id),
  'K.unit_dict_readied': (_s, _e, u) => K.unitDictReadied(u),
  'K.active_katahs': (_s, _e, u) => K.activeKatahs(u),
  'K.master_component': (s, _e, _u, id) => K.masterComponent(s, id),
  'K.master_available': (s, _e, _u, id) => K.masterAvailable(s, id),
  'K.salvus_active': (_s, _e, u) => K.salvusActive(u),
  'K.conservai_active': (_s, _e, u) => K.conservaiActive(u),
  'K.fnp_vs/-': (s, _e, u) => K.fnpVs(s, u, false, false),
  'K.fnp_vs/psy': (s, _e, u) => K.fnpVs(s, u, true, false),
  'K.fnp_vs/mw': (s, _e, u) => K.fnpVs(s, u, false, true),
  'K.psychic_null_covers': (s, _e, u) => K.psychicNullCovers(s, u),
  'K.psychic_null_source': (s, _e, u) => K.psychicNullSource(s, u),
  'K.moves_through_all_models/NORMAL': (_s, _e, u) => K.movesThroughAllModels(u, 'NORMAL'),
  'K.moves_through_all_models/FALL_BACK': (_s, _e, u) => K.movesThroughAllModels(u, 'FALL_BACK'),
  'K.ready_diffs': (s, _e, _u, id) => K.readyDiffs(s, id),
  'K.unready_diffs': (s, _e, _u, id) => K.unreadyDiffs(s, id),
};

type PairQ = (st: S, a: Obj, t: Obj, melee: boolean) => unknown;
const PAIR_Q: { [key: string]: PairQ } = {
  'A.attack_mods': (s, a, t, m) => A.attackMods(s, a, t, {}, m),
  'D.hit_effects': (s, a, t, m) => D.hitEffects(s, a, t, m),
  'D.wound_effects/5v4': (s, a, t, m) => D.woundEffects(s, a, t, m, 5, 4),
  'D.melee_weapon_grants': (s, a, t) => D.meleeWeaponGrants(s, a, t),
  'E.hit_effects': (s, a, t, m) => E.hitEffects(s, a, t, m),
  'E.wound_effects/5v4': (s, a, t, m) => E.woundEffects(s, a, t, m, 5, 4),
  'E.melee_weapon_grants': (_s, a) => E.meleeWeaponGrants(a),
  'K.melee_hit_effects': (_s, a, t) => K.meleeHitEffects(a, t),
  'K.rendax_lethal_hits': (_s, a, t) => K.rendaxLethalHits(a, t),
};

type PlayerQ = (st: S, env: HookEnv, p: number) => unknown;
const PLAYER_Q: { [key: string]: PlayerQ } = {
  'A.moment_shackle_spent': (s, _e, p) => A.momentShackleSpent(s, p),
  'A.pending_forced_ingress': (s, _e, p) => A.pendingForcedIngress(s, p),
  'D.detachment_of': (s, _e, p) => D.detachmentOf(s, p),
  'D.detachments_of': (s, _e, p) => D.detachmentsOf(s, p),
  'D.shield_host_of': (s, _e, p) => D.shieldHostOf(s, p),
  'D.favoured_katah': (s, _e, p) => D.favouredKatah(s, p),
  'D.creeping_dread_units': (s, e, p) => D.creepingDread({ ...e, state: cloneValue(s) }, p).ids,
  'E.ingress_exclusion_units': (s, _e, p) => E.ingressExclusionUnits(s, p),
  'K.warlord_id': (s, _e, p) => K.warlordId(s, p),
  'K.player_detachment': (s, _e, p) => K.playerDetachment(s, p),
  'K.player_detachments': (s, _e, p) => K.custodesPlayerDetachments(s, p),
  'K.favoured_katah': (s, _e, p) => K.favouredKatahFor(s, p),
};
const KATAH_IDS = ['conservai', 'calistus', 'salvus', 'dacatarai', 'kaptaris', 'rendax'];

const FAMILY = {
  A: { offers: A.windowOffers, use: (e: HookEnv, p: number, sid: string, t: string, c: Obj) => A.use(e, p, sid, t, c) },
  D: { offers: D.windowOffers, use: (e: HookEnv, p: number, sid: string, t: string, c: Obj) => D.useRuleOffer(e, p, sid, t, c) },
  E: { offers: E.windowOffers, use: (e: HookEnv, p: number, sid: string, t: string, c: Obj) => E.useRuleOffer(e, p, sid, t, c) },
  K: { offers: K.windowOffers, use: (e: HookEnv, p: number, sid: string, t: string, c: Obj) => K.useKatah(e, p, sid, t, c) },
} as const;
type Fam = keyof typeof FAMILY;

function unitsView(s: Obj): Obj {
  const out: Obj = {};
  for (const uid of Object.keys(s.units ?? {})) {
    const u = s.units[uid];
    out[uid] = { flags: cloneValue(u.flags ?? {}), models: (u.models ?? []).map((m: Obj) => ({ alive: m.alive ?? true, w: m.current_wounds ?? null, pos: m.position ?? null })) };
  }
  return out;
}
function delta(before: Obj, s: Obj): Obj {
  const now = unitsView(s);
  const out: Obj = {};
  for (const uid of Object.keys(now)) if (!Object.hasOwn(before, uid) || JSON.stringify(norm(before[uid])) !== JSON.stringify(norm(now[uid]))) out[uid] = now[uid];
  return out;
}

/** The generated window ctxs of the exporter (_ctxs), as keys "w|ctx". */
function ownUnits(s: Obj, p: number): string[] {
  return Object.keys(s.units).filter((u) => Number(s.units[u].owner ?? 0) === p).sort();
}

interface Tally { units: number; pairs: number; players: number; offers: number; empty: number; uses: number; ai: number }

function checkSample(sample: Obj, base: Obj, g: Obj, t: Tally): void {
  const where = `${sample.at.file}@${sample.at.actions}:${sample.at.events} ${sample.variant}`;
  const loaded = cloneValue(base);
  applyStateChanges(loaded, cloneValue(sample.pokes ?? []));
  const pristine = cloneValue(loaded);
  const ctx = makeCtx({ codex: registerCodexModules(), data: { ...DATA, loadout: loadoutCtx() } });
  const env: HookEnv = { ctx, state: loaded };
  // units
  for (const uid of Object.keys(sample.units)) {
    for (const [k, want] of Object.entries(sample.units[uid] as Obj)) {
      const fn = UNIT_Q[k];
      assert.ok(fn !== undefined, `no TS adapter for ${k}`);
      same(fn(loaded, env, loaded.units[uid] ?? {}, uid), want, `${where} ${uid} ${k}`);
      t.units += 1;
    }
  }
  // pairs
  for (const pr of sample.pairs as Obj[]) {
    for (const [k, want] of Object.entries(pr.r as Obj)) {
      same(PAIR_Q[k](loaded, loaded.units[pr.a], loaded.units[pr.t], pr.melee), want, `${where} ${pr.a} -> ${pr.t} ${pr.melee ? 'melee' : 'ranged'} ${k}`);
      t.pairs += 1;
    }
  }
  for (const pk of Object.keys(sample.players)) {
    const p = Number(pk);
    const rec = sample.players[pk];
    for (const [k, want] of Object.entries(rec.q as Obj)) {
      // CustodesKatah.favoured_katah_text delegates to CustodesDetachments' (CustodesKatah.gd:650).
      const m = /^[DK]\.favoured_katah_text\/(\w+)$/.exec(k);
      const got = m !== null ? D.favouredKatahText(loaded, p, m[1]) : PLAYER_Q[k](loaded, env, p);
      same(got, want, `${where} P${p} ${k}`);
      t.players += 1;
    }
    // windows: every recorded (non-empty) offer set
    const recorded = new Set<string>();
    for (const w of rec.windows as Obj[]) {
      const fam = w.f as Fam;
      recorded.add(`${fam}|${w.w}|${JSON.stringify(norm(w.ctx))}`);
      const s = cloneValue(pristine);
      const e: HookEnv = { ctx, state: s };
      const offers = FAMILY[fam].offers(e, p, w.w, cloneValue(w.ctx));
      const label = `${where} P${p} ${fam} ${w.w} ${JSON.stringify(w.ctx)}`;
      same(offers, w.offers, `${label}: offers`);
      t.offers += 1;
      // AI
      if (w.ai.decide !== undefined) same((fam === 'D' ? D.aiDecide : E.aiDecide)(cloneValue(pristine), p, w.w, cloneValue(w.offers), cloneValue(w.ctx)), w.ai.decide, `${label}: ai_decide`);
      if (w.ai.pick !== undefined) same(K.aiPick({ ctx, state: cloneValue(pristine) }, p, w.w, cloneValue(w.offers), cloneValue(w.ctx)), w.ai.pick, `${label}: ai_pick`);
      if (w.ai.scores !== undefined) {
        for (const [key, want] of Object.entries(w.ai.scores as Obj)) {
          const [sid, tid] = key.split('|');
          assert.equal(A.aiScore(cloneValue(pristine), p, sid, tid), Number(want), `${label}: ai_score ${key}`);
        }
      }
      t.ai += 1;
      // uses
      for (const u of w.uses as Obj[]) {
        const s2 = cloneValue(pristine);
        ctx.seeds = new SeedSource({ testModeSeed: Number(g.test_seed), counter: u.counter_before });
        const before = unitsView(s2);
        const cpBefore = [Number(s2.players?.['1']?.cp ?? 0), Number(s2.players?.['2']?.cp ?? 0)];
        const r = FAMILY[fam].use({ ctx, state: s2 }, p, u.sid, u.t, cloneValue(u.ctx)) as Obj | undefined;
        const ulabel = `${label} use ${u.sid} -> ${u.t} ${JSON.stringify(u.ctx.variant_id ?? '')}`;
        assert.equal(ctx.seeds.counter, u.counter_after, `${ulabel}: RNG draws`);
        same(r ?? null, u.result, `${ulabel}: result`);
        applyStateChanges(s2, cloneValue((r?.diffs ?? []) as unknown[]));
        same(delta(before, s2), u.delta, `${ulabel}: state delta`);
        same([Number(s2.players?.['1']?.cp ?? 0) - cpBefore[0], Number(s2.players?.['2']?.cp ?? 0) - cpBefore[1]], u.cp, `${ulabel}: CP`);
        t.uses += 1;
      }
    }
    // the windows Godot offered nothing in: the port offers nothing either
    for (const c of windowCtxs(pristine, p)) {
      for (const fam of ['A', 'D', 'E', 'K'] as Fam[]) {
        if (recorded.has(`${fam}|${c.w}|${JSON.stringify(norm(c.ctx))}`)) continue;
        const offers = FAMILY[fam].offers({ ctx, state: cloneValue(pristine) }, p, c.w, cloneValue(c.ctx));
        assert.deepEqual(offers, [], `${where} P${p} ${fam} ${c.w} ${JSON.stringify(c.ctx)}: Godot offered nothing`);
        t.empty += 1;
      }
    }
  }
}

const SELF_WINDOWS = ['unit_selected_to_fight', 'unit_selected_to_pile_in', 'unit_selected_to_consolidate', 'unit_selected_to_shoot', 'unit_ended_advance_move', 'unit_declares_charge', 'unit_selected_to_ingress', 'unit_destroyed', 'unit_battle_shocked', 'battle_shocked', 'unit_ended_charge_move'];
const PLAIN_WINDOWS = ['command_phase_main', 'movement_phase_start', 'movement_phase_end', 'fight_phase_start', 'fight_phase_end', 'enemy_has_fought', 'charge_phase_start', 'charge_phase_end', 'phase_end', 'cus11e_phase_start'];

/** The exporter's _ctxs(p). */
function windowCtxs(s: Obj, p: number): Array<{ w: string; ctx: Obj }> {
  const own = ownUnits(s, p);
  const enemies = Object.keys(s.units).filter((u) => { const o = Number(s.units[u].owner ?? 0); return o !== p && o !== 0; }).sort();
  const out: Array<{ w: string; ctx: Obj }> = [];
  for (const w of SELF_WINDOWS) for (const u of own) out.push({ w, ctx: { unit_id: u } });
  for (const mt of ['normal', 'advance', 'fall_back']) for (const u of own) out.push({ w: 'unit_selected_to_move', ctx: { unit_id: u, move_type: mt } });
  for (const u of own) out.push({ w: 'unit_has_shot', ctx: { unit_id: u, hit_unit_ids: enemies } });
  for (const e of enemies) out.push({ w: 'enemy_has_shot', ctx: { unit_id: e, attacker_unit_id: e, target_unit_ids: own } });
  for (const w of ['enemy_targets_unit_shooting', 'enemy_targets_unit_fight']) for (const u of own) out.push({ w, ctx: { target_unit_ids: [u], attacker_unit_id: enemies[0] ?? '' } });
  for (const e of enemies) out.push({ w: 'enemy_ended_move', ctx: { enemy_unit_id: e, move_type: 'normal' } });
  for (const w of PLAIN_WINDOWS) out.push({ w, ctx: { phase: String(s.meta.phase) } });
  return out;
}

const SOURCES: Array<[string, Obj[]]> = [];
if (golden !== null) {
  const byFile = new Map<string, Obj[]>();
  for (const sm of golden.samples as Obj[]) byFile.set(sm.at.file, [...(byFile.get(sm.at.file) ?? []), sm]);
  SOURCES.push(...byFile);
}

for (const [file, samples] of SOURCES) {
  test(`Custodes family goldens (abilities / detachments / enhancements / ka'tah): ${file} (${samples.length} samples) matches Godot`, () => {
    const g = golden as Obj;
    const t: Tally = { units: 0, pairs: 0, players: 0, offers: 0, empty: 0, uses: 0, ai: 0 };
    if (file.startsWith('save:')) {
      const r = loadSave(readFileSync(new URL(`tests/saves/${file.slice(5)}`, REPO_40K)), { codec: nodeGzipCodec });
      assert.ok(r.ok, `save ${file} loads`);
      for (const sm of samples) checkSample(sm, (r as Obj).state, g, t);
    } else {
      const url = oracleBundleUrl(file); // the 2.0.0 recording the golden was exported against
      assert.ok(url !== null, `bundle ${file} missing`);
      const states = statesAt(readFixture(url), samples.map((sm) => ({ actions: sm.at.actions, events: sm.at.events })));
      for (const sm of samples) checkSample(sm, states.get(`${sm.at.actions}:${sm.at.events}`)!, g, t);
    }
    console.log(`${file}: ${JSON.stringify(t)}`);
    assert.ok(t.units > 0);
  });
}

test('Custodes family goldens: coverage', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = golden as Obj;
  const offered = new Set<string>();
  let uses = 0;
  for (const sm of g.samples as Obj[]) {
    for (const pk of Object.keys(sm.players)) {
      for (const w of sm.players[pk].windows as Obj[]) {
        for (const o of w.offers as Obj[]) offered.add(`${w.f}:${o.stratagem_id}`);
        uses += (w.uses as Obj[]).length;
      }
    }
  }
  // Every query of the exporter's tables has a TS adapter (the per-sample loop asserts it too).
  for (const [k] of g.unit_q as [string, unknown][]) assert.ok(Object.hasOwn(UNIT_Q, k), `unit query ${k}`);
  for (const [k] of g.pair_q as [string, unknown][]) assert.ok(Object.hasOwn(PAIR_Q, k), `pair query ${k}`);
  // The window cards the samples reach (a regression net: a port that stops offering one fails here).
  for (const id of [
    'A:cus11e_ab_infernus_firebombs', 'A:cus11e_ab_mobile_hunter', 'A:cus11e_ab_purity_of_execution', 'A:cus11e_ab_sanctified_flames', 'A:cus11e_ab_take_wing',
    'D:cus11e_rule_dreadful_foe', 'D:cus11e_rule_martial_mastery', 'D:cus11e_rule_on_gilded_wings',
    'E:cus11e_rule_enh_caducatrix', 'E:cus11e_rule_enh_eagles_eye', 'E:cus11e_rule_enh_inspirational_exemplar', 'E:cus11e_rule_enh_sally_forth',
    'K:cus11e_katah_conservai', 'K:cus11e_katah_dacatarai', 'K:cus11e_katah_kaptaris', 'K:cus11e_katah_rendax', 'K:cus11e_katah_salvus',
  ]) assert.ok(offered.has(id), `offered somewhere: ${id}`);
  assert.ok(uses >= 1000, `${uses} uses`);
});
