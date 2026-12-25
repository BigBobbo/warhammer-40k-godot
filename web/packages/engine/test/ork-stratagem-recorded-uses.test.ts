// Checklist 3.2: every Ork codex stratagem the recorded AI-vs-AI games used
// (bundle ai_window_decisions with use: true), replayed through the TS
// stratagem framework from Godot's own state at the decision: the window
// re-offers the recorded target, the use is valid, and its effect diffs and the
// CP payment are exactly the writes Godot recorded in the action that carried
// the decision (`_replay_diffs`). Interim oracle while the game phases (2.11-
// 2.15) are unported; the full check is the per-phase segment replay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { canUseStratagem, getAllWindowOffers, onPhaseEnd, registry, useStratagem } from '../src/stratagems/index.ts';
import { Tx } from '../src/core/tx.ts';
import { applyChanges } from '../src/core/diff.ts';
import { applyStratagemEffects } from '../src/stratagems/apply.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { ORK_CODEX_DISPATCHER } from '../src/codex/orks/stratagems/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { DATA, makeCtx, readFixture, statesAt } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { loadoutCtx } from './support/targeting-deps.ts';
import { strategicReservesFollowupDiffs } from '../src/codex/orks/phases/fight.ts';
import { liveStratagemRules } from '../src/stratagems/live-rules.ts';

const DIRS = ['replay/', 'replay-extra/', 'replay-coverage/'].map((d) => new URL(`./fixtures/${d}`, import.meta.url));
const FILES: URL[] = [];
for (const d of DIRS) if (existsSync(d)) for (const f of readdirSync(d)) if (f.endsWith('.json.gz') && !f.startsWith('cf_')) FILES.push(new URL(f, d));
const loadout = loadoutCtx();
let uses = 0;
let expiries = 0;

for (const url of FILES) {
  const name = url.pathname.split('/').pop()!;
  test(`recorded Ork stratagem uses: ${name}`, () => {
    const b = readFixture(url);
    const decisions = ((b.ai_window_decisions ?? []) as Obj[]).filter((d) => d.decision?.use === true);
    const ats = decisions.map((d) => ({ actions: Number(d.next_action_index), events: Number(d.phase_events_before) }));
    // The state right after Godot entered the next CHARGE phase (expiry of end_of_phase effects at END_SHOOTING).
    const events = (b.phase_events ?? []) as Obj[];
    const chargeAt = (d: Obj): { actions: number; events: number } | null => {
      for (let e = Number(d.phase_events_before); e < events.length; e++) if (Number(events[e].phase) === 9) return { actions: Number(events[e].after_action_index) + 1, events: e + 1 };
      return null;
    };
    // Godot's state right after the action that carried the decision (its phase events included): where an in-place
    // write lands that is not in the action's diffs (DUBIOUS RESTRAINT: MissionManager.secure_objective).
    const afterAction = (d: Obj): { actions: number; events: number } => ({ actions: Number(d.next_action_index) + 1, events: events.filter((e) => Number(e.after_action_index) <= Number(d.next_action_index)).length });
    const states = statesAt(b, [...ats, ...decisions.map(chargeAt).filter((x): x is { actions: number; events: number } => x !== null), ...decisions.map(afterAction)]);
    for (const d of decisions) {
      const state = structuredClone(states.get(`${d.next_action_index}:${d.phase_events_before}`)!);
      // A window Godot opens mid-action sees what that action did before it opened: the post-shot / post-attack
      // windows run after the action's changes are applied (ShootingPhase._ork11e_run_post_shot_windows), the
      // enemy_ended_move window after the move is confirmed (CONFIRM_UNIT_MOVE). The recorded action's writes to
      // the units the window names (attacker, the units it hit / destroyed, the enemy that moved) are applied first
      // (the state above is from before the whole action), except codex effect flags (ork11e_*), which are the
      // decisions' own effects under test.
      const named = new Set<string>([
        ...['attacker_unit_id', 'enemy_unit_id'].map((k) => String(d.ctx?.[k] ?? '')).filter((x) => x !== ''),
        ...['destroyed_unit_ids', 'hit_unit_ids', 'wounded_unit_ids', 'targeted_unit_ids', 'models_destroyed_unit_ids'].flatMap((k) => ((d.ctx?.[k] ?? []) as unknown[]).map(String)),
        // the unit_destroyed window names the destroyed unit as unit_id (g144 #107 FLYIN' HEADBUTT: the Dakkajet the
        // SHOOT destroyed; Godot opens the window after the kill)
        ...(String(d.window_id) === 'unit_destroyed' && d.ctx?.unit_id ? [String(d.ctx.unit_id)] : []),
      ]);
      const casualties = ((b.actions[Number(d.next_action_index)].action._replay_diffs ?? []) as Obj[]).filter((x) => {
        const m = /^units\.([^.]+)\./.exec(String(x.path));
        if (m === null || !named.has(m[1]) || /\.flags\.ork11e_/.test(String(x.path))) return false;
        // the decision target's model positions in that action are its own follow-up move (GOADED INTO ACTION's surge,
        // g207 #59: Godot opens enemy_has_shot after the attack, before the surge it then makes), not the attack's
        return !(m[1] === String(d.decision.target_unit_id) && /^units\.[^.]+\.models\.\d+\.position$/.test(String(x.path)));
      });
      const atWindow = (s: Obj): Obj => { if (casualties.length > 0) applyChanges(s, structuredClone(casualties) as never); return s; };
      atWindow(state);
      const ctx = makeCtx({ codex: registerCodexModules(), data: { ...DATA, loadout }, seeds: new SeedSource({ testModeSeed: Number(b.seed?.rules_engine_test_mode_seed ?? 0), counter: Number(d.rng_test_counter ?? 0) }) });
      // the ported RulesEngine queries, as the engine's own context wires them (replay/context.ts): a window that also
      // offers FIRE OVERWATCH asks snap_shooting_targets_11e (g136)
      ctx.stratagemRules = liveStratagemRules(ctx);
      const reg = registry(ctx, state).stratagems;
      const sid = String(d.decision.stratagem_id);
      if (!Object.hasOwn(reg, sid) || !ORK_CODEX_DISPATCHER.handles(reg[sid])) continue;
      const label = `${name} decision #${d.seq} ${sid} -> ${d.decision.target_unit_id}`;
      // The window re-offers the recorded target.
      const offers = getAllWindowOffers(ctx, state, Number(d.player), String(d.window_id), structuredClone(d.ctx)) as Obj[];
      const offer = offers.find((o) => o.stratagem_id === sid);
      assert.ok(offer && offer.targets.some((t: Obj) => t.unit_id === d.decision.target_unit_id), `${label}: re-offered`);
      const context = { ...structuredClone(d.ctx), ...(d.decision.context ?? {}) };
      const v = canUseStratagem(ctx, state, Number(d.player), sid, d.decision.target_unit_id, context);
      assert.ok(v.can_use, `${label}: can_use (${v.reason})`);
      // Effect diffs + CP payment are in the recorded action's diffs.
      const recorded = (b.actions[Number(d.next_action_index)].action._replay_diffs ?? []) as Obj[];
      // key order is not state (Godot's recorded dicts come key-sorted, the engine's literals in insertion order; the
      // state hash ignores it): g144 #107's ork11e_flyin_headbutt record
      const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : v !== null && typeof v === 'object' ? Object.fromEntries(Object.keys(v as Obj).sort().map((k) => [k, canon((v as Obj)[k])])) : v);
      const recordedCanon = new Set(recorded.map((r) => JSON.stringify(canon(r))));
      const has = (x: Obj): boolean => recordedCanon.has(JSON.stringify(canon(x)));
      const eff = applyStratagemEffects(ctx, state, sid, d.decision.target_unit_id, reg[sid], context);
      // A follow-up stratagem (Godot apply -> {diffs: [], followup}) writes through the phase that opened the window,
      // inside the same recorded action: INSTINCTIVE HUNTERS' strategic_reserves follow-up
      // (FightPhase._ork11e_strategic_reserves_followup_diffs). Its diffs are checked like effect diffs.
      const fu = (eff.followup ?? {}) as Obj;
      const followupDiffs = String(fu.type ?? '') === 'strategic_reserves' ? strategicReservesFollowupDiffs({ ctx, state } as never, String(fu.unit_id)).diffs : [];
      // SCARPER! / reactive moves (Godot apply -> {diffs: [], followup: reactive_normal_move}): the move itself is the
      // mover's choice, recorded in the same action; every recorded position of that unit's models must be within the
      // follow-up's distance (the D6 the engine rolls with Godot's seed counter) of where the model stood.
      let movedModels = 0;
      // GOADED INTO ACTION (Godot apply -> {diffs: [], followup: surge_move, dice: D6}): the phase rolls the D6 (a
      // re-roll if riled up) and makes the surge in the same action; every recorded position of the target's models
      // is within the D6's maximum (6") of where the model stood at the window.
      const surge = String(fu.type ?? '') === 'surge_move';
      if (surge) {
        assert.equal(String(fu.unit_id), String(d.decision.target_unit_id), `${label}: surge follow-up for the target`);
        assert.equal(String(fu.dice), 'D6', `${label}: a D6 surge`);
      }
      if (String(fu.type ?? '') === 'reactive_normal_move' || surge) {
        const mu = String(fu.unit_id);
        const max = surge ? 6 : Number(fu.max_inches);
        for (const r of recorded) {
          const m = /^units\.([^.]+)\.models\.(\d+)\.position$/.exec(String(r.path));
          if (!m || m[1] !== mu || r.value == null) continue;
          const from = state.units[mu].models[Number(m[2])].position;
          const dist = Math.hypot(Number(r.value.x) - Number(from.x), Number(r.value.y) - Number(from.y)) / 40;
          assert.ok(dist <= max + 0.05, `${label}: ${mu} model ${m[2]} moved ${dist.toFixed(2)}" > the follow-up's ${max}"`);
          movedModels++;
        }
      }
      // GUN-CRAZY SHOW-OFFS (Godot apply -> {diffs: [], followup: shoot}, OrkCodexShootingReactive.gd:189-193): the
      // follow-up shot is the phase's; the follow-up names the target and the window's attacker as the forced target,
      // and Godot's action carrying the decision wrote nothing to that unit (its writes are the CP payment).
      let shootFollowup = false;
      if (String(fu.type ?? '') === 'shoot') {
        assert.equal(String(fu.unit_id), String(d.decision.target_unit_id), `${label}: shoot follow-up for the target`);
        assert.equal(String(fu.forced_target_id), String(d.ctx?.attacker_unit_id ?? ''), `${label}: shoot follow-up forced to the attacker`);
        assert.ok(!recorded.some((r) => String(r.path).startsWith(`units.${fu.unit_id}.flags.`)), `${label}: Godot set no effect flag on ${fu.unit_id} in the deciding action (the attack's wounds aside)`);
        shootFollowup = true;
      }
      assert.ok(eff.diffs.length + followupDiffs.length + movedModels > 0 || shootFollowup, `${label}: effect diffs`);
      const godotAfter = states.get(`${afterAction(d).actions}:${afterAction(d).events}`)!;
      const atPath = (s: Obj, path: string): unknown => path.split('.').reduce((o: unknown, k) => (o !== null && typeof o === 'object' ? (o as Obj)[k] : undefined), s);
      for (const x of eff.diffs as Obj[]) {
        // MissionManager writes Godot makes in place (secure_objective -> mission_manager.sticky_objectives) are not in
        // the action's diffs: the value must be Godot's state after that action.
        if (!has(x) && String(x.path).startsWith('mission_manager.') && x.op === 'set') {
          assert.deepEqual(atPath(godotAfter, String(x.path)), x.value, `${label}: effect diff ${JSON.stringify(x)} = Godot's state after the action`);
          continue;
        }
        assert.ok(has(x), `${label}: effect diff ${JSON.stringify(x)} recorded by Godot`);
      }
      for (const x of followupDiffs) assert.ok(has(x as Obj), `${label}: follow-up diff ${JSON.stringify(x)} recorded by Godot`);
      const p = String(d.player);
      const cpAfter = Number(state.players[p].cp) - Number(reg[sid].cp_cost ?? 1);
      assert.ok(has({ op: 'set', path: `players.${p}.cp`, value: cpAfter }), `${label}: CP ${state.players[p].cp} -> ${cpAfter} recorded by Godot`);
      // Expiry at END_SHOOTING (StratagemManager.on_phase_end -> _clear_stratagem_flags -> the dispatcher's clear):
      // use it through the framework, end the phase, and compare the target's effect flag with Godot's
      // state at the next CHARGE entry (Y5 follow-up: ork11e_dakkastorm must not survive the Shooting phase).
      if (Number(d.phase) === 8) {
        const after = atWindow(structuredClone(states.get(`${d.next_action_index}:${d.phase_events_before}`)!));
        const tx = new Tx(after);
        const u = useStratagem(ctx, after, tx, Number(d.player), sid, d.decision.target_unit_id, context) as unknown as Obj;
        assert.ok(u.success, `${label}: use (${u.error})`);
        // the effect flags (units.<id>.flags.<key>: ork11e_* and the generic ones beside them, e.g. ARMED TO DA TEEF's
        // effect_reroll_hits, g128 #25), paired with their unit; the other effect diffs (FLYIN' HEADBUTT's mortal wounds
        // on the enemy, g144 #107) are checked above
        const flagged = (eff.diffs as Obj[]).map((x) => /^units\.([^.]+)\.flags\.([^.]+)$/.exec(String(x.path))).filter((m): m is RegExpExecArray => m !== null);
        const flagKeys = flagged.map((m) => m[2]!);
        const tgt = flagged.map((m) => m[1]!);
        for (const [i, uid] of tgt.entries()) assert.ok(Object.hasOwn(after.units[uid].flags ?? {}, flagKeys[i] ?? ''), `${label}: ${flagKeys[i]} set on ${uid}`);
        onPhaseEnd(ctx, after, new Tx(after), 8);
        const at = chargeAt(d);
        const godot = at ? states.get(`${at.actions}:${at.events}`) : undefined;
        for (const [i, uid] of tgt.entries()) {
          const k = flagKeys[i];
          if (!k) continue;
          const engineHas = Object.hasOwn(after.units[uid].flags ?? {}, k);
          // The flag after END_SHOOTING is Godot's at the next CHARGE entry: most expire there (Y5: ork11e_dakkastorm),
          // GRAB IT's ork11e_grab_it_no_charge lasts the turn (OrkCodexShootingReactive.gd:81, read by ChargeMove11e).
          if (godot) assert.equal(engineHas, Object.hasOwn(godot.units[uid]?.flags ?? {}, k), `${label}: ${k} on ${uid} after END_SHOOTING ${engineHas ? 'kept' : 'cleared'}, as Godot at the CHARGE entry`);
          else assert.ok(!engineHas, `${label}: ${k} cleared on ${uid} at END_SHOOTING`);
        }
        // Its active effect likewise: Godot's at the CHARGE entry (an end_of_turn effect such as GRAB IT stays).
        const engineActive = (after.stratagem_manager?.active_effects ?? []).some((e: Obj) => String(e.stratagem_id) === sid);
        if (godot) assert.equal(engineActive, (godot.stratagem_manager?.active_effects ?? []).some((e: Obj) => String(e.stratagem_id) === sid), `${label}: active effect ${engineActive ? 'kept' : 'expired'} after END_SHOOTING, as Godot at the CHARGE entry`);
        else assert.ok(!engineActive, `${label}: active effect expired`);
        expiries++;
      }
      uses++;
    }
  });
}

test('recorded Ork stratagem uses: some were replayed', () => {
  assert.ok(uses >= 5, `${uses} recorded Ork stratagem uses replayed`);
  assert.ok(expiries >= 5, `${expiries} END_SHOOTING expiries checked`);
  console.log(`recorded Ork stratagem uses replayed: ${uses}, END_SHOOTING expiries checked against Godot: ${expiries}`);
});
