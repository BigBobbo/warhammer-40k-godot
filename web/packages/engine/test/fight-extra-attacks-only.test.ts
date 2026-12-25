// Z1-KR1 (11e core rule 24.11; Wahapedia Codex: Orks Kill Rig): a unit whose melee weapons are ALL
// [EXTRA ATTACKS] (the Kill Rig: Butcha Boyz, Savage Horns and Hooves, Saw Blades) fights with all of them.
// Godot's AttackAssignmentDialog refuses such an activation (AttackAssignmentDialog.gd:2782, "assign a regular
// weapon first"); the board's dialog copied it (Y4's attack-dialog.ts, fixed there as Y4-20 / Z1-KR1). The
// ENGINE has no such check, in Godot (FightPhase._validate_assign_attacks) or here: this pins that a human's
// assignment, as the dialog's Fight! sends it (one BATCH_FIGHT_ACTIONS, the three weapons by generateWeaponId),
// is accepted and resolves every weapon, so the fix is a UI one. State: the G-FIGHT-ORKS case
// ab_fight_rokkit_charge_warpath (Godot's own entry, digest-checked there) up to the Kill Rig's selection.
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

import { generateWeaponId } from '../src/data/index.ts';
import { weaponDataHasExtraAttacks } from '../src/weapons/index.ts';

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


const GOLDEN_CASE = (GOLDENS.cases as Obj[]).find((x) => x.name === 'ab_fight_rokkit_charge_warpath')!;
const KR = 'U_KILL_RIG_A';
const TARGET = 'U_CONTEMPTOR-ACHILLUS_DREADNOUGHT_H';

/** The golden case's game up to (and with) the Kill Rig selected and Warpath used (Godot's steps 0-4). */
function atKillRigActivation(): Game {
  const c = GOLDEN_CASE;
  const g = game(String(c.fixture), Number(c.test_seed));
  const s = g.state as Obj;
  s.stratagem_manager = { ...(s.stratagem_manager ?? {}), usage_history: { '1': [], '2': [] }, active_effects: [] };
  s.players['1'].cp = 6;
  s.players['2'].cp = 6;
  s.meta.phase = Phase.COMMAND;
  note(g, startPhase(g.ctx, g.state));
  applyPrep(g, c.prep ?? {});
  transition(g, Phase.FIGHT);
  const steps = c.steps as Obj[];
  assert.equal(steps[3].action.type, 'SELECT_FIGHTER');
  assert.equal(steps[3].action.unit_id, KR);
  for (const st of steps.slice(0, 5)) {
    const r = dispatch(g.ctx, g.state, structuredClone(st.action) as Action);
    assert.ok(r.success, `${String(st.action.type)}: ${JSON.stringify(r.error ?? r.errors)}`);
  }
  return g;
}

test('Z1-KR1: the Kill Rig has no regular melee weapon (every melee weapon is [EXTRA ATTACKS], 11e data)', () => {
  const g = atKillRigActivation();
  const ws = ((g.state as Obj).units[KR].meta.weapons as Obj[]).filter((w) => String(w.type).toLowerCase() === 'melee');
  assert.deepEqual(ws.map((w) => w.name).sort(), ['Butcha Boyz', 'Savage Horns and Hooves', 'Saw Blades']);
  for (const w of ws) assert.ok(weaponDataHasExtraAttacks(w), `${String(w.name)} has [EXTRA ATTACKS]`);
});

test('Z1-KR1: a human Kill Rig assigns Butcha Boyz + Savage Horns and Hooves + Saw Blades (Fight!) and fights with all three', () => {
  const g = atKillRigActivation();
  const s = g.state as Obj;
  const L = (): Obj => s.phase_state.fight as Obj;
  const ws = (s.units[KR].meta.weapons as Obj[]).filter((w) => String(w.type).toLowerCase() === 'melee');
  const ids = ws.map((w) => generateWeaponId(String(w.name), String(w.type)));
  const before = Number(s.units[TARGET].models[0].current_wounds);
  // the dialog's Fight! (FightController._on_attacks_confirmed): one BATCH_FIGHT_ACTIONS, assign + confirm + roll
  const r = dispatch(g.ctx, g.state, {
    type: 'BATCH_FIGHT_ACTIONS',
    player: 1,
    sub_actions: [...ids.map((id) => ({ type: 'ASSIGN_ATTACKS', unit_id: KR, target_id: TARGET, weapon_id: id, attacking_models: [], player: 1 })), { type: 'CONFIRM_AND_RESOLVE_ATTACKS', player: 1 }, { type: 'ROLL_DICE', player: 1 }],
  } as Action);
  assert.ok(r.success, JSON.stringify(r.error ?? r.errors));
  assert.deepEqual((L().confirmed_attacks as Obj[]).map((a) => [a.attacker, a.weapon, a.target]), ids.map((id) => [KR, id, TARGET]));
  // the defender's enemy_targets_unit_fight window (Godot's step 6), then the staged steps the player presses
  assert.ok(dispatch(g.ctx, g.state, structuredClone(GOLDEN_CASE.steps[6].action) as Action).success);
  const pressed: string[] = [];
  for (let k = 0; k < 20 && !(L().units_that_fought ?? []).includes(KR); k++) {
    const t = ['CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES'].find((x) => dispatch(g.ctx, g.state, { type: x, player: 1 } as Action).success);
    assert.ok(t, `a staged step at ${JSON.stringify(L().staged_fight_state ?? {}).slice(0, 200)}`);
    pressed.push(t);
  }
  assert.ok((L().units_that_fought as string[]).includes(KR), 'the Kill Rig has fought');
  const hits = (L().dice_log as Obj[]).filter((d) => d.context === 'hit_roll_melee');
  assert.deepEqual(hits.map((d) => [d.weapon, (d.rolls_raw ?? []).length]), [[ids[0], 4], [ids[1], 4], [ids[2], 6]], 'each weapon rolls its own attacks (A4, A4, A6)');
  assert.ok(Number(s.units[TARGET].models[0].current_wounds) < before, 'the Contemptor took damage');
  assert.deepEqual(pressed, ['CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES']);
});
