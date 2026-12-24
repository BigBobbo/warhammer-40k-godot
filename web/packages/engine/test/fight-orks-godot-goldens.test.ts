// Fight phase oracle for the Codex: Orks (11e) rule effects (fight parity audit,
// .llm/fight-parity-audit.md §4): the goldens of 40k/tools/parity/export_fight_orks_goldens.gd,
// Godot's real FightPhase on the Orks test save (test/fixtures/godot-fight-orks-goldens.json.gz).
// The G-FIGHT harness (fight-godot-goldens.test.ts) extended to every Orks Fight-phase rule:
// the FIGHT-group codex stratagems, the Fight-phase windowed datasheet abilities, the passive
// melee datasheet abilities, the detachment rules, the army rule (Waaagh!), the melee
// enhancements, and Counter-Offensive / Epic Challenge with Ork units.
// Per case the engine does what the exporter did, from the same save:
//   - usage reset, 6 CP each, the case's test seed;
//   - COMMAND entry, the case's data-only prep, FIGHT entry. Phase completion is held like the
//     exporter's (PhaseManager._on_phase_completed disconnected); the fight handler's own
//     completionHold (the Custodes phase_end window) still runs first, as the exporter calls
//     cus11e_open_phase_end_window.
// Then it dispatches every action Godot ran, in order. After the entry and after each action it
// compares Godot's digest:
//   - every unit's models (alive, current_wounds, position), flags, status, embarked_in;
//   - CP, the active player, the pending stratagem window (id, player, offers + targets);
//   - the FightPhase members the flow turns on;
//   - the dice blocks of the action's result and the dice_log blocks added (context, rolls,
//     successes, attack count, critical hits, sustained bonus hits, threshold);
//   - the RNG test-seed counter, phase completion, the action's success.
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
const GOLDENS = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-fight-orks-goldens.json.gz', import.meta.url))).toString('utf8')) as Obj;
const DICE_KEYS: string[] = GOLDENS.header?.dice_keys ?? [];

interface Game {
  ctx: EngineContext;
  state: State;
  done: boolean;
  diceSeen: number;
}

/** The fight handler with PhaseManager._on_phase_completed disconnected, after its own completionHold (phase_end window). */
function heldRegistry(): PhaseRegistry {
  return new PhaseRegistry(PORTED_PHASE_HANDLERS.map((h): PhaseHandler => (h.phase !== Phase.FIGHT ? h : { ...h, completionHold: (c, s, tx) => h.completionHold?.(c, s, tx) ?? HOLD })));
}

function note(g: Game, r: Pick<DispatchResult, 'events'>): void {
  for (const e of r.events as Obj[]) if (e.type === 'phase_completion_held' && e.reason === HOLD && e.phase === Phase.FIGHT) g.done = true;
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

function placeModels(s: Obj, uid: string, spec: Obj): void {
  const models: Obj[] = s.units[uid].models ?? [];
  const from = Number(spec.from ?? 0);
  const n = spec.n ?? models.length;
  for (let i = from; i < models.length; i++) {
    const k = i - from;
    if (k < n) models[i].position = { x: (Number(spec.x) + k * Number(spec.dx ?? 1.0)) * PX, y: (Number(spec.y) + k * Number(spec.dy ?? 0.0)) * PX };
  }
}

/** export_fight_orks_goldens.gd _apply_prep: the same data-only writes, in the same order. */
function applyPrep(g: Game, prep: Obj): void {
  const s = g.state as Obj;
  for (const [p, det] of Object.entries<string>(prep.detachments ?? {})) {
    s.factions[p].detachment = det;
    applyStateChanges(g.state, loadAllFactionStratagemsDiffs(g.ctx, g.state));
  }
  for (const [uid, spec] of Object.entries<Obj>(prep.place ?? {})) placeModels(s, uid, spec);
  for (const [uid, spec] of Object.entries<Obj>(prep.place2 ?? {})) placeModels(s, uid, spec);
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
  for (const [p, cp] of Object.entries<number>(prep.cp ?? {})) s.players[p].cp = cp;
  if (prep.active_player !== undefined) s.meta.active_player = Number(prep.active_player);
  bumpStateEpoch(g.state); // direct writes, like Godot's (core/epoch.ts)
}

/** export_fight_orks_goldens.gd _dice_rows: the DICE_KEYS of each dice block. */
function diceRows(blocks: unknown): Obj[] {
  if (!Array.isArray(blocks)) return [];
  return blocks.map((d) => {
    const row: Obj = {};
    for (const k of DICE_KEYS) row[k] = d !== null && typeof d === 'object' ? ((d as Obj)[k] ?? null) : null;
    return row;
  });
}

/** export_fight_orks_goldens.gd _digest, on the engine's state. */
function digest(g: Game): Obj {
  const s = g.state as Obj;
  const units: Obj = {};
  for (const [uid, u] of Object.entries<Obj>(s.units)) {
    units[uid] = {
      models: (u.models ?? []).map((m: Obj) => ({ alive: m.alive ?? true, current_wounds: m.current_wounds ?? null, position: m.position ?? null })),
      flags: u.flags ?? {},
      status: Number(u.status ?? 0),
      embarked_in: u.embarked_in ?? null,
    };
  }
  let window: Obj = {};
  if (hasPendingStratagemWindow(g.state)) {
    const pend = getPendingStratagemWindow(g.state) as Obj;
    window = { window_id: String(pend.window_id ?? ''), player: Number(pend.player ?? 0), offers: ((pend.offers ?? []) as Obj[]).map((o) => ({ stratagem_id: String(o.stratagem_id ?? ''), targets: ((o.targets ?? []) as Obj[]).map((t) => String(t.unit_id ?? '')) })) };
  }
  const L = (s.phase_state?.fight ?? {}) as FightLocal & Obj;
  const log: Obj[] = (L.dice_log ?? []) as Obj[];
  const dice = diceRows(log.slice(g.diceSeen));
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
      awaiting_counter_offensive: !!L.awaiting_counter_offensive,
      pile_in_step_11e: Number(L.pile_in_step_11e ?? 0),
      consolidation_step_11e: Number(L.consolidation_step_11e ?? 0),
    },
    dice,
    rng_counter: g.ctx.seeds.counter,
    phase_done: g.done,
    phase: Number(s.meta.phase),
    active_player: Number(s.meta.active_player ?? 0),
  };
}

/** The first difference between Godot's value and the engine's (path: godot vs engine), or ''. */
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
  assert.equal(firstDiff(c.entry, digest(g)), '', `${c.name}: FIGHT entry`);
  (c.steps as Obj[]).forEach((step, i) => {
    const r = dispatch(g.ctx, g.state, structuredClone(step.action) as Action);
    note(g, r);
    const label = `${c.name} step ${i} ${String(step.action.type)}`;
    assert.equal(r.success, step.success, `${label}: success (godot error ${JSON.stringify(step.error)}, engine ${JSON.stringify(r.error ?? r.errors)})`);
    assert.equal(firstDiff(step.result_dice, diceRows((r.result as Obj | undefined)?.dice), 'result_dice'), '', label);
    assert.equal(firstDiff(step.digest, digest(g)), '', label);
  });
  assert.equal(g.done, c.phase_done, `${c.name}: phase completed`);
}

const CASES = GOLDENS.cases as Obj[];

test('the Godot Orks fight goldens are present and from a clean tree', () => {
  assert.equal(GOLDENS.header?.format, 'w40k-fight-orks-goldens');
  assert.ok(!String(GOLDENS.header?.git_commit ?? '').endsWith('-dirty'), String(GOLDENS.header?.git_commit));
  assert.ok(CASES.length >= 40, `${CASES.length} cases`);
  assert.ok(DICE_KEYS.includes('rolls_raw'), 'dice keys recorded');
});

// ── what each case must still exercise (a regenerated golden cannot silently lose it) ──
const steps = (c: Obj): Obj[] => c.steps as Obj[];
const used = (st: Obj[], key: string): boolean => st.some((s) => String(s.action.type).startsWith('USE_') && String(s.action.stratagem_id ?? s.action.type).includes(key) && s.success);
const refused = (st: Obj[], key: string): boolean => st.some((s) => s.action.type === 'USE_WINDOW_STRATAGEM' && String(s.action.stratagem_id).includes(key) && !s.success);
const offered = (st: Obj[], key: string): boolean => st.some((s) => ((s.digest.window.offers ?? []) as Obj[]).some((o) => String(o.stratagem_id).includes(key)));
const flagSeen = (st: Obj[], uid: string, flag: string, value?: unknown): boolean =>
  st.some((s) => {
    const v = s.digest.units[uid]?.flags?.[flag];
    return value === undefined ? v !== undefined && v !== false && !(Array.isArray(v) && v.length === 0) : JSON.stringify(v) === JSON.stringify(value);
  });
const byName = (name: string): Obj => {
  const c = CASES.find((x) => x.name === name);
  assert.ok(c !== undefined, `case ${name}`);
  return c;
};
/** The step index of the first successful BATCH the unit leads (-1 if it never attacked). */
const batchAt = (name: string, uid: string): number => steps(byName(name)).findIndex((s) => s.action.type === 'BATCH_FIGHT_ACTIONS' && s.success && s.action.sub_actions[0]?.unit_id === uid);
/** The hit / wound / save blocks of the unit's first attack batch (a batch held by a window resolves on its answer). */
const blocks = (name: string, uid: string): Obj[] => {
  const st = steps(byName(name));
  const i = batchAt(name, uid);
  if (i < 0) return [];
  const rd = (st[i].result_dice as Obj[]).length > 0 ? st[i].result_dice : (st[i + 1]?.result_dice ?? []);
  return (rd as Obj[]).filter((d) => ['hit_roll_melee', 'wound_roll_melee', 'save'].includes(String(d.context)));
};
const nth = (bl: Obj[], ctx: string, n = 0): Obj => bl.filter((d) => d.context === ctx)[n] ?? {};
const woundDice = (name: string, uid: string): number => (nth(blocks(name, uid), 'wound_roll_melee').rolls_raw ?? []).length;
const hitOf = (name: string, uid: string, key: string, n = 0): number => Number(nth(blocks(name, uid), 'hit_roll_melee', n)[key] ?? -1);
const lastDigest = (name: string): Obj => steps(byName(name)).at(-1)!.digest;

const EXPECT: { [name: string]: (st: Obj[]) => boolean } = {
  // FIGHT-group stratagems
  hit_em_harder: (st) => used(st, 'hit_em_harder') && flagSeen(st, 'U_BOYZ_B', 'effect_lethal_hits_melee') && woundDice('hit_em_harder', 'U_BOYZ_B') < woundDice('get_stuck_in', 'U_BOYZ_B'),
  hit_em_harder_no_cp: (st) => !offered(st, 'hit_em_harder') && !used(st, 'hit_em_harder'),
  mow_em_down: (st) => used(st, 'mow_em_down') && flagSeen(st, 'U_BATTLEWAGON_A', 'ork11e_mow_em_down') && hitOf('mow_em_down', 'U_BATTLEWAGON_A', 'total_attacks') > hitOf('mow_em_down_not_charged', 'U_BATTLEWAGON_A', 'total_attacks'),
  mow_em_down_not_charged: (st) => !offered(st, 'mow_em_down'),
  unbridled_carnage: (st) => used(st, 'unbridled_carnage') && flagSeen(st, 'U_BOYZ_B', 'ork11e_plus_attacks_melee') && hitOf('unbridled_carnage', 'U_BOYZ_B', 'total_attacks') > hitOf('mob_handed_brutality', 'U_BOYZ_B', 'total_attacks'),
  unbridled_carnage_not_charged: (st) => !offered(st, 'unbridled_carnage'),
  armed_to_da_teef: (st) => used(st, 'armed_to_da_teef') && flagSeen(st, 'U_MEGANOBZ_A', 'effect_reroll_hits', 'ones'),
  armed_to_da_teef_riled: (st) => used(st, 'armed_to_da_teef') && flagSeen(st, 'U_MEGANOBZ_A', 'effect_reroll_hits', 'all'),
  armed_to_da_teef_riled_non_crit: (st) => used(st, 'armed_to_da_teef') && flagSeen(st, 'U_MEGANOBZ_A', 'effect_reroll_hits', 'non_crit'),
  crazed_rampage: (st) => used(st, 'crazed_rampage') && flagSeen(st, 'U_DEFF_DREAD_A', 'ork11e_fod_pending') && batchAt('crazed_rampage', 'U_DEFF_DREAD_A') >= 0,
  crazed_rampage_declined: (st) => offered(st, 'crazed_rampage') && !used(st, 'crazed_rampage') && batchAt('crazed_rampage_declined', 'U_DEFF_DREAD_A') < 0,
  keep_it_runnin: (st) => used(st, 'keep_it_runnin') && refused(st, 'keep_it_runnin') && st.some((s) => s.digest.units.U_BOYZ_B.embarked_in !== null && s.digest.units.U_WARBOSS_A.embarked_in !== null),
  keep_it_runnin_not_eligible: (st) => !offered(st, 'keep_it_runnin'),
  instinctive_hunters: (st) => used(st, 'instinctive_hunters') && flagSeen(st, 'U_BEAST_SNAGGA_BOYZ_A', 'repositioned_to_reserves'),
  instinctive_hunters_own_turn: (st) => !offered(st, 'instinctive_hunters'),
  oinb_declined: (st) => offered(st, 'orks_is_never_beaten') && !used(st, 'orks_is_never_beaten'),
  // BREAKIN' HEADS on a unit battle-shocked in the Fight phase (Warpath psychic roll of 1)
  warpath_battle_shocked_breakin_heads: (st) => used(st, 'warpath') && used(st, 'breakin_heads') && flagSeen(st, 'U_BOYZ_B', 'battle_shocked', true),
  // Warphead (enhancement): the same Warpath roll of 1 re-rolled: the Boyz are not battle-shocked
  warphead_warpath_reroll: (st) => used(st, 'warpath') && !flagSeen(st, 'U_BOYZ_B', 'battle_shocked', true) && flagSeen(st, 'U_WARBOSS_A', 'ork11e_ab_warpath', 'weirdboy'),
  // detachment rules
  try_dat_button_two: (st) => used(st, 'try_dat_button') && refused(st, 'try_dat_button'),
  try_dat_button_one: (st) => used(st, 'try_dat_button') && refused(st, 'try_dat_button'),
  ard_as_nails: (st) => flagSeen(st, 'U_WARBOSS_A', 'ork11e_fod_pending') && !flagSeen(steps(byName('ard_as_nails_control')), 'U_WARBOSS_A', 'ork11e_fod_pending'),
  ard_as_nails_control: () => true,
  get_stuck_in: () => hitOf('get_stuck_in', 'U_BOYZ_B', 'sustained_bonus_hits') > 0 && hitOf('no_melee_detachment_rule', 'U_BOYZ_B', 'sustained_bonus_hits') === 0,
  no_melee_detachment_rule: () => true,
  mob_handed_brutality: () => hitOf('mob_handed_brutality', 'U_BOYZ_B', 'sustained_bonus_hits') > 0 && woundDice('mob_handed_brutality', 'U_BOYZ_B') < woundDice('get_stuck_in', 'U_BOYZ_B'),
  displays_of_savagery: () => hitOf('displays_of_savagery', 'U_NOBZ_A', 'sustained_bonus_hits') > 0 && hitOf('paired_krumpas', 'U_NOBZ_A', 'sustained_bonus_hits') === 0,
  da_hunt_is_on: () => String(nth(blocks('da_hunt_is_on', 'U_BEAST_SNAGGA_BOYZ_A'), 'save').threshold) !== String(nth(blocks('da_hunt_is_on_control', 'U_BEAST_SNAGGA_BOYZ_A'), 'save').threshold),
  da_hunt_is_on_control: () => true,
  visions_of_violence: (st) => used(st, 'visions_of_violence') && batchAt('visions_of_violence', 'U_BOYZ_B') < batchAt('visions_of_violence_declined', 'U_BOYZ_B'),
  visions_of_violence_declined: (st) => offered(st, 'visions_of_violence') && !used(st, 'visions_of_violence'),
  // army rule
  waaagh_riled_invuln: () => String(nth(blocks('waaagh_riled_invuln', 'U_CUSTODIAN_GUARD_A'), 'save').threshold) === '5+' && String(nth(blocks('waaagh_not_riled', 'U_CUSTODIAN_GUARD_A'), 'save').threshold) !== '5+',
  waaagh_not_riled: () => true,
  // windowed datasheet abilities
  ab_fight_rokkit_charge_warpath: (st) => used(st, 'rokkit_charge') && st.filter((s) => String(s.action.stratagem_id).includes('warpath') && s.success).length === 2 && flagSeen(st, 'U_STORMBOYZ_A', 'ork11e_ab_rokkit_charge') && flagSeen(st, 'U_WEIRDBOY_A', 'ork11e_ab_warpath', 'weirdboy') && flagSeen(st, 'U_KILL_RIG_A', 'ork11e_ab_warpath', 'kill_rig'),
  ab_fight_declined: (st) => offered(st, 'rokkit_charge') && offered(st, 'warpath') && !flagSeen(st, 'U_STORMBOYZ_A', 'ork11e_ab_rokkit_charge'),
  rokkit_charge_not_charged: (st) => !offered(st, 'rokkit_charge'),
  ab_fight_end_all: (st) => ['kunnin_infiltrator', 'aerial_manoover', 'burna_bomb', 'boom_bomb'].every((k) => used(st, k)) && refused(st, 'burna_bomb') && refused(st, 'boom_bomb') && lastDigest('ab_fight_end_all').units.U_BOSS_SNIKROT_A.status !== steps(byName('ab_fight_end_declined')).at(-1)!.digest.units.U_BOSS_SNIKROT_A.status,
  ab_fight_end_declined: (st) => ['kunnin_infiltrator', 'aerial_manoover', 'burna_bomb', 'boom_bomb'].every((k) => offered(st, k)),
  ab_fight_end_own_turn: (st) => !['kunnin_infiltrator', 'aerial_manoover', 'burna_bomb', 'boom_bomb'].some((k) => offered(st, k)),
  // passive datasheet abilities
  krumpin_time: () => hitOf('krumpin_time', 'U_MEGANOBZ_A', 'successes') > hitOf('krumpin_time_not_riled', 'U_MEGANOBZ_A', 'successes'),
  might_is_right_tide_of_muscle: () => blocks('might_is_right_tide_of_muscle', 'U_BOYZ_B').some((d) => d.context === 'hit_roll_melee' && d.total_attacks === 6),
  high_speed_carnage: () => String(nth(blocks('high_speed_carnage', 'U_WARBIKERS_A'), 'wound_roll_melee').threshold) !== String(nth(blocks('high_speed_carnage_control', 'U_WARBIKERS_A'), 'wound_roll_melee').threshold),
  sumfin_to_prove: () => hitOf('sumfin_to_prove', 'U_BOYZ_B', 'successes') > hitOf('no_melee_detachment_rule', 'U_BOYZ_B', 'successes'),
  big_an_stompy: () => hitOf('big_an_stompy', 'U_BOYZ_B', 'successes') > hitOf('no_melee_detachment_rule', 'U_BOYZ_B', 'successes'),
  prophet_aura: () => hitOf('prophet_aura', 'U_BOYZ_B', 'successes') > hitOf('no_melee_detachment_rule', 'U_BOYZ_B', 'successes'),
  da_bigger_dey_iz: () => Number(nth(blocks('da_bigger_dey_iz', 'U_BOYZ_B'), 'wound_roll_melee').successes) > Number(nth(blocks('no_melee_detachment_rule', 'U_BOYZ_B'), 'wound_roll_melee').successes),
  one_last_kill: (st) => flagSeen(st, 'U_WARBOSS_A', 'ork11e_fod_mode', 'one_last_kill') && flagSeen(st, 'U_WARBOSS_A', 'ork11e_fod_pending'),
  // enhancements (the attached Warboss' own batch is the 2nd hit block of the Boyz' activation)
  ferocious_show_off: () => hitOf('ferocious_show_off', 'U_BOYZ_B', 'total_attacks', 1) === hitOf('brute_bosses_no_enhancement', 'U_BOYZ_B', 'total_attacks', 1) + 2,
  brutal_but_kunnin: () => JSON.stringify(steps(byName('brutal_but_kunnin'))[batchAt('brutal_but_kunnin', 'U_BOYZ_B')].digest.units.U_CUSTODIAN_GUARD_A.models) !== JSON.stringify(steps(byName('brute_bosses_no_enhancement'))[batchAt('brute_bosses_no_enhancement', 'U_BOYZ_B')].digest.units.U_CUSTODIAN_GUARD_A.models),
  // the Warboss' hit roll of 1 re-rolled: the same first rolls, then the dice after it differ
  proper_killy: () => JSON.stringify(nth(blocks('proper_killy', 'U_BOYZ_B'), 'hit_roll_melee', 1).rolls_raw) === JSON.stringify(nth(blocks('brute_bosses_no_enhancement_4244', 'U_BOYZ_B'), 'hit_roll_melee', 1).rolls_raw)
    && (nth(blocks('proper_killy', 'U_BOYZ_B'), 'hit_roll_melee', 1).rolls_raw ?? []).includes(1)
    && JSON.stringify(blocks('proper_killy', 'U_BOYZ_B')) !== JSON.stringify(blocks('brute_bosses_no_enhancement_4244', 'U_BOYZ_B')),
  throat_slittas: () => woundDice('throat_slittas', 'U_BOYZ_B') < woundDice('throat_slittas_wrong_detachment', 'U_BOYZ_B'),
  throat_slittas_wrong_detachment: () => true,
  // core flows
  epic_challenge: (st) => used(st, 'USE_EPIC_CHALLENGE') && flagSeen(st, 'U_WARBOSS_A', 'effect_precision_melee'),
  counter_offensive: (st) => used(st, 'USE_COUNTER_OFFENSIVE') && batchAt('counter_offensive', 'U_NOBZ_A') >= 0,
};

test('every golden case exercises its feature (Godot ran it, the effect shows against its control)', () => {
  for (const c of CASES) {
    const check = EXPECT[String(c.name)];
    // The FIGHT entry digest counts as a step (a start-of-phase window is pending at the entry).
    const withEntry = [{ action: { type: 'FIGHT_ENTRY' }, success: true, result_dice: [], digest: c.entry }, ...steps(c)];
    if (check !== undefined) assert.ok(check(withEntry), `${c.name}: the golden does not exercise its feature`);
    assert.equal(c.phase_done, true, `${c.name}: the Fight phase completed in Godot`);
    assert.ok(steps(c).every((s) => s.success || s.action.type === 'USE_WINDOW_STRATAGEM'), `${c.name}: only the choice-less USE tries fail`);
  }
});

for (const c of CASES) {
  test(`Godot FightPhase Orks golden: ${String(c.name)} (${(c.steps as unknown[]).length} actions)`, () => runCase(c));
}
