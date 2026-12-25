// Godot test port: tests/test_custodes_codex_other.gd _section_vbd (:508-560), VICTORY BEFORE DEATH
// (Grav-Assault Force) through the live Shooting phase on tests/saves/cus11e_c5_reactive (Custodes =
// P2, both seats human): the Caladius (1 wound left, no armour save) stands on obj_home_2, which P2
// controls; the Orks' Gretchin shoot it (rng_seed tried in Godot's order) until it is destroyed; the
// unit_destroyed window opens for P2 with VICTORY BEFORE DEATH on the Caladius and obj_home_2 as the
// secondary choice; USE (context.secondary_id) costs 1 CP and secures obj_home_2 for P2; the card is
// not offered for a unit outside GRAV-ASSAULT. The same set-up is the board e2e's recipe (Z2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, dispatch, startPhase, Tx, transitionToPhase } from '../src/core/index.ts';
import type { Action, EngineContext, State } from '../src/core/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { liveStratagemRules } from '../src/stratagems/live-rules.ts';
import { missionCoreHooks } from '../src/missions/index.ts';
import { checkAllObjectives } from '../src/missions/control.ts';
import { engineRegistry } from '../src/replay/registry.ts';
import { applyStateChanges } from '../src/core/index.ts';
import { getPendingStratagemWindow, hasPendingStratagemWindow } from '../src/engine/windows/state.ts';
import { getWindowOffers } from '../src/stratagems/offers.ts';
import { loadFactionStratagems } from '../src/stratagems/registry.ts';
import { objectiveController, objectiveSecuredBy } from '../src/codex/custodes/stratagems/common.ts';
import { vbdObjectives } from '../src/codex/custodes/stratagems/other.ts';
import { getUnitWeapons } from '../src/data/loadout/stamping.ts';
import { Phase } from '../src/state/schema.ts';
import { REPO_40K } from './support/save-roundtrip.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

type Dict = { [k: string]: any };
const PX = 40.0;
const VBD = 'faction_ac_grav_assault_force_victory_before_death';
// Godot on cus11e_vbd_pretrigger: Common.unit_name('U_CALADIUS_A') / Common.objective_label('obj_home_2').
const VBD_UNIT_NAME = 'Caladius Grav-Tank';
const VBD_OBJECTIVE_LABEL = 'HOME 2 [P2] at 22", 56"';

const pendingId = (s: State): string => (hasPendingStratagemWindow(s) ? String(getPendingStratagemWindow(s).window_id ?? '') : '');

/** _decline_until(phase, window_id): decline every other pending window (at most 6). */
function declineUntil(ctx: EngineContext, s: State, windowId: string): void {
  for (let g = 0; g < 6 && hasPendingStratagemWindow(s) && pendingId(s) !== windowId; g++) {
    const w = getPendingStratagemWindow(s) as Dict;
    dispatch(ctx, s, { type: 'DECLINE_WINDOW_STRATAGEM', player: Number(w.player), window_id: String(w.window_id) } as Action);
  }
}

/** _unready(): no readied unit (and Master of Ka'tahs spent this round), Trajann's Moment Shackle spent. */
function unready(s: Dict): void {
  const rnd = Number(s.meta.battle_round ?? 1);
  for (const u of Object.values(s.units) as Dict[]) {
    u.flags ??= {};
    delete u.flags.cus11e_readied;
    u.flags.cus11e_master_of_katahs_round = rnd;
  }
  if (s.units.U_TRAJANN_A) s.units.U_TRAJANN_A.flags.moment_shackle_used = true;
}

/** _move_to(uid, inches): translate the unit so its placed, alive models' centroid lands there. */
function moveTo(s: Dict, uid: string, xIn: number, yIn: number): void {
  const ms = (s.units[uid].models as Dict[]).filter((m) => m.position && m.alive !== false);
  const cx = ms.reduce((a, m) => a + Number(m.position.x), 0) / Math.max(1, ms.length);
  const cy = ms.reduce((a, m) => a + Number(m.position.y), 0) / Math.max(1, ms.length);
  const dx = xIn * PX - cx;
  const dy = yIn * PX - cy;
  for (const m of s.units[uid].models as Dict[]) if (m.position) m.position = { x: Number(m.position.x) + dx, y: Number(m.position.y) + dy };
}

test('VICTORY BEFORE DEATH (test_custodes_codex_other.gd _section_vbd, :508-560)', () => {
  // autoAllocateWounds: Godot's headless GUT run resolves the SHOOT in one go (ShootingPhase.
  // _should_pause_for_human_saves :3362-3375 — no SettingsService = auto-allocate); a human defender with
  // the setting off would be asked for APPLY_SAVES first (the board e2e answers that from the board).
  const ctx = createContext({ registry: engineRegistry(), data: nodeEngineData(), codex: registerCodexModules(), hooks: missionCoreHooks(), seeds: new SeedSource({ testModeSeed: 7 }), seats: { isAi: () => false, networked: false }, settings: { offersSuppressed: false, disableVehicleCollision: false, autoAllocateWounds: true } });
  ctx.stratagemRules = liveStratagemRules(ctx);
  // _load("cus11e_c5_reactive", 2, "Grav-Assault Force")
  const r = loadSave(readFileSync(new URL('tests/saves/cus11e_c5_reactive.w40ksave', REPO_40K)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  const s = r.state as Dict;
  const st = s as State;
  s.players['1'].cp = 6;
  s.players['2'].cp = 6;
  s.factions['2'].detachment = 'Grav-Assault Force';
  s.stratagem_manager ??= {};
  s.stratagem_manager.usage_history = { '1': [], '2': [] };
  s.stratagem_manager.active_effects = [];
  s.stratagem_manager.player_faction_stratagems ??= { '1': [], '2': [] };
  s.stratagem_manager.player_faction_stratagems['2'] = loadFactionStratagems(ctx, st, 2).map((x) => String(x.id));
  unready(s);
  moveTo(s, 'U_CALADIUS_A', 22.0, 56.0); // on obj_home_2
  moveTo(s, 'U_GRETCHIN_C', 31.0, 49.0);
  moveTo(s, 'U_SHIELD_CAPTAIN_A', 14.0, 52.0);
  moveTo(s, 'U_TRAJANN_A', 10.0, 52.0);
  for (const m of s.units.U_CALADIUS_A.models) m.current_wounds = 1;
  s.units.U_CALADIUS_A.meta.stats.save = 7;
  applyStateChanges(st, checkAllObjectives(s, ctx).changes as never);
  assert.equal(objectiveController(s, 'obj_home_2'), 2, 'setup: P2 controls obj_home_2');
  assert.ok(vbdObjectives(s, 'U_CALADIUS_A', 2).includes('obj_home_2'), `setup: Caladius within range of obj_home_2 (${vbdObjectives(s, 'U_CALADIUS_A', 2)})`);

  // PM.transition_to_phase(COMMAND); _unready(); PM.transition_to_phase(SHOOTING)
  transitionToPhase(ctx, st, new Tx(st), Phase.COMMAND, { hasCurrent: true });
  unready(s);
  transitionToPhase(ctx, st, new Tx(st), Phase.SHOOTING, { hasCurrent: true });
  assert.equal(Number(s.meta.phase), Phase.SHOOTING);
  assert.equal(Number(s.meta.active_player), 1, 'the Orks (P1) shoot');
  declineUntil(ctx, st, '__none__');

  const w = getUnitWeapons('U_GRETCHIN_C', s, loadoutCtx());
  let wid = '';
  for (const mid of Object.keys(w)) for (const x of w[mid]) wid = String(x);
  const mids = Object.keys(w).filter((mid) => w[mid].includes(wid));
  let killed = false;
  const tried: string[] = [];
  for (const sd of [3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59]) {
    const res = dispatch(ctx, st, { type: 'SHOOT', actor_unit_id: 'U_GRETCHIN_C', player: 1, payload: { assignments: [{ weapon_id: wid, target_unit_id: 'U_CALADIUS_A', model_ids: mids }], rng_seed: sd } } as Action);
    declineUntil(ctx, st, 'unit_destroyed');
    if (pendingId(st) === 'unit_destroyed' || s.units.U_CALADIUS_A.models[0].alive === false) {
      killed = true;
      break;
    }
    tried.push(`${sd}: ${res.error ?? 'survived'}`);
    // Fresh shooter next attempt.
    const L = s.phase_state?.shooting;
    if (L && Array.isArray(L.units_that_shot)) L.units_that_shot = L.units_that_shot.filter((u: string) => u !== 'U_GRETCHIN_C');
    if (s.units.U_GRETCHIN_C.flags) delete s.units.U_GRETCHIN_C.flags.has_shot;
  }
  assert.ok(killed, `the Gretchin destroy the Caladius (${tried.join(' | ')})`);
  declineUntil(ctx, st, 'unit_destroyed');
  const pend = getPendingStratagemWindow(st) as Dict;
  assert.ok(String(pend.window_id ?? '') === 'unit_destroyed' && Number(pend.player) === 2, `unit_destroyed opens for P2 (${pend.window_id})`);
  const offer = ((pend.offers ?? []) as Dict[]).find((o) => String(o.stratagem_id) === VBD);
  const entry = ((offer?.targets ?? []) as Dict[]).find((t) => String(t.unit_id) === 'U_CALADIUS_A') ?? {};
  const opts = ((entry.secondary?.options ?? []) as Dict[]).map((o) => String(o.id));
  assert.ok(opts.includes('obj_home_2'), `VICTORY BEFORE DEATH offered on the destroyed Caladius with obj_home_2 (${JSON.stringify(entry).slice(0, 300)})`);
  const cp0 = Number(s.players['2'].cp);
  const use = dispatch(ctx, st, { type: 'USE_WINDOW_STRATAGEM', player: 2, window_id: 'unit_destroyed', stratagem_id: VBD, target_unit_id: 'U_CALADIUS_A', context: { secondary_id: 'obj_home_2' } } as Action);
  assert.ok(use.success && Number(s.players['2'].cp) === cp0 - 1, `USE succeeds, P2 CP -1 (${use.error ?? ''})`);
  assert.equal(objectiveSecuredBy(s, 'obj_home_2'), 2, 'obj_home_2 secured by P2');
  declineUntil(ctx, st, '__none__');
  const other = getWindowOffers(ctx, st, 2, 'unit_destroyed', { unit_id: 'U_CUSTODIAN_WARDENS_A' }).map((o) => String(o.stratagem_id));
  assert.ok(!other.includes(VBD), 'not offered for a non-GRAV-ASSAULT unit');
});

test('fixture tests/saves/cus11e_vbd_pretrigger (Godot-built by tests/helpers/gen_cus11e_vbd_fixture.gd): entered at SHOOTING like the board demo (?save=…&phase=8), the Gretchin destroy the Caladius and VICTORY BEFORE DEATH secures obj_home_2', () => {
  const lines: string[] = [];
  const logLine = (m: string | (() => string)): void => void lines.push(typeof m === 'function' ? m() : m);
  const ctx = createContext({ registry: engineRegistry(), data: nodeEngineData(), codex: registerCodexModules(), hooks: missionCoreHooks(), seeds: new SeedSource({ testModeSeed: 7 }), seats: { isAi: () => false, networked: false }, logger: { debug: () => {}, info: logLine, warn: logLine, error: logLine }, settings: { offersSuppressed: false, disableVehicleCollision: false, autoAllocateWounds: true } });
  ctx.stratagemRules = liveStratagemRules(ctx);
  const r = loadSave(readFileSync(new URL('tests/saves/cus11e_vbd_pretrigger.w40ksave', REPO_40K)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  const s = r.state as Dict;
  const st = s as State;
  assert.equal(s.factions['2'].detachment, 'Grav-Assault Force');
  assert.ok((s.stratagem_manager?.player_faction_stratagems?.['2'] ?? []).includes(VBD), 'the save carries P2 Grav-Assault Force stratagem ids');
  assert.equal(objectiveController(s, 'obj_home_2'), 2, 'P2 controls obj_home_2');
  assert.equal(Number(s.units.U_CALADIUS_A.meta.stats.save), 7);
  s.meta.phase = Phase.SHOOTING;
  assert.ok(startPhase(ctx, st).success !== false);
  declineUntil(ctx, st, '__none__');
  const w = getUnitWeapons('U_GRETCHIN_C', s, loadoutCtx());
  let wid = '';
  for (const mid of Object.keys(w)) for (const x of w[mid]) wid = String(x);
  const mids = Object.keys(w).filter((mid) => w[mid].includes(wid));
  let killed = false;
  for (const sd of [3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59]) {
    dispatch(ctx, st, { type: 'SHOOT', actor_unit_id: 'U_GRETCHIN_C', player: 1, payload: { assignments: [{ weapon_id: wid, target_unit_id: 'U_CALADIUS_A', model_ids: mids }], rng_seed: sd } } as Action);
    declineUntil(ctx, st, 'unit_destroyed');
    if (pendingId(st) === 'unit_destroyed' || s.units.U_CALADIUS_A.models[0].alive === false) { killed = true; break; }
    const L = s.phase_state?.shooting;
    if (L && Array.isArray(L.units_that_shot)) L.units_that_shot = L.units_that_shot.filter((u: string) => u !== 'U_GRETCHIN_C');
    if (s.units.U_GRETCHIN_C.flags) delete s.units.U_GRETCHIN_C.flags.has_shot;
  }
  assert.ok(killed, 'the Gretchin destroy the Caladius');
  const pend = getPendingStratagemWindow(st) as Dict;
  assert.ok(pend.window_id === 'unit_destroyed' && Number(pend.player) === 2, `unit_destroyed for P2 (${pend.window_id})`);
  const cp0 = Number(s.players['2'].cp);
  const use = dispatch(ctx, st, { type: 'USE_WINDOW_STRATAGEM', player: 2, window_id: 'unit_destroyed', stratagem_id: VBD, target_unit_id: 'U_CALADIUS_A', context: { secondary_id: 'obj_home_2' } } as Action);
  assert.ok(use.success && Number(s.players['2'].cp) === cp0 - 1, `USE -1 CP (${use.error ?? ''})`);
  assert.equal(objectiveSecuredBy(s, 'obj_home_2'), 2, 'obj_home_2 secured by P2');
  // CustodesCodexOther._vbd_apply :446 _log(player, …): log_info("[CustodesCodexOther] " + msg) + GameEventLog.add_player_entry(player, msg).
  const text = `VICTORY BEFORE DEATH: ${VBD_UNIT_NAME} secures ${VBD_OBJECTIVE_LABEL}`;
  // StratagemManager.use_stratagem :1449-1474 add_player_entry("Used X (N CP) on Y") comes first, then
  // _apply_stratagem_effects -> _vbd_apply's _log (StratagemManager.gd ~:1490).
  assert.deepEqual(use.events.filter((e) => e.type === 'game_log'), [{ type: 'game_log', player: 2, text: `Used VICTORY BEFORE DEATH (1 CP) on ${VBD_UNIT_NAME}` }, { type: 'game_log', player: 2, text }], 'the Game Log entries of the USE, for P2');
  assert.ok(lines.includes('[CustodesCodexOther] ' + text), 'the module log line is unchanged');
  assert.ok(!lines.some((l) => l.startsWith('[GameEventLog')), 'one logger line per _log (no second GameEventLog line)');
});

test('fixture tests/saves/cus11e_fury_pretrigger (Godot-built by tests/helpers/gen_cus11e_fury_fixture.gd): entered at CHARGE like the board demo (?save=…&phase=9), the Allarus declare a charge and FURY OF THE EMPEROR is offered and used (+2)', () => {
  const ctx = createContext({ registry: engineRegistry(), data: nodeEngineData(), codex: registerCodexModules(), hooks: missionCoreHooks(), seeds: new SeedSource({ testModeSeed: 7 }), seats: { isAi: () => false, networked: false }, settings: { offersSuppressed: false, disableVehicleCollision: false, autoAllocateWounds: true } });
  ctx.stratagemRules = liveStratagemRules(ctx);
  const r = loadSave(readFileSync(new URL('tests/saves/cus11e_fury_pretrigger.w40ksave', REPO_40K)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  const s = r.state as Dict;
  const st = s as State;
  const FURY = 'faction_ac_lions_of_the_emperor_fury_of_the_emperor';
  assert.equal(s.factions['1'].detachment, 'Lions of the Emperor');
  assert.ok((s.stratagem_manager?.player_faction_stratagems?.['1'] ?? []).includes(FURY), 'the save carries P1 Lions of the Emperor stratagem ids');
  assert.equal(s.units.U_ALLARUS_CUSTODIANS_A.flags.arrived_from_reserves, true);
  s.meta.phase = Phase.CHARGE;
  assert.ok(startPhase(ctx, st).success !== false);
  declineUntil(ctx, st, '__none__');
  const dec = dispatch(ctx, st, { type: 'DECLARE_CHARGE', actor_unit_id: 'U_ALLARUS_CUSTODIANS_A', player: 1, payload: { target_unit_ids: ['U_NOBZ_A'] } } as Action);
  assert.ok(dec.success, dec.error);
  const pend = getPendingStratagemWindow(st) as Dict;
  assert.ok(pend.window_id === 'unit_declares_charge' && Number(pend.player) === 1, `unit_declares_charge for P1 (${pend.window_id})`);
  const offer = (pend.offers as Dict[]).find((o) => o.stratagem_id === FURY);
  assert.deepEqual(((offer?.targets ?? []) as Dict[]).map((t) => t.unit_id), ['U_ALLARUS_CUSTODIANS_A'], 'FURY on the Allarus (Godot generator: the same)');
  const cp0 = Number(s.players['1'].cp);
  const use = dispatch(ctx, st, { type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'unit_declares_charge', stratagem_id: FURY, target_unit_id: 'U_ALLARUS_CUSTODIANS_A', context: {} } as Action);
  assert.ok(use.success && Number(s.players['1'].cp) === cp0 - 1, `USE -1 CP (${use.error ?? ''})`);
  assert.equal(Number(s.units.U_ALLARUS_CUSTODIANS_A.flags.cus11e_fury_of_the_emperor), 2, 'the +2 charge flag');
  // StratagemManager.use_stratagem :1449-1474 "Used FURY OF THE EMPEROR (1 CP) on …", then the codex _log.
  assert.deepEqual(use.events.filter((e) => e.type === 'game_log').map((e) => (e as Dict).player), [1, 1], 'two Game Log entries (use_stratagem + codex _log), for P1');
  assert.match(String((use.events.find((e) => e.type === 'game_log') as Dict).text), /^Used FURY OF THE EMPEROR \(1 CP\) on /, 'use_stratagem\'s line first');
});
