// Shooting phase oracle (the Shooting phase's reactive stratagem windows): the goldens of
// 40k/tools/parity/export_shooting_goldens.gd, Godot's real ShootingPhase on the Custodes C5 /
// Orks 11e test saves (test/fixtures/godot-shooting-goldens.json.gz). Per case the engine does
// what the exporter did, from the same save:
//   - usage reset, 6 CP each, the test seed;
//   - COMMAND entry, the case's data-only prep, SHOOTING entry. Phase completion is held like
//     the exporter's (PhaseManager._on_phase_completed disconnected); the shooting handler's own
//     completionHold (the Custodes phase_end window) still runs first, as the exporter calls
//     cus11e_open_phase_end_window.
// Then it dispatches every action Godot ran, in order (SELECT_SHOOTER / the atomic SHOOT with
// its concrete assignments and rng_seed, window and reactive-dialog answers, the GRAB IT move
// actions, END_SHOOTING). After the entry and after each action it compares Godot's digest:
//   - every unit's models (alive, current_wounds, position) and flags;
//   - CP, the pending stratagem window (id, player, ctx unit_id / attacker_unit_id /
//     hit_unit_ids / wounded_unit_ids, offers + targets);
//   - the defender's reactive dialog the action opened (the enemy_targets_unit_shooting fold-in:
//     defending player, targeted units, offered stratagem ids + eligible units), read from the
//     action's result on both sides;
//   - the ShootingPhase members the flow turns on (phase_state.shooting, same names) and the
//     BasePhase window members (_window_suppressed, _window_followup_pending,
//     _cus11e_phase_end_done: phase_state.base): see digest();
//   - the dice_log entries added (context, weapon, target, threshold, raw / modified rolls,
//     re-rolls, successes, critical hits, failed, ap, total attacks), the RNG test-seed counter,
//     phase completion;
//   - the action's success.
// Summarised on both sides rather than compared whole (the rest is not comparable state):
// resolution_state (its keys, phase, mode, ai_atomic — its ai_action / ai_ctx carry the
// action dictionaries and dice blocks compared elsewhere), pending_save_data (its size: the
// save batches are Godot dictionaries stamped with a wall-clock broadcast id),
// _ork11e_followup (player, kind, unit_id, max_inches — its origin holds Godot Vector2s).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { applyStateChanges, bumpStateEpoch, dispatch, enterPipeline, exitPipeline, PhaseRegistry, runDeferredCompletions, startPhase, trackState, transitionToPhase, Tx } from '../src/core/index.ts';
import type { Action, DispatchResult, EngineContext, PhaseHandler, State } from '../src/core/index.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { PORTED_PHASE_HANDLERS } from '../src/replay/registry.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { Phase } from '../src/state/schema.ts';
import { loadAllFactionStratagemsDiffs } from '../src/stratagems/index.ts';
import { getPendingStratagemWindow, hasPendingStratagemWindow } from '../src/engine/windows/state.ts';
import type { BasePhaseLocal, ShootingLocal } from '../src/phases/state.generated.ts';

type Obj = { [k: string]: any };

const PX = 40.0;
const HOLD = 'test_no_phase_advance';
const SAVES = new URL('../../../../40k/tests/saves/', import.meta.url);
const GOLDENS = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-shooting-goldens.json.gz', import.meta.url))).toString('utf8')) as Obj;
const DICE_KEYS = ['context', 'weapon_id', 'target_unit_id', 'threshold', 'rolls_raw', 'rolls_modified', 'rerolls', 'successes', 'critical_hits', 'failed', 'ap', 'total_attacks'];
const WINDOW_CTX_KEYS = ['unit_id', 'attacker_unit_id', 'hit_unit_ids', 'wounded_unit_ids'];

interface Game {
  ctx: EngineContext;
  state: State;
  done: boolean;
  diceSeen: number;
}

/** The shooting handler with PhaseManager._on_phase_completed disconnected, after its own completionHold (phase_end window). */
function heldRegistry(): PhaseRegistry {
  return new PhaseRegistry(PORTED_PHASE_HANDLERS.map((h): PhaseHandler => (h.phase !== Phase.SHOOTING ? h : { ...h, completionHold: (c, s, tx) => h.completionHold?.(c, s, tx) ?? HOLD })));
}

function note(g: Game, r: Pick<DispatchResult, 'events'>): void {
  for (const e of r.events as Obj[]) if (e.type === 'phase_completion_held' && e.reason === HOLD && e.phase === Phase.SHOOTING) g.done = true;
}

function game(fixture: string, seed: number): Game {
  const r = loadSave(readFileSync(fileURLToPath(new URL(`${fixture}.w40ksave`, SAVES))), { codec: nodeGzipCodec });
  assert.ok(r.ok, `fixture ${fixture} loads`);
  const state = r.state as State;
  const ctx = engineContextFor({ initialState: state }, {
    registry: heldRegistry(),
    seats: { isAi: () => false, networked: false },
    seeds: new SeedSource({ testModeSeed: seed, counter: 0 }),
    settings: { autoAllocateWounds: true },
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  });
  return { ctx, state, done: false, diceSeen: 0 };
}

/** PhaseManager.transition_to_phase(phase) outside an action. */
function transition(g: Game, phase: number): void {
  enterPipeline(g.state);
  try {
    trackState(g.state);
    const tx = new Tx(g.state);
    transitionToPhase(g.ctx, g.state, tx, phase);
    runDeferredCompletions(g.ctx, g.state, tx);
    note(g, tx);
  } finally {
    exitPipeline(g.state);
  }
}

/** export_shooting_goldens.gd _apply_prep: the same data-only writes, in the same order. */
function applyPrep(g: Game, prep: Obj): void {
  const s = g.state as Obj;
  for (const [p, det] of Object.entries<string>(prep.detachments ?? {})) {
    s.factions[p].detachment = det;
    applyStateChanges(g.state, loadAllFactionStratagemsDiffs(g.ctx, g.state));
  }
  if (prep.unready === true) {
    const rnd = Math.trunc(Number(s.meta.battle_round ?? 1));
    for (const u of Object.values<Obj>(s.units)) {
      if (u.flags === null || typeof u.flags !== 'object' || Array.isArray(u.flags)) u.flags = {};
      delete u.flags.cus11e_readied;
      u.flags.cus11e_master_of_katahs_round = rnd;
    }
    if (s.units.U_TRAJANN_A !== undefined) s.units.U_TRAJANN_A.flags.moment_shackle_used = true;
  }
  for (const [p, cp] of Object.entries<number>(prep.cp ?? {})) s.players[p].cp = Math.trunc(cp);
  for (const [uid, at] of Object.entries<number[]>(prep.move_to ?? {})) {
    const models: Obj[] = s.units[uid].models ?? [];
    let cx = 0.0;
    let cy = 0.0;
    let n = 0;
    for (const m of models) {
      if (m.position != null && m.alive !== false) {
        cx += Number(m.position.x);
        cy += Number(m.position.y);
        n += 1;
      }
    }
    cx /= Math.max(1.0, n);
    cy /= Math.max(1.0, n);
    const dx = Number(at[0]) * PX - cx;
    const dy = Number(at[1]) * PX - cy;
    for (const m of models) if (m.position != null) m.position = { x: Number(m.position.x) + dx, y: Number(m.position.y) + dy };
  }
  for (const [uid, f] of Object.entries<Obj>(prep.flags ?? {})) {
    const flags = s.units[uid].flags ?? {};
    Object.assign(flags, f);
    s.units[uid].flags = flags;
  }
  bumpStateEpoch(g.state); // direct writes, like Godot's (core/epoch.ts)
}

const orNull = (o: Obj, k: string): unknown => (o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null);

/** export_shooting_goldens.gd _reactive_of: the defender's reactive dialog the action's result opened. */
function reactiveOf(r: DispatchResult): Obj {
  const res = (r.result ?? {}) as Obj;
  if (res.reactive_stratagem_opportunity !== true) return {};
  return {
    defending_player: Number(res.defending_player ?? 0),
    target_unit_ids: ((res.target_unit_ids ?? []) as unknown[]).map(String),
    offers: ((res.available_stratagems ?? []) as Obj[]).map((e) => ({ stratagem_id: String(e.stratagem?.id ?? ''), eligible_units: ((e.eligible_units ?? []) as unknown[]).map(String) })),
  };
}

/** export_shooting_goldens.gd _digest, on the engine's state (Godot's ShootingPhase members -> phase_state.shooting, BasePhase's -> phase_state.base, same names). */
function digest(g: Game): Obj {
  const s = g.state as Obj;
  const units: Obj = {};
  for (const [uid, u] of Object.entries<Obj>(s.units)) {
    units[uid] = { models: (u.models ?? []).map((m: Obj) => ({ alive: m.alive ?? true, current_wounds: m.current_wounds ?? null, position: m.position ?? null })), flags: u.flags ?? {} };
  }
  let window: Obj = {};
  if (hasPendingStratagemWindow(g.state)) {
    const pend = getPendingStratagemWindow(g.state) as Obj;
    const pctx = (pend.ctx ?? {}) as Obj;
    window = {
      window_id: String(pend.window_id ?? ''),
      player: Number(pend.player ?? 0),
      ctx: Object.fromEntries(WINDOW_CTX_KEYS.map((k) => [k, orNull(pctx, k)])),
      offers: ((pend.offers ?? []) as Obj[]).map((o) => ({ stratagem_id: String(o.stratagem_id ?? ''), targets: ((o.targets ?? []) as Obj[]).map((t) => String(t.unit_id ?? '')) })),
    };
  }
  const L = (s.phase_state?.shooting ?? {}) as ShootingLocal & Obj;
  const B = (s.phase_state?.base ?? {}) as BasePhaseLocal & Obj;
  const log: Obj[] = (L.dice_log ?? []) as Obj[];
  const dice = log.slice(g.diceSeen).map((d) => Object.fromEntries(DICE_KEYS.map((k) => [k, orNull(d, k)])));
  g.diceSeen = log.length;
  const rs = (L.resolution_state ?? {}) as Obj;
  const fu = (L._ork11e_followup ?? {}) as Obj;
  const followup = Object.keys(fu).length === 0 ? {} : { player: orNull(fu, 'player'), kind: orNull(fu, 'kind'), unit_id: orNull(fu, 'unit_id'), max_inches: orNull(fu, 'max_inches') };
  return {
    units,
    cp: { '1': Number(s.players['1'].cp), '2': Number(s.players['2'].cp) },
    window,
    members: {
      active_shooter_id: String(L.active_shooter_id ?? ''),
      active_shooting_type: String(L.active_shooting_type ?? ''),
      units_that_shot: [...((L.units_that_shot ?? []) as string[])],
      pending_assignments: L.pending_assignments ?? [],
      confirmed_assignments: L.confirmed_assignments ?? [],
      resolution_state: { keys: Object.keys(rs).sort(), phase: orNull(rs, 'phase'), mode: orNull(rs, 'mode'), ai_atomic: orNull(rs, 'ai_atomic') },
      pending_save_data: ((L.pending_save_data ?? []) as unknown[]).length,
      awaiting_reactive_stratagem: !!L.awaiting_reactive_stratagem,
      throat_slittas_pending_unit: String(L.throat_slittas_pending_unit ?? ''),
      awaiting_swift_as_eagle: !!L.awaiting_swift_as_eagle,
      _targets_hit_by_shooter: L._targets_hit_by_shooter ?? {},
      _sts_window_handled_unit: String(L._sts_window_handled_unit ?? ''),
      _sts_window_deferred_unit: String(L._sts_window_deferred_unit ?? ''),
      _sts_window_used_unit: String(L._sts_window_used_unit ?? ''),
      _ork11e_pre_shot_wounds: L._ork11e_pre_shot_wounds ?? {},
      _ork11e_shot_hits: L._ork11e_shot_hits ?? {},
      _ork11e_post_shot_queue: [...((L._ork11e_post_shot_queue ?? []) as string[])],
      _ork11e_followup: followup,
      _window_suppressed: B._window_suppressed ?? {},
      _window_followup_pending: !!B._window_followup_pending,
      _cus11e_phase_end_done: !!B._cus11e_phase_end_done,
    },
    dice,
    rng_counter: g.ctx.seeds.counter,
    phase_done: g.done,
    phase: Number(s.meta.phase),
  };
}

/** The first difference between Godot's digest and the engine's (path: godot vs engine), or ''. */
function firstDiff(godot: unknown, engine: unknown, path = ''): string {
  if (godot === engine) return '';
  if (godot === null || engine === null || typeof godot !== 'object' || typeof engine !== 'object') {
    return JSON.stringify(godot) === JSON.stringify(engine) ? '' : `${path}: godot ${JSON.stringify(godot)} vs engine ${JSON.stringify(engine)}`;
  }
  if (Array.isArray(godot) !== Array.isArray(engine)) return `${path}: godot ${JSON.stringify(godot)} vs engine ${JSON.stringify(engine)}`;
  const keys = new Set([...Object.keys(godot as Obj), ...Object.keys(engine as Obj)]);
  for (const k of [...keys].sort()) {
    const d = firstDiff((godot as Obj)[k], (engine as Obj)[k], path === '' ? k : `${path}.${k}`);
    if (d !== '') return d;
  }
  return '';
}

function runCase(c: Obj): void {
  const g = game(String(c.fixture), Number(c.test_seed));
  const s = g.state as Obj;
  s.stratagem_manager = { ...(s.stratagem_manager ?? {}), usage_history: { '1': [], '2': [] }, active_effects: [] };
  s.players['1'].cp = 6;
  s.players['2'].cp = 6;
  s.meta.phase = Phase.COMMAND;
  note(g, startPhase(g.ctx, g.state));
  applyPrep(g, c.prep ?? {});
  assert.equal(g.ctx.seeds.counter, Number(c.rng_counter_before_shooting), `${c.name}: RNG counter before the SHOOTING entry`);
  transition(g, Phase.SHOOTING);
  g.diceSeen = 0;
  assert.equal(firstDiff(c.entry, digest(g)), '', `${c.name}: SHOOTING entry`);
  (c.steps as Obj[]).forEach((step, i) => {
    const r = dispatch(g.ctx, g.state, structuredClone(step.action) as Action);
    note(g, r);
    const label = `${c.name} step ${i} ${String(step.action.type)}`;
    assert.equal(r.success, step.success, `${label}: success (godot error ${JSON.stringify(step.error)}, engine ${JSON.stringify(r.error ?? r.errors)})`);
    assert.equal(firstDiff(step.reactive, reactiveOf(r), 'reactive'), '', label);
    assert.equal(firstDiff(step.digest, digest(g)), '', label);
  });
  assert.equal(g.done, c.phase_done, `${c.name}: phase completed`);
}

const CASES = GOLDENS.cases as Obj[];

test('the Godot shooting goldens are present and from a clean tree', () => {
  assert.equal(GOLDENS.header?.format, 'w40k-shooting-goldens');
  assert.ok(!String(GOLDENS.header?.git_commit ?? '').endsWith('-dirty'), String(GOLDENS.header?.git_commit));
  assert.ok(CASES.length >= 13, `${CASES.length} cases`);
});

// ── coverage: each case must still exercise what it exists for ──────────

const isUse = (s: Obj, key: string): boolean => s.action.type === 'USE_WINDOW_STRATAGEM' && String(s.action.stratagem_id).includes(key);
const usedOk = (st: Obj[], key: string, wid: string): boolean => st.some((s) => isUse(s, key) && s.action.window_id === wid && s.success);
const refusedUse = (st: Obj[], key: string): boolean => st.some((s) => isUse(s, key) && !s.success);
const declined = (st: Obj[], wid: string, player?: number): boolean => st.some((s) => s.action.type === 'DECLINE_WINDOW_STRATAGEM' && s.action.window_id === wid && s.success && (player === undefined || s.action.player === player));
const typeOk = (st: Obj[], type: string, f: (a: Obj) => boolean = () => true): boolean => st.some((s) => s.action.type === type && s.success && f(s.action));
const after = (st: Obj[], pred: (s: Obj) => boolean): Obj | undefined => st.find(pred);
const dice = (st: Obj[], context: string): Obj[] => st.flatMap((s) => (s.digest.dice as Obj[]).filter((d) => d.context === context));
const windowOpened = (st: Obj[], wid: string, player: number): Obj | undefined => st.map((s) => s.digest.window as Obj).find((w) => w.window_id === wid && w.player === player);
const reactiveOffered = (st: Obj[], key: string, uid: string): boolean => st.some((s) => ((s.reactive?.offers ?? []) as Obj[]).some((o) => String(o.stratagem_id).includes(key) && (o.eligible_units as string[]).includes(uid)));
const reactiveUsed = (st: Obj[], key: string, uid: string): Obj | undefined => after(st, (s) => s.action.type === 'USE_REACTIVE_STRATAGEM' && String(s.action.stratagem_id).includes(key) && s.action.target_unit_id === uid && s.success);
const cpDrop = (st: Obj[], step: Obj | undefined, player: string, by: number): boolean => {
  if (step === undefined) return false;
  const i = st.indexOf(step);
  return i > 0 && st[i - 1].digest.cp[player] - step.digest.cp[player] === by;
};

const EXPECT: { [name: string]: (st: Obj[]) => boolean } = {
  psy_chaff_volley: (st) => {
    const w = windowOpened(st, 'unit_has_shot', 1);
    const use = after(st, (s) => isUse(s, 'psy_chaff_volley') && s.success && s.action.context?.secondary_id === 'U_GRETCHIN_C');
    return w !== undefined && (w.ctx.hit_unit_ids as string[]).includes('U_GRETCHIN_C') && refusedUse(st, 'psy_chaff_volley') && use !== undefined && use.digest.units.U_GRETCHIN_C.flags.cus11e_prosecuted === 1 && cpDrop(st, use, '1', 1);
  },
  psy_chaff_volley_declined: (st) => windowOpened(st, 'unit_has_shot', 1) !== undefined && declined(st, 'unit_has_shot', 1) && !st.some((s) => isUse(s, 'psy_chaff_volley')),
  prime_target: (st) => {
    // The atomic SHOOT opened unit_selected_to_shoot before any dice; the USE resumed the shot.
    const shoot = st.find((s) => s.action.type === 'SHOOT');
    const use = after(st, (s) => isUse(s, 'prime_target') && s.success);
    const sf = after(st, (s) => isUse(s, 'superhuman_focus') && s.action.window_id === 'phase_end' && s.success);
    return shoot?.digest.window.window_id === 'unit_selected_to_shoot' && shoot.digest.dice.length === 0 && use !== undefined && use.digest.dice.some((d: Obj) => d.context === 'to_hit')
      && typeof use.digest.units.U_PROSECUTORS_A.flags.cus11e_prime_target === 'object' && sf !== undefined && sf.digest.units[sf.action.target_unit_id].flags.cus11e_superhuman_focus_round !== undefined;
  },
  prime_target_declined: (st) => declined(st, 'unit_selected_to_shoot', 1) && declined(st, 'phase_end', 1) && dice(st, 'to_hit').length > 0,
  purgation_sweep: (st) => {
    const sel = after(st, (s) => s.action.type === 'SELECT_SHOOTER' && s.success);
    const use = after(st, (s) => isUse(s, 'purgation_sweep') && s.success && s.action.context?.variant_id === 'plus_one');
    return sel?.digest.window.window_id === 'unit_selected_to_shoot' && use !== undefined && use.digest.units.U_WITCHSEEKERS_A.flags.cus11e_purgation_sweep === 'plus_one'
      && typeOk(st, 'SHOOT', (a) => a.actor_unit_id === 'U_WITCHSEEKERS_A') && dice(st, 'auto_hit').some((d) => d.total_attacks > 0);
  },
  vigil_unending: (st) => {
    const use = reactiveUsed(st, 'vigil_unending', 'U_ALLARUS_CUSTODIANS_A');
    return reactiveOffered(st, 'vigil_unending', 'U_ALLARUS_CUSTODIANS_A') && cpDrop(st, use, '2', 2) && use!.digest.dice.some((d: Obj) => d.context === 'save_roll');
  },
  in_auramite_clad: (st) => {
    const use = reactiveUsed(st, 'in_auramite_clad', 'U_CUSTODIAN_GUARD_B');
    const sf = after(st, (s) => isUse(s, 'superhuman_focus') && s.action.window_id === 'phase_end' && s.action.player === 2 && s.success);
    return reactiveOffered(st, 'in_auramite_clad', 'U_CUSTODIAN_GUARD_B') && cpDrop(st, use, '2', 1) && use!.digest.dice.some((d: Obj) => d.context === 'to_hit') && sf !== undefined;
  },
  in_auramite_clad_declined: (st) => {
    const dec = after(st, (s) => s.action.type === 'DECLINE_REACTIVE_STRATAGEM' && s.action.dont_offer_again === true && s.success);
    const second = st.filter((s) => s.action.type === 'SHOOT' && s.action.actor_unit_id === 'U_GRETCHIN_C');
    return reactiveOffered(st, 'in_auramite_clad', 'U_CUSTODIAN_GUARD_B') && dec !== undefined && dec.digest.members._window_suppressed['2:enemy_targets_unit_shooting'] === true
      && second.length === 1 && Object.keys(second[0].reactive).length === 0 && !st.some((s) => s.digest.members.awaiting_reactive_stratagem && st.indexOf(s) > st.indexOf(dec)) && declined(st, 'phase_end', 2);
  },
  gun_crazy_show_offs: (st) => {
    const use = after(st, (s) => isUse(s, 'gun_crazy_show_offs') && s.success);
    return windowOpened(st, 'enemy_has_shot', 2) !== undefined && use !== undefined && use.action.window_id === 'enemy_has_shot' && use.digest.dice.some((d: Obj) => d.target_unit_id === 'U_CUSTODIAN_GUARD_C') && cpDrop(st, use, '2', 1);
  },
  gun_crazy_show_offs_declined: (st) => windowOpened(st, 'enemy_has_shot', 2) !== undefined && declined(st, 'enemy_has_shot', 2),
  grot_shields: (st) => reactiveUsed(st, 'grot_shields', 'U_GRETCHIN_C') !== undefined && dice(st, 'grot_shields').length > 0,
  grab_it: (st) => {
    const use = after(st, (s) => isUse(s, 'grab_it') && s.success);
    const conf = after(st, (s) => s.action.type === 'ORK11E_REACTIVE_MOVE_CONFIRM' && s.success);
    const before = st[0].digest.units.U_TANKBUSTAS_A.models as Obj[];
    const moved = conf !== undefined && (conf.digest.units.U_TANKBUSTAS_A.models as Obj[]).some((m, i) => JSON.stringify(m.position) !== JSON.stringify(before[i].position));
    return usedOk(st, 'grab_it', 'unit_has_shot') && use!.digest.members._ork11e_followup.kind === 'normal' && typeOk(st, 'ORK11E_REACTIVE_MOVE_AUTO') && moved && conf!.digest.units.U_TANKBUSTAS_A.flags.ork11e_grab_it_no_charge === true;
  },
  armed_to_da_teef: (st) => usedOk(st, 'armed_to_da_teef', 'unit_selected_to_shoot') && dice(st, 'to_hit').some((d) => Array.isArray(d.rerolls) && d.rerolls.length > 0),
};

test('every golden case exercises its feature (Godot ran it)', () => {
  for (const c of CASES) {
    const check = EXPECT[String(c.name)];
    assert.ok(check !== undefined, `no expectation for case ${c.name}`);
    assert.ok(check(c.steps as Obj[]), `${c.name}: the golden does not exercise its feature`);
    assert.equal(c.phase_done, true, `${c.name}: the Shooting phase completed in Godot`);
  }
  // Every reactive window of the Shooting phase is used and declined somewhere.
  const all = CASES.flatMap((c) => c.steps as Obj[]);
  for (const wid of ['unit_selected_to_shoot', 'unit_has_shot', 'enemy_has_shot', 'phase_end']) {
    assert.ok(all.some((s) => s.action.type === 'USE_WINDOW_STRATAGEM' && s.action.window_id === wid && s.success), `${wid} used`);
    assert.ok(all.some((s) => s.action.type === 'DECLINE_WINDOW_STRATAGEM' && s.action.window_id === wid && s.success), `${wid} declined`);
  }
  assert.ok(all.some((s) => s.action.type === 'USE_REACTIVE_STRATAGEM' && s.success), 'enemy_targets_unit_shooting used');
  assert.ok(all.some((s) => s.action.type === 'DECLINE_REACTIVE_STRATAGEM' && s.success), 'enemy_targets_unit_shooting declined');
});

for (const c of CASES) {
  test(`Godot ShootingPhase golden: ${String(c.name)} (${(c.steps as unknown[]).length} actions)`, () => runCase(c));
}
