// Port of 40k/tests/test_sm11e_stratagems_a.gd (1184 lines): the Codex: Space
// Marines (11e) generic detachment stratagems of WP-M3a (SMCodex11e +
// SMCodexACombat / SMCodexAMovement / SMCodexACommand), against the same save
// fixtures (sm11e_m3a_active: P1 Space Marines active vs P2 Orks;
// sm11e_m3a_reactive: P1 Orks active vs P2 Space Marines; the Space Marine
// player gets all seven detachments, as the Godot test sets).
//
// Driven through the real stratagem framework (getWindowOffers /
// canUseStratagem / useStratagem / onPhaseEnd / onTurnStart) and the window
// framework (withStratagemWindows around a stand-in phase that opens the
// window the Godot phase action opens), the codex hooks on ctx.codex, the
// attack pipeline (resolveMeleeAttacks / resolveShoot) and the damage layer.
//
// NOT PORTED (the phase code is owned by unported items or Phase 4/5; each
// listed check is replaced by the same assertion on the hook / framework
// level where one exists):
//   - the real phase actions that open the windows (END_COMMAND, SELECT_SHOOTER,
//     BEGIN_ADVANCE, DISEMBARK_UNIT / CONFIRM_DISEMBARK, END_MOVEMENT,
//     SELECT_FIGHTER, _finish_fight_activation_11e, END_PILE_IN) and what the
//     phase does with a follow-up (reactive_normal_move, embark,
//     strategic_reserves, advance roll / move cap, consolidation distance):
//     Command / Movement / Shooting / Fight phases (2.11-2.15). The stand-in
//     phase opens the same window; the follow-ups are asserted as returned.
//   - FightPhase._ork11e_fod_intercept / _ork11e_fod_remove (A WORTHY DEATH's
//     kept models) and the Fight On Death dice block: FightPhase (2.15).
//   - ShootingPhase._check_reactive_stratagems / USE_REACTIVE_STRATAGEM (2.13):
//     replaced by getReactiveStratagemsForShooting + useStratagem.
//   - GameEventLog lines ("Game Log: ..."): UI (Phase 5).
//   - AIDecisionMaker.decide_window_stratagem and the AI seat's window answer
//     (Phase 4): the group's ai_score / ai_doctrine / ai_relentless_variant are
//     checked directly.
//   - "SMCodexB group: loaded only when the file exists" (Godot's
//     ResourceLoader probe): the TS dispatcher always has the B group.
// The A/B dice comparisons use GodotRng(seed) for both arms (Godot derived the
// per-seed RNG through set_test_seed); each assert compares the two arms on
// the same seeds, as the Godot test does.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatch } from '../src/core/pipeline.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import type { PhaseHandler } from '../src/core/registry.ts';
import { Tx } from '../src/core/tx.ts';
import { createAttackEnv } from '../src/attack/env.ts';
import { resolveMeleeAttacks } from '../src/attack/melee.ts';
import { resolveShoot } from '../src/attack/ranged.ts';
import { applyMortalWounds } from '../src/damage/mortal-wounds.ts';
import { getUnitFnpVs } from '../src/damage/fnp.ts';
import { getUnitWeapons } from '../src/data/loadout/stamping.ts';
import { base, executeCoreFollowup, openStratagemWindow, windowCtx, withStratagemWindows } from '../src/engine/windows/index.ts';
import type { WindowPhaseSpec } from '../src/engine/windows/index.ts';
import { nodeLoadoutContext } from '../src/replay/godot-ui-effects.ts';
import { GodotRng } from '../src/rng/pcg32.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { HitModifier, WoundModifier } from '../src/rules/modifiers.ts';
import { ModifierStack, attackIgnoresCover } from '../src/rules/modifier-stack.ts';
import { fromWeapon } from '../src/weapons/ability-registry.ts';
import { currentPositions, groupCoherent } from '../src/rules/reactive-move.ts';
import { checkUnitsInEngagementRange, isUnitEngaged } from '../src/rules/engagement.ts';
import { eligibleToFight, selectableUnits, sequencerBegin } from '../src/rules/fight-sequencer.ts';
import {
  canUseStratagem,
  getFactionStratagemsForPlayer,
  getReactiveStratagemsForShooting,
  getStratagem,
  getWindowOffers,
  loadAllFactionStratagemsDiffs,
  onPhaseEnd,
  onTurnStart,
  useStratagem,
} from '../src/stratagems/index.ts';
import * as C from '../src/codex/astartes/common.ts';
import { HIT_MINUS_ONE, SM_DISPATCHER, WOUND_MINUS_ONE, groupAIds, validate as smValidate } from '../src/codex/space_marines/codex.ts';
import { smCodexACombat, unitIsHidden } from '../src/codex/space_marines/codex-a-combat.ts';
import { UnportedRuleError } from '../src/phases/unported.ts';
import { aiDoctrine, smCodexACommand, snaredObjectives } from '../src/codex/space_marines/codex-a-command.ts';
import { fightMoveRecord, smCodexAMovement } from '../src/codex/space_marines/codex-a-movement.ts';
import type { SmFightMovePhase } from '../src/codex/space_marines/codex-a-movement.ts';
import { applyDiffs, env as envOf, flagsOf, loadFixture, recordingLogger, smCtx } from './support/sm11e.ts';
import type { Obj } from './support/sm11e.ts';
import { applyStateChanges } from '../src/core/index.ts';

const ACTIVE = 'sm11e_m3a_active';
const REACTIVE = 'sm11e_m3a_reactive';
const PHASE_COMMAND = 6;
const PHASE_MOVEMENT = 7;
const PHASE_SHOOTING = 8;
const PHASE_FIGHT = 10;
const PX = 40.0;
const DETS = ['Gladius Task Force', 'Ironstorm Spearhead', 'Stormlance Task Force', 'Gauntlet Task Force', 'Phobos Shadow Force', 'Tacticus Attack Force', 'Phobos Shock Force'];

const CSV_STORM = 'storm-of-devastation-gladius-task-force';
const CSV_RESPONSIVE = 'responsive-tactics-gladius-task-force';
const CSV_WORTHY = 'a-worthy-death-gladius-task-force';
const CSV_CONTEMPT = 'armour-of-contempt-gladius-task-force';
const CSV_ANGELS = 'might-of-angels-gladius-task-force';
const CSV_ADAPTIVE = 'adaptive-strategy-gladius-task-force';
const CSV_MACHINE = 'might-of-the-machine-spirit-ironstorm-spearhead';
const CSV_CERAMITE = 'layered-ceramite-ironstorm-spearhead';
const CSV_HEADHUNTER = 'headhunter-doctrine-ironstorm-spearhead';
const CSV_WINDSWIFT = 'wind-swift-evasion-stormlance-task-force';
const CSV_ONSLAUGHT = 'sudden-onslaught-stormlance-task-force';
const CSV_HURTLING = 'hurtling-targets-stormlance-task-force';
const CSV_DUTY = 'duty-is-never-done-gauntlet-task-force';
const CSV_SECURE = 'storm-and-secure-gauntlet-task-force';
const CSV_AGGRESSIVE = 'aggressive-disembarkation-gauntlet-task-force';
const CSV_WITHDRAWAL = 'tactical-withdrawal-phobos-shadow-force';
const CSV_SNARES = 'mortis-snares-phobos-shadow-force';
const CSV_SHADOWS_A = 'strike-from-the-shadows-phobos-shadow-force';
const CSV_FOCUS = 'tactical-focus-tacticus-attack-force';
const CSV_RELENTLESS = 'relentless-assault-tacticus-attack-force';
const CSV_SWIFTNESS = 'transhuman-swiftness-tacticus-attack-force';
const CSV_SHADOWS_B = 'strike-from-the-shadows-phobos-shock-force';
const CSV_REACTIONS = 'transhuman-reactions-phobos-shock-force';
const CSV_UMBRAL = 'umbral-evasion-phobos-shock-force';

const EXPECTED_WINDOWS: { [csv: string]: string[] } = {
  [CSV_STORM]: ['unit_selected_to_shoot'],
  [CSV_RESPONSIVE]: ['enemy_ended_move'],
  [CSV_WORTHY]: ['enemy_targets_unit_fight'],
  [CSV_CONTEMPT]: ['enemy_targets_unit_shooting', 'enemy_targets_unit_fight'],
  [CSV_ANGELS]: ['unit_selected_to_fight'],
  [CSV_ADAPTIVE]: ['command_phase_main'],
  [CSV_MACHINE]: ['command_phase_main'],
  [CSV_CERAMITE]: [],
  [CSV_HEADHUNTER]: ['unit_selected_to_shoot'],
  [CSV_WINDSWIFT]: ['fight_phase_end'],
  [CSV_ONSLAUGHT]: ['unit_selected_to_move'],
  [CSV_HURTLING]: ['enemy_targets_unit_shooting'],
  [CSV_DUTY]: ['fight_phase_end'],
  [CSV_SECURE]: ['movement_phase_end'],
  [CSV_AGGRESSIVE]: ['unit_selected_to_move'],
  [CSV_WITHDRAWAL]: ['fight_phase_end'],
  [CSV_SNARES]: ['movement_phase_end'],
  [CSV_SHADOWS_A]: ['unit_selected_to_shoot', 'unit_selected_to_fight'],
  [CSV_FOCUS]: ['unit_selected_to_consolidate'],
  [CSV_RELENTLESS]: ['unit_selected_to_shoot', 'unit_selected_to_fight'],
  [CSV_SWIFTNESS]: ['enemy_has_fought'],
  [CSV_SHADOWS_B]: ['unit_selected_to_shoot', 'unit_selected_to_fight'],
  [CSV_REACTIONS]: ['enemy_ended_move'],
  [CSV_UMBRAL]: ['enemy_targets_unit_shooting'],
};

// ---------------------------------------------------------------------------
// harness: a stand-in phase (one per phase int) whose OPEN action opens the
// window the real Godot phase action opens; follow-ups the core does not run
// are recorded.
// ---------------------------------------------------------------------------

const followups: Obj[] = [];
function spec(phase: number): WindowPhaseSpec {
  return {
    phaseType: phase,
    resume: { _resume: () => ({ success: true, changes: [] }) },
    executeFollowup: (w, player, windowId, followup) => {
      if (String(followup.type) === 'ork11e_reoffer') return executeCoreFollowup(w, player, windowId, followup);
      followups.push(followup);
      return false;
    },
  } as WindowPhaseSpec;
}
function standIn(phase: number): PhaseHandler {
  const sp = spec(phase);
  const inner: PhaseHandler = {
    phase,
    actionTypes: new Set(['OPEN', 'NOOP']),
    validate: () => ({ valid: true }),
    process(ctx, state, action, tx) {
      if (action.type === 'OPEN') openStratagemWindow(windowCtx(ctx, state, tx, sp), Number(action.player), String(action.window_id), (action.ctx ?? {}) as Obj, '_resume');
      return { success: true, changes: [] };
    },
  };
  return withStratagemWindows(inner, sp);
}
const REGISTRY = new PhaseRegistry([PHASE_COMMAND, PHASE_MOVEMENT, PHASE_SHOOTING, 9, PHASE_FIGHT].map(standIn));
const RULES = {};
const LOG = recordingLogger();
// RE.set_test_seed(...): Godot's test-seed counter (the codex dice draw RulesEngine.make_rng()).
const ctx = smCtx({ registry: REGISTRY, seats: { isAi: () => false, networked: false }, stratagemRules: RULES as never, seeds: new SeedSource({ testModeSeed: 8901 }), logger: LOG });
const LOADOUT = nodeLoadoutContext();

let S: Obj = {};
let SM = 1;

function stage(fixture: string): Obj {
  S = loadFixture(fixture);
  SM = fixture === ACTIVE ? 1 : 2;
  S.factions[String(SM)].detachment = DETS[0];
  S.factions[String(SM)].detachments = [...DETS];
  applyDiffs(S, loadAllFactionStratagemsDiffs(ctx, S));
  S.board.terrain_features = [];
  resetUsage();
  return S;
}

function resetUsage(cp = 6): void {
  S.stratagem_manager = { ...(S.stratagem_manager ?? {}), usage_history: { '1': [], '2': [] }, active_effects: [] };
  S.players['1'].cp = cp;
  S.players['2'].cp = cp;
}

/** _phase(id): the phase the Godot test transitions to (fresh phase_state). */
function phase(p: number): void {
  resetUsage();
  S.meta.phase = p;
  S.phase_state = { phase: p };
}

const e = () => envOf(ctx, S);
const sid = (player: number, csv: string): string => {
  for (const s of getFactionStratagemsForPlayer(ctx, S, player)) if (String(s.csv_id ?? '') === csv) return String(s.id);
  return '';
};
const cp = (p: number): number => Number(S.players[String(p)].cp);
const unit = (uid: string): Obj => S.units[uid] ?? {};
const flags = (uid: string): Obj => flagsOf(S, uid);
const offers = (p: number, w: string, c: Obj = {}): Obj[] => getWindowOffers(ctx, S, p, w, c) as Obj[];
const offerIds = (o: Obj[]): string[] => o.map((x) => String(x.stratagem_id ?? ''));
const offerTargets = (o: Obj[], id: string): string[] => {
  for (const x of o) if (String(x.stratagem_id) === id) return (x.targets ?? []).map((t: Obj) => String(t.unit_id ?? ''));
  return [];
};
const offerEntry = (o: Obj[], id: string, uid: string): Obj => {
  for (const x of o) if (String(x.stratagem_id) === id) for (const t of x.targets ?? []) if (String(t.unit_id) === uid) return t;
  return {};
};
const can = (p: number, id: string, tid = '', c: Obj = {}) => canUseStratagem(ctx, S, p, id, tid, c);
function use(p: number, id: string, tid = '', c: Obj = {}): Obj {
  const tx = new Tx(S);
  const r = useStratagem(ctx, S, tx, p, id, tid, c) as Obj;
  return r;
}
function phaseEnd(p: number): void {
  onPhaseEnd(ctx, S, new Tx(S), p);
}
function turnStart(player: number): void {
  onTurnStart(ctx, S, new Tx(S), player);
}
function act(a: Obj): Obj {
  return dispatch(ctx, S, a as never) as Obj;
}
const pending = (): Obj => (base(S)._window_pending ?? {}) as Obj;
function declinePending(): void {
  for (let n = 0; n < 8 && Object.keys(pending()).length > 0; n++) act({ type: 'DECLINE_WINDOW_STRATAGEM', player: Number(pending().player), window_id: String(pending().window_id) });
}
function translate(uid: string, dx: number, dy: number): void {
  for (const m of unit(uid).models ?? []) {
    const p = m.position;
    if (p && typeof p === 'object') m.position = { x: Number(p.x) + dx * PX, y: Number(p.y) + dy * PX };
  }
}
const hook = <T>(name: string, ...args: unknown[]): T => (ctx.codex.call as (n: string, en: unknown, ...a: unknown[]) => unknown)(name, e(), ...args) as T;

// --- attack A/B helpers (the Godot test's _melee_board / _ab / _ranged_ab) ---

function meleeWeapon(ws: string, s: string, d: string, a = '4', ap = '0', rules = ''): Obj {
  return { name: 'Test Blade', type: 'Melee', range: 'Melee', attacks: a, weapon_skill: ws, strength: s, ap, damage: d, special_rules: rules };
}
function meleeBoard(attFlags: Obj, attKw: string[], weapon: Obj, nAtt: number, tgtT: number, tgtFlags: Obj = {}, tgtSave = 7, tgtWounds = 3, tgtKw: string[] = ['INFANTRY']): Obj {
  const atk = [];
  for (let i = 0; i < nAtt; i++) atk.push({ id: `ma${i}`, position: { x: 10.0, y: 10.0 + i * 30 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 3, current_wounds: 3 });
  const tgt = [];
  for (let i = 0; i < 4; i++) tgt.push({ id: `mt${i}`, position: { x: 30.0, y: 10.0 + i * 30 }, base_mm: 32, base_type: 'circular', alive: true, wounds: tgtWounds, current_wounds: tgtWounds });
  return {
    units: {
      U_ATK: { id: 'U_ATK', owner: 1, meta: { name: 'Attackers', keywords: attKw, stats: { toughness: 4, save: 6, wounds: 3 }, abilities: [], weapons: [weapon] }, flags: attFlags, models: atk },
      U_TGT: { id: 'U_TGT', owner: 2, meta: { name: 'Targets', keywords: tgtKw, stats: { toughness: tgtT, save: tgtSave, wounds: tgtWounds }, abilities: [] }, flags: tgtFlags, models: tgt },
    },
    meta: { phase: 10, active_player: 1, battle_round: 2 },
  };
}
function melee(board: Obj, seed: number): Obj {
  const aenv = createAttackEnv(ctx, board, LOADOUT);
  return resolveMeleeAttacks(aenv, { type: 'FIGHT', actor_unit_id: 'U_ATK', payload: { assignments: [{ attacker: 'U_ATK', target: 'U_TGT', weapon: 'Test Blade' }] } }, board, new GodotRng(seed));
}
const block = (r: Obj, name: string): Obj => (r.dice ?? []).find((d: Obj) => String(d.context ?? '') === name) ?? {};
function lostIn(r: Obj, target: string, board: Obj, field = 'wounds'): number {
  const fin: Obj = {};
  for (const d of r.diffs ?? []) {
    const path = String(d.path ?? '');
    if (path.startsWith(`units.${target}.models.`) && path.endsWith('.current_wounds')) fin[path] = Number(d.value ?? 0);
  }
  let lost = 0;
  for (const path of Object.keys(fin)) lost += Number(board.units[target].models[Number(path.split('.')[3])][field] ?? 1) - fin[path];
  return lost;
}
/** [hits_off, hits_on, wounds_off, wounds_on, lost_off, lost_on]. */
function ab(off: Obj, on: Obj, seeds: number[]): number[] {
  const out = [0, 0, 0, 0, 0, 0];
  for (const sd of seeds) {
    const a = melee(structuredClone(off), sd);
    const b = melee(structuredClone(on), sd);
    out[0] += Number(block(a, 'hit_roll_melee').successes ?? 0);
    out[1] += Number(block(b, 'hit_roll_melee').successes ?? 0);
    out[2] += Number(block(a, 'wound_roll_melee').successes ?? 0);
    out[3] += Number(block(b, 'wound_roll_melee').successes ?? 0);
    out[4] += lostIn(a, 'U_TGT', off);
    out[5] += lostIn(b, 'U_TGT', on);
  }
  return out;
}
const range = (a: number, b: number): number[] => Array.from({ length: b - a }, (_, i) => a + i);
const sumSucc = (dice: Obj[], c: string): number => dice.filter((b) => String(b.context ?? '') === c).reduce((n, b) => n + Number(b.successes ?? 0), 0);
/** Ranged A/B on live-fixture snapshots: [hits_off, hits_on, wounds_off, wounds_on, lost_off, lost_on]. */
function rangedAb(off: Obj, on: Obj, shooter: string, target: string, seeds: number[]): number[] {
  const weapons = getUnitWeapons(shooter, off, LOADOUT);
  const per: { [w: string]: string[] } = {};
  for (const mid of Object.keys(weapons)) for (const wid of weapons[mid]) if (!wid.endsWith('_melee')) (per[wid] ??= []).push(mid);
  const asg = Object.keys(per).map((wid) => ({ weapon_id: wid, target_unit_id: target, model_ids: per[wid] }));
  const out = [0, 0, 0, 0, 0, 0];
  for (const sd of seeds) {
    // The Ironstorm / Martial Paragon "re-roll one" ledger lives in phase_state: each arm starts fresh.
    const bo = structuredClone(off);
    const bn = structuredClone(on);
    const a = resolveShoot(createAttackEnv(ctx, bo, LOADOUT), { actor_unit_id: shooter, payload: { assignments: asg } }, bo, new GodotRng(sd)) as Obj;
    const b = resolveShoot(createAttackEnv(ctx, bn, LOADOUT), { actor_unit_id: shooter, payload: { assignments: asg } }, bn, new GodotRng(sd)) as Obj;
    out[0] += sumSucc(a.dice, 'to_hit');
    out[1] += sumSucc(b.dice, 'to_hit');
    out[2] += sumSucc(a.dice, 'to_wound');
    out[3] += sumSucc(b.dice, 'to_wound');
    out[4] += lostIn(a, target, off, 'current_wounds');
    out[5] += lostIn(b, target, on, 'current_wounds');
  }
  return out;
}

/** A dense ruin (tall) under a unit (13.09 hidden; setup). */
function ruinUnder(uid: string): void {
  let minx = Infinity;
  let miny = Infinity;
  let maxx = -Infinity;
  let maxy = -Infinity;
  for (const m of unit(uid).models) {
    minx = Math.min(minx, m.position.x);
    miny = Math.min(miny, m.position.y);
    maxx = Math.max(maxx, m.position.x);
    maxy = Math.max(maxy, m.position.y);
  }
  const cx = (minx + maxx) / 2;
  const cy = (miny + maxy) / 2;
  const w = maxx - minx + 4 * PX;
  const h = maxy - miny + 4 * PX;
  const poly = [{ x: cx - w / 2, y: cy - h / 2 }, { x: cx + w / 2, y: cy - h / 2 }, { x: cx + w / 2, y: cy + h / 2 }, { x: cx - w / 2, y: cy + h / 2 }];
  S.board.terrain_features = [{ id: 'sm11e_test_ruin', type: 'ruins', polygon: poly, height_category: 'tall' }];
}

// ===========================================================================
test('A. registry / data', () => {
  stage(ACTIVE);
  const aIds = groupAIds();
  assert.equal(aIds.length, 24, '24 WP-M3a csv ids registered');
  const impl = SM_DISPATCHER.allImplementedIds();
  assert.ok(aIds.every((id) => impl.includes(id)), '…all implemented');
  let loaded = 0;
  for (const s of getFactionStratagemsForPlayer(ctx, S, 1)) {
    if (!SM_DISPATCHER.handles(s)) continue;
    const csv = String(s.csv_id ?? '');
    if (!aIds.includes(csv)) continue;
    loaded += 1;
    assert.ok(Boolean(s.implemented) && SM_DISPATCHER.isRegistered(s), `${csv}: implemented, marker custom:sm11e`);
    assert.deepEqual(s.timing?.windows ?? [], EXPECTED_WINDOWS[csv], `${csv} windows`);
  }
  assert.equal(loaded, 24, 'all 24 loaded for P1 (7 detachments)');
  assert.equal(HitModifier.MINUS_ONE, HIT_MINUS_ONE, 'HitModifier.MINUS_ONE pinned at 4');
  assert.equal(WoundModifier.MINUS_ONE, WOUND_MINUS_ONE, 'WoundModifier.MINUS_ONE pinned at 8');
  const v = smValidate(e(), getStratagem(ctx, S, sid(1, CSV_CERAMITE)), 2, 'U_MEK_GUNZ_A', {});
  assert.ok(!v.ok && String(v.reason).includes('Space Marine'), 'a non-Space-Marine army (Orks) is refused');
  // Chapter army fallback: a Space Wolves army in Gladius Task Force gets the SM rows.
  S = loadFixture('sw11e_s3_active');
  S.factions['1'].detachment = 'Gladius Task Force';
  S.factions['1'].detachments = ['Gladius Task Force'];
  applyDiffs(S, loadAllFactionStratagemsDiffs(ctx, S));
  phase(PHASE_SHOOTING);
  const swStorm = sid(1, CSV_STORM);
  assert.notEqual(swStorm, '', 'Space Wolves army in Gladius Task Force: STORM OF DEVASTATION loaded (SM fallback)');
  assert.ok(offerIds(offers(1, 'unit_selected_to_shoot', { phase: 'shooting', unit_id: 'U_WULFEN_A' })).includes(swStorm), '…offered when the Wulfen are selected to shoot');
  const swN = getFactionStratagemsForPlayer(ctx, S, 1).filter((s: Obj) => SM_DISPATCHER.handles(s) && Boolean(s.implemented)).length;
  assert.equal(swN, 6, '…all 6 Gladius rows implemented for the Space Wolves army');
});

// ===========================================================================
test('B. ADAPTIVE STRATEGY + MIGHT OF THE MACHINE SPIRIT (command_phase_main)', () => {
  stage(ACTIVE);
  const ad = sid(1, CSV_ADAPTIVE);
  const ms = sid(1, CSV_MACHINE);
  phase(PHASE_COMMAND);
  const o = offers(1, 'command_phase_main', { phase: 'command' });
  const adT = offerTargets(o, ad);
  const msT = offerTargets(o, ms);
  assert.ok(adT.includes('U_HELLBLASTER_SQUAD_A'), 'ADAPTIVE STRATEGY offered on the Hellblasters');
  assert.ok(adT.includes('U_GLADIATOR_LANCER_A'), 'ADAPTIVE STRATEGY also on the Gladiator Lancer');
  const adE = offerEntry(o, ad, 'U_HELLBLASTER_SQUAD_A');
  assert.ok((adE.variants ?? []).length === 3 && Boolean(adE.require_variant), 'ADAPTIVE STRATEGY: three doctrines, a choice required');
  assert.deepEqual(msT, ['U_GLADIATOR_LANCER_A'], 'MIGHT OF THE MACHINE SPIRIT offered on the Gladiator Lancer only');
  assert.ok(!msT.includes('U_RHINO_A') && !msT.includes('U_LAND_SPEEDER_A'), '…not on the Rhino (DEDICATED TRANSPORT) / Land Speeder (FLY)');
  assert.ok(!offerIds(offers(2, 'command_phase_main', { phase: 'command' })).includes(ad), 'not offered to P2 (Orks)');
  assert.ok(!offerIds(offers(1, 'unit_selected_to_move', { unit_id: 'U_HELLBLASTER_SQUAD_A', move_type: 'normal' })).includes(ad), 'not in another window');
  // END_COMMAND (Command phase, 2.11) opens command_phase_main for P1: the stand-in opens it.
  const r = act({ type: 'OPEN', player: 1, window_id: 'command_phase_main', ctx: { phase: 'command' } });
  assert.ok(r.success, r.error);
  assert.equal(pending().window_id, 'command_phase_main');
  assert.equal(pending().player, 1);
  const none = act({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'command_phase_main', stratagem_id: ad, target_unit_id: 'U_HELLBLASTER_SQUAD_A' });
  assert.equal(none.success, false, 'ADAPTIVE STRATEGY without a doctrine choice refused');
  let cp0 = cp(1);
  let u = act({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'command_phase_main', stratagem_id: ad, target_unit_id: 'U_HELLBLASTER_SQUAD_A', context: { variant_id: 'devastator' } });
  assert.ok(u.success && cp(1) === cp0 - 1, `USE ADAPTIVE STRATEGY (Devastator Doctrine) succeeds, CP -1: ${u.error ?? ''}`);
  const f = flags('U_HELLBLASTER_SQUAD_A');
  assert.ok(f.sw11e_doctrine === 'devastator' && Number(f.sw11e_doctrine_expires_player) === 1 && f.sm11e_adaptive_strategy === 'devastator', `per-unit doctrine keys written: ${JSON.stringify(f)}`);
  assert.ok(C.doctrineActiveId(S, 'U_HELLBLASTER_SQUAD_A', 'devastator') && !C.doctrineActiveId(S, 'U_HELLBLASTER_SQUAD_A', 'assault'), 'SWCommon.doctrine_active: devastator yes, assault no');
  assert.equal(pending().window_id, 'command_phase_main', 'window re-offered after the use');
  const reIds = offerIds(pending().offers ?? []);
  assert.ok(reIds.includes(ms) && !reIds.includes(ad), `…MACHINE SPIRIT still offered, ADAPTIVE STRATEGY not (once per phase): ${reIds}`);
  cp0 = cp(1);
  u = act({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'command_phase_main', stratagem_id: ms, target_unit_id: 'U_GLADIATOR_LANCER_A' });
  assert.ok(u.success && cp(1) === cp0 - 1, `USE MIGHT OF THE MACHINE SPIRIT succeeds, CP -1: ${u.error ?? ''}`);
  assert.equal(flags('U_GLADIATOR_LANCER_A').sm11e_machine_spirit, true, 'flag sm11e_machine_spirit');
  declinePending();
  const lancer = unit('U_GLADIATOR_LANCER_A');
  assert.equal(hook('apply_hit_bits', 4 | 2, lancer, {}, false, []), 2, 'hit bits: -1 to hit ignored (+1 kept)');
  assert.equal(hook('apply_wound_bits', 8, lancer, {}, false, []), 0, 'wound bits: -1 to wound ignored');
  assert.ok(hook<boolean>('ignores_bs_worsening', lancer, false) && !hook<boolean>('ignores_bs_worsening', lancer, true), 'BS worsening ignored (ranged)');
  const stack = new ModifierStack();
  stack.add('bs', 1, 'cover');
  stack.add('hit_roll', 1, 'heavy');
  stack.add('hit_roll', -1, 'damaged');
  const removed = hook<string[]>('filter_hit_stack', lancer, stack, false);
  assert.ok(removed.length === 2 && stack.net('hit_roll') === 1 && stack.net('bs') === 0, `hit stack: cover + damaged removed, [HEAVY] kept: ${removed}`);
  assert.ok(hook<boolean>('ignores_move_penalties', lancer), 'M penalties ignored');
  assert.ok(!hook<boolean>('ignores_bs_worsening', unit('U_LAND_SPEEDER_A'), false), 'another vehicle unaffected');
  // A/B ranged (same seeds): the Lancer shooting with an imposed -1 to hit.
  const board: Obj = structuredClone(S);
  board.units.U_GLADIATOR_LANCER_A.flags.effect_minus_one_hit = true;
  const offB: Obj = structuredClone(board);
  delete offB.units.U_GLADIATOR_LANCER_A.flags.sm11e_machine_spirit;
  const r1 = rangedAb(offB, board, 'U_GLADIATOR_LANCER_A', 'U_MEK_GUNZ_A', range(8100, 8130));
  assert.ok(r1[1] > r1[0], `A/B MACHINE SPIRIT vs an imposed -1 to hit: more hits ${r1}`);
  // Expiry: the opponent's Command phase does not end them; the owner's does.
  turnStart(2);
  assert.ok(C.doctrineActiveId(S, 'U_HELLBLASTER_SQUAD_A', 'devastator') && flags('U_GLADIATOR_LANCER_A').sm11e_machine_spirit === true, "still active at the start of P2's turn");
  turnStart(1);
  assert.ok(!('sw11e_doctrine' in flags('U_HELLBLASTER_SQUAD_A')) && !('sm11e_adaptive_strategy' in flags('U_HELLBLASTER_SQUAD_A')) && !('sm11e_machine_spirit' in flags('U_GLADIATOR_LANCER_A')), "expired at the start of P1's next Command phase");
  assert.equal(hook('apply_hit_bits', 4, unit('U_GLADIATOR_LANCER_A'), {}, false, []), 4, '…the vehicle no longer ignores -1 to hit');
  assert.ok(!can(1, ad, 'U_HELLBLASTER_SQUAD_A', { window_id: 'command_phase_main', variant_id: 'bogus' }).can_use, 'an unknown doctrine is refused');
  S.meta.active_player = 2;
  assert.ok(!can(1, ms, 'U_GLADIATOR_LANCER_A', { window_id: 'command_phase_main' }).can_use, "refused in the opponent's Command phase");
  S.meta.active_player = 1;
});

// ===========================================================================
test('unported-offer guard: a Godot-implemented SM row with no TS rule raises when its window opens (not a silent "no offer")', () => {
  stage(ACTIVE);
  phase(PHASE_SHOOTING);
  const w = 'unit_selected_to_shoot';
  const c = { phase: 'shooting', unit_id: 'U_HELLBLASTER_SQUAD_A' };
  const st = sid(1, CSV_STORM);
  assert.ok(offerIds(offers(1, w, c)).includes(st), 'every SM row ported: STORM OF DEVASTATION offered');
  const g = smCodexACombat as unknown as { ported: string[] };
  const saved = g.ported;
  g.ported = saved.filter((id) => id !== CSV_STORM);
  try {
    assert.throws(() => offers(1, w, c), (e: unknown) => e instanceof UnportedRuleError && /STORM OF DEVASTATION/.test(String((e as Error).message)) && /SMCodex11e/.test(String((e as Error).message)),
      'the window raises UnportedRuleError naming STORM OF DEVASTATION');
  } finally {
    g.ported = saved;
  }
  assert.ok(offerIds(offers(1, w, c)).includes(st), 'restored: offered again');
});

test('C. STORM OF DEVASTATION / HEADHUNTER / RELENTLESS ASSAULT / STRIKE FROM THE SHADOWS', () => {
  stage(ACTIVE);
  const st = sid(1, CSV_STORM);
  const hh = sid(1, CSV_HEADHUNTER);
  const ra = sid(1, CSV_RELENTLESS);
  const sa = sid(1, CSV_SHADOWS_A);
  const sb = sid(1, CSV_SHADOWS_B);
  phase(PHASE_SHOOTING);
  const w = 'unit_selected_to_shoot';
  const hb = offerIds(offers(1, w, { phase: 'shooting', unit_id: 'U_HELLBLASTER_SQUAD_A' }));
  assert.ok(hb.includes(st) && hb.includes(ra) && !hb.includes(hh) && !hb.includes(sa), `Hellblasters: STORM + RELENTLESS offered, HEADHUNTER / STRIKE not: ${hb}`);
  const lc = offerIds(offers(1, w, { phase: 'shooting', unit_id: 'U_GLADIATOR_LANCER_A' }));
  assert.ok(lc.includes(hh) && lc.includes(st), 'Gladiator Lancer: HEADHUNTER + STORM offered');
  assert.ok(!offerIds(offers(1, w, { phase: 'shooting', unit_id: 'U_LAND_SPEEDER_A' })).includes(hh), 'Land Speeder (FLY): HEADHUNTER not offered');
  assert.ok(!offerIds(offers(1, w, { phase: 'shooting', unit_id: 'U_INFILTRATOR_SQUAD_A' })).includes(sa), 'Infiltrators in the open: STRIKE FROM THE SHADOWS not offered');
  assert.deepEqual(offerIds(offers(2, w, { phase: 'shooting', unit_id: 'U_KOMMANDOS_A' })).filter((i) => SM_DISPATCHER.handles(getStratagem(ctx, S, i))), [], 'no Space Marine stratagem offered to P2 (Orks)');
  // SELECT_SHOOTER (Shooting phase, 2.13) opens unit_selected_to_shoot: the stand-in opens it.
  act({ type: 'OPEN', player: 1, window_id: w, ctx: { phase: 'shooting', unit_id: 'U_HELLBLASTER_SQUAD_A' } });
  assert.equal(pending().window_id, w);
  let cp0 = cp(1);
  let u = act({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: w, stratagem_id: st, target_unit_id: 'U_HELLBLASTER_SQUAD_A' });
  assert.ok(u.success && cp(1) === cp0 - 1, `USE STORM OF DEVASTATION succeeds, CP -1: ${u.error ?? ''}`);
  assert.ok(flags('U_HELLBLASTER_SQUAD_A').effect_ignores_cover === true && attackIgnoresCover(unit('U_HELLBLASTER_SQUAD_A'), {}, { fromWeapon }), "the engine's [IGNORES COVER] grant is on");
  assert.ok(!can(1, ra, 'U_HELLBLASTER_SQUAD_A', { window_id: w, unit_id: 'U_HELLBLASTER_SQUAD_A', variant_id: 'sustained' }).can_use, '15.01: RELENTLESS ASSAULT refused on the Hellblasters this phase');
  assert.ok(!can(1, st, 'U_GLADIATOR_LANCER_A', { window_id: w, unit_id: 'U_GLADIATOR_LANCER_A' }).can_use, 'once per phase: STORM refused on the Lancer');
  declinePending();
  phaseEnd(PHASE_SHOOTING);
  assert.ok(!('effect_ignores_cover' in flags('U_HELLBLASTER_SQUAD_A')) && !('sm11e_storm_of_devastation' in flags('U_HELLBLASTER_SQUAD_A')), 'expiry: [IGNORES COVER] grant + marker cleared');
  resetUsage();
  flags('U_GLADIATOR_LANCER_A').effect_ignores_cover = true;
  use(1, st, 'U_GLADIATOR_LANCER_A', { window_id: w, unit_id: 'U_GLADIATOR_LANCER_A' });
  phaseEnd(PHASE_SHOOTING);
  assert.equal(flags('U_GLADIATOR_LANCER_A').effect_ignores_cover, true, 'a pre-existing [IGNORES COVER] is kept at expiry');
  delete flags('U_GLADIATOR_LANCER_A').effect_ignores_cover;
  // HEADHUNTER DOCTRINE.
  resetUsage();
  u = use(1, hh, 'U_GLADIATOR_LANCER_A', { window_id: w, unit_id: 'U_GLADIATOR_LANCER_A' });
  assert.ok(u.success, `USE HEADHUNTER DOCTRINE succeeds: ${u.error ?? ''}`);
  const lancer = unit('U_GLADIATOR_LANCER_A');
  assert.equal(hook<Obj>('attack_grants', lancer, unit('U_MEK_GUNZ_A'), false).lethal, 'Headhunter Doctrine', 'lethal vs the Mek Gunz (VEHICLE)');
  assert.ok(hook<Obj>('attack_grants', lancer, unit('U_KOMMANDOS_A'), false).lethal === '' && hook<Obj>('attack_grants', lancer, unit('U_MEK_GUNZ_A'), true).lethal === '', '…not vs the Kommandos (INFANTRY), not in melee');
  const board: Obj = structuredClone(S);
  board.units.U_MEK_GUNZ_A.meta.stats.toughness = 20;
  for (const m of board.units.U_MEK_GUNZ_A.models) {
    m.wounds = 99;
    m.current_wounds = 99;
  }
  const offB: Obj = structuredClone(board);
  delete offB.units.U_GLADIATOR_LANCER_A.flags.sm11e_headhunter;
  const hab = rangedAb(offB, board, 'U_GLADIATOR_LANCER_A', 'U_MEK_GUNZ_A', range(8200, 8500));
  assert.ok(hab[0] === hab[1] && hab[5] > hab[4], `A/B HEADHUNTER vs a T20 VEHICLE: same hits, more wounds lost ${hab}`);
  phaseEnd(PHASE_SHOOTING);
  assert.ok(!('sm11e_headhunter' in flags('U_GLADIATOR_LANCER_A')), 'expiry: sm11e_headhunter cleared');
  // RELENTLESS ASSAULT — the variant choice.
  resetUsage();
  const raE = offerEntry(offers(1, w, { phase: 'shooting', unit_id: 'U_HELLBLASTER_SQUAD_A' }), ra, 'U_HELLBLASTER_SQUAD_A');
  assert.ok((raE.variants ?? []).length === 2 && Boolean(raE.require_variant), `RELENTLESS ASSAULT: two options, a choice required: ${JSON.stringify(raE)}`);
  u = use(1, ra, 'U_HELLBLASTER_SQUAD_A', { window_id: w, unit_id: 'U_HELLBLASTER_SQUAD_A', variant_id: 'sustained' });
  assert.ok(u.success, `USE RELENTLESS ASSAULT (sustained) succeeds: ${u.error ?? ''}`);
  const hbu = unit('U_HELLBLASTER_SQUAD_A');
  assert.ok(Number(hook<Obj>('attack_grants', hbu, unit('U_KOMMANDOS_A'), false).sustained) === 1 && Number(hook<Obj>('attack_grants', hbu, unit('U_MEK_GUNZ_A'), false).sustained) === 0, '[SUSTAINED HITS 1] vs INFANTRY, not vs a VEHICLE');
  phaseEnd(PHASE_SHOOTING);
  assert.ok(!('sm11e_relentless_assault' in flags('U_HELLBLASTER_SQUAD_A')), 'expiry: sm11e_relentless_assault cleared');
  const tkw = ['ADEPTUS ASTARTES', 'INFANTRY', 'TACTICUS'];
  const W = meleeWeapon('3', '4', '1', '6');
  const abm = ab(meleeBoard({}, tkw, W, 3, 4), meleeBoard({ sm11e_relentless_assault: 'sustained' }, tkw, W, 3, 4), range(8300, 8330));
  assert.ok(abm[0] === abm[1] && abm[3] > abm[2], `A/B RELENTLESS (sustained) melee vs INFANTRY: same rolled hits, more wounds ${abm}`);
  const abv = ab(meleeBoard({}, tkw, W, 3, 10, {}, 7, 20, ['VEHICLE']), meleeBoard({ sm11e_relentless_assault: 'lethal' }, tkw, W, 3, 10, {}, 7, 20, ['VEHICLE']), range(8300, 8330));
  assert.ok(abv[5] > abv[4], `A/B RELENTLESS (lethal) melee vs a T10 VEHICLE: more wounds lost ${abv}`);
  const abx = ab(meleeBoard({}, tkw, W, 3, 10, {}, 7, 20, ['INFANTRY']), meleeBoard({ sm11e_relentless_assault: 'lethal' }, tkw, W, 3, 10, {}, 7, 20, ['INFANTRY']), range(8300, 8320));
  assert.equal(abx[4], abx[5], `…the lethal option does nothing vs INFANTRY ${abx}`);
  // STRIKE FROM THE SHADOWS — hidden PHOBOS only.
  resetUsage();
  ruinUnder('U_INFILTRATOR_SQUAD_A');
  assert.ok(unitIsHidden(e(), 'U_INFILTRATOR_SQUAD_A'), 'Infiltrators inside a dense ruin are hidden (13.09)');
  const inf = offerIds(offers(1, w, { phase: 'shooting', unit_id: 'U_INFILTRATOR_SQUAD_A' }));
  assert.ok(inf.includes(sa) && inf.includes(sb), `hidden Infiltrators: both STRIKE FROM THE SHADOWS rows offered: ${inf}`);
  u = use(1, sa, 'U_INFILTRATOR_SQUAD_A', { window_id: w, unit_id: 'U_INFILTRATOR_SQUAD_A' });
  assert.ok(u.success, `USE STRIKE FROM THE SHADOWS succeeds: ${u.error ?? ''}`);
  const g = hook<Obj>('attack_grants', unit('U_INFILTRATOR_SQUAD_A'), unit('U_KOMMANDOS_A'), false);
  assert.ok(Number(g.strength) === 1 && g.lethal === 'Strike from the Shadows' && Number(hook<Obj>('attack_grants', unit('U_INFILTRATOR_SQUAD_A'), unit('U_KOMMANDOS_A'), true).strength) === 1, '+1 S and [LETHAL HITS] (ranged and melee)');
  const pkw = ['ADEPTUS ASTARTES', 'INFANTRY', 'PHOBOS'];
  const abs = ab(meleeBoard({}, pkw, W, 3, 5), meleeBoard({ sm11e_strike_shadows: true }, pkw, W, 3, 5), range(8400, 8430));
  assert.ok(abs[0] === abs[1] && abs[3] > abs[2], `A/B STRIKE FROM THE SHADOWS melee S4 vs T5: same hits, more wounds ${abs}`);
  phaseEnd(PHASE_SHOOTING);
  assert.ok(!('sm11e_strike_shadows' in flags('U_INFILTRATOR_SQUAD_A')), 'expiry: sm11e_strike_shadows cleared');
  S.meta.active_player = 2;
  assert.ok(!can(1, sa, 'U_INFILTRATOR_SQUAD_A', { window_id: w, unit_id: 'U_INFILTRATOR_SQUAD_A' }).can_use, "STRIKE refused in the opponent's Shooting phase");
  S.meta.active_player = 1;
  S.board.terrain_features = [];
});

// ===========================================================================
test('D. ARMOUR OF CONTEMPT / A WORTHY DEATH / HURTLING TARGETS / UMBRAL EVASION / LAYERED CERAMITE', () => {
  stage(ACTIVE);
  const ac = sid(1, CSV_CONTEMPT);
  const wd = sid(1, CSV_WORTHY);
  phase(PHASE_FIGHT);
  const w = 'enemy_targets_unit_fight';
  const c: Obj = { phase: 'fight', attacker_unit_id: 'U_BOYZ_B', target_unit_ids: ['U_ASSAULT_INTERCESSOR_SQUAD_A'] };
  const o = offers(1, w, c);
  assert.ok(offerTargets(o, ac).join() === 'U_ASSAULT_INTERCESSOR_SQUAD_A' && offerTargets(o, wd).join() === 'U_ASSAULT_INTERCESSOR_SQUAD_A', `ARMOUR OF CONTEMPT + A WORTHY DEATH offered: ${offerIds(o)}`);
  assert.ok(!can(1, ac, 'U_OUTRIDER_SQUAD_A', { ...c, window_id: w }).can_use, 'not for a unit that was not targeted');
  act({ type: 'OPEN', player: 1, window_id: w, ctx: c });
  let cp0 = cp(1);
  let u = act({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: w, stratagem_id: ac, target_unit_id: 'U_ASSAULT_INTERCESSOR_SQUAD_A' });
  assert.ok(u.success && cp(1) === cp0 - 1, `USE ARMOUR OF CONTEMPT succeeds, CP -1: ${u.error ?? ''}`);
  const f = flags('U_ASSAULT_INTERCESSOR_SQUAD_A').sm11e_armour_of_contempt;
  assert.ok(f && (f.attacker_ids ?? []).includes('U_BOYZ_B'), `flag records the attacker: ${JSON.stringify(f)}`);
  const aiu = unit('U_ASSAULT_INTERCESSOR_SQUAD_A');
  const ap = (v: number): number => hook<number>('modify_ap', v, {}, aiu);
  assert.deepEqual([ap(2), ap(1), ap(0), ap(-2)], [1, 0, 0, -1], 'modify_ap: AP 2 -> 1, AP 1 -> 0, AP 0 stays 0 (both sign conventions)');
  const okw = ['ORKS', 'INFANTRY'];
  const Wap = meleeWeapon('3', '5', '1', '6', '-2');
  const r = ab(meleeBoard({}, okw, Wap, 3, 4, {}, 3), meleeBoard({}, okw, Wap, 3, 4, { sm11e_armour_of_contempt: { attacker_ids: ['U_ATK'] } }, 3), range(8500, 8530));
  assert.ok(r[2] === r[3] && r[5] < r[4], `A/B AP-2 vs Sv3+: same wounds, fewer wounds lost ${r}`);
  applyDiffs(S, ctx.codex.each('on_unit_has_attacked', e(), 'U_NOBZ_A'));
  assert.ok('sm11e_armour_of_contempt' in flags('U_ASSAULT_INTERCESSOR_SQUAD_A'), 'another enemy unit attacking does not end it');
  applyDiffs(S, ctx.codex.each('on_unit_has_attacked', e(), 'U_BOYZ_B'));
  assert.ok(!('sm11e_armour_of_contempt' in flags('U_ASSAULT_INTERCESSOR_SQUAD_A')), 'ends once the Boyz have attacked');
  declinePending();
  // A WORTHY DEATH: the engine's Fight On Death keys (the intercept itself is FightPhase, 2.15).
  resetUsage();
  u = use(1, wd, 'U_ASSAULT_INTERCESSOR_SQUAD_A', { ...c, window_id: w });
  assert.ok(u.success, `USE A WORTHY DEATH succeeds: ${u.error ?? ''}`);
  assert.equal(flags('U_ASSAULT_INTERCESSOR_SQUAD_A').ork11e_fod_mode, 'sm11e_worthy_death', 'Fight On Death mode sm11e_worthy_death');
  const fod = hook<Obj>('fod_roll', 'U_ASSAULT_INTERCESSOR_SQUAD_A', 0); // FightPhase.gd:3132 rolls for a unit in this mode
  assert.ok(hook<boolean>('is_fod_mode', 'sm11e_worthy_death') && Number(fod.pass) === 4 && Number(fod.mod) === 0, 'FOD roll: 4+, no modifier');
  phaseEnd(PHASE_FIGHT);
  assert.ok(!('ork11e_fod_mode' in flags('U_ASSAULT_INTERCESSOR_SQUAD_A')), 'expiry: the FOD mode is cleared');
  resetUsage();
  S.phase_state.fight = { units_that_fought: ['U_ASSAULT_INTERCESSOR_SQUAD_A'], active_fighter_id: '' };
  assert.ok(!can(1, wd, 'U_ASSAULT_INTERCESSOR_SQUAD_A', { ...c, window_id: w }).can_use, 'A WORTHY DEATH refused once the unit has been selected to fight');
  S.phase_state.fight = { units_that_fought: [], active_fighter_id: 'U_ASSAULT_INTERCESSOR_SQUAD_A' };
  assert.ok(!can(1, wd, 'U_ASSAULT_INTERCESSOR_SQUAD_A', { ...c, window_id: w }).can_use, '…and while it is the active fighter');
  S.phase_state.fight = { units_that_fought: [], active_fighter_id: '' };
  // Opponent's Shooting phase (reactive fixture): ARMOUR OF CONTEMPT / HURTLING / UMBRAL.
  stage(REACTIVE);
  const ac2 = sid(2, CSV_CONTEMPT);
  const ht = sid(2, CSV_HURTLING);
  const ue = sid(2, CSV_UMBRAL);
  phase(PHASE_SHOOTING);
  const sw = 'enemy_targets_unit_shooting';
  const b0: Obj = { phase: 'shooting', attacker_unit_id: 'U_FLASH_GITZ_A' };
  assert.deepEqual(offerTargets(offers(2, sw, { ...b0, target_unit_ids: ['U_LAND_SPEEDER_A'] }), ht), ['U_LAND_SPEEDER_A'], 'HURTLING TARGETS offered on the targeted Land Speeder (SPEEDER)');
  assert.ok(!offerIds(offers(2, sw, { ...b0, target_unit_ids: ['U_HELLBLASTER_SQUAD_A'] })).includes(ht), 'HURTLING TARGETS not on the Hellblasters');
  assert.ok(offerTargets(offers(2, sw, { ...b0, target_unit_ids: ['U_INFILTRATOR_SQUAD_A'] }), ue).join() === 'U_INFILTRATOR_SQUAD_A' && !offerIds(offers(2, sw, { ...b0, target_unit_ids: ['U_LAND_SPEEDER_A'] })).includes(ue), 'UMBRAL EVASION on the Infiltrators (PHOBOS), not the Land Speeder');
  assert.ok(offerIds(offers(2, sw, { ...b0, target_unit_ids: ['U_HELLBLASTER_SQUAD_A'] })).includes(ac2), "ARMOUR OF CONTEMPT offered in the opponent's Shooting phase");
  // ShootingPhase._check_reactive_stratagems (2.13) reads getReactiveStratagemsForShooting.
  const rows = getReactiveStratagemsForShooting(ctx, S, 2, ['U_LAND_SPEEDER_A'], b0);
  assert.ok(rows.some((x) => String(x.stratagem?.id ?? '') === ht), "HURTLING TARGETS in the defender's reactive list");
  cp0 = cp(2);
  u = use(2, ht, 'U_LAND_SPEEDER_A', { ...b0, window_id: sw, target_unit_ids: ['U_LAND_SPEEDER_A'] });
  assert.ok(u.success && cp(2) === cp0 - 1, `USE HURTLING TARGETS succeeds, CP -1: ${u.error ?? ''}`);
  const ls = unit('U_LAND_SPEEDER_A');
  assert.ok((hook<number>('apply_hit_bits', 0, {}, ls, false, []) & 4) === 4 && hook<number>('apply_hit_bits', 0, {}, ls, true, []) === 0, 'ranged attacks that target it: -1 to hit; melee unaffected');
  const ledger: Obj[] = [];
  hook('apply_hit_bits', 0, {}, ls, false, ledger);
  assert.ok(ledger.some((x) => x.source === 'Hurtling Targets'), `named in the modifier ledger: ${JSON.stringify(ledger)}`);
  const board: Obj = structuredClone(S);
  const offB: Obj = structuredClone(board);
  delete offB.units.U_LAND_SPEEDER_A.flags.sm11e_hurtling_targets;
  const rab = rangedAb(offB, board, 'U_FLASH_GITZ_A', 'U_LAND_SPEEDER_A', range(8700, 8730));
  assert.ok(rab[1] < rab[0], `A/B HURTLING TARGETS (Flash Gitz vs Land Speeder): fewer hits ${rab}`);
  phaseEnd(PHASE_SHOOTING);
  assert.ok(!('sm11e_hurtling_targets' in flags('U_LAND_SPEEDER_A')), 'expiry at the end of the phase');
  resetUsage();
  u = use(2, ue, 'U_INFILTRATOR_SQUAD_A', { ...b0, window_id: sw, target_unit_ids: ['U_INFILTRATOR_SQUAD_A'] });
  assert.ok(u.success && (hook<number>('apply_hit_bits', 0, {}, unit('U_INFILTRATOR_SQUAD_A'), false, []) & 4) === 4, `USE UMBRAL EVASION succeeds; -1 to hit: ${u.error ?? ''}`);
  phaseEnd(PHASE_SHOOTING);
  stage(ACTIVE);
  assert.ok(!can(1, sid(1, CSV_HURTLING), 'U_LAND_SPEEDER_A', { window_id: sw, attacker_unit_id: 'U_FLASH_GITZ_A', target_unit_ids: ['U_LAND_SPEEDER_A'] }).can_use, 'HURTLING TARGETS refused in its own turn');
  // LAYERED CERAMITE — S panel, any phase, VEHICLE.
  stage(REACTIVE);
  const lc = sid(2, CSV_CERAMITE);
  phase(PHASE_SHOOTING);
  const panel = can(2, lc);
  assert.ok(panel.can_use, `S panel: LAYERED CERAMITE usable in the opponent's Shooting phase: ${JSON.stringify(panel)}`);
  assert.ok(can(2, lc, 'U_GLADIATOR_LANCER_A').can_use && !can(2, lc, 'U_HELLBLASTER_SQUAD_A').can_use && !can(2, lc, 'U_KOMMANDOS_A').can_use, 'target: Gladiator Lancer yes, Hellblasters no, an Ork unit no');
  cp0 = cp(2);
  u = use(2, lc, 'U_GLADIATOR_LANCER_A');
  assert.ok(u.success && cp(2) === cp0 - 1, `use succeeds, CP -1: ${u.error ?? ''}`);
  const lu = unit('U_GLADIATOR_LANCER_A');
  assert.ok(getUnitFnpVs(lu, false, true, e()) === 5 && getUnitFnpVs(lu, false, false, e()) === 0, 'FNP 5+ against mortal wounds, not ordinary damage');
  let lostOff = 0;
  let lostOn = 0;
  const mb: Obj = structuredClone(S);
  const moff: Obj = structuredClone(mb);
  delete moff.units.U_GLADIATOR_LANCER_A.flags.sm11e_layered_ceramite;
  for (const sd of range(8800, 8820)) {
    const bo = structuredClone(moff);
    const bn = structuredClone(mb);
    lostOff += applyMortalWounds(envOf(ctx, bo), 'U_GLADIATOR_LANCER_A', 4, bo, new GodotRng(sd)).wounds_applied;
    lostOn += applyMortalWounds(envOf(ctx, bn), 'U_GLADIATOR_LANCER_A', 4, bn, new GodotRng(sd)).wounds_applied;
  }
  assert.ok(lostOn < lostOff, `A/B 4 mortal wounds x 20 seeds: fewer applied (${lostOff} -> ${lostOn})`);
  assert.ok(!can(2, lc, 'U_GLADIATOR_LANCER_A').can_use, 'once per phase');
  phaseEnd(PHASE_SHOOTING);
  assert.ok(!('sm11e_layered_ceramite' in flags('U_GLADIATOR_LANCER_A')), 'expiry at the end of the phase');
  resetUsage();
  phase(PHASE_FIGHT);
  assert.ok(can(2, lc, 'U_GLADIATOR_LANCER_A').can_use, 'usable in the Fight phase too (any phase)');
});

// ===========================================================================
test('E. RESPONSIVE TACTICS / TRANSHUMAN REACTIONS / SUDDEN ONSLAUGHT / AGGRESSIVE DISEMBARKATION / STORM AND SECURE / MORTIS SNARES', () => {
  stage(REACTIVE);
  const rt = sid(2, CSV_RESPONSIVE);
  const tr = sid(2, CSV_REACTIONS);
  phase(PHASE_MOVEMENT);
  const w = 'enemy_ended_move';
  const far: Obj = { phase: 'movement', enemy_unit_id: 'U_WARBIKERS_A', move_type: 'normal' };
  assert.ok(!offerIds(offers(2, w, far)).includes(rt) && !offerIds(offers(2, w, far)).includes(tr), 'Warbikers far away: RESPONSIVE TACTICS / TRANSHUMAN REACTIONS not offered');
  translate('U_WARBIKERS_A', -6.0, 11.0);
  let o = offers(2, w, far);
  const rtT = offerTargets(o, rt);
  const trT = offerTargets(o, tr);
  assert.ok(rtT.includes('U_HELLBLASTER_SQUAD_A'), `RESPONSIVE TACTICS offered on the Hellblasters (INFANTRY within 8"): ${rtT}`);
  assert.ok(!rtT.includes('U_ASSAULT_INTERCESSOR_SQUAD_A') && !rtT.includes('U_OUTRIDER_SQUAD_A') && !rtT.includes('U_LAND_SPEEDER_A'), `…not on the engaged units / the Land Speeder: ${rtT}`);
  assert.ok(trT.includes('U_INFILTRATOR_SQUAD_A') && !trT.includes('U_HELLBLASTER_SQUAD_A'), `TRANSHUMAN REACTIONS offered on the Infiltrators (PHOBOS): ${trT}`);
  act({ type: 'OPEN', player: 2, window_id: w, ctx: far });
  let cp0 = cp(2);
  followups.length = 0;
  let u = act({ type: 'USE_WINDOW_STRATAGEM', player: 2, window_id: w, stratagem_id: rt, target_unit_id: 'U_HELLBLASTER_SQUAD_A' });
  assert.ok(u.success && cp(2) === cp0 - 1, `USE RESPONSIVE TACTICS succeeds, CP -1: ${u.error ?? ''}`);
  const rmv = followups.find((x) => x.type === 'reactive_normal_move') ?? {};
  assert.ok(rmv.unit_id === 'U_HELLBLASTER_SQUAD_A' && Number(rmv.max_inches) >= 1 && Number(rmv.max_inches) <= 6, `normal-move follow-up for P2: up to D6": ${JSON.stringify(rmv)}`);
  // TRANSHUMAN REACTIONS with the tactical doctrine: a flat 6".
  stage(REACTIVE);
  phase(PHASE_MOVEMENT);
  translate('U_WARBIKERS_A', -6.0, 11.0);
  flags('U_INFILTRATOR_SQUAD_A').sw11e_doctrine = 'tactical';
  const trS = getStratagem(ctx, S, tr);
  let res = smCodexAMovement.apply!(e(), trS, 'U_INFILTRATOR_SQUAD_A', far) as Obj;
  assert.ok(Number(res.followup.max_inches) === 6 && Number(res.followup.roll) === 0, `TRANSHUMAN REACTIONS with the tactical doctrine: up to 6" (no roll): ${JSON.stringify(res)}`);
  delete flags('U_INFILTRATOR_SQUAD_A').sw11e_doctrine;
  res = smCodexAMovement.apply!(e(), trS, 'U_INFILTRATOR_SQUAD_A', far) as Obj;
  assert.ok(Number(res.followup.max_inches) === Number(res.followup.roll) && Number(res.followup.roll) >= 1, '…without it: up to D6"');
  stage(ACTIVE);
  translate('U_WARBIKERS_A', -6.0, 11.0);
  assert.ok(!can(1, sid(1, CSV_RESPONSIVE), 'U_HELLBLASTER_SQUAD_A', { ...far, window_id: w }).can_use, 'refused in its own Movement phase');
  // SUDDEN ONSLAUGHT (active). BEGIN_ADVANCE (2.12) opens unit_selected_to_move: the stand-in opens it.
  stage(ACTIVE);
  const so = sid(1, CSV_ONSLAUGHT);
  phase(PHASE_MOVEMENT);
  assert.ok(!offerIds(offers(1, 'unit_selected_to_move', { phase: 'movement', unit_id: 'U_LAND_SPEEDER_A', move_type: 'normal' })).includes(so), 'not offered for a normal move');
  assert.ok(!offerIds(offers(1, 'unit_selected_to_move', { phase: 'movement', unit_id: 'U_HELLBLASTER_SQUAD_A', move_type: 'advance' })).includes(so), 'not on the Hellblasters (INFANTRY)');
  act({ type: 'OPEN', player: 1, window_id: 'unit_selected_to_move', ctx: { phase: 'movement', unit_id: 'U_LAND_SPEEDER_A', move_type: 'advance' } });
  assert.ok(pending().window_id === 'unit_selected_to_move' && offerIds(pending().offers ?? []).includes(so), 'the advance window offers SUDDEN ONSLAUGHT');
  cp0 = cp(1);
  u = act({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'unit_selected_to_move', stratagem_id: so, target_unit_id: 'U_LAND_SPEEDER_A' });
  assert.ok(u.success && cp(1) === cp0 - 1, `USE SUDDEN ONSLAUGHT succeeds, CP -1: ${u.error ?? ''}`);
  declinePending();
  assert.ok(hook<boolean>('advance_roll_six', 'U_LAND_SPEEDER_A') && !hook<boolean>('advance_roll_six', 'U_HELLBLASTER_SQUAD_A'), 'MovementPhase hook advance_roll_six: the advance roll is a 6');
  phaseEnd(PHASE_MOVEMENT);
  assert.ok(!('sm11e_sudden_onslaught' in flags('U_LAND_SPEEDER_A')), 'expiry: sm11e_sudden_onslaught cleared');
  // AGGRESSIVE DISEMBARKATION (active). DISEMBARK_UNIT (2.12) opens unit_selected_to_move (move_type disembark).
  stage(ACTIVE);
  const ag = sid(1, CSV_AGGRESSIVE);
  phase(PHASE_MOVEMENT);
  const dctx = { phase: 'movement', unit_id: 'U_INTERCESSOR_SQUAD_A', move_type: 'disembark' };
  const dOff = offerIds(offers(1, 'unit_selected_to_move', dctx));
  assert.ok(dOff.includes(ag) && !dOff.includes(sid(1, CSV_ONSLAUGHT)), `the disembark window offers AGGRESSIVE DISEMBARKATION, not SUDDEN ONSLAUGHT: ${dOff}`);
  const within = { within_range: false, distance_inches: 2.5 };
  assert.ok(!hook<boolean>('disembark_range_ok', 'U_INTERCESSOR_SQUAD_A', within, 3.0), 'without the stratagem: a model only WITHIN 3" (not wholly) is refused');
  act({ type: 'OPEN', player: 1, window_id: 'unit_selected_to_move', ctx: dctx });
  cp0 = cp(1);
  u = act({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'unit_selected_to_move', stratagem_id: ag, target_unit_id: 'U_INTERCESSOR_SQUAD_A' });
  assert.ok(u.success && cp(1) === cp0 - 1, `USE AGGRESSIVE DISEMBARKATION succeeds, CP -1: ${u.error ?? ''}`);
  assert.ok(hook<boolean>('disembark_range_ok', 'U_INTERCESSOR_SQUAD_A', within, 3.0), 'with it: the same placement is valid (within, not wholly within)');
  assert.ok(!hook<boolean>('disembark_range_ok', 'U_INTERCESSOR_SQUAD_A', { within_range: false, distance_inches: 3.2 }, 3.0), '…but not beyond the set-up distance');
  phaseEnd(PHASE_MOVEMENT);
  assert.ok(!('sm11e_aggressive_disembark' in flags('U_INTERCESSOR_SQUAD_A')), 'expiry: sm11e_aggressive_disembark cleared');
  // STORM AND SECURE + MORTIS SNARES (active). END_MOVEMENT (2.12) opens movement_phase_end.
  stage(ACTIVE);
  const ss = sid(1, CSV_SECURE);
  const ms = sid(1, CSV_SNARES);
  phase(PHASE_MOVEMENT);
  const mpe = offers(1, 'movement_phase_end', { phase: 'movement' });
  assert.ok(offerTargets(mpe, ss).join() === 'U_RHINO_A' && (offerEntry(mpe, ss, 'U_RHINO_A').secondary?.options ?? []).map((x: Obj) => x.id).join() === 'obj_home_2', `STORM AND SECURE offered on the Rhino with obj_home_2: ${JSON.stringify(offerEntry(mpe, ss, 'U_RHINO_A'))}`);
  assert.ok(!offerTargets(mpe, ss).includes('U_IMPULSOR_A'), '…not on the Impulsor (nothing embarked)');
  const snT = offerTargets(mpe, ms);
  assert.ok(snT.includes('U_INCURSOR_SQUAD_A') && snT.includes('U_INFILTRATOR_SQUAD_A') && !snT.includes('U_SCOUT_SQUAD_A'), `MORTIS SNARES offered on the Incursors + Infiltrators, not the Scouts: ${snT}`);
  act({ type: 'OPEN', player: 1, window_id: 'movement_phase_end', ctx: { phase: 'movement' } });
  assert.equal(pending().window_id, 'movement_phase_end');
  const miss = act({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'movement_phase_end', stratagem_id: ss, target_unit_id: 'U_RHINO_A', context: {} });
  assert.equal(miss.success, false, 'STORM AND SECURE without the objective choice refused');
  cp0 = cp(1);
  u = act({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'movement_phase_end', stratagem_id: ss, target_unit_id: 'U_RHINO_A', context: { secondary_id: 'obj_home_2' } });
  assert.ok(u.success && cp(1) === cp0 - 1, `USE STORM AND SECURE succeeds, CP -1: ${u.error ?? ''}`);
  assert.equal(C.objectiveSecuredBy(S, 'obj_home_2'), 1, 'obj_home_2 is secured by Player 1 (14.03)');
  declinePending();
  cp0 = cp(1);
  u = use(1, ms, 'U_INCURSOR_SQUAD_A', { window_id: 'movement_phase_end', phase: 'movement', secondary_id: 'obj_nml_2' });
  assert.ok(u.success && cp(1) === cp0 - 1, `USE MORTIS SNARES succeeds, CP -1: ${u.error ?? ''}`);
  assert.ok(snaredObjectives(S, 1).includes('obj_nml_2'), 'obj_nml_2 is snared');
  phaseEnd(PHASE_MOVEMENT);
  assert.ok(snaredObjectives(S, 1).includes('obj_nml_2') && !('sm11e_mortis_snares' in flags('U_INCURSOR_SQUAD_A')), 'the snare outlasts the phase (only the marker expires)');
  // Trigger (SMCodex11e.on_action_begin / on_action_applied around each action).
  const begin = (t: string): void => applyDiffs(S, ctx.codex.each('on_action_begin', e(), t));
  const applied = (p: string): Obj[] => {
    const d = ctx.codex.concat('on_action_applied', e(), p) as Obj[];
    applyDiffs(S, d);
    return d.filter((x) => !String(x.path).startsWith('phase_state.'));
  };
  begin('CONFIRM_UNIT_MOVE');
  translate('U_HELLBLASTER_SQUAD_A', 0.5, 0.0);
  assert.ok(applied('Movement').length === 0 && snaredObjectives(S, 1).includes('obj_nml_2'), 'a friendly unit moving does not trigger it');
  translate('U_HELLBLASTER_SQUAD_A', -0.5, 0.0);
  begin('DEBUG_MOVE');
  translate('U_NOBZ_A', -3.0, 8.0);
  assert.ok(applied('Movement').length === 0 && snaredObjectives(S, 1).includes('obj_nml_2'), 'a DEBUG_MOVE into range does not trigger it');
  begin('SHOOT');
  unit('U_NOBZ_A').models[0].alive = false;
  assert.ok(applied('Shooting').length === 0 && snaredObjectives(S, 1).includes('obj_nml_2'), 'an enemy unit in range losing a model does not trigger it');
  unit('U_NOBZ_A').models[0].alive = true;
  begin('DEBUG_MOVE');
  translate('U_NOBZ_A', 3.0, -8.0);
  applied('Movement');
  const wounds = (): number => unit('U_WARBIKERS_A').models.filter((m: Obj) => m.alive !== false).reduce((n: number, m: Obj) => n + Number(m.current_wounds), 0);
  const wbBefore = wounds();
  begin('STAGE_MODEL_MOVE');
  translate('U_WARBIKERS_A', 10.0, 13.0);
  assert.ok(applied('Movement').length === 0 && snaredObjectives(S, 1).includes('obj_nml_2'), 'a staged (unfinished) enemy move does not trigger it');
  assert.ok(C.groupInObjectiveRange(S, 'U_WARBIKERS_A', C.objectiveById(S, 'obj_nml_2')), 'setup: the Warbikers are in range of obj_nml_2');
  begin('CONFIRM_UNIT_MOVE');
  const sd = applied('Movement');
  assert.ok(!snaredObjectives(S, 1).includes('obj_nml_2'), 'the enemy unit ending its move in range triggers it: the objective is no longer snared');
  const wbAfter = wounds();
  assert.ok(sd.some((x) => String(x.path) === 'factions.1.sm11e_snared_objectives'), 'the snared list write is in the returned diffs');
  const snareLine = LOG.lines.filter((l) => l.startsWith('SMCodexACommand: MORTIS SNARES: ')).at(-1) ?? '';
  assert.ok(wbAfter < wbBefore || snareLine.includes('no effect; the objective is no longer snared'), `on a 2+ the enemy unit lost wounds (${wbBefore} -> ${wbAfter}) or the log shows the 1: ${snareLine}`);
  assert.ok(/D6 = \d/.test(snareLine), 'the MORTIS SNARES D6 roll is logged');
  begin('CONFIRM_UNIT_MOVE');
  translate('U_WARBIKERS_A', 0.3, 0.0);
  assert.equal(applied('Movement').length, 0, 'it triggers only once');
  S.meta.active_player = 2;
  assert.ok(!can(1, ss, 'U_RHINO_A', { window_id: 'movement_phase_end', secondary_id: 'obj_home_2' }).can_use, "STORM AND SECURE refused at the end of the opponent's Movement phase");
  S.meta.active_player = 1;
});

test('E2. MORTIS SNARES hooks are neutral for a game with no snare', () => {
  stage(ACTIVE);
  const before = JSON.stringify(S);
  assert.deepEqual(ctx.codex.each('on_action_begin', e(), 'CONFIRM_UNIT_MOVE'), []);
  translate('U_WARBIKERS_A', 1.0, 0.0);
  assert.deepEqual(ctx.codex.concat('on_action_applied', e(), 'Movement'), []);
  translate('U_WARBIKERS_A', -1.0, 0.0);
  assert.equal(JSON.stringify(S), before);
});

// ===========================================================================
// The Fight phase as the fight_move_* hooks see it (FightPhase, 2.15).
function moveEnvOf(): Obj {
  return {
    ctx,
    state: S,
    eng: {
      checkUnitsInEngagementRange: (a: Obj, b: Obj, bd: Obj) => checkUnitsInEngagementRange(a, b, bd),
      isUnitEngaged: (id: string, bd: Obj) => isUnitEngaged(id, bd),
      isUnitUnengaged: (id: string, bd: Obj) => !isUnitEngaged(id, bd),
      isTargetWithinRangeInches: () => false,
    },
  };
}
function fightPhase(ai: boolean): SmFightMovePhase & { log: string[]; finished: Obj[] } {
  const log: string[] = [];
  const finished: Obj[] = [];
  return {
    log,
    finished,
    logPhaseMessage: (m) => log.push(m),
    isAiWindowDecider: () => ai,
    applySyncDiffs: (d) => applyStateChanges(S, d),
    applyPhaseState: (d) => applyStateChanges(S, d),
    createResult: (success, diffs, error = '', extra = {}) => ({ success, changes: diffs, error, ...extra }),
    finishWindowFollowup: (d) => {
      applyStateChanges(S, d);
      finished.push({ diffs: d });
      return { success: true, changes: d };
    },
  };
}
function enterFight(): void {
  phase(PHASE_FIGHT);
  const seq = sequencerBegin(moveEnvOf() as never, S, Number(S.meta.active_player));
  S.phase_state.fight = { sm11e_fight_move: {}, units_that_fought: [], active_fighter_id: '', sequencer_11e: seq };
  // FightPhase._stamp_fight_eligibility_11e at phase init (12.08, FightPhase.gd:4294; phase code 2.15).
  for (const uid of Object.keys(S.units)) if (eligibleToFight(moveEnvOf() as never, seq, uid, S)) flags(uid).was_eligible_to_fight = true;
}

test('F. MIGHT OF ANGELS / WIND-SWIFT EVASION / DUTY IS NEVER DONE / TACTICAL WITHDRAWAL / TACTICAL FOCUS / TRANSHUMAN SWIFTNESS', () => {
  stage(ACTIVE);
  const ma = sid(1, CSV_ANGELS);
  enterFight();
  const w = 'unit_selected_to_fight';
  const aiIds = offerIds(offers(1, w, { phase: 'fight', unit_id: 'U_ASSAULT_INTERCESSOR_SQUAD_A' }));
  assert.ok(aiIds.includes(ma) && aiIds.includes(sid(1, CSV_RELENTLESS)), `Assault Intercessors selected to fight: MIGHT OF ANGELS + RELENTLESS offered: ${aiIds}`);
  assert.ok(!offerIds(offers(2, w, { phase: 'fight', unit_id: 'U_BOYZ_B' })).includes(ma), 'not offered to P2');
  // SELECT_FIGHTER (2.15) opens unit_selected_to_fight: the stand-in opens it.
  act({ type: 'OPEN', player: 1, window_id: w, ctx: { phase: 'fight', unit_id: 'U_ASSAULT_INTERCESSOR_SQUAD_A' } });
  let cp0 = cp(1);
  let u = act({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: w, stratagem_id: ma, target_unit_id: 'U_ASSAULT_INTERCESSOR_SQUAD_A' });
  assert.ok(u.success && cp(1) === cp0 - 1, `USE MIGHT OF ANGELS succeeds, CP -1: ${u.error ?? ''}`);
  assert.equal(flags('U_ASSAULT_INTERCESSOR_SQUAD_A').effect_grant_lance, true, "the engine's melee [LANCE] grant is on");
  const kw = ['ADEPTUS ASTARTES', 'INFANTRY'];
  const W = meleeWeapon('3', '4', '1', '6');
  const r = ab(meleeBoard({ charged_this_turn: true }, kw, W, 3, 5), meleeBoard({ charged_this_turn: true, effect_grant_lance: true }, kw, W, 3, 5), range(9000, 9030));
  assert.ok(r[3] > r[2], `A/B [LANCE] after a charge (S4 vs T5): more wounds ${r}`);
  declinePending();
  phaseEnd(PHASE_FIGHT);
  assert.ok(!('effect_grant_lance' in flags('U_ASSAULT_INTERCESSOR_SQUAD_A')) && !('sm11e_might_of_angels' in flags('U_ASSAULT_INTERCESSOR_SQUAD_A')), 'expiry: [LANCE] grant + marker cleared');
  // fight_phase_end (active): WIND-SWIFT EVASION / DUTY IS NEVER DONE.
  stage(ACTIVE);
  const ws = sid(1, CSV_WINDSWIFT);
  const dn = sid(1, CSV_DUTY);
  let tw = sid(1, CSV_WITHDRAWAL);
  enterFight();
  flags('U_STERNGUARD_VETERAN_SQUAD_A').was_eligible_to_fight = true; // setup: it fought this phase
  const fe = offers(1, 'fight_phase_end', { phase: 'fight' });
  assert.ok(offerTargets(fe, ws).includes('U_OUTRIDER_SQUAD_A'), `WIND-SWIFT EVASION offered on the Outriders: ${offerTargets(fe, ws)}`);
  assert.ok(!offerTargets(fe, ws).includes('U_LAND_SPEEDER_A'), '…not on the Land Speeder (not eligible to fight)');
  assert.ok(offerTargets(fe, dn).join() === 'U_STERNGUARD_VETERAN_SQUAD_A' && String(offerEntry(fe, dn, 'U_STERNGUARD_VETERAN_SQUAD_A').label ?? '').includes('Impulsor'), `DUTY IS NEVER DONE offered on the Sternguard → Impulsor: ${JSON.stringify(offerEntry(fe, dn, 'U_STERNGUARD_VETERAN_SQUAD_A'))}`);
  assert.ok(!offerIds(fe).includes(tw), 'TACTICAL WITHDRAWAL not at the end of its own Fight phase');
  act({ type: 'OPEN', player: 1, window_id: 'fight_phase_end', ctx: { phase: 'fight' } });
  cp0 = cp(1);
  followups.length = 0;
  u = act({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'fight_phase_end', stratagem_id: ws, target_unit_id: 'U_OUTRIDER_SQUAD_A' });
  assert.ok(u.success && cp(1) === cp0 - 1, `USE WIND-SWIFT EVASION succeeds, CP -1: ${u.error ?? ''}`);
  const fu = followups.find((x) => x.type === 'sm11e_fight_move') ?? {};
  assert.ok(fu.kind === 'fall_back' && Number(fu.max_inches) >= 12, `engaged → a fall-back follow-up up to M (12"): ${JSON.stringify(fu)}`);
  // FightPhase._execute_window_followup "sm11e_fight_move" -> SMCodexAMovement.fight_move_start.
  const fp = fightPhase(false);
  const waits = ctx.codex.any('fight_move_start', e(), fp, 1, fu);
  const fm = fightMoveRecord(S);
  assert.ok(waits && fm.move_kind === 'fall_back' && Number(fm.max_inches) >= 12, `the move waits for P1 (phase_state.fight.sm11e_fight_move): ${Object.keys(fm)}`);
  assert.equal(flags('U_OUTRIDER_SQUAD_A').fell_back, true, 'fell_back flag written');
  const blocked = ctx.codex.first('fight_move_gate', e(), fp, { type: 'END_FIGHT', player: 1 }) as Obj;
  assert.ok(blocked.valid === false, 'nothing else while the move is in progress');
  const info = ctx.codex.first('fight_move_info', e(), fp, {}) as Obj;
  assert.ok(Object.keys(info).length > 0 && info.valid === false, 'move info for the panel (not valid before moving: engaged)');
  assert.deepEqual(ctx.codex.first('fight_move_gate', e(), fp, { type: 'ORK11E_REACTIVE_MOVE_AUTO', player: 1 }), { valid: true, errors: [] }, 'the gate accepts the move actions');
  const auto = ctx.codex.first('fight_move_action', e(), fp, { type: 'ORK11E_REACTIVE_MOVE_AUTO', player: 1 }) as Obj;
  assert.ok(auto.success && auto.ork11e_reactive_move?.valid === true, `Auto-move finds a legal fall-back: ${auto.error ?? ''}`);
  applyStateChanges(S, auto.changes);
  const conf = ctx.codex.first('fight_move_action', e(), fp, { type: 'ORK11E_REACTIVE_MOVE_CONFIRM', player: 1 }) as Obj;
  assert.ok(conf.success && Object.keys(fightMoveRecord(S)).length === 0, `Confirm finishes the move: ${conf.error ?? ''}`);
  assert.ok(!C.isEngaged(S, 'U_OUTRIDER_SQUAD_A'), 'the Outriders are no longer engaged');
  assert.equal(fp.finished.length, 1, 'the follow-up is over: _finish_window_followup ran');
  assert.deepEqual(ctx.codex.first('fight_move_gate', e(), fp, { type: 'END_FIGHT', player: 1 }), {}, 'with no move in progress the gate is not involved ({})');
  // DUTY IS NEVER DONE (the embark follow-up is the Fight phase's: 2.15).
  stage(ACTIVE);
  enterFight();
  flags('U_STERNGUARD_VETERAN_SQUAD_A').was_eligible_to_fight = true;
  act({ type: 'OPEN', player: 1, window_id: 'fight_phase_end', ctx: { phase: 'fight' } });
  cp0 = cp(1);
  followups.length = 0;
  u = act({ type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'fight_phase_end', stratagem_id: dn, target_unit_id: 'U_STERNGUARD_VETERAN_SQUAD_A' });
  assert.ok(u.success && cp(1) === cp0 - 1, `USE DUTY IS NEVER DONE succeeds, CP -1: ${u.error ?? ''}`);
  const emb = followups.find((x) => x.type === 'embark') ?? {};
  assert.ok(emb.unit_id === 'U_STERNGUARD_VETERAN_SQUAD_A' && emb.transport_id === 'U_IMPULSOR_A', `embark follow-up into the Impulsor: ${JSON.stringify(emb)}`);
  flags('U_HELLBLASTER_SQUAD_A').was_eligible_to_fight = true;
  assert.ok(!can(1, dn, 'U_HELLBLASTER_SQUAD_A', { window_id: 'fight_phase_end' }).can_use, 'not for a unit that is not wholly within 6" of a TRANSPORT');
  // Unengaged MOUNTED: a normal move (AI decider, auto placement).
  stage(ACTIVE);
  enterFight();
  translate('U_OUTRIDER_SQUAD_A', 0.0, 4.0);
  flags('U_OUTRIDER_SQUAD_A').was_eligible_to_fight = true;
  const o0 = currentPositions('U_OUTRIDER_SQUAD_A', S);
  const aiP = fightPhase(true);
  const started = ctx.codex.any('fight_move_start', e(), aiP, 1, { unit_id: 'U_OUTRIDER_SQUAD_A', kind: 'normal', max_inches: 12.0, source: 'WIND-SWIFT EVASION' });
  const o1 = currentPositions('U_OUTRIDER_SQUAD_A', S);
  const moved = Object.keys(o0).some((k) => o1[k] && Math.hypot(o1[k].x - o0[k].x, o1[k].y - o0[k].y) > 4.0);
  assert.ok(!started && Object.keys(fightMoveRecord(S)).length === 0 && moved, 'AI decider: the unengaged Outriders make their normal move at once (no pause)');
  assert.ok(!C.isEngaged(S, 'U_OUTRIDER_SQUAD_A') && groupCoherent('U_OUTRIDER_SQUAD_A', S), '…ending unengaged and coherent');
  // TACTICAL WITHDRAWAL (reactive: end of the opponent's Fight phase).
  stage(REACTIVE);
  tw = sid(2, CSV_WITHDRAWAL);
  enterFight();
  const twT = offerTargets(offers(2, 'fight_phase_end', { phase: 'fight' }), tw);
  assert.ok(twT.includes('U_SCOUT_SQUAD_A') && twT.includes('U_INFILTRATOR_SQUAD_A') && twT.includes('U_INCURSOR_SQUAD_A'), `TACTICAL WITHDRAWAL offered on the Scouts and the Phobos units: ${twT}`);
  assert.ok(!twT.includes('U_HELLBLASTER_SQUAD_A'), '…not on the Hellblasters');
  act({ type: 'OPEN', player: 2, window_id: 'fight_phase_end', ctx: { phase: 'fight' } });
  cp0 = cp(2);
  followups.length = 0;
  u = act({ type: 'USE_WINDOW_STRATAGEM', player: 2, window_id: 'fight_phase_end', stratagem_id: tw, target_unit_id: 'U_SCOUT_SQUAD_A' });
  assert.ok(u.success && cp(2) === cp0 - 1, `USE TACTICAL WITHDRAWAL succeeds, CP -1: ${u.error ?? ''}`);
  const sr = followups.find((x) => x.type === 'strategic_reserves') ?? {};
  assert.equal(sr.unit_id, 'U_SCOUT_SQUAD_A', 'strategic_reserves follow-up for the Scouts (placed by the Fight phase, 2.15)');
  // TACTICAL FOCUS — unit_selected_to_consolidate.
  stage(ACTIVE);
  const tf = sid(1, CSV_FOCUS);
  enterFight();
  flags('U_ASSAULT_INTERCESSOR_SQUAD_A').was_eligible_to_fight = true;
  assert.ok(offerIds(offers(1, 'unit_selected_to_consolidate', { phase: 'fight', unit_id: 'U_ASSAULT_INTERCESSOR_SQUAD_A', step_kind: 'consolidate' })).includes(tf), 'TACTICAL FOCUS offered on the Assault Intercessors (TACTICUS)');
  assert.ok(!offerIds(offers(1, 'unit_selected_to_consolidate', { phase: 'fight', unit_id: 'U_OUTRIDER_SQUAD_A' })).includes(tf), '…not on the Outriders');
  assert.ok(hook<boolean>('player_has_window_stratagem', 1, 'unit_selected_to_consolidate') && !hook<boolean>('player_has_window_stratagem', 2, 'unit_selected_to_consolidate'), 'the owner has a unit_selected_to_consolidate stratagem (routing gate)');
  assert.ok(!('effect_consolidate_max' in flags('U_ASSAULT_INTERCESSOR_SQUAD_A')), 'consolidation is the default 3" before');
  u = use(1, tf, 'U_ASSAULT_INTERCESSOR_SQUAD_A', { window_id: 'unit_selected_to_consolidate', unit_id: 'U_ASSAULT_INTERCESSOR_SQUAD_A' });
  const cmax = Number(flags('U_ASSAULT_INTERCESSOR_SQUAD_A').effect_consolidate_max);
  assert.ok(u.success && cmax >= 4 && cmax <= 6 && Number(flags('U_ASSAULT_INTERCESSOR_SQUAD_A').sm11e_tactical_focus) === cmax, `USE TACTICAL FOCUS: consolidation D3+3 (4..6"): ${cmax} ${u.error ?? ''}`);
  phaseEnd(PHASE_FIGHT);
  assert.ok(!('effect_consolidate_max' in flags('U_ASSAULT_INTERCESSOR_SQUAD_A')) && !('sm11e_tactical_focus' in flags('U_ASSAULT_INTERCESSOR_SQUAD_A')), 'expiry: back to 3"');
  // TRANSHUMAN SWIFTNESS — enemy_has_fought (opponent's Fight phase).
  stage(REACTIVE);
  const ts = sid(2, CSV_SWIFTNESS);
  enterFight();
  const ehf: Obj = { phase: 'fight', enemy_unit_id: 'U_NOBZ_A', attacker_unit_id: 'U_NOBZ_A' };
  assert.deepEqual(offerTargets(offers(2, 'enemy_has_fought', ehf), ts), ['U_ASSAULT_INTERCESSOR_SQUAD_A'], 'TRANSHUMAN SWIFTNESS offered on the Assault Intercessors (TACTICUS, on an objective, eligible to fight)');
  assert.ok(hook<boolean>('player_has_window_stratagem', 2, 'enemy_has_fought'), 'P2 has an enemy_has_fought stratagem (FightPhase routing gate)');
  act({ type: 'OPEN', player: 2, window_id: 'enemy_has_fought', ctx: ehf });
  cp0 = cp(2);
  u = act({ type: 'USE_WINDOW_STRATAGEM', player: 2, window_id: 'enemy_has_fought', stratagem_id: ts, target_unit_id: 'U_ASSAULT_INTERCESSOR_SQUAD_A' });
  assert.ok(u.success && cp(2) === cp0 - 1, `USE TRANSHUMAN SWIFTNESS succeeds, CP -1: ${u.error ?? ''}`);
  assert.ok(flags('U_ASSAULT_INTERCESSOR_SQUAD_A').fights_first === true && flags('U_ASSAULT_INTERCESSOR_SQUAD_A').sm11e_transhuman_swiftness === true, 'Fights First + the must-be-next marker');
  assert.deepEqual(hook('restrict_fight_candidates', 2, ['U_OUTRIDER_SQUAD_A', 'U_ASSAULT_INTERCESSOR_SQUAD_A']), ['U_ASSAULT_INTERCESSOR_SQUAD_A'], 'FightSequencer: P2 may only select the Assault Intercessors next');
  const sel = selectableUnits(moveEnvOf() as never, S.phase_state.fight.sequencer_11e, S, 2, false);
  assert.ok(sel.join() === 'U_ASSAULT_INTERCESSOR_SQUAD_A' || sel.length === 0, `…the live sequencer agrees: ${sel}`);
  declinePending();
  phaseEnd(PHASE_FIGHT);
  assert.ok(!('fights_first' in flags('U_ASSAULT_INTERCESSOR_SQUAD_A')) && !('sm11e_transhuman_swiftness' in flags('U_ASSAULT_INTERCESSOR_SQUAD_A')), 'expiry: Fights First + marker cleared');
  stage(ACTIVE);
  enterFight();
  assert.ok(hook<boolean>('player_has_window_stratagem', 1, 'enemy_has_fought'), 'own Fight phase: P1 has an enemy_has_fought stratagem');
});

// ===========================================================================
test('G. AI scores / picks (the group helpers; AIDecisionMaker is Phase 4)', () => {
  stage(REACTIVE);
  const lc = getStratagem(ctx, S, sid(2, CSV_CERAMITE));
  S.meta.phase = PHASE_COMMAND;
  assert.equal(SM_DISPATCHER.aiScore(e(), lc, 2, 'U_GLADIATOR_LANCER_A', '', {}), 0.0, 'AI LAYERED CERAMITE scores 0 in the Command phase');
  assert.equal(aiDoctrine(e(), 'U_ASSAULT_INTERCESSOR_SQUAD_A'), 'tactical', 'AI doctrine pick: engaged -> tactical');
  assert.ok(['devastator', 'assault'].includes(aiDoctrine(e(), 'U_HELLBLASTER_SQUAD_A')), 'AI doctrine pick: a gun line -> devastator');
  stage(ACTIVE);
  phase(PHASE_SHOOTING);
  const hh = getStratagem(ctx, S, sid(1, CSV_HEADHUNTER));
  assert.ok(SM_DISPATCHER.aiScore(e(), hh, 1, 'U_GLADIATOR_LANCER_A', 'unit_selected_to_shoot', { planned_target_unit_ids: ['U_MEK_GUNZ_A'] }) > 0, 'AI: HEADHUNTER DOCTRINE scores vs the Mek Gunz (VEHICLE)');
  assert.equal(SM_DISPATCHER.aiScore(e(), hh, 1, 'U_GLADIATOR_LANCER_A', 'unit_selected_to_shoot', { planned_target_unit_ids: ['U_KOMMANDOS_A'] }), 0.0, '…and not vs the Kommandos');
  const st = getStratagem(ctx, S, sid(1, CSV_STORM));
  assert.ok(SM_DISPATCHER.aiScore(e(), st, 1, 'U_HELLBLASTER_SQUAD_A', 'unit_selected_to_shoot', { planned_target_unit_ids: ['U_KOMMANDOS_A'] }) > 0, 'AI: STORM OF DEVASTATION vs the Kommandos (Stealth = cover)');
  const ra = getStratagem(ctx, S, sid(1, CSV_RELENTLESS));
  const raE = offerEntry(offers(1, 'unit_selected_to_shoot', { phase: 'shooting', unit_id: 'U_HELLBLASTER_SQUAD_A', planned_target_unit_ids: ['U_FLASH_GITZ_A'] }), String(ra.id), 'U_HELLBLASTER_SQUAD_A');
  assert.equal(raE.ai_variant, 'sustained', 'AI RELENTLESS ASSAULT variant vs the Flash Gitz (INFANTRY): sustained');
});
