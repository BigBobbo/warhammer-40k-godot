// Ork UI reachability (session Z1): the Ork decisions whose UI is more than a plain window card — reactive
// moves the engine starts (SCARPER!, WHIRLIGIG EVASION, WHILE THEIR BACKS ARE TURNED, SUPREME KUNNIN', Morgog's
// Finkin' Cap), the assault disembark (Gut Hatch, READIED BRAWLERS), the Shooting-phase surge move (GOADED INTO
// ACTION), Madcap Meks' Hop Splat pick, the free Waaagh! advance re-roll — played in the game app with real clicks /
// taps / drags, hot seat, desktop and iPhone 13. Each case is the Godot scenario of the same name (40k/tests/
// scenarios/sp/<id>.json): its fixture save, its execute_script set-up as a save prep, then the player's path.
// Built on Z3's case library (z3-cmc-lib.ts: preparedSave, the preview mounts, runStep) — imported, not changed.
// Evidence for .llm/ork-ui-reachability.md.
//   node apps/game/e2e/z1-ork-reach.ts [--only <case,...>] [--device desktop|phone|both]   (from web/; SKIP_BUILD=1 reuses the build)
/* eslint-disable @typescript-eslint/no-explicit-any -- Playwright page callbacks and in-page state are untyped JSON */
import { pinned } from '@w40k/ui-kit/testing';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PH, SCENARIOS, arg, buttons, check, info, launchBrowser, outDirFor, results, runStep, say, settle, startApp, tapAt, tapUnit } from './z3-cmc-lib.ts';
import type { Case, Dict, Page, Sc, Step } from './z3-cmc-lib.ts';

const CASES: Case[] = [];
const kase = (id: string, sc: Omit<Sc, 'id'>, steps: Step[]): void => {
  const full: Sc = { id: `z1reach_${id}`, ...sc };
  SCENARIOS[full.id] = full;
  CASES.push({ id, sc: full, steps });
};
/** A placement (disembark / set-up) tried at each board point in turn until the HUD shows no placement problem. */
const placeTry = (pts: Array<[number, number]>, label: string, gap = '', perModel: Array<[number, number]> = []): Step => ({ placeTry: pts, label, gap, perModel }) as unknown as Step;
const PLACE_PROBLEM = /Model must|overlaps|[Cc]annot|beyond the board|base reaches/;
const offered = (sid: string): string => `!!i.window && i.window.offers.includes('${sid}')`;
const END_MOVE: Step = { click: 'Finish move', optional: true, label: "End This Unit's Move" };
const OVERWATCH_SKIP: Step = { click: 'Skip Overwatch', optional: true, label: 'Overwatch: skip' };

// ── SCARPER! (Runt Swarm): enemy_ended_move window, then the Gretchin's reactive normal move (ork11e_scarper) ──
kase('scarper', {
  fixture: 'ork11e_orks_reactive',
  prep: { detachments: { '2': 'Runt Swarm' }, move_to: { U_CUSTODIAN_GUARD_C: [38.6, 37.0], U_RUNTHERD_A: [43.0, 53.0] } },
  transition_to_phase: PH.MOVEMENT,
  rng_seed: 42,
}, [
  { tap: 'U_CUSTODIAN_GUARD_C', label: 'P1 selects Custodian Guard Gamma' },
  { action: 'BEGIN_NORMAL_MOVE', optional: true, label: 'Move (normal)' },
  { drag: 'U_CUSTODIAN_GUARD_C', dx: 0, dy: 3, label: 'drag the Guard 3" toward the Gretchin' },
  END_MOVE,
  OVERWATCH_SKIP,
  { expect: "i.window && i.window.id === 'enemy_ended_move' && i.window.player === 2", what: 'enemy_ended_move window for Player 2' },
  { expect: "!i.handoff && !document.querySelector('#handoff') && /^You: P2 /.test(i.turn)", what: "reactive seat change: no hot-seat cover, Player 2 has the screen (Godot HandoffManager; play.ts reactiveSeatChange)" },
  { expect: offered('faction_ork_runt_swarm_scarper'), what: 'P2 sees SCARPER!' },
  { click: 'Gretchin Alpha', group: 'SCARPER', label: 'P2: SCARPER! on Gretchin Alpha' },
  { expect: "i.cp[1] === 6 && i.log.at(-1).endsWith('P2 USE_WINDOW_STRATAGEM')", what: 'SCARPER!: 1 CP spent (7 -> 6)' },
  { expect: "document.getElementById('reactive-move')?.getAttribute('data-mine') === 'true' && document.getElementById('reactive-move')?.getAttribute('data-unit') === 'U_GRETCHIN_C'", what: "the board offers P2 the Gretchin's reactive move (#reactive-move, mine)" },
  { expect: '(window.__z1y = st.units.U_GRETCHIN_C.models.map((m) => m.position.y)) && true', what: 'mark the Gretchin' },
  { drag: 'U_GRETCHIN_C', dx: 0, dy: 0.9, label: 'P2 drags the Gretchin 0.9" away' },
  END_MOVE,
  { expect: "st.phase_state.movement._reactive_move_owner === 0 && st.units.U_GRETCHIN_C.flags.moved === true && st.units.U_GRETCHIN_C.models[0].position.y > window.__z1y[0] + 20", what: 'SCARPER!: the Gretchin moved, the move is done (P1 has the phase back)' },
]);

const NO_STRAT: Step = { click: 'No stratagem', in: 'prompt', optional: true, label: 'decline a window (not under test)' };
const MOVED = (u: string, axis: 'x' | 'y', inches: number): string => `st.units.${u}.flags.moved === true && Math.abs(st.units.${u}.models[0].position.${axis} - window.__z1m.${u}) > ${inches * 40 - 4}`;
const MARK = (u: string, axis: 'x' | 'y'): Step => ({ expect: `((window.__z1m ??= {}).${u} = st.units.${u}.models[0].position.${axis}) !== undefined`, what: `mark ${u}` });
const MINE = (u: string): Step => ({ expect: `document.getElementById('reactive-move')?.getAttribute('data-mine') === 'true' && document.getElementById('reactive-move')?.getAttribute('data-unit') === '${u}'`, what: `the board offers the reactive move of ${u} (#reactive-move, mine)` });

// ── Bodyguard (11e Boyz: two LEADER units; GODOT DEFECT Z1-BG1, fixed behind the switch): P1's Declare Battle Formations
// form attaches BOTH Warbosses to one Boyz unit (fullauto_formations: Boyz K, 10 models, carry Bodyguard). Fixed profile:
// the form's Confirm goes through and both declarations stand; Godot-faithful: the form shows FormationsPhase's refusal ──
const SELECT = (row: string, value: string, label: string): Step => ({ select: row, value, label }) as unknown as Step;
const BG_PICKS: Step[] = [
  { expect: "st.meta.phase === 0 && /Declare Battle Formations/.test(i.prompt?.text ?? '')", what: "P1's Declare Battle Formations form" },
  SELECT('leader:U_WARBOSS_B', 'U_BOYZ_K', 'Warboss B → Boyz K'),
  SELECT('leader:U_WARBOSS_C', 'U_BOYZ_K', 'Warboss C → Boyz K (the second leader)'),
  SELECT('warlord', 'U_GHAZGHKULL_THRAKA_A', 'Warlord: Ghazghkull Thraka (Supreme Commander)'),
  { click: 'Confirm Formations', in: 'prompt', label: 'Confirm Formations' },
];
kase('bodyguard_two_leaders', { fixture: 'fullauto_formations', rng_seed: 7, ...({ rules_profile: { fixed: ['Z1-BG1'] } } as object) }, [
  { expect: "JSON.stringify(st.meta.rules_profile) === JSON.stringify({ fixed: ['Z1-BG1'] })", what: 'the game plays Z1-BG1 fixed (meta.rules_profile, as a new web game stores it)' },
  ...BG_PICKS,
  { expect: "!document.querySelector('.uk-hud-prompt [data-uk-problem]') || (window.__z1p = document.querySelector('.uk-hud-prompt [data-uk-problem]').textContent) === ''", what: 'the form shows no refusal' },
  { expect: "(() => { const f = st.phase_state.formations.player_formations['1']; return f.leader_attachments.U_WARBOSS_B === 'U_BOYZ_K' && f.leader_attachments.U_WARBOSS_C === 'U_BOYZ_K'; })()", what: 'Z1-BG1 fixed: both Warbosses are declared on Boyz K (Bodyguard: two leaders)' },
  { expect: "st.phase_state.formations.players_confirmed?.['1'] === true || st.meta.formations_p1_confirmed === true", what: "P1's formations are confirmed (CONFIRM_FORMATIONS accepted)" },
]);
kase('bodyguard_two_leaders_faithful', { fixture: 'fullauto_formations', rng_seed: 7 }, [
  ...BG_PICKS,
  { expect: "/Bodyguard already has a leader unit attached/.test(document.querySelector('.uk-hud-prompt [data-uk-problem]')?.textContent ?? '')", what: "Godot-faithful: the form shows FormationsPhase's refusal (FormationsPhase.gd:246)" },
  { expect: "Object.keys(st.phase_state.formations.player_formations['1'].leader_attachments ?? {}).length === 0", what: 'Godot-faithful: nothing is declared (the sequence is tried on a copy first)' },
]);

// ── Scatter! (Grot Tanks' ability, OA-42; MovementPhase._check_scatter_opportunity -> ScatterDialog -> USE_SCATTER -> the
// reactive 6" Normal move): no shipped army has Grot Tanks, so the TEST SETUP gives Gretchin Alpha the ability ──
kase('scatter_grot_tanks', {
  fixture: 'ork11e_orks_reactive',
  prep: { move_to: { U_CUSTODIAN_GUARD_C: [38.6, 37.0], U_RUNTHERD_A: [43.0, 53.0] } },
  transition_to_phase: PH.MOVEMENT,
  rng_seed: 42,
  ...({ test_setup: { writes: [{ path: 'units.U_GRETCHIN_C.meta.abilities', value: [{ name: 'Scatter!', type: 'Datasheet', description: 'Grot Tanks: reactive 6" Normal move' }] }] } } as object),
}, [
  { tap: 'U_CUSTODIAN_GUARD_C', label: 'P1 selects Custodian Guard Gamma' },
  { action: 'BEGIN_NORMAL_MOVE', optional: true, label: 'Move (normal)' },
  { drag: 'U_CUSTODIAN_GUARD_C', dx: 0, dy: 3, label: 'drag the Guard 3" toward the Gretchin (ends within 9")' },
  END_MOVE,
  OVERWATCH_SKIP,
  { expect: "st.phase_state.movement._awaiting_scatter === true && st.phase_state.movement._scatter_player === 2 && i.prompt && i.prompt.dialog === 'ScatterDialog' && i.prompt.title === 'Scatter! Available - Player 2'", what: 'ScatterDialog for Player 2: "Scatter! Available - Player 2"' },
  { expect: "!i.handoff && !document.querySelector('#handoff') && /^You: P2 /.test(i.turn)", what: 'reactive seat change: no hot-seat cover, Player 2 has the screen (Godot HandoffManager; play.ts reactiveSeatChange)' },
  { click: 'Scatter! (6" move)', group: 'Gretchin', label: "P2: Scatter! with Gretchin Alpha (the card names it by meta.name, as Godot's ScatterDialog)" },
  { expect: "st.phase_state.movement._scatter_unit_id === 'U_GRETCHIN_C' && st.phase_state.movement._reactive_move_owner === 2 && i.cp[1] === 7", what: 'USE_SCATTER: a free (no CP) reactive move for Gretchin Alpha, owned by P2' },
  MINE('U_GRETCHIN_C'),
  MARK('U_GRETCHIN_C', 'y'),
  { drag: 'U_GRETCHIN_C', dx: 0, dy: 1, label: 'P2 drags the Gretchin 1" away' },
  END_MOVE,
  { expect: MOVED('U_GRETCHIN_C', 'y', 0.9) + " && st.phase_state.movement._scatter_unit_id === '' && st.phase_state.movement._reactive_move_owner === 0", what: 'Scatter!: the Gretchin moved; the reactive move is done (P1 has the phase back)' },
]);

// ── WHIRLIGIG EVASION (Flyboyz): Custodian Guard Zeta ends a move within 8" of the Deffkoptas (ork11e_whirligig_evasion) ──
kase('whirligig_evasion', {
  fixture: 'ork11e_orks_reactive',
  prep: { detachments: { '2': 'Flyboyz' }, move_to: { U_DEFFKOPTAS_A: [31.7, 14.0] } },
  transition_to_phase: PH.MOVEMENT,
  rng_seed: 42,
}, [
  { tap: 'U_CUSTODIAN_GUARD_F', label: 'P1 selects Custodian Guard Zeta' },
  { action: 'BEGIN_NORMAL_MOVE', optional: true, label: 'Move (normal)' },
  { drag: 'U_CUSTODIAN_GUARD_F', dx: 0, dy: 3, label: 'drag the Guard 3"' },
  END_MOVE,
  OVERWATCH_SKIP,
  { expect: "i.window && i.window.id === 'enemy_ended_move' && i.window.player === 2", what: 'enemy_ended_move window for Player 2' },
  { expect: "!i.handoff && !document.querySelector('#handoff') && /^You: P2 /.test(i.turn)", what: "reactive seat change: no hot-seat cover, Player 2 has the screen (Godot HandoffManager; play.ts reactiveSeatChange)" },
  { expect: offered('faction_ork_flyboyz_whirligig_evasion'), what: 'P2 sees WHIRLIGIG EVASION' },
  { click: 'Deffkoptas', group: 'WHIRLIGIG', label: 'P2: WHIRLIGIG EVASION on the Deffkoptas' },
  { expect: "i.cp[1] === 6 && i.log.at(-1).endsWith('P2 USE_WINDOW_STRATAGEM')", what: 'WHIRLIGIG EVASION: 1 CP spent (7 -> 6)' },
  MINE('U_DEFFKOPTAS_A'),
  MARK('U_DEFFKOPTAS_A', 'x'),
  { drag: 'U_DEFFKOPTAS_A', dx: 0.95, dy: 0, label: 'P2 drags the Deffkoptas 0.95"' },
  END_MOVE,
  { expect: MOVED('U_DEFFKOPTAS_A', 'x', 0.9) + ' && !document.getElementById(\'reactive-move\')?.getAttribute(\'data-mine\')', what: 'WHIRLIGIG EVASION: the Deffkoptas moved; the reactive move is done' },
]);

// ── WHILE THEIR BACKS ARE TURNED (Taktikal Brigade): the Boyz were engaged at the phase start; Guard A falls back (ork11e_while_their_backs_are_turned) ──
kase('while_their_backs_are_turned', {
  fixture: 'ork11e_orks_reactive',
  prep: { detachments: { '2': 'Taktikal Brigade' } },
  transition_to_phase: PH.MOVEMENT,
  rng_seed: 42,
}, [
  { tap: 'U_CUSTODIAN_GUARD_A', label: 'P1 selects Custodian Guard A (engaged)' },
  { action: 'BEGIN_FALL_BACK', label: 'Fall Back' },
  { drag: 'U_CUSTODIAN_GUARD_A', dx: 0, dy: -4, label: 'drag the Guard 4" away' },
  END_MOVE,
  { expect: 'st.units.U_CUSTODIAN_GUARD_A.flags.fell_back === true', what: 'Custodian Guard A fell back' },
  { click: 'End Movement Phase', in: 'page', label: 'P1: End Movement Phase (phase bar)' },
  { click: 'End Movement Phase', in: 'prompt', optional: true, label: "PhaseEndConfirm: End Movement Phase (unmoved units stay stationary)" },
  { expect: "i.phase === 7 && i.window && i.window.id === 'movement_phase_end' && i.window.player === 2", what: 'movement_phase_end window for Player 2 (the phase waits)' },
  { expect: "!i.handoff && !document.querySelector('#handoff') && /^You: P2 /.test(i.turn)", what: "reactive seat change: no hot-seat cover, Player 2 has the screen (Godot HandoffManager; play.ts reactiveSeatChange)" },
  { expect: offered('faction_ork_taktikal_brigade_while_their_backs_are_turned'), what: 'P2 sees WHILE THEIR BACKS ARE TURNED' },
  { click: 'Boyz', group: 'WHILE THEIR BACKS', label: 'P2: WHILE THEIR BACKS ARE TURNED on the Boyz' },
  { expect: "i.cp[1] === 6 && i.log.some((l) => l.endsWith('P2 USE_WINDOW_STRATAGEM'))", what: 'WHILE THEIR BACKS ARE TURNED: 1 CP spent (7 -> 6)' },
  MINE('U_BOYZ_B'),
  MARK('U_BOYZ_B', 'y'),
  { drag: 'U_BOYZ_B', dx: 0, dy: 1, label: 'P2 drags the Boyz 1"' },
  END_MOVE,
  { expect: 'i.phase === 8 || ' + MOVED('U_BOYZ_B', 'y', 0.9), what: 'the Boyz moved; the Movement phase ends once the reactive move is done' },
]);

// ── SUPREME KUNNIN' (Nazdreg, 0 CP): Custodian Guard B ends a 5" move within 8" of Nazdreg (ork11e_ab_supreme_kunnin) ──
kase('supreme_kunnin', { fixture: 'ork11e_ab_enemy_move', transition_to_phase: PH.MOVEMENT, rng_seed: 42 }, [
  NO_STRAT,
  { tap: 'U_CUSTODIAN_GUARD_B', label: 'P2 selects Custodian Guard B' },
  NO_STRAT,
  { action: 'BEGIN_NORMAL_MOVE', optional: true, label: 'Move (normal)' },
  { drag: 'U_CUSTODIAN_GUARD_B', dx: 0, dy: -5, label: 'drag the Guard 5" toward Nazdreg' },
  END_MOVE,
  OVERWATCH_SKIP,
  { expect: "i.window && i.window.id === 'enemy_ended_move' && i.window.player === 1", what: 'enemy_ended_move window for Player 1' },
  { expect: "!i.handoff && !document.querySelector('#handoff') && /^You: P1 /.test(i.turn)", what: "reactive seat change: no hot-seat cover, Player 1 has the screen (Godot HandoffManager; play.ts reactiveSeatChange)" },
  { expect: offered('ork11e_ab_supreme_kunnin'), what: "P1 sees SUPREME KUNNIN'" },
  { expect: "i.prompt.buttons.includes('Normal move up to D6\"') && !i.prompt.buttons.some((b) => /5\"/.test(b))", what: "the card offers 'Normal move up to D6\"' only (not riled up: no 5\" option), as Godot" },
  { click: 'Normal move up to D6', group: 'Supreme Kunnin', label: "P1: Supreme Kunnin' (normal move up to D6\")" },
  { expect: 'i.cp[0] === 7', what: 'an ability: no CP spent' },
  MINE('U_NAZDREG_A'),
  MARK('U_NAZDREG_A', 'x'),
  { drag: 'U_NAZDREG_A', dx: 1, dy: 0, label: 'P1 drags Nazdreg 1"' },
  END_MOVE,
  { expect: MOVED('U_NAZDREG_A', 'x', 0.9) + " && i.log.at(-1).endsWith('P1 CONFIRM_UNIT_MOVE')", what: "SUPREME KUNNIN': Nazdreg moved 1\" (P1 CONFIRM_UNIT_MOVE)" },
]);

// ── MORGOG'S FINKIN' CAP (Brute Bosses enhancement): end of the opponent's Movement phase (ork11e_enh_morgogs_finkin_cap) ──
kase('morgogs_finkin_cap', { fixture: 'ork11e_enh_brute_enemy_move', transition_to_phase: PH.MOVEMENT, rng_seed: 42 }, [
  NO_STRAT,
  { click: 'End Movement Phase', in: 'page', label: 'P2: End Movement Phase (phase bar)' },
  { click: 'End Movement Phase', in: 'prompt', optional: true, label: "PhaseEndConfirm: End Movement Phase (unmoved units stay stationary)" },
  // (no decline here: P1's movement_phase_end window comes first; P2's phase_end cards follow it)
  { expect: "i.window && i.window.id === 'movement_phase_end' && i.window.player === 1", what: 'movement_phase_end window for Player 1' },
  { expect: "!i.handoff && !document.querySelector('#handoff') && /^You: P1 /.test(i.turn)", what: "reactive seat change: no hot-seat cover, Player 1 has the screen (Godot HandoffManager; play.ts reactiveSeatChange)" },
  { expect: offered('ork11e_ab_enh_morgogs_finkin_cap'), what: "P1 sees MORGOG'S FINKIN' CAP" },
  { click: 'Warboss', group: 'Morgog', label: "P1: Morgog's Finkin' Cap" },
  MINE('U_WARBOSS_A'),
  MARK('U_WARBOSS_A', 'y'),
  { drag: 'U_WARBOSS_A', dx: 0, dy: -1, label: 'P1 drags the Warboss 1"' },
  END_MOVE,
  { expect: MOVED('U_WARBOSS_A', 'y', 0.9), what: "MORGOG'S FINKIN' CAP: the Warboss moved 1\"" },
]);

// ── GUT HATCH (Morkanaut, 0 CP): unit_ended_normal_move window, then the Nobz' assault disembark (ork11e_ab_gut_hatch) ──
kase('gut_hatch', { fixture: 'ork11e_ab_move', transition_to_phase: PH.MOVEMENT, rng_seed: 42 }, [
  { click: 'Continue', in: 'prompt', optional: true, label: 'secondary missions drawn: Continue' },
  NO_STRAT,
  { tap: 'U_MORKANAUT_A', label: 'P1 selects the Morkanaut' },
  { dump: 'after selecting the Morkanaut' },
  { click: 'Cancel', in: 'prompt', optional: true, label: "the pre-move disembark prompt: Cancel (not under test, as Godot's scenario)" },
  NO_STRAT,
  { action: 'BEGIN_NORMAL_MOVE', optional: true, label: 'Move (normal)' },
  { drag: 'U_MORKANAUT_A', dx: 0, dy: 1, label: 'drag the Morkanaut 1"' },
  END_MOVE,
  { expect: "i.window && i.window.id === 'unit_ended_normal_move' && " + offered('ork11e_ab_gut_hatch'), what: 'unit_ended_normal_move: Gut Hatch offered' },
  { dump: 'gut hatch window' },
  { click: 'Morkanaut', group: 'Gut Hatch', label: 'P1: Gut Hatch' },
  { expect: 'i.cp[0] === 7', what: 'an ability: no CP spent' },
  { expect: "i.prompt.dialog === 'DisembarkDialog' && i.prompt.buttons.includes('Disembark')", what: "Gut Hatch starts the Nobz' disembark: DisembarkDialog (Disembark / Stay Embarked), as Godot" },
  { click: 'Disembark', in: 'prompt', label: 'Disembark' },
  { dump: 'placing' },
  placeTry([], 'place the Nobz next to the Morkanaut, model by model (was GAP: fixed formation only, fixed by Z2 f4534911a)', '',
    [[37.05, 15.5], [37.05, 14.1], [37.05, 16.9], [37.05, 12.7], [37.05, 18.3], [37.3, 13.4], [37.3, 17.6], [37.6, 12.2], [37.6, 18.8], [38.4, 11.6], [38.4, 19.4], [36.2, 15.5], [36.2, 14.1], [36.2, 16.9]]),
  { click: 'Confirm move', in: 'prompt', label: 'Confirm move' },
  { expect: "st.units.U_NOBZ_A.embarked_in == null && st.units.U_NOBZ_A.models.every((m) => m.position) && i.log.at(-1).endsWith('P1 CONFIRM_DISEMBARK')", what: 'Gut Hatch: the Nobz disembarked from the moved Morkanaut (CONFIRM_DISEMBARK)' },
]);

// ── READIED BRAWLERS (Blitz Brigade, 1 CP): the Battlewagon (Flash Gitz + Tankbustas embarked) ends a 2" move; the
// Flash Gitz assault-disembark, the Tankbustas stay embarked (ork11e_readied_brawlers; the embark is the app test
// host's TEST SETUP writes, as TransportManager.embark_unit sets them) ──
const embarkWrites = (uid: string, n: number): Array<{ path: string; value: unknown }> => [
  { path: `units.${uid}.embarked_in`, value: 'U_BATTLEWAGON_A' },
  ...Array.from({ length: n }, (_x, k) => ({ path: `units.${uid}.models.${k}.position`, value: null })),
];
kase('readied_brawlers', {
  fixture: 'ork11e_orks_active',
  prep: { detachments: { '1': 'Blitz Brigade' } },
  transition_to_phase: PH.MOVEMENT,
  rng_seed: 42,
  ...({ test_setup: { writes: [...embarkWrites('U_FLASH_GITZ_A', 5), ...embarkWrites('U_TANKBUSTAS_A', 6), { path: 'units.U_BATTLEWAGON_A.transport_data.embarked_units', value: ['U_FLASH_GITZ_A', 'U_TANKBUSTAS_A'] }] } } as object),
}, [
  { click: 'Continue', in: 'prompt', optional: true, label: 'secondary missions drawn: Continue' },
  NO_STRAT,
  { expect: "st.units.U_FLASH_GITZ_A.embarked_in === 'U_BATTLEWAGON_A' && st.units.U_TANKBUSTAS_A.embarked_in === 'U_BATTLEWAGON_A'", what: 'set-up: the Flash Gitz and the Tankbustas are embarked in the Battlewagon' },
  { tap: 'U_BATTLEWAGON_A', label: 'P1 selects the Battlewagon' },
  NO_STRAT,
  { click: 'Cancel', in: 'prompt', optional: true, label: 'a pre-move disembark prompt: Cancel' },
  { action: 'BEGIN_NORMAL_MOVE', optional: true, label: 'Move (normal)' },
  { drag: 'U_BATTLEWAGON_A', dx: 2, dy: 0, label: 'drag the Battlewagon 2" east' },
  END_MOVE,
  { expect: "st.units.U_BATTLEWAGON_A.flags.moved === true && i.window && i.window.id === 'unit_ended_normal_move' && " + offered('faction_ork_blitz_brigade_readied_brawlers'), what: 'unit_ended_normal_move: READIED BRAWLERS offered' },
  { click: 'Battlewagon', group: 'READIED BRAWLERS', label: 'P1: READIED BRAWLERS' },
  { expect: "i.cp[0] === 6 && i.prompt && i.prompt.dialog === 'DisembarkDialog' && /READIED BRAWLERS/.test(i.prompt.text)", what: 'READIED BRAWLERS: 1 CP spent; the DisembarkDialog with the READIED BRAWLERS block' },
  { dump: 'readied brawlers disembark' },
  { click: 'Disembark', in: 'prompt', label: 'Disembark (the first embarked unit)' },
  { dump: 'placing' },
  placeTry([], 'place the Flash Gitz south of the Battlewagon, model by model', '', [[11.5, 9.4], [9.8, 9.4], [13.2, 9.4], [8.1, 9.4], [14.9, 9.4], [10.6, 11.0], [12.4, 11.0], [8.9, 11.0], [14.1, 11.0], [7.2, 7.9], [15.8, 7.9]]),
  { click: 'Confirm move', in: 'prompt', label: 'Confirm move' },
  { expect: "st.units.U_FLASH_GITZ_A.embarked_in == null && st.units.U_FLASH_GITZ_A.models.every((m) => m.position) && i.log.at(-1).endsWith('P1 CONFIRM_DISEMBARK')", what: 'READIED BRAWLERS: the Flash Gitz disembarked from the moved Battlewagon' },
  { expect: "i.prompt && i.prompt.dialog === 'DisembarkDialog' && /Tankbustas/.test(i.prompt.text)", what: 'then the Tankbustas are asked (DisembarkDialog)' },
  { click: 'Stay Embarked', in: 'prompt', label: 'Stay Embarked (the Tankbustas)' },
  { expect: "st.units.U_TANKBUSTAS_A.embarked_in === 'U_BATTLEWAGON_A' && !i.prompt", what: 'the Tankbustas stay embarked' },
  { action: 'BEGIN_NORMAL_MOVE', text: 'Flash Gitz', optional: true, label: "probe: the board still lists 'Move Flash Gitz' after the assault disembark — click it" },
  { expect: "i.log.at(-1).endsWith('P1 SKIP_ASSAULT_DISEMBARK') && st.units.U_FLASH_GITZ_A.flags.moved !== true", what: 'the disembarked Flash Gitz cannot move further: the engine takes no move (18.06)' },
]);

// ── plain window cards with a follow-up pick (the batch the engine-only evidence left unclicked): the Godot
// scenario's fixture + trigger, the card clicked in its group, the pick clicked, the USE recorded with that id ──
const USED = (sid: string): Step => ({ expect: `(window.__game.play.local.room.log ?? []).some((e) => e.action?.type === 'USE_WINDOW_STRATAGEM' && e.action?.stratagem_id === '${sid}')`, what: `USE_WINDOW_STRATAGEM ${sid} recorded` });
const card = (sid: string, group: string, button: string, pick?: string): Step[] => [
  { expect: offered(sid), what: `${group} offered` },
  { click: button, group, label: `${group}: ${button}` },
  ...(pick ? [{ click: pick, in: 'prompt', optional: true, label: `pick: ${pick}` } as Step] : []),
  USED(sid),
];
const CONT: Step = { click: 'Continue', in: 'prompt', optional: true, label: 'secondary missions drawn: Continue' };
kase('makari', { fixture: 'ork11e_ab_move_start', transition_to_phase: PH.MOVEMENT, rng_seed: 42 }, [CONT, ...card('ork11e_ab_makari', 'Makari', 'Ghazghkull Thraka', 'Boyz')]);
kase('da_jump', { fixture: 'ork11e_ab_move_start', transition_to_phase: PH.MOVEMENT, rng_seed: 42 }, [CONT, ...card('ork11e_ab_da_jump', 'Da Jump', 'Weirdboy')]);
kase('clever_know_wotz', { fixture: 'ork11e_ab_move', transition_to_phase: PH.MOVEMENT, rng_seed: 42 }, [CONT, NO_STRAT, { tap: 'U_MEK_A', label: 'select the Mek' }, ...card('ork11e_ab_clever_know_wotz', 'Clever Know-wotz', 'Mek', 'Gunwagon')]);
kase('drive_by_skorchin', { fixture: 'ork11e_ab_move', transition_to_phase: PH.MOVEMENT, rng_seed: 42 }, [CONT, NO_STRAT, { tap: 'U_WARBUGGIES_A', label: 'select the Warbuggies' }, ...card('ork11e_ab_drive_by_skorchin', "Drive-by Skorchin'", 'Warbuggies', 'Shield-Captain')]);
kase('get_back_in_da_race', { fixture: 'ork11e_ab_move', transition_to_phase: PH.MOVEMENT, rng_seed: 42 }, [CONT, NO_STRAT, { tap: 'U_DEFFKILLA_WARTRIKE_A', label: 'select the Deffkilla Wartrike' }, ...card('ork11e_ab_get_back_in_da_race', 'Get Back in da Race', 'Deffkilla Wartrike', 'Warbikers')]);
kase('keep_huntin', { fixture: 'ork11e_ab_move', transition_to_phase: PH.MOVEMENT, rng_seed: 42 }, [CONT, NO_STRAT, { tap: 'U_BEASTBOSS_A', label: 'select the Beastboss' }, ...card('ork11e_ab_keep_huntin', "Keep Huntin'", 'Beastboss', 'Beast Snagga Boyz')]);
kase('da_boss_is_watchin', { fixture: 'ork11e_enh_war_horde_move', transition_to_phase: PH.MOVEMENT, rng_seed: 42 }, [CONT, ...card('ork11e_ab_enh_da_boss_is_watchin', "Da Boss is Watchin'", 'Boyz')]);
kase('fungus_fuel_injection', { fixture: 'ork11e_orks_active', prep: { move_to: { U_ALLARUS_CUSTODIANS_A: [5.6, 46.0] } }, transition_to_phase: PH.MOVEMENT, rng_seed: 42 }, [CONT, { tap: 'U_WARBIKERS_A', label: 'select the Warbikers' }, ...card('faction_ork_war_horde_fungus_fuel_injection', 'FUNGUS-FUEL INJECTION', 'Warbikers')]);

kase('dreadherder', { fixture: 'ork11e_enh_dread_shoot', transition_to_phase: PH.SHOOTING, rng_seed: 42 }, [CONT, NO_STRAT, { tap: 'U_DEFF_DREAD_A', label: 'select the Deff Dread to shoot' }, { click: 'Switch to Deff Dread', in: 'board', optional: true, label: "the Big Mek had targets staged: switch" }, { action: 'SELECT_SHOOTER', optional: true, label: 'Select (shooter)' }, ...card('ork11e_ab_enh_dreadherder', 'Dreadherder', 'Deff Dread')]);
// (DRIVE-BY BUSTIN' needs a Firing Deck: the Tankbustas embarked in the Trukk, as Godot's set-up)
kase('drive_by_bustin', {
  fixture: 'ork11e_orks_active',
  prep: { detachments: { '1': 'Wreckas' } },
  transition_to_phase: PH.SHOOTING,
  rng_seed: 42,
  ...({ test_setup: { writes: [{ path: 'units.U_TANKBUSTAS_A.embarked_in', value: 'U_TRUKK_A' }, ...Array.from({ length: 6 }, (_x, k) => ({ path: `units.U_TANKBUSTAS_A.models.${k}.position`, value: null })), { path: 'units.U_TRUKK_A.transport_data.embarked_units', value: ['U_TANKBUSTAS_A'] }] } } as object),
}, [CONT, { tap: 'U_TRUKK_A', label: 'select the Trukk to shoot' }, { action: 'SELECT_SHOOTER', optional: true, label: 'Select (shooter)' }, ...card('faction_ork_wreckas_drive_by_bustin', "DRIVE-BY BUSTIN'", 'Trukk')]);

// ────────────────────────────────── the runner (z3-cmc.ts's, hot seat) ──────────────────────────────────
const out = outDirFor('game-z1-ork-reach');
const srv = await startApp();
const base = srv.base;
const { browser, devices } = await launchBrowser();
const shot = (page: Page, name: string): Promise<unknown> => page.screenshot({ path: join(out, `${name}.png`) });

async function open(ctx: any, sc: string): Promise<Page> {
  const page = await ctx.newPage();
  page.on('pageerror', (e: unknown) => say(`pageerror: ${String(e)}`));
  await page.goto(`${base}/?scenario=${sc}`);
  await page.waitForSelector('#app[data-ready="true"]', { timeout: 120000 });
  await page.waitForSelector('#game #board-host svg', { timeout: 60000 });
  if (await page.locator('#handoff button').count()) await page.click('#handoff button');
  await page.waitForTimeout(500);
  return page;
}

/**
 * Drag a whole unit by (dx, dy) inches: Ctrl+A (select every model of the active unit), then a plain drag of its first
 * model — the group moves. As Godot's scenarios do (simulate_key A ctrl + drag_board); works on both boards: the current
 * one and Y3 fb1e3813a (where a plain drag alone moves ONE model; Shift on the press = the unit, but on the current
 * board Shift on the press moves one model, so Shift is not portable).
 */
async function shiftDragUnit(page: Page, unitId: string, dx: number, dy: number): Promise<void> {
  const p = await page.evaluate(([u, ddx, ddy]: [string, number, number]) => {
    const st = (window as any).__game.play.client().state;
    const m = (st.units[u]?.models ?? []).filter((q: any) => q.alive !== false && q.position)[0];
    const svg = document.querySelector('#board-host svg') as SVGSVGElement;
    const ctm = svg.getScreenCTM()!;
    const a = new DOMPoint(m.position.x, m.position.y).matrixTransform(ctm);
    const b = new DOMPoint(m.position.x + ddx * 40, m.position.y + ddy * 40).matrixTransform(ctm);
    return { ax: a.x, ay: a.y, bx: b.x, by: b.y };
  }, [unitId, dx, dy]);
  // Ctrl+A groups the SELECTED unit's models: a reactive move's unit is offered but not selected yet ("Select Gretchin
  // Alpha") — select it first when Ctrl+A found nothing to group
  await page.keyboard.press('Control+a');
  await page.waitForTimeout(150);
  if ((await page.evaluate(() => (window as any).__game.play.mounted.ui.group?.size ?? 0)) === 0) {
    const sel = page.locator(`#board-host button`).filter({ hasText: /^Select / }).first();
    if (await sel.count()) await sel.click();
    else await tapUnit(page, unitId);
    await page.waitForTimeout(150);
    await page.keyboard.press('Control+a');
  }
  await page.waitForTimeout(150);
  await page.mouse.move(p.ax, p.ay);
  await page.mouse.down();
  for (let k = 1; k <= 8; k++) await page.mouse.move(p.ax + ((p.bx - p.ax) * k) / 8, p.ay + ((p.by - p.ay) * k) / 8);
  await page.mouse.up();
}

const table: Array<{ dev: string; kase: string; step: string; ok: boolean; shot: string }> = [];
async function runCase(ctx: any, dev: string, c: Case): Promise<void> {
  const page = await open(ctx, c.sc.id);
  let n = 0;
  const snap = async (label: string, ok: boolean): Promise<void> => {
    const name = `${dev}-${c.id}-${String(n++).padStart(2, '0')}-${label.replace(/[^\w]+/g, '_').slice(0, 40)}`;
    await shot(page, name);
    table.push({ dev, kase: c.id, step: label, ok, shot: `${name}.png` });
  };
  await snap('entry', true);
  for (const st of c.steps) {
    if ('dump' in st) {
      say(`  [${dev} ${c.id}] ${st.dump}: ${JSON.stringify(await info(page))}`);
      say(`     buttons: ${JSON.stringify(await buttons(page))}`);
      continue;
    }
    if ('diff' in st) continue;
    const label = st.label ?? ('expect' in st ? st.what : JSON.stringify(st).slice(1, 50));
    if ('placeTry' in st) {
      // the board's per-model disembark (Z2 f4534911a, Godot DisembarkController: one model per tap): tap each spot, the
      // host verdict turns valid, the prompt's Confirm sends it — used when the board offers it, else the formation path
      const perModel = (st as unknown as { perModel?: Array<[number, number]> }).perModel ?? [];
      if (perModel.length && (await page.locator('#disembark-place').count())) {
        // candidate spots in order: a tap that does not raise "Models: N/M" was refused — try the next one
        const count = async (): Promise<[number, number]> => { const m = /Models: (\d+)\/(\d+)/.exec(String(await page.locator('#disembark-place').textContent())); return m ? [Number(m[1]), Number(m[2])] : [0, 0]; };
        const [n0, total] = await count();
        let n = n0;
        for (const [x, y] of perModel) {
          if (total > 0 && n >= total) break;
          await tapAt(page, x, y);
          await settle(page);
          const [n2] = await count();
          if (n2 <= n) say(`     per-model ${x},${y}: refused`);
          n = n2;
        }
        const valid = await page.locator('#disembark-place #deploy-host-verdict[data-valid="true"]').count();
        check(valid > 0, `[${dev}] ${c.id}: ${label} — per-model: ${n}/${total} models placed, the draft is legal${valid ? '' : ` (${String(await page.locator('#disembark-place').textContent()).slice(0, 200)})`}`);
        await snap(`${label} (per model)`, valid > 0);
        if (!valid) break;
        continue;
      }
      let placed = '';
      for (const [x, y] of (st as unknown as { placeTry: Array<[number, number]> }).placeTry) {
        await tapAt(page, x, y);
        await settle(page);
        const txt = String((await info(page)).prompt?.text ?? '');
        if (!PLACE_PROBLEM.test(txt)) { placed = `${x},${y}`; break; }
        say(`     placeTry ${x},${y}: ${txt.match(PLACE_PROBLEM)?.[0]} …`);
      }
      const gap = String((st as unknown as { gap?: string }).gap ?? '');
      if (gap && !placed) {
        // a known UI gap pinned (z3-cmc-lib's convention): passes while broken, fails as "GAP FIXED?" once a spot is legal
        check(true, `[${dev}] ${c.id}: ${gap}`);
        await snap(`GAP ${label}`, true);
        await runStep(page, { click: 'Stay Embarked', in: 'prompt', label: 'Stay Embarked' });
        await settle(page);
        check(await page.evaluate(() => (window as any).__game.play.local.room.state.units.U_NOBZ_A?.embarked_in === 'U_MORKANAUT_A'), `[${dev}] ${c.id}: Stay Embarked closes the disembark (the Nobz stay in the Morkanaut)`);
        break;
      }
      check(placed !== '', `[${dev}] ${c.id}: ${label}${placed ? ` (placed at ${placed})` : ': no legal spot among the candidates'}${gap && placed ? ' — GAP FIXED? drop the pin' : ''}`);
      await snap(label, placed !== '');
      if (!placed) break;
      continue;
    }
    if ('expect' in st) {
      const i = await info(page);
      const ok = await page.evaluate(([src, ii]: [string, Dict]) => {
        try {
          return !!new Function('st', 'i', `return (${src});`)((window as any).__game.play.local.room.state, ii);
        } catch {
          return false;
        }
      }, [st.expect, i]);
      check(ok, `[${dev}] ${c.id}: ${st.what}`);
      if (!ok) {
        say(`     info: ${JSON.stringify(i)}`);
        say(`     phase_state: ${await page.evaluate(() => { const ps = (window as any).__game.play.local.room.state.phase_state ?? {}; return JSON.stringify(Object.fromEntries(Object.entries(ps).map(([k, v]: [string, any]) => [k, Object.fromEntries(Object.entries(v ?? {}).filter(([, x]) => x && (typeof x !== 'object' || Object.keys(x).length)))]))).slice(0, 1500); })}`);
      }
      table.push({ dev, kase: c.id, step: `✓ ${st.what}`, ok, shot: '' });
      if (!ok) {
        say(`     buttons: ${JSON.stringify(await buttons(page))}`);
        await snap(`FAILED ${st.what}`, false);
        break;
      }
      continue;
    }
    // a <select> row of a form (the Battle Formations form's LEADER ATTACHMENTS / WARLORD rows): Playwright's selectOption
    if ('select' in st) {
      const { select: row, value } = st as unknown as { select: string; value: string };
      try {
        await page.locator(`.uk-hud-prompt select[data-uk-assign="${row}"]`).selectOption(value, { timeout: 5000 });
        await settle(page);
        await snap(label, true);
      } catch (e) {
        check(false, `[${dev}] ${c.id}: step ${label}: ${String(e).split('\n')[0]}`);
        await snap(`FAILED ${label}`, false);
        break;
      }
      continue;
    }
    // a whole-unit drag (Y3 fb1e3813a: in Movement a plain drag moves ONE model; Shift held on the press moves the unit)
    if ('drag' in st && !st.all) {
      try {
        await shiftDragUnit(page, st.drag, st.dx, st.dy);
        await settle(page);
        await snap(label, true);
      } catch (e) {
        check(false, `[${dev}] ${c.id}: step ${label}: ${String(e).split('\n')[0]}`);
        await snap(`FAILED ${label}`, false);
        break;
      }
      continue;
    }
    try {
      await runStep(page, st);
      await settle(page);
      await snap(label, true);
    } catch (e) {
      check(false, `[${dev}] ${c.id}: step ${label}: ${String(e).split('\n')[0]}`);
      say(`     info: ${JSON.stringify(await info(page))}`);
      say(`     buttons: ${JSON.stringify(await buttons(page))}`);
      await snap(`FAILED ${label}`, false);
      break;
    }
  }
  const errs = await page.evaluate(() => (window as any).__game?.errors?.() ?? []).catch(() => []);
  check(errs.length === 0, `[${dev}] ${c.id}: no app errors${errs.length ? ` (${JSON.stringify(errs).slice(0, 300)})` : ''}`);
  await page.close();
}

async function runAll(dev: string, ctxOpts: Dict): Promise<void> {
  const only = arg('only', '').split(',').filter(Boolean);
  for (const c of CASES) {
    if (only.length && !only.includes(c.id)) continue;
    say(`--- [${dev}] ${c.id}`);
    const ctx = await pinned(browser.newContext(ctxOpts));
    try {
      await runCase(ctx, dev, c);
    } finally {
      await ctx.close();
    }
  }
}

try {
  const dev = arg('device', 'both');
  if (dev === 'desktop' || dev === 'both') await runAll('desktop', { viewport: { width: 1280, height: 800 } });
  if (dev === 'phone' || dev === 'both') await runAll('phone', { ...devices['iPhone 13'] });
} finally {
  await browser.close();
  await srv.close();
}
const md = ['| device | case | step | ok | screenshot |', '|---|---|---|---|---|', ...table.map((r) => `| ${r.dev} | ${r.kase} | ${r.step.replace(/\|/g, '/')} | ${r.ok ? 'ok' : 'FAIL'} | ${r.shot} |`)];
writeFileSync(join(out, 'steps.md'), md.join('\n') + '\n');
writeFileSync(join(out, 'report.json'), JSON.stringify(results, null, 1));
const fails = results.filter((r) => !r.ok).length;
say(`${results.length - fails}/${results.length} passed; screenshots + steps.md in ${out}`);
process.exit(fails ? 1 : 0);
