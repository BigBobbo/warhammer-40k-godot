// Codex: Orks (11e) enhancements against Godot (OrkEnhancements11e.gd), every one of the 38 on a
// real bearer: golden fixtures/godot-ork-enhancement-goldens.json.gz from
// 40k/tools/parity/export_ork_enhancement_goldens.gd (see its header: board, bearers, variants,
// hooks). Per enhancement: apply_list_build on the bearer as it was before, then per variant
// (the exported built state + the variant's pokes) every hook the exporter asked, compared
// exactly (numbers, flags, strings, offer dicts). Then the situations (a board poked for the
// enhancements whose effect needs one: walker near, enemy engaged, round 1, phase transitions,
// embarked Big Mek / Warboss, a line of fire through the bearer), the calls replayed in order.
// The test lists every mismatch by enhancement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { GENERATED_DIR } from '../src/data/build.ts';
import type { ArmyDataTables } from '../src/data/army/index.ts';
import { parseGodotJson } from '../src/state/canonical.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import * as E from '../src/codex/orks/enhancements.ts';
import { emptyMods } from '../src/codex/orks/abilities-combat.ts';
import { windowOffers as abWindowOffers } from '../src/codex/orks/abilities-activated.ts';

type Dict = { [k: string]: any };

const golden = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(new URL('./fixtures/godot-ork-enhancement-goldens.json.gz', import.meta.url))))) as Dict;
const tables = JSON.parse(readFileSync(join(GENERATED_DIR, 'army-40kdc.json'), 'utf8')) as ArmyDataTables;

/** Godot JSON (ints and floats alike as numbers, dict key order irrelevant) vs a TS value. */
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Dict)[k]])) : x));

/** The variant's state: the built state + its pokes (the exporter's _variant). */
function variantState(built: Dict, v: Dict): Dict {
  const s = cloneValue(built) as Dict;
  s.meta.phase = v.phase;
  s.meta.active_player = v.active;
  if (v.charged) for (const uid of v.group) Object.assign(s.units[uid].flags, { charged_this_turn: true, ork11e_riled_up: true });
  if (v.transport !== '') {
    const t = s.units[v.transport];
    t.transport_data ??= {};
    const emb: string[] = t.transport_data.embarked_units ?? [];
    for (const uid of v.group) {
      s.units[uid].embarked_in = v.transport;
      for (const m of s.units[uid].models ?? []) m.position = null;
      emb.push(uid);
    }
    t.transport_data.embarked_units = emb;
  }
  return s;
}

function weapon(u: Dict, name: string): Dict {
  return (u.meta?.weapons ?? []).find((w: Dict) => String(w.name ?? '') === name) ?? {};
}

test('Ork enhancements match Godot on every hook (38 enhancements, all detachments)', () => {
  const byEnh = new Map<string, string[]>();
  let checks = 0;
  for (const e of golden.enhancements as Dict[]) {
    const fails: string[] = [];
    byEnh.set(e.slug, fails);
    const eq = (what: string, mine: unknown, godot: unknown): void => {
      checks++;
      if (canon(mine) !== canon(godot)) fails.push(`${what}: ts ${canon(mine).slice(0, 200)} vs godot ${canon(godot).slice(0, 200)}`);
    };
    eq('record found', true, e.record_found);
    if (e.bearer === '') {
      fails.push('no bearer in the Godot board');
      continue;
    }
    // list build on the bearer as it was before
    const before = cloneValue(e.bearer_before) as Dict;
    const applied = E.applyListBuild(tables, e.bearer, before, e.detachment);
    eq('list_build.applied', applied, e.list_build.applied);
    eq('list_build.stats', before.meta.stats ?? {}, e.list_build.stats);
    eq('list_build.keywords', before.meta.keywords ?? [], e.list_build.keywords);
    eq('list_build.weapons', (before.meta.weapons ?? []).map((w: Dict) => String(w.name ?? '')), e.list_build.weapons);
    eq('list_build.abilities', before.meta.abilities ?? [], e.list_build.abilities);
    eq('list_build.flag', before.meta[E.F_LIST_BUILD] ?? null, e.list_build.flag);
    for (const v of e.variants as Dict[]) {
      const s = variantState(e.state, v);
      const ctx = createContext({ registry: new PhaseRegistry([]), data: { armyTables: tables }, seeds: new SeedSource({ freshSeed: () => 4242 }) });
      const env = { ctx, state: s };
      const p = `${v.name}`;
      for (const a of v.attacks as Dict[]) {
        const au = s.units[a.a];
        eq(`${p} attack ${a.a} ${a.w} -> ${a.t}`, E.mergeAttackMods(s, emptyMods(), au, s.units[a.t], weapon(au, a.w), a.melee, {}, []), a.mods);
      }
      for (const r of v.ranges as Dict[]) {
        const au = s.units[r.a];
        eq(`${p} range_bonus ${r.a} ${r.w}`, E.rangeBonus(s, au, weapon(au, r.w)), r.range_bonus);
        eq(`${p} rapid_fire_grant ${r.a} ${r.w}`, E.rapidFireGrant(s, au, weapon(au, r.w)), r.rapid);
      }
      for (const d of v.defence as Dict[]) eq(`${p} defence ${d.u} melee=${d.melee}`, E.mergeDefenceMods(s, { invuln: 0, sources: [] }, s.units[d.u], d.melee), d.d);
      for (const uid of Object.keys(v.units)) {
        const u = s.units[uid];
        const g = v.units[uid];
        const mine = {
          move: E.moveModifier(s, u), fb_shoot: E.fallBackAllowsShoot(s, u), fb_charge: E.fallBackAllowsCharge(s, u),
          charge_reroll: E.chargeRerollSource(s, u), deep_strike: E.grantsDeepStrike(s, u), kill_kommanda: E.killKommandaActive(s, u),
          infiltrators: E.grantsInfiltrators(s, u), stealth: E.grantsStealth(s, u), leader_extras: E.leaderExtras(s, u),
          scouts: E.scoutsDistance(s, u), detect: E.detectionRangeBonus(s, u), lone_op: E.conditionalLoneOperative(s, u),
          desperate: E.forcesDesperateEscape(s, uid, {}), desperate_mod: E.desperateEscapeHazardModifier(s, uid, {}),
          first_round_ingress: E.allowsFirstRoundIngress(s, u), psyker: E.psykerLevel(s, u),
          boss_boomer: { targetin_gizmos: E.bossBoomerGrants(s, u, 'targetin_gizmos'), kaptins_hat: E.bossBoomerGrants(s, u, 'kaptins_hat') },
        };
        for (const k of Object.keys(g)) eq(`${p} ${uid}.${k}`, (mine as Dict)[k], g[k]);
      }
      for (const uid of Object.keys(v.leadership_penalty)) eq(`${p} leadership_penalty ${uid}`, E.leadershipPenalty(s, uid), v.leadership_penalty[uid]);
      for (const pl of ['1', '2']) eq(`${p} redeploy ${pl}`, E.redeployEnhancement(s, Number(pl)), v.redeploy[pl]);
      eq(`${p} first_round_ingress_units`, E.firstRoundIngressUnits(s, Object.keys(s.units).filter((k) => Number(s.units[k].owner) === 1).sort()), v.first_round_ingress_units);
      for (const w of v.windows as Dict[]) {
        const offers = E.windowOffers(env, w.p, w.w, cloneValue(w.ctx));
        eq(`${p} window_offers P${w.p} ${w.w}`, offers, w.offers);
        for (const sc of w.scores as Dict[]) eq(`${p} ai_score P${w.p} ${w.w} ${sc.sid} -> ${sc.t}`, E.aiScore(s, w.p, sc.sid, sc.t, w.w, cloneValue(w.ctx)), sc.score);
      }
      for (const sm of v.smoky as Dict[]) eq(`${p} smoky ${sm.t} <- ${sm.a}`, E.smokyGubbinzCover(env, s, s.units[sm.t], s.units[sm.a].models[0]), sm.cover);
    }
    for (const sit of (e.situations ?? []) as Dict[]) {
      const s = cloneValue(e.state) as Dict;
      Object.assign(s.meta, { phase: sit.phase, active_player: sit.active, battle_round: sit.round });
      applyChanges(s, cloneValue(sit.pokes) as Change[]);
      const ctx = createContext({ registry: new PhaseRegistry([]), data: { armyTables: tables }, seeds: new SeedSource({ testModeSeed: sit.seed, counter: 0 }) });
      const env = { ctx, state: s };
      const after = (what: string, g: Dict): void => {
        const units: Dict = {};
        for (const uid of Object.keys(s.units)) {
          const u = s.units[uid];
          units[uid] = { flags: cloneValue(u.flags ?? {}), models: (u.models ?? []).map((m: Dict) => ({ alive: m.alive ?? true, w: m.current_wounds ?? null, pos: m.position ?? null })) };
        }
        eq(`${what} units`, units, g.units);
        eq(`${what} players`, s.players ?? {}, g.players);
        eq(`${what} rng counter`, ctx.seeds.counter, g.counter);
      };
      sit.calls.forEach((c: Dict, i: number) => {
        const a = cloneValue(c.args) as unknown[] as any[];
        const what = `situation ${sit.name} #${i} ${c.fn}(${JSON.stringify(c.args).slice(0, 80)})`;
        switch (c.fn) {
          case 'poke': applyChanges(s, [a[0] as Change]); return;
          case 'conditional_lone_operative': eq(what, E.conditionalLoneOperative(s, s.units[a[0]]), c.result); return;
          case 'window_offers': eq(what, E.windowOffers(env, a[0], a[1], a[2]), c.result); return;
          case 'merge_attack_mods': { const au = s.units[a[0]]; eq(what, E.mergeAttackMods(s, emptyMods(), au, s.units[a[1]], weapon(au, a[2]), a[3], {}, []), c.result); return; }
          case 'forces_desperate_escape': eq(what, E.forcesDesperateEscape(s, a[0], {}), c.result); return;
          case 'desperate_escape_hazard_modifier': eq(what, E.desperateEscapeHazardModifier(s, a[0], {}), c.result); return;
          case 'allows_first_round_ingress': eq(what, E.allowsFirstRoundIngress(s, s.units[a[0]]), c.result); return;
          case 'first_round_ingress_units': eq(what, E.firstRoundIngressUnits(s, a[0]), c.result); return;
          case 'on_ingress_move_ended': eq(what, E.onIngressMoveEnded(env, a[0], a[1]), c.result); return;
          case 'boss_boomer_grants': eq(what, E.bossBoomerGrants(s, s.units[a[0]], a[1]), c.result); return;
          case 'smoky_gubbinz_cover': eq(what, E.smokyGubbinzCover(env, s, s.units[a[0]], s.units[a[1]].models[a[2]]), c.result); return;
          case 'on_phase_transition':
            E.enhancementsOnPhaseTransition(s, a[0], a[1], env);
            after(what, c.result);
            return;
          case 'range_bonus': eq(what, E.rangeBonus(s, s.units[a[0]], weapon(s.units[a[0]], a[1])), c.result); return;
          case 'use': {
            // Godot applies the use's diffs to GameState itself; the port returns them (the caller applies).
            const r = E.use(env, a[0], a[1], a[2], a[3], (e2, p2, w2, x2) => abWindowOffers(e2, p2, w2, x2));
            eq(`${what} result`, r, c.result.res);
            applyChanges(s, (r.diffs ?? []) as Change[]);
            after(what, c.result.after);
            return;
          }
          case 'after_unit_shot': {
            const d = E.afterUnitShot(env, a[0], a[1]);
            eq(`${what} diffs`, d, c.result.diffs);
            applyChanges(s, d);
            after(what, c.result.after);
            return;
          }
          case 'on_targets_confirmed':
            applyChanges(s, E.onTargetsConfirmed(env, a[0], a[1]));
            after(what, c.result);
            return;
          default: fails.push(`${what}: no TS mapping`);
        }
      });
    }
  }
  const bad = [...byEnh].filter(([, f]) => f.length > 0);
  for (const [slug, f] of bad) console.log(`MISMATCH ${slug} (${f.length}):\n  ${f.slice(0, 6).join('\n  ')}`);
  console.log(`ork enhancement goldens: ${golden.enhancements.length} enhancements, ${checks} checks, ${bad.length} with mismatches`);
  assert.deepEqual(bad.map(([s, f]) => `${s}: ${f.length}`), []);
});
