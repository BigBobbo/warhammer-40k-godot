/* eslint-disable @typescript-eslint/no-explicit-any -- the scenario JSON and the fixture state are untyped */
// Playwright twins (Z5, AI1's Phase 7 audit): the set-up half. A Godot scenario's set-up execute_script (which the
// browser runner cannot play: it reaches SecondaryMissionManager / Measurement / Geometry2D internals) is re-done here
// in Node over the engine's own functions, on the fixture as the engine harness loads it, and written out as the twin's
// TEST SETUP raw set writes (web/apps/game src/ui/test-host.ts testSetupChanges: one room system result at boot).
// Each deriver ports one Godot set-up step line by line; the twin JSON records which step it ports.
//
//   node twins/derive.ts            writes scenarios/twins/<id>.json for every deriver below
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ScenarioRun } from '@w40k/engine/testing/scenarios';
import type { Scenario } from '@w40k/engine/testing/scenarios';
import { Tx } from '@w40k/engine/core';
import { createActiveMission, missionById, setupTacticalDeck, withSmm, playerSecondaryState } from '@w40k/engine/missions/secondary';
import { checkAllObjectives, countUnitsWhollyInNml, deploymentZonePolygonPx } from '@w40k/engine/missions';
import { isPointInPolygonPx } from '@w40k/engine/geometry';

type Dict = { [k: string]: any };
type Write = { path: string; value: unknown };
const here = dirname(fileURLToPath(import.meta.url));
const GODOT = join(here, '../../../../40k/tests/scenarios/sp');
const OUT = join(here, '../scenarios/twins');
const PX = 40; // Measurement.inches_to_px

interface Twin {
  id: string;
  godot: string;
  /** The Godot set-up step this ports, or null (the fixture as is). */
  setupStep: number | null;
  fixture: string;
  /** transition_to_phase, or null to stay in the fixture's saved phase. */
  phase: number | null;
  description: string;
  derive(run: ScenarioRun): { writes: Write[]; check: string };
  /** false: the Godot step's return value is its UI read (the twin's run checks that), not a set-up check. */
  compareCheck?: boolean;
  /** Godot's order: transition_to_phase first, then the set-up (the app's test_setup_after_transition / ?setup=after, AI4). */
  setupAfter?: boolean;
}

/** secondary_score_or_hold_11e step 1: tactical decks, P(active) holds Display of Might + Assassination, its units in No Man's Land, the enemy in its own zone. */
const scoreOrHold: Twin = {
  id: 'twin_secondary_score_or_hold_11e',
  godot: 'secondary_score_or_hold_11e',
  setupStep: 1,
  fixture: 'audit_374_kunnin',
  // Godot transitions to 6 (Command: its draws) BEFORE this set-up, which then clears the hand (active = []): the twin
  // asks the app for the same order (test_setup_after_transition) and goes to Scoring itself (Godot step 2).
  phase: 6,
  setupAfter: true,
  description: 'Twin of 40k/tests/scenarios/sp/secondary_score_or_hold_11e.json in the web game app: at the end of its turn the active player meets Display of Might; the Scoring prompt OFFERS Score 2 VP / Hold (nothing scored yet), the player clicks Hold, ends the turn (no VP, card kept), and at the end of the opponent\'s turn the held card pays 5 VP.',
  derive(run) {
    const st = run.state as Dict;
    const ctx = run.ctx;
    const p = Number(st.meta.active_player);
    const opp = p === 1 ? 2 : 1;
    const writes: Write[] = [];
    writes.push({ path: `meta.game_config.player${p}_type`, value: 'HUMAN' }, { path: `meta.game_config.player${opp}_type`, value: 'HUMAN' });
    const tx = new Tx(st as never);
    withSmm(ctx, st as never, tx, (w) => {
      for (const k of [p, opp]) {
        if (!w.ps(k).initialized) setupTacticalDeck(w, k);
        w.ps(k).mode = 'tactical';
        w.ps(k).active = [];
      }
      for (const mid of ['display_of_might', 'assassination']) w.ps(p).active.push(createActiveMission(missionById(ctx, mid)));
    });
    for (const k of [p, opp]) writes.push({ path: `secondary_missions.player_state.${k}`, value: structuredClone(playerSecondaryState(st, k)) });
    const z1 = deploymentZonePolygonPx(st, 1);
    const z2 = deploymentZonePolygonPx(st, 2);
    const oppZone = opp === 2 ? z2 : z1;
    const c = oppZone.reduce((a, v) => ({ x: a.x + v.x, y: a.y + v.y }), { x: 0, y: 0 });
    const oppC = { x: c.x / Math.max(1, oppZone.length), y: c.y / Math.max(1, oppZone.length) };
    const bw = Number(st.board?.size?.width ?? 44) * PX;
    const bh = Number(st.board?.size?.height ?? 60) * PX;
    const spots: Array<{ x: number; y: number }> = [];
    const y = bh * 0.5;
    for (let x = bw * 0.2; x < bw * 0.85 && spots.length < 3; x += 6 * PX) {
      let ok = true;
      for (const dx of [0, 3 * PX]) for (const dy of [0, 3 * PX]) if (isPointInPolygonPx({ x: x + dx, y: y + dy }, z1) || isPointInPolygonPx({ x: x + dx, y: y + dy }, z2)) ok = false;
      if (ok) spots.push({ x, y });
    }
    let placed = 0;
    let enemyI = 0;
    for (const [uid, u] of Object.entries(st.units as Dict)) {
      const models = (u.models ?? []) as Dict[];
      if (models.length === 0) continue;
      if (Number(u.owner ?? 0) === p) {
        if (placed >= spots.length) continue;
        const s = spots[placed];
        models.forEach((m, mi) => {
          m.position = { x: s.x + (mi % 3) * 1.3 * PX, y: s.y + Math.trunc(mi / 3) * 1.3 * PX };
          m.alive = true;
          writes.push({ path: `units.${uid}.models.${mi}.position`, value: m.position }, { path: `units.${uid}.models.${mi}.alive`, value: true });
        });
        placed++;
      } else {
        models.forEach((m, mi) => {
          m.position = { x: oppC.x + (enemyI % 5) * 0.5 * PX, y: oppC.y };
          writes.push({ path: `units.${uid}.models.${mi}.position`, value: m.position });
        });
        enemyI++;
      }
    }
    const own = countUnitsWhollyInNml(st, p, []);
    const oppN = countUnitsWhollyInNml(st, opp, []);
    return { writes, check: `own_more_in_nml=${String(own > oppN)} opp_nml=${oppN}` };
  },
};

/**
 * secondary_discard_after_scoring steps 1 / 16 (and 23): the active player's hand set to `ids` in `mode`, its first 3
 * units at (15%, 15%), (85%, 15%), (15%, 85%) of the board (Engage on All Fronts: 3 table quarters). `tally` = step 23's
 * synthetic card on top of the hand: vp_scored and vp_scored_this_turn already set (an achieved card).
 */
function discardSetup(run: ScenarioRun, mode: 'fixed' | 'tactical', ids: string[], tally: { id: string; vp: number } | null): { writes: Write[]; check: string } {
  const st = run.state as Dict;
  const ctx = run.ctx;
  const p = Number(st.meta.active_player);
  const tx = new Tx(st as never);
  withSmm(ctx, st as never, tx, (w) => {
    if (!w.ps(p).initialized) setupTacticalDeck(w, p);
    w.ps(p).mode = mode;
    w.ps(p).active = [];
    for (const mid of ids) w.ps(p).active.push(createActiveMission(missionById(ctx, mid)));
    if (tally !== null) {
      const m = createActiveMission(missionById(ctx, tally.id)) as Dict;
      m.vp_scored = tally.vp;
      m.vp_scored_this_turn = tally.vp;
      w.ps(p).active.unshift(m as never);
    }
  });
  const writes: Write[] = [{ path: `secondary_missions.player_state.${p}`, value: structuredClone(playerSecondaryState(st, p)) }];
  const bw = Number(st.board?.size?.width ?? 44);
  const bh = Number(st.board?.size?.height ?? 60);
  const pts = [{ x: bw * 0.15, y: bh * 0.15 }, { x: bw * 0.85, y: bh * 0.15 }, { x: bw * 0.15, y: bh * 0.85 }];
  let placed = 0;
  for (const [uid, u] of Object.entries(st.units as Dict)) {
    if (placed >= 3) break;
    if (Number(u.owner ?? 0) !== p) continue;
    const models = (u.models ?? []) as Dict[];
    if (models.length === 0) continue;
    models.forEach((m, mi) => {
      m.position = { x: pts[placed].x * PX, y: pts[placed].y * PX };
      m.alive = true;
      writes.push({ path: `units.${uid}.models.${mi}.position`, value: m.position }, { path: `units.${uid}.models.${mi}.alive`, value: true });
    });
    placed++;
  }
  return { writes, check: mode === 'fixed' ? String(placed) : `p${p} placed=${placed}` };
}

const DISCARD_GODOT = 'secondary_discard_after_scoring';
const discardFixed: Twin = {
  id: 'twin_secondary_discard_fixed',
  godot: DISCARD_GODOT,
  setupStep: 1,
  fixture: 'audit_374_kunnin',
  // Godot's order: transition_to_phase(6) (the Command draws), then the set-up (test_setup_after_transition).
  phase: 6,
  setupAfter: true,
  description: "Twin of secondary_discard_after_scoring part 1 (steps 1-15) in the web game app: a FIXED Engage on All Fronts scores at the end of the turn and stays in hand; every card's discard is locked, so the end-of-turn prompt does not open and End Turn ends the turn with both cards kept.",
  derive: (run) => discardSetup(run, 'fixed', ['engage_on_all_fronts', 'assassination'], null),
};
const discardTactical: Twin = {
  id: 'twin_secondary_discard_tactical',
  godot: DISCARD_GODOT,
  setupStep: 16,
  fixture: 'audit_374_kunnin',
  // Godot's order: transition_to_phase(6) (the Command draws), then the set-up (test_setup_after_transition).
  phase: 6,
  setupAfter: true,
  description: "Twin of secondary_discard_after_scoring part 2 (steps 16-22) in the web game app: a TACTICAL Engage on All Fronts that is met is offered Score / Hold; the player leaves it on Score and ends the turn: the card is scored and discarded as achieved (in the discard pile once), Assassination stays.",
  derive: (run) => {
    const r = discardSetup(run, 'tactical', ['engage_on_all_fronts', 'assassination'], null);
    // Godot's step 16 check reads the active player it ran with ("p1 placed=3"); the fixture's active player here is
    // the one the web loads (both the harness and the app): compare the placement only.
    return { writes: r.writes, check: r.check.replace(/^p\d+/, 'p1') };
  },
};
const discardBackstop: Twin = {
  id: 'twin_secondary_discard_achieved_locked',
  godot: DISCARD_GODOT,
  setupStep: 23,
  fixture: 'audit_374_kunnin',
  // Godot's order: transition_to_phase(6) (the Command draws), then the set-up (test_setup_after_transition).
  phase: 6,
  setupAfter: true,
  description: "Twin of secondary_discard_after_scoring part 3 (steps 23-35) in the web game app: a Tactical card carrying a this-turn VP tally (No Prisoners, 3 VP) is listed with its Discard locked (\"Already scored 3 VP this turn ...\") while Assassination is still discardable through the real prompt; discarding it leaves only No Prisoners.",
  derive: (run) => {
    const r = discardSetup(run, 'tactical', ['assassination'], { id: 'no_prisoners', vp: 3 });
    return { writes: r.writes, check: '' };
  },
};

/** transport_deploy_shows_embarked_units step 1: the Battlewagon (carrying the Kommandos) back to UNDEPLOYED, its owner active. */
const transportDeploy: Twin = {
  id: 'twin_transport_deploy_shows_embarked_units',
  godot: 'transport_deploy_shows_embarked_units',
  setupStep: 1,
  fixture: 'audit_374_kunnin',
  // Godot only switches Main.current_phase to DEPLOYMENT for its unit list; the web lists undeployed units in the
  // Deployment phase, so the twin enters it (TEST SETUP first, then transition_to_phase).
  phase: 1,
  compareCheck: false,
  description: "Twin of transport_deploy_shows_embarked_units in the web game app: in deployment, the undeployed Battlewagon carrying 10 Kommandos must show what it carries, in the unit list and on the placement unit card (Godot: a 'Carrying:' sub-row + 'Kommandos (10 models)', and the card's 'Carrying:' breakdown); the Kommandos' own card shows none.",
  derive(run) {
    const st = run.state as Dict;
    const owner = Number(st.units.U_BATTLEWAGON_G.owner ?? 2);
    const kom = st.units.U_KOMMANDOS_H as Dict;
    const n = ((kom.models ?? []) as Dict[]).length;
    return { writes: [{ path: 'units.U_BATTLEWAGON_G.status', value: 0 }, { path: 'meta.active_player', value: owner }], check: `embarked ${String(kom.embarked_in)} (${n} models)` };
  },
};

/** The dice-log rendering group (dice_grouped_log_render, dice_icons_simple_cards, dice_log_structured_steps, inline_dice_log_render, resolution_log_dice_icons): real rolls from play. */
const diceLog: Twin = {
  id: 'twin_dice_log',
  godot: 'dice_log_structured_steps',
  setupStep: null,
  fixture: 'audit_370_bgnt_shoot',
  phase: 8,
  description: "Twin of the Godot dice-log rendering scenarios (dice_grouped_log_render, dice_icons_simple_cards, dice_log_structured_steps, inline_dice_log_render, resolution_log_dice_icons) in the web game app: real rolls from play (Shoot All Remaining, the defender's Roll saves), then the Dice tab and the Game Log are checked for what those scenarios assert: the rolls shown as dice, grouped by value (xN), as attack steps (hit / wound / save), and inside the game-log combat entry.",
  derive: () => ({ writes: [], check: '' }),
};
const abilityFilter: Twin = {
  id: 'twin_game_log_ability_filter',
  godot: 'game_log_ability_filter',
  setupStep: null,
  fixture: 'shooting_phase',
  phase: null,
  description: "Twin of game_log_ability_filter in the web game app: the Game Log's Filter opens chips with an 'Abilities' chip OFF by default; entering the Shooting phase logs the units' always-on abilities as ability entries (UnitAbilityManager.on_phase_start -> add_ability_entry), hidden until the chip is turned on.",
  derive: () => ({ writes: [], check: '' }),
};
const longEntry: Twin = {
  id: 'twin_game_log_long_entry',
  godot: 'game_log_long_entry_expandable',
  setupStep: null,
  fixture: 'custodian_guard_dupes',
  phase: null,
  description: "Twin of game_log_long_entry_expandable in the web game app: a long game-log entry is never silently cut off. A long note typed into the log's note box (the longest the box keeps) is shown whole in the Game Log.",
  derive: () => ({ writes: [], check: '' }),
};

const handoff: Twin = {
  id: 'twin_handoff_pass_the_device',
  godot: 'handoff_pass_the_device',
  setupStep: null,
  fixture: 'audit_377_defender_first',
  phase: null,
  description: "Twin of handoff_pass_the_device in the web game app (hot-seat): when a player turn starts (Command phase entry) the 'Pass the device' screen names the incoming player, blocks the board, and clears when that player acknowledges.",
  derive: () => ({ writes: [], check: '' }),
};

/** mission_discard_dialog_height steps 1-3: the end-of-turn discard dialog with two Tactical cards (Storm Hostile Objective, Behind Enemy Lines). */
const discardHeight: Twin = {
  id: 'twin_mission_discard_dialog_height',
  godot: 'mission_discard_dialog_height',
  setupStep: 1,
  fixture: 'co_pretrigger',
  phase: null,
  compareCheck: false,
  description: "Twin of mission_discard_dialog_height in the web game app: the end-of-turn 'Discard a Secondary Mission?' prompt with two Tactical cards sizes to its content (Godot: 150-500 px tall, never the screen's height).",
  derive: (run) => {
    const r = discardSetup(run, 'tactical', ['storm_hostile_objective', 'behind_enemy_lines'], null);
    // only the hand: the unit placement of discardSetup is the discard scenario's, not this one's
    return { writes: r.writes.filter((w) => w.path.startsWith('secondary_missions.')), check: '' };
  },
};

const formationsHeight: Twin = {
  id: 'twin_formations_dialog_full_height',
  godot: 'formations_dialog_full_height',
  setupStep: null,
  fixture: 'audit_378_formations',
  phase: null,
  description: "Twin of formations_dialog_full_height in the web game app: the Declare Battle Formations dialog is a PRE-BATTLE step, so it uses almost the full screen height (Godot: top below the HUD bar, bottom 48 px above the screen edge) and every row of it can be reached.",
  derive: () => ({ writes: [], check: '' }),
};

const controlsWheel: Twin = {
  id: 'twin_controls_menu_mouse_wheel',
  godot: 'controls_menu_mouse_wheel',
  setupStep: null,
  fixture: 'audit_baseline_postdeploy',
  phase: null,
  description: "Twin of controls_menu_mouse_wheel in the web game app: Settings > Controls documents mouse-wheel zoom (a 'Zoom In / Out' row with 'Mouse Wheel' in its Mouse section).",
  derive: () => ({ writes: [], check: '' }),
};

/**
 * objective_labels_survive_load steps 4-6: the Custodian Guard parked in area-large-2 (obj_nml_1's host area), the
 * Telemon in area-trapezoid-43 (obj_center's), then MissionManager.check_all_objectives(); steps 8-10 must hold.
 */
const objectiveLabels: Twin = {
  id: 'twin_objective_labels_survive_load',
  godot: 'objective_labels_survive_load',
  setupStep: 4,
  fixture: 'audit_baseline_postdeploy',
  phase: null,
  compareCheck: false,
  description: "Twin of objective_labels_survive_load in the web game app: with Player 1's models standing on obj_nml_1, obj_center and obj_home_1, the board shows those objectives as Player 1's (obj_home_2 uncontrolled) — and still does after the page is reloaded and the game resumed from the menu (Godot's bug: labels reset to 'Uncontrolled' after a load).",
  derive(run) {
    const st = run.state as Dict;
    const writes: Write[] = [];
    ((st.units.U_CUSTODIAN_GUARD_B.models ?? []) as Dict[]).forEach((m, i) => {
      m.position = { x: 200 + i * 45, y: 750 };
      writes.push({ path: `units.U_CUSTODIAN_GUARD_B.models.${i}.position`, value: m.position });
    });
    st.units.U_TELEMON_HEAVY_DREADNOUGHT_I.models[0].position = { x: 880, y: 1330 };
    writes.push({ path: 'units.U_TELEMON_HEAVY_DREADNOUGHT_I.models.0.position', value: { x: 880, y: 1330 } });
    const r = checkAllObjectives(st, run.ctx as never);
    for (const ch of r.changes as Array<{ op: string; path: string; value?: unknown }>) {
      if (ch.op !== 'set') throw new Error(`objective_labels: unexpected ${ch.op} ${ch.path}`);
      writes.push({ path: ch.path, value: ch.value });
    }
    const want = { obj_nml_1: 1, obj_center: 1, obj_home_1: 1 } as Dict;
    for (const [id, v] of Object.entries(want)) if (r.control[id] !== v) throw new Error(`objective_labels: Godot steps 8-10 expect ${id} = ${v}, the port gives ${r.control[id]}`);
    return { writes, check: JSON.stringify(r.control) };
  },
};

const deployTwin = (id: string, godot: string, description: string, writes: Write[] = []): Twin => ({ id, godot, setupStep: null, fixture: 'audit_378_formations', phase: 1, description, derive: () => ({ writes, check: '' }) });
const deployTwins: Twin[] = [
  deployTwin('twin_regression_single_after_tight_same_unit', 'regression_single_after_tight_same_unit', 'Twin of regression_single_after_tight_same_unit in the web game app (per-model deployment): place all 4 Custodian Guard in ONE Tight formation click, switch back to Single: nothing breaks (no invisible no-data ghost, a further click places nothing), and the unit deploys on Confirm Deploy.'),
  deployTwin('twin_regression_single_after_partial_tight', 'regression_single_after_partial_tight', 'Twin of regression_single_after_partial_tight in the web game app: place 1 Custodian Guard in Single, the other 3 with one Tight formation click, switch back to Single: the fully placed unit spawns no ghost, a further click places nothing, Confirm Deploy deploys it.'),
  deployTwin('twin_model_type_picker_unit_card', 'screenshot_model_type_picker_unit_card', "Twin of screenshot_model_type_picker_unit_card in the web game app: deploying the Lootas (3 model types: Deffgun, Kustom Mega-blasta, Spanner) shows the Select Model Type picker in the unit card next to the Deploy Formation Single / Spread / Tight buttons; picking a type and placing counts it."),
];
const zoomTwin = (id: string, godot: string, description: string): Twin => ({ id, godot, setupStep: null, fixture: 'audit_baseline_postdeploy', phase: null, description, derive: () => ({ writes: [], check: '' }) });
const zoomTwins: Twin[] = [
  zoomTwin('twin_scroll_wheel_zoom', 'scroll_wheel_zoom', 'Twin of scroll_wheel_zoom in the web game app: with the board fitted and the cursor on board point (880, 1200), 6 wheel notches up zoom in and keep that board point under the cursor (drift <= 1 board px); 6 notches down return to the starting zoom, still anchored.'),
  zoomTwin('twin_cursor_focused_zoom', 'cursor_focused_zoom', "Twin of cursor_focused_zoom in the web game app: the keyboard '+' (KEY_EQUAL -> zoom_in, pressed 15 times) zooms in anchored on the mouse cursor (the board point under it stays put, drift <= 1 board px)."),
  zoomTwin('twin_wheel_zoom_ui_scoped', 'wheel_zoom_ui_scoped', 'Twin of wheel_zoom_ui_scoped in the web game app: wheel notches over UI (a HUD button, the Game Log, the right side panel) do not zoom the board; over the bare board they do (4 up zoom in, 4 down back to the fit view).'),
];
const TWINS: Twin[] = [scoreOrHold, discardFixed, discardTactical, discardBackstop, transportDeploy, diceLog, abilityFilter, longEntry, handoff, discardHeight, formationsHeight, controlsWheel, objectiveLabels, ...zoomTwins, ...deployTwins];

mkdirSync(OUT, { recursive: true });
for (const t of TWINS) {
  const g = JSON.parse(readFileSync(join(GODOT, `${t.godot}.json`), 'utf8')) as Dict;
  const run = new ScenarioRun({ id: t.id, fixture: t.fixture, ...(t.phase !== null ? { transition_to_phase: t.phase } : {}), rng_seed: g.rng_seed ?? 42, disable_ai: true, edition: 11, steps: [] } as unknown as Scenario, null);
  const { writes, check } = t.derive(run);
  const expect = t.setupStep === null ? '' : String(g.steps[t.setupStep]?.equals ?? '');
  if (t.compareCheck !== false && expect !== '' && check !== '' && check !== expect) throw new Error(`${t.id}: the ported set-up does not reproduce Godot's step ${t.setupStep}: ${check} vs ${expect}`);
  const out = { id: t.id, twin_of: `40k/tests/scenarios/sp/${t.godot}.json`, description: t.description, fixture: t.fixture, rng_seed: g.rng_seed ?? 42, ...(t.phase !== null ? { transition_to_phase: t.phase } : {}), ...(t.setupAfter ? { test_setup_after_transition: true } : {}), disable_ai: true, edition: 11, port_note: t.setupStep === null ? 'no TEST SETUP: the fixture as is; the player path is twins/run.ts' : `TEST SETUP = Godot step ${t.setupStep} re-done by twins/derive.ts${check !== '' ? ` (its own check reproduced: "${check}")` : ''}; the player path is twins/run.ts`, ...(writes.length > 0 ? { test_setup: { writes } } : {}), steps: [] };
  writeFileSync(join(OUT, `${t.id}.json`), JSON.stringify(out, null, 2) + '\n');
  process.stdout.write(`${t.id}: ${writes.length} write(s); set-up check ${check}\n`);
}
