// Codex: Adeptus Custodes (11e) enhancements against Godot (CustodesEnhancements.gd), each of the 29
// alone on a bearer: golden fixtures/godot-custodes-enhancement-goldens.json.gz from
// 40k/tools/parity/export_custodes_enhancement_goldens.gd (see its header: board, bearers, variants,
// situations). Per enhancement: apply_list_build on the bearer as it was, then per variant (the
// exported built state + pokes) every hook the exporter asked, then the situations replayed in order
// (pokes + calls; the port returns the diffs Godot applies in place, so the test applies them).
// Compared exactly; every mismatch is listed by enhancement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { parseGodotJson } from '../src/state/canonical.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import * as E from '../src/codex/custodes/enhancements.ts';
import { unitEnhancements } from '../src/data/army/listbuild/custodes-enhancements.ts';
import { detachmentsOnPhaseEnd } from '../src/codex/custodes/index.ts';

type Dict = { [k: string]: any };

const golden = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(new URL('./fixtures/godot-custodes-enhancement-goldens.json.gz', import.meta.url))))) as Dict;
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Dict)[k]])) : x));
/** The game's engine context (every service the hooks reach: CommandPhase battle-shock, ...), the test-mode seed set. */
const ctxFor = (state: Dict, seed: number) => engineContextFor({ initialState: state } as never, { seeds: new SeedSource({ testModeSeed: seed, counter: 0 }) });

test('Custodes enhancements match Godot on every hook (29 enhancements, all detachments)', () => {
  const byEnh = new Map<string, string[]>();
  let checks = 0;
  for (const e of golden.enhancements as Dict[]) {
    const fails: string[] = [];
    byEnh.set(e.key, fails);
    const eq = (what: string, mine: unknown, godot: unknown): void => {
      checks++;
      if (canon(mine) !== canon(godot)) fails.push(`${what}: ts ${canon(mine).slice(0, 220)} vs godot ${canon(godot).slice(0, 220)}`);
    };
    eq('record found', true, e.record_found);
    const before = cloneValue(e.bearer_before) as Dict;
    eq('list_build.applied', E.applyListBuild(e.bearer, before), e.list_build.applied);
    eq('list_build.stats', before.meta.stats ?? {}, e.list_build.stats);
    eq('list_build.keywords', before.meta.keywords ?? [], e.list_build.keywords);
    eq('list_build.weapons', (before.meta.weapons ?? []).map((w: Dict) => String(w.name ?? '')), e.list_build.weapons);
    eq('list_build.abilities', before.meta.abilities ?? [], e.list_build.abilities);
    const keys = Object.keys(e.variants[0].units[e.group[0]].key_in_group);
    for (const v of e.variants as Dict[]) {
      const s = cloneValue(e.state) as Dict;
      Object.assign(s.meta, { phase: v.phase, active_player: v.active, battle_round: v.round });
      if (v.charged) for (const uid of e.group) s.units[uid].flags.charged_this_turn = true;
      const env = { ctx: ctxFor(s, 4242), state: s };
      const p = v.name;
      for (const uid of Object.keys(v.units)) {
        const u = s.units[uid];
        const kig: Dict = {};
        for (const k of keys) kig[k] = E.groupHas(s, u, k);
        const mine = {
          enh: unitEnhancements(u), ranged_attacks: E.rangedAttacksBonus(s, u), fnp: E.fnp(u), invuln: E.invulnSave(s, u),
          advance: E.advanceRollBonus(s, u), charge: E.chargeRollBonus(s, u), charge_reroll: E.chargeRerollSource(s, u),
          no_snap: E.blocksSnapShooting(s, u), fb_shoot: E.fallBackAllowsShoot(s, u), adv_charge: E.advanceAllowsCharge(s, u),
          fight_cap: E.fightMoveCap(s, uid, 3.0), any_consolidate: E.anyConsolidationMode(s, uid), ingress_r1: E.canIngressFirstRound(s, u),
          melee_bonus: E.meleeProfileBonus(u), key_in_group: kig,
        };
        for (const k of Object.keys(v.units[uid])) eq(`${p} ${uid}.${k}`, (mine as Dict)[k], v.units[uid][k]);
      }
      for (const q of v.pairs as Dict[]) {
        eq(`${p} hit ${q.a} -> ${q.t} melee=${q.melee}`, E.hitEffects(s, s.units[q.a], s.units[q.t], q.melee), q.hit);
        eq(`${p} wound ${q.a} -> ${q.t} melee=${q.melee}`, E.woundEffects(s, s.units[q.a], s.units[q.t], q.melee, 5, 4), q.wound);
        eq(`${p} grants ${q.a}`, E.meleeWeaponGrants(s.units[q.a]), q.grants);
      }
      for (const q of v.attacked as Dict[]) {
        eq(`${p} attacked hit ${q.a} -> ${q.t} melee=${q.melee}`, E.hitEffects(s, s.units[q.a], s.units[q.t], q.melee), q.hit);
        eq(`${p} attacked wound ${q.a} -> ${q.t} melee=${q.melee}`, E.woundEffects(s, s.units[q.a], s.units[q.t], q.melee, 5, 4), q.wound);
      }
      for (const pl of ['1', '2']) eq(`${p} ingress_exclusion ${pl}`, E.ingressExclusionUnits(s, Number(pl)), v.ingress_exclusion[pl]);
      eq(`${p} phase_start_entries`, E.phaseStartWindowEntries(env), v.phase_start_entries);
      for (const w of v.windows as Dict[]) {
        const offers = E.windowOffers(env, w.p, w.w, cloneValue(w.ctx));
        eq(`${p} window_offers P${w.p} ${w.w}`, offers, w.offers);
        if (offers.length > 0) eq(`${p} ai_decide P${w.p} ${w.w}`, E.aiDecide(s, w.p, w.w, cloneValue(offers), cloneValue(w.ctx)), w.ai);
      }
      for (const o of v.overrides as Dict[]) eq(`${p} override ${o.sid}`, E.stratagemOverride(s, o.p, o.sid, e.group[0]), o.r);
    }
    for (const sit of e.situations as Dict[]) {
      const s = cloneValue(e.state) as Dict;
      Object.assign(s.meta, { phase: sit.phase, active_player: sit.active, battle_round: sit.round });
      applyChanges(s, cloneValue(sit.pokes) as Change[]);
      const ctx = ctxFor(s, sit.seed);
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
        const a = cloneValue(c.args) as any[];
        const what = `situation ${sit.name} #${i} ${c.fn}`;
        switch (c.fn) {
          case 'window_offers': eq(what, E.windowOffers(env, a[0], a[1], a[2]), c.result); return;
          case 'use_rule_offer': {
            const r = E.useRuleOffer(env, a[0], a[1], a[2], a[3]);
            eq(`${what} result`, r, c.result.res);
            applyChanges(s, (r.diffs ?? []) as Change[]);
            after(what, c.result.after);
            return;
          }
          case 'invuln': eq(what, E.invulnSave(s, s.units[a[0]]), c.result); return;
          case 'on_phase_end': applyChanges(s, detachmentsOnPhaseEnd(s, a[0])); after(what, c.result); return;
          case 'on_command_phase_start': applyChanges(s, E.onCommandPhaseStart(env, s, a[0])); after(what, c.result); return;
          case 'note_orb_hits': applyChanges(s, E.noteOrbHits(env, a[0], a[1], a[2])); return;
          case 'orb_hit_unit_ids': eq(what, E.orbHitUnitIds(s, a[0]), c.result); return;
          case 'arae_shrike_violation': eq(what, E.araeShrikeViolation(s, a[0], a[1], a[2]), c.result); return;
          case 'stratagem_override': eq(what, E.stratagemOverride(s, a[0], a[1], a[2]), c.result); return;
          case 'record_stratagem_override': {
            const d = E.recordStratagemOverride(env, a[0]);
            eq(`${what} diffs`, d, c.result.diffs);
            applyChanges(s, d);
            after(what, c.result.after);
            return;
          }
          case 'on_unit_disembarked': {
            const d = E.onUnitDisembarked(env, a[0], a[1]);
            eq(`${what} diffs`, d, c.result.diffs);
            applyChanges(s, d);
            after(what, c.result.after);
            return;
          }
          case 'unit_q': eq(what, { charge_reroll: E.chargeRerollSource(s, s.units[a[0]]), no_snap: E.blocksSnapShooting(s, s.units[a[0]]) }, c.result); return;
          case 'resolve_superior_creation': {
            const r = E.resolveSuperiorCreation(env);
            eq(`${what} result`, r, c.result.res);
            applyChanges(s, (r.diffs ?? []) as Change[]);
            after(what, c.result.after);
            return;
          }
          default: fails.push(`${what}: no TS mapping`);
        }
      });
    }
  }
  const bad = [...byEnh].filter(([, f]) => f.length > 0);
  for (const [key, f] of bad) console.log(`MISMATCH ${key} (${f.length}):\n  ${f.slice(0, 6).join('\n  ')}`);
  console.log(`custodes enhancement goldens: ${golden.enhancements.length} enhancements, ${checks} checks, ${bad.length} with mismatches`);
  assert.deepEqual(bad.map(([k, f]) => `${k}: ${f.length}`), []);
});
