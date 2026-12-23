// Custodes Fight phase oracle (fight parity audit §5, .llm/fight-parity-audit.md): the goldens of
// 40k/tools/parity/export_fight_custodes_goldens.gd, Godot's real FightPhase on the Custodes test
// save cus11e_c5_active (test/fixtures/godot-fight-custodes-goldens.json.gz). Every Codex: Adeptus
// Custodes rule effect that acts in the Fight phase: the fight-window stratagems, the ka'tah
// stances, the detachment rules, the datasheet abilities and the enhancements, plus the core
// flows with Custodes units (Counter-Offensive, Epic Challenge, Fights First, pile-in /
// consolidation caps).
//
// Same harness as fight-godot-goldens.test.ts (G-FIGHT). Per case the engine does what the
// exporter did, from the same save:
//   - usage reset, 6 CP each, the test seed;
//   - COMMAND entry, the case's data-only prep, FIGHT entry. Phase completion is held like the
//     exporter's (PhaseManager._on_phase_completed disconnected); the fight handler's own
//     completionHold (the Custodes phase_end window) still runs first.
// Then it dispatches every action Godot ran, in order, and compares Godot's digest after the
// entry and after each action: every unit's models (alive, current_wounds, position) and flags,
// CP, the pending window (id, player, offers + targets), the FightPhase members, the dice blocks
// added to dice_log and those reported (dice_rolled; context, threshold, raw rolls, successes), the RNG test-seed counter, phase completion,
// and the action's success.
//
// Coverage: each case must still exercise its rule in Godot (EXPECT below): the USE accepted (and
// refused without its choice), the offer present / absent, or the rule's name in the case's
// evidence (the Godot game-log lines and the strings of the dice blocks: the modifier ledgers).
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
import type { FightLocal } from '../src/phases/state.generated.ts';

type Obj = { [k: string]: any };

const PX = 40.0;
const HOLD = 'test_no_phase_advance';
const SAVES = new URL('../../../../40k/tests/saves/', import.meta.url);
const FIXTURE = process.env.FIGHT_CUSTODES_GOLDENS ?? fileURLToPath(new URL('./fixtures/godot-fight-custodes-goldens.json.gz', import.meta.url));

/** Godot typed values ({_type: "Vector2", x, y}) as the plain {x, y} the engine uses. */
function untag(v: unknown): any {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(untag);
  const o = v as Obj;
  if (o._type === 'Vector2') return { x: o.x, y: o.y };
  const out: Obj = {};
  for (const k of Object.keys(o)) out[k] = untag(o[k]);
  return out;
}

const GOLDENS = untag(JSON.parse(gunzipSync(readFileSync(FIXTURE)).toString('utf8'))) as Obj;

interface Game {
  ctx: EngineContext;
  state: State;
  done: boolean;
  diceSeen: number;
  /** The dice blocks reported since the last digest (dice_rolled events: Godot's FightPhase.dice_rolled). */
  rolled: Obj[];
}

/** The fight handler with PhaseManager._on_phase_completed disconnected, after its own completionHold (phase_end window). */
function heldRegistry(): PhaseRegistry {
  return new PhaseRegistry(PORTED_PHASE_HANDLERS.map((h): PhaseHandler => (h.phase !== Phase.FIGHT ? h : { ...h, completionHold: (c, s, tx) => h.completionHold?.(c, s, tx) ?? HOLD })));
}

function note(g: Game, r: Pick<DispatchResult, 'events'>): void {
  for (const e of r.events as Obj[]) {
    if (e.type === 'phase_completion_held' && e.reason === HOLD && e.phase === Phase.FIGHT) g.done = true;
    if (e.type === 'dice_rolled') g.rolled.push(e.dice as Obj);
  }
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
  return { ctx, state, done: false, diceSeen: 0, rolled: [] };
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

/** export_fight_custodes_goldens.gd _apply_prep: the same data-only writes, in the same order. */
function applyPrep(g: Game, prep: Obj): void {
  const s = g.state as Obj;
  if (prep.active_player !== undefined) s.meta.active_player = Number(prep.active_player);
  for (const [p, det] of Object.entries<string>(prep.detachments ?? {})) {
    s.factions[p].detachment = det;
    applyStateChanges(g.state, loadAllFactionStratagemsDiffs(g.ctx, g.state));
  }
  for (const [p, cp] of Object.entries<number>(prep.cp ?? {})) s.players[p].cp = cp;
  for (const [uid, spec] of Object.entries<Obj>(prep.place ?? {})) {
    const models: Obj[] = s.units[uid].models ?? [];
    const n = spec.n ?? models.length;
    for (let i = 0; i < models.length; i++) {
      if (i < n) models[i].position = { x: (Number(spec.x) + i * Number(spec.dx ?? 1.0)) * PX, y: (Number(spec.y) + i * Number(spec.dy ?? 0.0)) * PX };
    }
  }
  for (const [uid, pl] of Object.entries<number[][]>(prep.positions ?? {})) {
    const models: Obj[] = s.units[uid].models ?? [];
    for (let i = 0; i < Math.min(pl.length, models.length); i++) models[i].position = { x: Number(pl[i][0]) * PX, y: Number(pl[i][1]) * PX };
  }
  for (const [uid, f] of Object.entries<Obj>(prep.flags ?? {})) {
    const flags = s.units[uid].flags ?? {};
    Object.assign(flags, structuredClone(f));
    s.units[uid].flags = flags;
  }
  for (const [uid, n] of Object.entries<number>(prep.alive ?? {})) {
    (s.units[uid].models as Obj[]).forEach((m, i) => {
      if (i >= n) {
        m.alive = false;
        m.current_wounds = 0;
      }
    });
  }
  for (const [uid, w] of Object.entries<number>(prep.wounds ?? {})) for (const m of s.units[uid].models as Obj[]) if (m.alive !== false) m.current_wounds = w;
  for (const [uid, kws] of Object.entries<string[]>(prep.keywords ?? {})) {
    const kl: string[] = s.units[uid].meta.keywords ?? [];
    for (const k of kws) if (!kl.includes(k)) kl.push(k);
    s.units[uid].meta.keywords = kl;
  }
  for (const [uid, names] of Object.entries<string[]>(prep.abilities ?? {})) {
    const abs: unknown[] = s.units[uid].meta.abilities ?? [];
    for (const name of names) abs.push({ name, type: 'Datasheet', description: '' });
    s.units[uid].meta.abilities = abs;
  }
  for (const [uid, names] of Object.entries<string[]>(prep.enhancements ?? {})) {
    const el: unknown[] = s.units[uid].meta.enhancements ?? [];
    for (const name of names) el.push(name);
    s.units[uid].meta.enhancements = el;
  }
  for (const [uid, ws] of Object.entries<Obj[]>(prep.weapons_add ?? {})) {
    const wl: unknown[] = s.units[uid].meta.weapons ?? [];
    for (const w of ws) wl.push(structuredClone(w));
    s.units[uid].meta.weapons = wl;
  }
  bumpStateEpoch(g.state); // direct writes, like Godot's (core/epoch.ts)
}

/** export_fight_custodes_goldens.gd _digest, on the engine's state. */
function digest(g: Game): Obj {
  const s = g.state as Obj;
  const units: Obj = {};
  for (const [uid, u] of Object.entries<Obj>(s.units)) {
    units[uid] = { models: (u.models ?? []).map((m: Obj) => ({ alive: m.alive ?? true, current_wounds: m.current_wounds ?? null, position: m.position ?? null })), flags: u.flags ?? {} };
  }
  let window: Obj = {};
  if (hasPendingStratagemWindow(g.state)) {
    const pend = getPendingStratagemWindow(g.state) as Obj;
    window = { window_id: String(pend.window_id ?? ''), player: Number(pend.player ?? 0), offers: ((pend.offers ?? []) as Obj[]).map((o) => ({ stratagem_id: String(o.stratagem_id ?? ''), targets: ((o.targets ?? []) as Obj[]).map((t) => String(t.unit_id ?? '')) })) };
  }
  const L = (s.phase_state?.fight ?? {}) as FightLocal & Obj;
  const log: Obj[] = (L.dice_log ?? []) as Obj[];
  const added = log.slice(g.diceSeen);
  g.diceSeen = log.length;
  const isObj = (d: unknown): d is Obj => d !== null && typeof d === 'object' && !Array.isArray(d);
  const rolled = g.rolled.filter((d) => isObj(d) && Object.prototype.hasOwnProperty.call(d, 'rolls_raw'))
    .map((d) => ({ context: String(d.context ?? ''), threshold: d.threshold ?? null, rolls_raw: d.rolls_raw ?? null, successes: d.successes ?? null }));
  g.rolled = [];
  return {
    units,
    cp: { '1': Number(s.players['1'].cp), '2': Number(s.players['2'].cp) },
    window,
    members: {
      active_fighter_id: String(L.active_fighter_id ?? ''),
      units_that_fought: [...((L.units_that_fought ?? []) as string[])],
      current_selecting_player: Number(L.current_selecting_player ?? 0),
      awaiting_melee_saves: !!L.awaiting_melee_saves,
      awaiting_sweeping_advance: !!L.awaiting_sweeping_advance,
      awaiting_acrobatic_escape: !!L.awaiting_acrobatic_escape,
      awaiting_counter_offensive: !!L.awaiting_counter_offensive,
      pile_in_step_11e: Number(L.pile_in_step_11e ?? 0),
      consolidation_step_11e: Number(L.consolidation_step_11e ?? 0),
    },
    dice: added.map((d) => (isObj(d) ? String(d.context ?? '') : '')),
    dice_rolled: rolled,
    dice_detail: added.map((d) => (isObj(d) ? { context: String(d.context ?? ''), threshold: d.threshold ?? null, rolls_raw: d.rolls_raw ?? null, successes: d.successes ?? null } : {})),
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
  assert.equal(g.ctx.seeds.counter, Number(c.rng_counter_before_fight), `${c.name}: RNG counter before the FIGHT entry`);
  transition(g, Phase.FIGHT);
  g.diceSeen = 0;
  g.rolled = []; // the exporter listens to dice_rolled from the first action on
  const entry = firstDiff(c.entry, digest(g));
  assert.equal(entry, '', `${c.name}: FIGHT entry`);
  (c.steps as Obj[]).forEach((step, i) => {
    // AI1's probe (INDOMITABLE GUARDIANS: offerable only in a running Fight phase): the engine reaches the
    // same window with the same offers and ctx as Godot when AIDecisionMaker.decide_window_stratagem ran.
    // web/packages/ai's test feeds the recorded state / offers / ctx to decideWindowStratagem.
    if (c.ai_probe !== undefined && Number(c.ai_probe.step) === i) {
      assert.ok(hasPendingStratagemWindow(g.state), `${c.name} step ${i}: the AI probe's window is pending`);
      const pend = getPendingStratagemWindow(g.state) as Obj;
      const got = { player: pend.player, window_id: pend.window_id, offers: pend.offers, ctx: pend.ctx };
      const want = { player: c.ai_probe.player, window_id: c.ai_probe.window_id, offers: c.ai_probe.offers, ctx: c.ai_probe.ctx };
      assert.equal(firstDiff(want, got, 'ai_probe'), '', `${c.name} step ${i}: the AI probe's window`);
      // FightPhase.sequencer_11e (the AI's eligibility dep reads the engine's phase_state.fight.sequencer_11e).
      if (c.ai_probe.sequencer_11e !== undefined) {
        assert.equal(firstDiff(c.ai_probe.sequencer_11e, (g.state.phase_state as Obj).fight.sequencer_11e, 'sequencer_11e'), '', `${c.name} step ${i}: the sequencer at the AI probe`);
      }
    }
    const r = dispatch(g.ctx, g.state, structuredClone(step.action) as Action);
    note(g, r);
    const label = `${c.name} step ${i} ${String(step.action.type)}`;
    assert.equal(r.success, step.success, `${label}: success (godot error ${JSON.stringify(step.error)}, engine ${JSON.stringify(r.error ?? r.errors)})`);
    assert.equal(firstDiff(step.digest, digest(g)), '', label);
  });
  assert.equal(g.done, c.phase_done, `${c.name}: phase completed`);
  if (c.exit !== undefined) {
    // PhaseManager.transition_to_phase(SCORING): the Fight phase's exit and Superior Creation.
    transition(g, Phase.SCORING);
    const d = digest(g);
    const got = { units: d.units, cp: d.cp, rng_counter: d.rng_counter, phase: d.phase };
    assert.equal(firstDiff(c.exit, got), '', `${c.name}: the exit to SCORING`);
  }
}

const CASES = GOLDENS.cases as Obj[];

// ── coverage: each case must still exercise its rule in Godot ──────────────────────────

const isUse = (s: Obj): boolean => s.action.type === 'USE_WINDOW_STRATAGEM';
/** A USE of the offer (stratagem id containing `key`) accepted. */
const usedOk = (st: Obj[], key: string): boolean => st.some((s) => isUse(s) && String(s.action.stratagem_id).includes(key) && s.success);
/** A USE of the offer without its choice (no context) refused. */
const refusedBare = (st: Obj[], key: string): boolean => st.some((s) => isUse(s) && String(s.action.stratagem_id).includes(key) && !s.success && s.action.context === undefined);
const panelOk = (st: Obj[], key: string, target: string, ok: boolean): boolean =>
  st.some((s) => s.action.type === 'USE_STRATAGEM' && String(s.action.stratagem_id).includes(key) && s.action.target_unit_id === target && s.success === ok);
/** The offer was in a window (on `target` when given). */
const offered = (c: Obj, key: string, target?: string): boolean =>
  [c.entry, ...(c.steps as Obj[]).map((s) => s.digest)].some((d) => ((d.window?.offers ?? []) as Obj[]).some((o) => String(o.stratagem_id).includes(key) && (target === undefined || (o.targets as string[]).includes(target))));
const typeOk = (st: Obj[], type: string, ok: boolean): boolean => st.some((s) => s.action.type === type && s.success === ok);
/**
 * The rule's name in the Godot evidence: the game-log lines, the dice-block strings, and the probes
 * (Godot's own Custodes rule queries for each attack, read just before its BATCH ran: the passive
 * rules print their sources instead of putting them in the dice blocks).
 */
const evidence = (c: Obj, text: string): boolean => [...(c.evidence?.log ?? []), ...(c.evidence?.dice_strings ?? []), ...(c.evidence?.probes ?? [])].some((x: string) => x.includes(text));
/** A flag seen on a unit after some step. */
const flagSeen = (c: Obj, uid: string, flag: string, value?: unknown): boolean =>
  (c.steps as Obj[]).some((s) => {
    const f = s.digest.units?.[uid]?.flags ?? {};
    return Object.prototype.hasOwnProperty.call(f, flag) && (value === undefined || JSON.stringify(f[flag]) === JSON.stringify(value));
  });
/** The unit of the first SELECT_FIGHTER after the accepted USE of `key`. */
const firstSelectAfterUse = (st: Obj[], key: string): string => {
  const i = st.findIndex((s) => isUse(s) && String(s.action.stratagem_id).includes(key) && s.success);
  return i < 0 ? '' : String(st.slice(i).find((s) => s.action.type === 'SELECT_FIGHTER')?.action.unit_id ?? '');
};
/** The first SELECT_FIGHTER of the phase picked a unit of `player`. */
const firstPicker = (st: Obj[]): number => Number(st.find((s) => s.action.type === 'SELECT_FIGHTER')?.action.player ?? 0);

type Check = (c: Obj, st: Obj[]) => boolean;
const STRAT = (key: string, extra: Check = () => true): Check => (c, st) => usedOk(st, key) && extra(c, st);
const EXPECT: { [name: string]: Check } = {
  blademastery_sustained: STRAT('anathema_blademastery', (c, st) => refusedBare(st, 'anathema_blademastery') && flagSeen(c, 'U_VIGILATORS_A', 'effect_sustained_hits_melee', true)),
  blademastery_lethal: STRAT('anathema_blademastery', (c, st) => refusedBare(st, 'anathema_blademastery') && flagSeen(c, 'U_VIGILATORS_A', 'effect_lethal_hits_melee', true)),
  blademastery_no_cp: (c, st) => !offered(c, 'anathema_blademastery') && st.some((s) => s.action.type === 'SELECT_FIGHTER' && s.action.unit_id === 'U_VIGILATORS_A'),
  duty_unto_death: STRAT('duty_unto_death', (c) => evidence(c, 'DUTY UNTO DEATH')),
  duty_unto_death_declined: (c, st) => offered(c, 'duty_unto_death', 'U_CUSTODIAN_GUARD_A') && !usedOk(st, 'duty_unto_death'),
  grim_responsibility: STRAT('grim_responsibility', (c) => flagSeen(c, 'U_VIGILATORS_A', 'cus11e_grim_responsibility', true)),
  shield_of_honour: STRAT('shield_of_honour', (c) => evidence(c, 'Shield of Honour')),
  shield_of_honour_declined: (c, st) => offered(c, 'shield_of_honour', 'U_CUSTODIAN_GUARD_A') && !usedOk(st, 'shield_of_honour') && !evidence(c, 'Shield of Honour ('),
  avenge_the_fallen: STRAT('avenge_the_fallen', (c) => flagSeen(c, 'U_CUSTODIAN_GUARD_A', 'cus11e_avenge_the_fallen', 2)),
  avenge_not_offered_full_strength: (c, st) => !offered(c, 'avenge_the_fallen') && st.some((s) => s.action.type === 'SELECT_FIGHTER' && s.action.unit_id === 'U_CUSTODIAN_GUARD_A') && evidence(c, "Companion's Watch"),
  emperors_domain: STRAT('emperors_domain', (c, st) => typeOk(st, 'CUS11E_SELECT_CONSOLIDATION_UNIT', true) && typeOk(st, 'CONSOLIDATE', true)),
  emperors_domain_declined: (c, st) => offered(c, 'emperors_domain', 'U_CUSTODIAN_GUARD_A') && !usedOk(st, 'emperors_domain') && typeOk(st, 'CONSOLIDATE', false),
  bearers_of_his_light: STRAT('bearers_of_his_light', (c) => evidence(c, 'Bearers of His Light')),
  slayers_of_nightmares: STRAT('slayers_of_nightmares', (c) => evidence(c, 'Slayers of Nightmares')),
  indomitable_guardians: STRAT('indomitable_guardians', (c, st) => flagSeen(c, 'U_CUSTODIAN_GUARD_A', 'cus11e_indomitable_guardians', true) && firstSelectAfterUse(st, 'indomitable_guardians') === 'U_CUSTODIAN_GUARD_A'),
  indomitable_guardians_declined: (c, st) => offered(c, 'indomitable_guardians', 'U_CUSTODIAN_GUARD_A') && !usedOk(st, 'indomitable_guardians'),
  lightning_wrath: STRAT('lightning_wrath', (c, st) => typeOk(st, 'CUS11E_SELECT_PILE_IN_UNIT', true) && typeOk(st, 'PILE_IN', true)),
  lightning_wrath_declined: (c, st) => offered(c, 'lightning_wrath', 'U_CUSTODIAN_GUARD_A') && !usedOk(st, 'lightning_wrath') && typeOk(st, 'PILE_IN', false),
  honoured_interred: (c, st) => panelOk(st, 'honoured_interred', 'U_CUSTODIAN_GUARD_A', false) && panelOk(st, 'honoured_interred', 'U_CONTEMPTOR_A', true) && evidence(c, 'Honoured Interred'),
  vigil_unending: STRAT('vigil_unending', (c) => flagSeen(c, 'U_ALLARUS_CUSTODIANS_A', 'cus11e_vigil_unending')),
  // (The -1 AP marker ends when the Boyz have attacked, inside the same BATCH action: the game log is the evidence.)
  in_auramite_clad_gott: STRAT('guardians_of_the_throne_in_auramite_clad', (c) => evidence(c, 'IN AURAMITE CLAD')),
  in_auramite_clad_ec: STRAT('chosen_in_auramite_clad', (c) => evidence(c, 'IN AURAMITE CLAD')),
  superhuman_focus_gott: STRAT('superhuman_focus'),
  gilded_champion: (c, st) => panelOk(st, 'gilded_champion', 'U_CUSTODIAN_GUARD_A', false) && panelOk(st, 'gilded_champion', 'U_TRAJANN_A', true),
  katah_dacatarai: STRAT('cus11e_katah_dacatarai', (c) => evidence(c, 'Dacatarai')),
  katah_kaptaris: STRAT('cus11e_katah_kaptaris', (c) => evidence(c, 'Kaptaris')),
  katah_rendax: STRAT('cus11e_katah_rendax', (c) => flagSeen(c, 'U_BLADE_CHAMPION_A', 'cus11e_katah_rendax', true)),
  katah_master_of_katahs: STRAT('cus11e_katah_kaptaris', (c, st) => refusedBare(st, 'cus11e_katah_kaptaris') && flagSeen(c, 'U_SHIELD_CAPTAIN_A', 'cus11e_master_of_katahs_round')),
  favoured_dacatarai_dread_host: STRAT('cus11e_katah_dacatarai', (c, st) => st.some((s) => s.action.type === 'PILE_IN' && s.action.unit_id === 'U_BOYZ_B' && !s.success)),
  dacatarai_not_favoured_control: STRAT('cus11e_katah_dacatarai', (c, st) => st.some((s) => s.action.type === 'PILE_IN' && s.action.unit_id === 'U_BOYZ_B' && s.success)),
  favoured_kaptaris_shadowkeepers: STRAT('cus11e_katah_kaptaris', (c, st) => refusedBare(st, 'cus11e_katah_kaptaris') && evidence(c, 'Shadowkeepers')),
  favoured_rendax_emperors_chosen: STRAT('cus11e_katah_rendax', (c, st) => refusedBare(st, 'cus11e_katah_rendax') && evidence(c, "Emperor's Chosen")),
  martial_mastery_sustained: STRAT('cus11e_rule_martial_mastery', (c, st) => refusedBare(st, 'cus11e_rule_martial_mastery') && flagSeen(c, 'U_CUSTODIAN_GUARD_A', 'cus11e_martial_mastery', 'sustained')),
  martial_mastery_lethal: STRAT('cus11e_rule_martial_mastery', (c, st) => refusedBare(st, 'cus11e_rule_martial_mastery') && flagSeen(c, 'U_BLADE_CHAMPION_A', 'cus11e_martial_mastery', 'lethal')),
  heralds_of_the_throne_fights_first: (c, st) => firstPicker(st) === 1,
  fights_first_control_gott: (c, st) => firstPicker(st) === 2,
  wardens_of_the_dark_cells: (c) => evidence(c, 'Wardens of the Dark Cells'),
  assemblage_of_might: (c) => evidence(c, 'Assemblage of Might'),
  on_gilded_wings: STRAT('cus11e_rule_on_gilded_wings', (c) => flagSeen(c, 'U_ALLARUS_CUSTODIANS_A', 'repositioned_to_reserves', true)),
  moritoi_ancients: (c) => evidence(c, 'Moritoi Ancients'),
  magna_imperator: (c) => evidence(c, 'Magna Imperator'),
  deft_parry: (c) => evidence(c, 'Deft Parry'),
  slayer_of_tyrants: (c) => evidence(c, 'Slayer of Tyrants'),
  impenetrable_defence: (c) => evidence(c, 'Impenetrable Defence'),
  ability_quicksilver_execution: (c) => evidence(c, 'Quicksilver Execution'),
  ability_death_blow: (c) => evidence(c, 'Death Blow'),
  ability_dread_foe: (c) => evidence(c, 'Dread Foe'),
  ability_reap_a_terrible_tally: (c) => evidence(c, 'Reap a Terrible Tally'),
  ability_stand_vigil: (c) => evidence(c, 'Stand Vigil'),
  moment_shackle_attacks_captain_general: STRAT('cus11e_ab_moment_shackle', (c, st) => refusedBare(st, 'cus11e_ab_moment_shackle') && evidence(c, 'Moment Shackle') && evidence(c, 'Captain-General')),
  moment_shackle_invuln: STRAT('cus11e_ab_moment_shackle', (c, st) => refusedBare(st, 'cus11e_ab_moment_shackle') && flagSeen(c, 'U_TRAJANN_A', 'cus11e_ab_moment_shackle', 'invuln')),
  sword_of_the_throne: STRAT('cus11e_ab_sword_of_the_throne', (c, st) => refusedBare(st, 'cus11e_ab_sword_of_the_throne') && evidence(c, 'Sword of the Throne')),
  neutronium_cascade_mine: STRAT('cus11e_ab_neutronium_cascade_mine', (c, st) => refusedBare(st, 'cus11e_ab_neutronium_cascade_mine')),
  take_wing: STRAT('cus11e_ab_take_wing', (c) => flagSeen(c, 'U_ALLARUS_CUSTODIANS_A', 'repositioned_to_reserves', true)),
  infernus_firebombs: STRAT('cus11e_ab_infernus_firebombs', (c, st) => refusedBare(st, 'cus11e_ab_infernus_firebombs')),
  ability_living_fortress: (c) => evidence(c, 'Living Fortress'),
  ability_unyielding_ancient: (c) => evidence(c, 'Unyielding Ancient'),
  praesidium_shield: (c) => evidence(c, 'Praesidium Shield'),
  bane_of_abominations: (c) => evidence(c, 'Bane of Abominations'),
  eagles_eye: STRAT('cus11e_rule_enh_eagles_eye', (c) => flagSeen(c, 'U_SHIELD_CAPTAIN_A', 'cus11e_eagles_eye_used', true)),
  flawless_bladework: (c) => evidence(c, 'Flawless Bladework'),
  auric_exemplar: (c) => evidence(c, 'Auric Exemplar'),
  hall_of_armouries: (c) => evidence(c, 'From the Hall of Armouries'),
  radiant_mantle: (c) => evidence(c, 'Radiant Mantle'),
  edge_of_the_blade: (c) => evidence(c, 'Edge of the Blade'),
  unstoppable_destroyer_pile_in: (c, st) => typeOk(st, 'PILE_IN', true),
  pile_in_cap_control: (c, st) => typeOk(st, 'PILE_IN', false),
  unstoppable_destroyer_consolidate: (c, st) => typeOk(st, 'CONSOLIDATE', true) && st.some((s) => s.action.chosen_mode === 'objective'),
  superior_creation: (c) => evidence(c, 'SUPERIOR CREATION') && c.exit !== undefined && (c.steps as Obj[]).some((s) => s.digest.units.U_BLADE_CHAMPION_A.models[0].alive === false),
  fight_exit_expiry: (c, st) => usedOk(st, 'cus11e_katah_dacatarai') && usedOk(st, 'shield_of_honour') && usedOk(st, 'cus11e_rule_martial_mastery') && c.exit !== undefined
    && !('cus11e_katah_dacatarai' in c.exit.units.U_CUSTODIAN_GUARD_A.flags) && !('cus11e_martial_mastery' in c.exit.units.U_CUSTODIAN_GUARD_A.flags),
  aegis_of_the_emperor: (c) => evidence(c, 'Aegis of the Emperor') && evidence(c, 'feel_no_pain'),
  daughters_of_the_abyss: (c) => evidence(c, 'Daughters of the Abyss') && evidence(c, 'feel_no_pain'),
  psychic_null_aura: (c) => evidence(c, 'FNP 5+ vs psychic') && evidence(c, 'feel_no_pain'),
  blinding_light_melee: (c) => evidence(c, 'Blinding Light'),
  genalchemic_warding: (c) => evidence(c, 'feel_no_pain') || evidence(c, 'Feel No Pain'),
  memento_moritoi: (c) => evidence(c, 'Memento Moritoi'),
  augury_uplink: (c) => evidence(c, 'feel_no_pain') || evidence(c, 'Feel No Pain'),
  oblivion_knight: (c) => evidence(c, 'Oblivion Knight'),
  emperors_light: (c, st) => st.some((s) => s.action.type === 'BATCH_FIGHT_ACTIONS' && s.action.sub_actions?.[0]?.weapon_id === "Emperor's Light" && s.success),
  pareldors_caducatrix: STRAT('cus11e_rule_enh_caducatrix', (c) => flagSeen(c, 'U_BLADE_CHAMPION_A', 'cus11e_caducatrix_used', true)),
  inspirational_exemplar: STRAT('cus11e_rule_enh_inspirational_exemplar', (c) => flagSeen(c, 'U_CUSTODIAN_GUARD_A', 'battle_shocked', false)),
  counter_offensive: (c, st) => typeOk(st, 'USE_COUNTER_OFFENSIVE', true),
  epic_challenge: (c, st) => typeOk(st, 'USE_EPIC_CHALLENGE', true),
};

test('the Godot Custodes fight goldens are present and from a clean tree', () => {
  assert.equal(GOLDENS.header?.format, 'w40k-fight-custodes-goldens');
  assert.ok(!String(GOLDENS.header?.git_commit ?? '').endsWith('-dirty'), String(GOLDENS.header?.git_commit));
  assert.ok(CASES.length >= Object.keys(EXPECT).length, `${CASES.length} cases`);
});

test('every golden case exercises its rule (Godot ran it) and every expected case is in the golden', () => {
  const names = new Set(CASES.map((c) => String(c.name)));
  const bad: string[] = [];
  for (const name of Object.keys(EXPECT)) if (!names.has(name)) bad.push(`case ${name} missing from the golden`);
  for (const c of CASES) {
    const check = EXPECT[String(c.name)];
    if (check === undefined) bad.push(`no expectation for case ${c.name}`);
    else if (!check(c, c.steps as Obj[])) bad.push(`${c.name}: the golden does not exercise its rule`);
    if (c.phase_done !== true) bad.push(`${c.name}: the Fight phase did not complete in Godot`);
  }
  assert.deepEqual(bad, []);
});

// Known engine mismatches (reported with diagnosis + proposed fix; the oracle's session does not
// change the engine). Each is pinned: the case must still fail at that step with that first difference.
// Once the engine fix lands the case passes, this pin fails, and the entry is dropped.
const KNOWN: { [name: string]: { id: string; at: string; diff: string } } = {
  // (M-1, the kill scan after USE / DECLINE_WINDOW_STRATAGEM, fixed in phases/fight/index.ts: slayer_of_tyrants,
  // neutronium_cascade_mine and vigil_unending now replay exactly.)
};

for (const c of CASES) {
  const known = KNOWN[String(c.name)];
  test(`Godot Custodes FightPhase golden: ${String(c.name)} (${(c.steps as unknown[]).length} actions)${known === undefined ? '' : ` [known ${known.id}]`}`, () => {
    if (known === undefined) {
      runCase(c);
      return;
    }
    let got = 'no difference (the engine fix landed: drop the KNOWN entry)';
    try {
      runCase(c);
    } catch (e) {
      const err = e as { message?: string; actual?: unknown };
      got = `${String(err.message).split('\n')[0]} | ${String(err.actual)}`;
    }
    assert.equal(got, `${known.at} | ${known.diff}`, `${c.name}: known mismatch ${known.id}`);
  });
}
