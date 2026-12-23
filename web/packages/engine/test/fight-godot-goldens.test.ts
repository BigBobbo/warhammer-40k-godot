// Fight phase oracle (fight parity audit, .llm/fight-parity-audit.md): the goldens of
// 40k/tools/parity/export_fight_goldens.gd, Godot's real FightPhase on the Orks / Custodes
// test saves (test/fixtures/godot-fight-goldens.json.gz). Per case the engine does what the
// exporter did, from the same save:
//   - usage reset, 6 CP each, the test seed;
//   - COMMAND entry, the case's data-only prep, FIGHT entry. Phase completion is held like the
//     exporter's (PhaseManager._on_phase_completed disconnected); the fight handler's own
//     completionHold (the Custodes phase_end window) still runs first, as the exporter calls
//     cus11e_open_phase_end_window.
// Then it dispatches every action Godot ran, in order. After the entry and after each action it
// compares Godot's digest:
//   - every unit's models (alive, current_wounds, position) and flags;
//   - CP, the pending stratagem window (id, player, offers + targets);
//   - the FightPhase members the flow turns on;
//   - the dice_log contexts added, the RNG test-seed counter, phase completion;
//   - the action's success.
// The APPLY_MELEE_SAVES case (audit E-1) applies Godot's own 11e overlay summary (with a save
// Command Re-roll) to the members Godot poked.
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
import { FIGHT_DEFAULT } from '../src/phases/state.generated.ts';
import { fightAvailableActionsFor } from '../src/phases/fight/index.ts';
import { EPIC_PENDING } from '../src/phases/fight/flow.ts';

type Obj = { [k: string]: any };

const PX = 40.0;
const HOLD = 'test_no_phase_advance';
const SAVES = new URL('../../../../40k/tests/saves/', import.meta.url);
const GOLDENS = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-fight-goldens.json.gz', import.meta.url))).toString('utf8')) as Obj;

interface Game {
  ctx: EngineContext;
  state: State;
  done: boolean;
  diceSeen: number;
  last: DispatchResult | null;
}

/** The fight handler with PhaseManager._on_phase_completed disconnected, after its own completionHold (phase_end window). */
function heldRegistry(): PhaseRegistry {
  return new PhaseRegistry(PORTED_PHASE_HANDLERS.map((h): PhaseHandler => (h.phase !== Phase.FIGHT ? h : { ...h, completionHold: (c, s, tx) => h.completionHold?.(c, s, tx) ?? HOLD })));
}

function note(g: Game, r: Pick<DispatchResult, 'events'>): void {
  for (const e of r.events as Obj[]) if (e.type === 'phase_completion_held' && e.reason === HOLD && e.phase === Phase.FIGHT) g.done = true;
}

function game(fixtureOrState: string | State, seed: number): Game {
  let state: State;
  if (typeof fixtureOrState === 'string') {
    const r = loadSave(readFileSync(fileURLToPath(new URL(`${fixtureOrState}.w40ksave`, SAVES))), { codec: nodeGzipCodec });
    assert.ok(r.ok, `fixture ${fixtureOrState} loads`);
    state = r.state as State;
  } else {
    state = fixtureOrState;
  }
  const ctx = engineContextFor({ initialState: state }, {
    registry: heldRegistry(),
    seats: { isAi: () => false, networked: false },
    seeds: new SeedSource({ testModeSeed: seed, counter: 0 }),
    settings: { autoAllocateWounds: true },
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  });
  return { ctx, state, done: false, diceSeen: 0, last: null };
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

/** export_fight_goldens.gd _apply_prep: the same data-only writes. */
function applyPrep(g: Game, prep: Obj): void {
  const s = g.state as Obj;
  for (const [p, det] of Object.entries<string>(prep.detachments ?? {})) {
    s.factions[p].detachment = det;
    applyStateChanges(g.state, loadAllFactionStratagemsDiffs(g.ctx, g.state));
  }
  for (const [uid, spec] of Object.entries<Obj>(prep.place ?? {})) {
    const models: Obj[] = s.units[uid].models ?? [];
    const n = spec.n ?? models.length;
    for (let i = 0; i < models.length; i++) {
      if (i < n) models[i].position = { x: (Number(spec.x) + i * Number(spec.dx ?? 1.0)) * PX, y: (Number(spec.y) + i * Number(spec.dy ?? 0.0)) * PX };
    }
  }
  for (const [uid, f] of Object.entries<Obj>(prep.flags ?? {})) {
    const flags = s.units[uid].flags ?? {};
    Object.assign(flags, f);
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
  const ctl = prep.objective_control ?? {};
  if (Object.keys(ctl).length > 0) {
    s.mission_manager ??= {};
    s.mission_manager.objective_control_state ??= {};
    for (const [oid, p] of Object.entries<number>(ctl)) s.mission_manager.objective_control_state[oid] = p;
  }
  for (const [uid, names] of Object.entries<string[]>(prep.abilities ?? {})) {
    const abs: unknown[] = s.units[uid].meta.abilities ?? [];
    for (const name of names) abs.push({ name, type: 'Datasheet', description: '' });
    s.units[uid].meta.abilities = abs;
  }
  bumpStateEpoch(g.state); // direct writes, like Godot's (core/epoch.ts)
}

/** export_fight_goldens.gd _digest, on the engine's state. */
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
  const dice = log.slice(g.diceSeen).map((d) => (d !== null && typeof d === 'object' ? String(d.context ?? '') : ''));
  g.diceSeen = log.length;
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
      pile_in_step_11e: Number(L.pile_in_step_11e ?? 0),
      consolidation_step_11e: Number(L.consolidation_step_11e ?? 0),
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
  if (typeof godot === 'number' && typeof engine === 'number' && godot === engine) return '';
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
  const entry = firstDiff(c.entry, digest(g));
  assert.equal(entry, '', `${c.name}: FIGHT entry`);
  (c.steps as Obj[]).forEach((step, i) => {
    const r = dispatch(g.ctx, g.state, structuredClone(step.action) as Action);
    g.last = r;
    note(g, r);
    const label = `${c.name} step ${i} ${String(step.action.type)}`;
    assert.equal(r.success, step.success, `${label}: success (godot error ${JSON.stringify(step.error)}, engine ${JSON.stringify(r.error ?? r.errors)})`);
    assert.equal(firstDiff(step.digest, digest(g)), '', label);
    // FightPhase.get_available_actions after the step (cases that record it, e.g. Z4-10).
    // While a COUNTER-OFFENSIVE / EPIC CHALLENGE offer is open the engine lists its answers (Godot's modal
    // dialogs, see phases/fight/actions.ts): the lists are compared everywhere else.
    const fl = (g.state.phase_state?.fight ?? {}) as Obj;
    const modal = fl.awaiting_counter_offensive === true || fl[EPIC_PENDING] !== undefined;
    if (Array.isArray(step.available) && !modal) {
      const av = fightAvailableActionsFor(g.ctx, g.state).map((a) => ({ type: String(a.type ?? ''), unit_id: String(a.unit_id ?? ''), player: a.player ?? null }));
      assert.equal(firstDiff(step.available, av, 'available'), '', `${label}: get_available_actions`);
    }
  });
  assert.equal(g.done, c.phase_done, `${c.name}: phase completed`);
}

const CASES = (GOLDENS.cases as Obj[]).filter((c) => c.kind !== 'members');

test('the Godot fight goldens are present and from a clean tree', () => {
  assert.equal(GOLDENS.header?.format, 'w40k-fight-goldens');
  assert.ok(!String(GOLDENS.header?.git_commit ?? '').endsWith('-dirty'), String(GOLDENS.header?.git_commit));
  assert.ok(CASES.length >= 10, `${CASES.length} cases`);
});

// Each case must still exercise what it exists for (a regenerated golden cannot silently lose it).
const EXPECT: { [name: string]: (steps: Obj[]) => boolean } = {
  tatd_fight_on_death: (st) => usedOk(st, 'too_arrogant_to_die'),
  oinb_fight_on_death: (st) => usedOk(st, 'orks_is_never_beaten'),
  infested_war_zone: (st) => usedOk(st, 'infested_war_zone'),
  flyin_headbutt: (st) => usedOk(st, 'flyin_headbutt') && refusedUse(st, 'flyin_headbutt'),
  victory_before_death: (st) => usedOk(st, 'victory_before_death') && refusedUse(st, 'victory_before_death'),
  superhuman_focus: (st) => usedOk(st, 'superhuman_focus'),
  // Z4-10 (GODOT DEFECT Y6-9): ASSIGN_ATTACKS accepted while the hits are paused after ROLL_DICE; the stale
  // assignment keeps CONFIRM_AND_RESOLVE_ATTACKS listed after the activation, where it is refused.
  late_assign_after_roll_dice: (st) => {
    const i = st.findIndex((s) => s.action.type === 'ROLL_DICE');
    const late = st.findIndex((s, k) => k > i && s.action.type === 'ASSIGN_ATTACKS');
    const refused = st.find((s, k) => k > late && s.action.type === 'CONFIRM_AND_RESOLVE_ATTACKS' && !s.success);
    return i >= 0 && late > i && st[late].success === true && refused !== undefined && String(refused.error).includes('No active fighter selected')
      && (refused.available as Obj[]).some((a) => a.type === 'CONFIRM_AND_RESOLVE_ATTACKS');
  },
  sweeping_advance: (st) => typeOk(st, 'SWEEPING_ADVANCE', true) && typeOk(st, 'SWEEPING_ADVANCE', false),
  sweeping_advance_declined: (st) => typeOk(st, 'DECLINE_SWEEPING_ADVANCE', true),
  acrobatic_escape: (st) => typeOk(st, 'ACROBATIC_ESCAPE', true) && typeOk(st, 'ACROBATIC_ESCAPE', false),
  acrobatic_escape_declined: (st) => typeOk(st, 'DECLINE_ACROBATIC_ESCAPE', true),
};
const usedOk = (st: Obj[], key: string): boolean => st.some((s) => s.action.type === 'USE_WINDOW_STRATAGEM' && String(s.action.stratagem_id).includes(key) && s.success);
const refusedUse = (st: Obj[], key: string): boolean => st.some((s) => s.action.type === 'USE_WINDOW_STRATAGEM' && String(s.action.stratagem_id).includes(key) && !s.success);
const typeOk = (st: Obj[], type: string, ok: boolean): boolean => st.some((s) => s.action.type === type && s.success === ok);

test('every golden case exercises its feature (Godot ran it)', () => {
  for (const c of CASES) {
    const check = EXPECT[String(c.name)];
    assert.ok(check !== undefined, `no expectation for case ${c.name}`);
    assert.ok(check(c.steps as Obj[]), `${c.name}: the golden does not exercise its feature`);
    assert.equal(c.phase_done, true, `${c.name}: the Fight phase completed in Godot`);
  }
});

for (const c of CASES) {
  test(`Godot FightPhase golden: ${String(c.name)} (${(c.steps as unknown[]).length} actions)`, () => runCase(c));
}

test('Godot FightPhase golden: APPLY_MELEE_SAVES with the 11e overlay summary and its save Command Re-roll (E-1)', () => {
  const c = (GOLDENS.cases as Obj[]).find((x) => x.kind === 'members')!;
  const g = game(structuredClone(c.initial) as State, 4242);
  const s = g.state as Obj;
  // Godot's test FightPhase is never entered (no enter_phase: sequencer_11e null): the default members.
  s.meta.phase = Phase.FIGHT;
  const L = structuredClone(FIGHT_DEFAULT) as Obj;
  for (const [k, v] of Object.entries<unknown>(c.members)) L[k] = structuredClone(v);
  s.phase_state = { ...(s.phase_state ?? {}), fight: L };
  g.diceSeen = (L.dice_log ?? []).length;
  const r = dispatch(g.ctx, g.state, structuredClone(c.action) as Action);
  assert.equal(r.success, c.success, String(r.error ?? ''));
  const d = digest(g);
  const want = c.digest as Obj;
  assert.deepEqual(d.cp, want.cp, 'CP (the save Command Re-roll paid by the defender)');
  assert.deepEqual(d.units.U_BOYZ.models, want.units.U_BOYZ.models, "the defender's chosen casualties");
  assert.deepEqual(d.dice, want.dice, 'the normalized save dice');
  assert.deepEqual(d.members.awaiting_melee_saves, want.members.awaiting_melee_saves);
  assert.deepEqual(d.units.U_KOMMANDOS.flags, want.units.U_KOMMANDOS.flags, 'the activation finished (has_fought)');
});
