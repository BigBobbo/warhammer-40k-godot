// The game side of the tutorial's probe (packages/tutorial Probe): Godot node paths mapped to the web game's DOM,
// the lessons' GDScript snippets answered by name (scriptKey) from the engine state, the board UI and the DOM,
// and where an anchor is on screen. Mappings from the DOM survey of 2026-12-24 (ui-kit = Y5, board = Z2).
import { scriptKey, walkPath, type Anchor, type Device, type Dict, type Probe, type Voice } from '@w40k/tutorial';
import { hotkeyActions } from '@w40k/ui-kit';

/** What the tutorial reads from the running game. */
export interface GameView {
  /** The human seat's copy of the room state. */
  state(): Dict;
  /** The game screen (board, HUD, prompts). */
  root(): HTMLElement;
  /** BoardUI's selected unit ('' when none). */
  selectedUnit(): string;
}

/** A web anchor: Godot's node / button_text / unit, or a CSS selector (web overrides). */
export type WebAnchor = Anchor & { css?: string };

const UNIT = (id: string): string => `.uk-board-slot svg.w40k-board g.units > g.unit[data-unit="${id}"]`;

/** Godot node path (its last segments) -> the web element's selector. Missing controls are absent here. */
export const NODE_SELECTORS: { [godotPathEnd: string]: string } = {
  PhaseActionButton: '.uk-phase-bar .uk-end',
  // T1 controls_reference: ui-kit's hotkey card (mountHotkeyHelp), shown while not [hidden] (Shift+/, ?, the ? button)
  HotkeyHelpOverlay: '.uk-hotkey-help:not([hidden])',
  // MovementPanel's End This Unit's Move: the board's staged move (Y3 f87d180f2)
  ConfirmMoveButton: '#end-unit-move',
  EndCommandPhaseButton: '.uk-phase-bar .uk-end',
  CallWaaaghButton: '#call-waaagh, .uk-prompt[data-uk-dialog="OrkWaaaghBox"] .uk-btn.uk-primary',
  MovementUnitList: '.uk-army-strip',
  UnitListPanel: '.uk-army-strip',
  FormationsDialog: '.uk-prompt[data-uk-dialog="FormationsDeclarationDialog"]',
  'FormationsDialog/MainVBox/ButtonBar/ConfirmButton': '.uk-prompt[data-uk-dialog="FormationsDeclarationDialog"] [data-uk-submit="assign"]',
  WeaponTree: '#weapon-tree',
  ConfirmTargetsButton: '#actions [data-action-type="CONFIRM_TARGETS"]',
  ResolutionDock: '.uk-prompt[data-uk-dialog="ShootingResolutionDock"], .uk-prompt[data-uk-dialog="WoundAllocation"], .uk-prompt[data-uk-dialog="NextWeaponDialog"]',
  DeclareChargeButton: '#declare-charge',
  RollChargeButton: '#actions [data-action-type="CHARGE_ROLL"]',
  SnapToContactButton: '#snap-to-contact',
  ConfirmChargeButton: '#confirm-charge', // Z2's staged charge (79a0f60eb); absent before it
  'PileInStepPanel/UnitList': '.uk-prompt[data-uk-dialog="PileInDialog"]',
  // FightController's UNITS THAT CAN FIGHT list and the fight resolution dock (Y4 86d7a6db6)
  'FightSelectionPanel/UnitList': '#fight-select-units',
  FightSelectionPanel: '#fight-select',
  FightResolutionDock: '#fight-stage, .uk-prompt[data-uk-dialog="WoundAllocation"]',
  PileInDialog: '.uk-prompt[data-uk-dialog="PileInDialog"]',
  'PileInDialog/Content/Buttons/ConfirmButton': '.uk-prompt[data-uk-dialog="PileInDialog"] [data-uk-submit="board"]',
  AttackAssignmentDialog: '#AttackAssignmentDialog',
  GameLogPanel: '.uk-hud-pane[data-uk-tabpane="log"], .uk-tab[data-uk-hud-tab="log"]',
  TabDiceLog: '.uk-tab[data-uk-hud-tab="dice"]',
  StratagemPanel: '.uk-stratagems',
  StratagemPanelButton: '.uk-tab[data-uk-hud-tab="stratagems"], .uk-stratagems',
  SecondaryMissionReviewDialog: '.uk-prompt[data-uk-dialog="SecondaryMissionReviewDialog"]',
  DoneButton: '.uk-prompt[data-uk-dialog="SecondaryMissionReviewDialog"] .uk-prompt-foot button',
  GuardSelectionDialog: '.uk-prompt[data-uk-dialog="GuardDialog"]',
  KeepAutoGuards: '.uk-prompt[data-uk-dialog="GuardDialog"] .uk-prompt-foot button',
  // the I-key modal (board), or the unit card's Datasheet toggle: the datasheet modal on phones (ui-kit unit-card)
  DatasheetModal: '#datasheet-modal, .uk-unit-card.uk-open',
};

/** Godot button_text anchors -> the web control. */
export const BUTTON_SELECTORS: { [text: string]: string } = {
  'Keep Roll': '.uk-prompt[data-uk-dialog="CommandRerollDialog"] .uk-prompt-foot button',
  'Confirm Movement Mode': '#actions [data-action-type="BEGIN_ADVANCE"]',
  // T2: the per-model deployment's Confirm Deploy and formation toggles (board deploy draft, Z3)
  Confirm: '#deploy-confirm',
  Tight: 'button[data-ui="deploy-mode"][data-mode="TIGHT"]',
  'Boyz (10 models)': 'select[data-uk-assign="embark:U_BOYZ_T"]',
};

/** The selector for a Godot node path (matched on its longest known tail), or null. */
export function selectorForNode(path: string): string | null {
  const segs = path.split('/');
  for (let i = 0; i < segs.length; i++) {
    const tail = segs.slice(i).join('/');
    if (Object.hasOwn(NODE_SELECTORS, tail)) return NODE_SELECTORS[tail];
  }
  return null;
}

const shown = (el: Element | null): el is HTMLElement => el instanceof HTMLElement || el instanceof SVGElement ? (el as HTMLElement).getClientRects().length > 0 : false;

function first(root: ParentNode, selector: string): Element | null {
  for (const el of root.querySelectorAll(selector)) if (shown(el)) return el;
  return null;
}

/** The anchor's element on screen now (re-queried every time: the panels are re-rendered with innerHTML). */
export function anchorElement(view: GameView, a: WebAnchor): Element | null {
  const root = view.root();
  if (a.css) return first(root, a.css);
  if (a.unit) return first(root, UNIT(a.unit));
  if (a.button_text) {
    const sel = BUTTON_SELECTORS[a.button_text];
    if (sel) return first(root, sel);
    for (const b of root.querySelectorAll('button')) if (b.textContent?.trim() === a.button_text && shown(b) && !(b as HTMLButtonElement).disabled) return b;
    return null;
  }
  if (a.node) {
    const sel = selectorForNode(a.node);
    return sel ? first(root, sel) : null;
  }
  return null;
}

export function anchorRect(view: GameView, a: WebAnchor): DOMRect | null {
  const el = anchorElement(view, a);
  if (!el) return null;
  (el as HTMLElement).scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  return el.getBoundingClientRect();
}

const units = (st: Dict): Dict => (st.units ?? {}) as Dict;
const unit = (st: Dict, id: string): Dict => (units(st)[id] ?? {}) as Dict;
const phaseState = (st: Dict, section: string): Dict => (((st.phase_state ?? {}) as Dict)[section] ?? {}) as Dict;

type Snippet = (view: GameView, st: Dict, captured: Dict) => unknown;

/** T3: the wagon's facing — its latest staged rotation in the move in progress, else the model's own. */
function wagonFacing(st: Dict): number {
  const m0 = ((unit(st, 'U_BATTLEWAGON_T').models ?? []) as Dict[])[0] ?? {};
  const staged = (((phaseState(st, 'movement').active_moves as Dict | undefined)?.U_BATTLEWAGON_T as Dict | undefined)?.staged_moves ?? []) as Dict[];
  for (let i = staged.length - 1; i >= 0; i--) {
    const sm = staged[i];
    if (String(sm.model_id ?? '') === String(m0.id ?? '') && sm.rotation !== undefined && sm.rotation !== null && Number.isFinite(Number(sm.rotation))) return Number(sm.rotation);
  }
  return Number(m0.rotation ?? 0);
}

/**
 * Main.camera_gesture_used: the board camera's gestures from REAL input (Z2's w40k-camera CustomEvent, emitted
 * on wheel / pinch / two-finger pan / empty-board drag / the touch +/-; fitBoard does not emit), latched until the
 * step's on_enter resets them (Main.reset_camera_gestures). Listened for on document, capture phase.
 */
/** T2: the facing the wagon's deploy ghost first showed (radians, rotate_wagon); a lift seen (nudge_wagon). */
const WAGON_FACE: { start?: number; lifted?: boolean } = {};
const wrapPi = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
/** The wagon's facing in the deploy draft: its placed model, else its ghost (the board renders rotate(deg)); null when neither is shown. */
function wagonDeployRotation(v: GameView): number | null {
  const g = first(v.root(), 'svg.w40k-board g.deploy-draft[data-unit="U_BATTLEWAGON_T"] g.draft-model[data-index="0"], svg.w40k-board g.deploy-draft[data-unit="U_BATTLEWAGON_T"] g.ghost-model[data-index="0"]');
  const m = /rotate\(\s*(-?[\d.]+)/.exec(g?.getAttribute('transform') ?? '');
  return m ? (Number(m[1]) * Math.PI) / 180 : null;
}

/**
 * T2 rotate_wagon: the turns made while the wagon's deploy draft is up — its turn buttons (⟲ / ⟳,
 * [data-ui="deploy-rotate"], 15° a tap: a phone, where no ghost follows a finger) and the rotate keys.
 */
const WAGON_TURN = { listening: false, deg: 0 };
function listenWagonTurns(v: GameView): void {
  if (WAGON_TURN.listening || typeof document === 'undefined') return;
  WAGON_TURN.listening = true;
  document.addEventListener('click', (e) => {
    const b = (e.target as Element | null)?.closest?.('[data-ui="deploy-rotate"]') as HTMLElement | null;
    if (!b || !first(v.root(), 'svg.w40k-board g.deploy-draft[data-unit="U_BATTLEWAGON_T"]')) return;
    WAGON_TURN.deg += 15 * Number(b.dataset.dir ?? 0);
  }, true);
  // and the rotate keys (Q / E, rotate_left / rotate_right): pressed before the first poll, the ghost's first facing is
  // already turned, so the transform alone can miss them
  document.addEventListener('keydown', (e) => {
    if (e.repeat || e.ctrlKey || e.altKey || e.metaKey || !first(v.root(), 'svg.w40k-board g.deploy-draft[data-unit="U_BATTLEWAGON_T"]')) return;
    const acts = hotkeyActions(e);
    if (acts.includes('rotate_left')) WAGON_TURN.deg -= 15;
    else if (acts.includes('rotate_right')) WAGON_TURN.deg += 15;
  }, true);
}

const CAMERA_GESTURES = new Set<string>();
let cameraListening = false;
function listenCamera(): void {
  if (cameraListening || typeof document === 'undefined') return;
  cameraListening = true;
  document.addEventListener('w40k-camera', (e) => {
    const g = String(((e as CustomEvent).detail as Dict | undefined)?.gesture ?? '');
    if (g !== '') CAMERA_GESTURES.add(g);
  }, true);
}
const cameraUsed = (g: string): Snippet => () => CAMERA_GESTURES.has(g);

/**
 * The lessons' GDScript snippets, by scriptKey, re-implemented for the web game. A key missing here answers
 * undefined (false); the app's test checks every lesson snippet has an answer or a web override that drops it.
 */
export const SNIPPETS: { [key: string]: Snippet } = {
  // T1 camera: reset on entry, then each gesture latches (Godot latches from input, not from the view moving)
  [scriptKey('t1_basics', 'camera', 'on_enter')]: () => { listenCamera(); CAMERA_GESTURES.clear(); return null; },
  ...Object.fromEntries(['pan_up', 'pan_down', 'pan_left', 'pan_right', 'zoom_in', 'zoom_out'].map((g) => [scriptKey('t1_basics', 'camera', `checklist:${g}`), cameraUsed(g)])),
  // T1 select_wagon: movement_controller.active_unit_id == "U_BATTLEWAGON_T" -> BoardUI's selection
  [scriptKey('t1_basics', 'select_wagon', 'done')]: (v) => v.selectedUnit() === 'U_BATTLEWAGON_T',
  // T1 move_grots: a staged move of the Grots (the web drop confirms at once: active_moves or the flag)
  [scriptKey('t1_basics', 'move_grots', 'done:any.0')]: (_v, st) => {
    const md = (phaseState(st, 'movement').active_moves as Dict | undefined)?.U_GRETCHIN_T as Dict | undefined;
    return Object.values((md?.model_distances ?? {}) as Dict).some((d) => Number(d) >= 0.1);
  },
  // T2 attach_warboss: the Formations form's Warboss row attached (selectedIndex 1, still undeclared)
  [scriptKey('t2_musterin', 'attach_warboss', 'done')]: (v) => {
    const sel = first(v.root(), '.uk-prompt[data-uk-dialog="FormationsDeclarationDialog"] select[data-uk-assign^="leader:U_WARBOSS"]') as HTMLSelectElement | null;
    return sel !== null && sel.selectedIndex === 1;
  },
  // T2 embark_boyz: the Boyz' embark row set to a transport
  [scriptKey('t2_musterin', 'embark_boyz', 'done')]: (v) => {
    const sel = first(v.root(), 'select[data-uk-assign="embark:U_BOYZ_T"]') as HTMLSelectElement | null;
    return sel !== null && sel.value !== '';
  },
  // T2 rotate_wagon: the wagon's ghost (or its placed model) turned more than 0.5 rad from where it started. Godot
  // compares with BoardState.get_default_facing_for_player; the board does not export defaultFacing, so the facing
  // the wagon's ghost first shows (the default until Q / E is pressed) stands in for it.
  [scriptKey('t2_musterin', 'rotate_wagon', 'done')]: (v) => {
    listenWagonTurns(v);
    if (Math.abs((WAGON_TURN.deg * Math.PI) / 180) > 0.5) return true;
    const rot = wagonDeployRotation(v);
    if (rot === null) return false;
    WAGON_FACE.start ??= rot;
    return Math.abs(wrapPi(rot - WAGON_FACE.start)) > 0.5;
  },
  // T2 deploy_wagon: status DEPLOYED (2), or the wagon's model down in the per-model draft (get_placed_count)
  [scriptKey('t2_musterin', 'deploy_wagon', 'done')]: (v, st) => Number(unit(st, 'U_BATTLEWAGON_T').status) === 2 || Number(first(v.root(), 'svg.w40k-board g.deploy-draft[data-unit="U_BATTLEWAGON_T"]')?.getAttribute('data-placed') ?? 0) >= 1,
  // T2 nudge_wagon: the wagon's placed model lifted (Z3's deploy lift: g.deploy-draft[data-lifted], Shift+click /
  // tap), then dropped again (Godot is_repositioning / reposition_commits). The drop latches once a lift was seen.
  // nudge_wagon on_enter: dc.reposition_commits = 0 -> forget a lift seen before the step
  [scriptKey('t2_musterin', 'nudge_wagon', 'on_enter')]: () => { WAGON_FACE.lifted = false; return null; },
  [scriptKey('t2_musterin', 'nudge_wagon', 'checklist:lift_model')]: (v) => {
    const lifted = (first(v.root(), 'svg.w40k-board g.deploy-draft[data-unit="U_BATTLEWAGON_T"]')?.getAttribute('data-lifted') ?? '') !== '';
    if (lifted) WAGON_FACE.lifted = true;
    return lifted;
  },
  [scriptKey('t2_musterin', 'nudge_wagon', 'checklist:drop_model')]: (v) => {
    const g = first(v.root(), 'svg.w40k-board g.deploy-draft[data-unit="U_BATTLEWAGON_T"]');
    return WAGON_FACE.lifted === true && g !== null && (g.getAttribute('data-lifted') ?? '') === '' && Number(g.getAttribute('data-placed') ?? 0) >= 1;
  },
  // T2 first_turn_roll: past the deployment / roll-off phases
  [scriptKey('t2_musterin', 'first_turn_roll', 'done')]: (_v, st) => ![1, 2, 13, 3].includes(Number(walkPath(st, 'meta.phase'))),
  // T3 disembark_start: disembark placement mode (or done)
  [scriptKey('t3_get_movin', 'disembark_start', 'done:any.0')]: (v) => first(v.root(), '.uk-board-slot[data-move="disembark"], .uk-prompt[data-uk-dialog="DisembarkDialog"]') !== null,
  // T3 boyz_move_after_disembark: the Boyz moved (staged distances or the flag)
  [scriptKey('t3_get_movin', 'boyz_move_after_disembark', 'checklist:mob_shifted')]: (_v, st) => {
    const md = (phaseState(st, 'movement').active_moves as Dict | undefined)?.U_BOYZ_T as Dict | undefined;
    return Object.values((md?.model_distances ?? {}) as Dict).some((d) => Number(d) > 0.01) || walkPath(st, 'units.U_BOYZ_T.flags.moved') === true;
  },
  [scriptKey('t3_get_movin', 'boyz_move_after_disembark', 'checklist:move_locked')]: (_v, st) => walkPath(st, 'units.U_BOYZ_T.flags.moved') === true,
  [scriptKey('t3_get_movin', 'boyz_move_after_disembark', 'anchor_when:0')]: (_v, st) => {
    const md = (phaseState(st, 'movement').active_moves as Dict | undefined)?.U_BOYZ_T as Dict | undefined;
    return Object.values((md?.model_distances ?? {}) as Dict).some((d) => Number(d) > 0.01);
  },
  // T3 wagon_turn: the wagon's facing changed since step entry
  // (Godot's MovementController writes the turn into the model; the web stages it: active_moves' staged_moves[].rotation)
  [scriptKey('t3_get_movin', 'wagon_turn', 'capture:rot0')]: (_v, st) => wagonFacing(st),
  [scriptKey('t3_get_movin', 'wagon_turn', 'done')]: (_v, st, c) => Math.abs(wagonFacing(st) - Number(c.rot0 ?? 0)) > 0.05,
  // T4 aim_first_gun: distinct weapons assigned
  [scriptKey('t4_dakka', 'aim_first_gun', 'done')]: (_v, st) => new Set(((phaseState(st, 'shooting').pending_assignments ?? []) as Dict[]).map((a) => String(a.weapon_id ?? ''))).size,
  // T4 aim_da_rest: every selectable weapon row assigned
  [scriptKey('t4_dakka', 'aim_da_rest', 'done')]: (v, st) => {
    const usable = v.root().querySelectorAll('#weapon-tree .weapon-row[data-disabled="false"]').length;
    const seen = new Set(((phaseState(st, 'shooting').pending_assignments ?? []) as Dict[]).map((a) => String(a.weapon_id ?? '')));
    return usable > 0 && seen.size >= usable;
  },
  // T4 dice_log: the Dice tab is the active log tab
  [scriptKey('t4_dakka', 'dice_log', 'done')]: (v) => v.root().querySelector('.uk-hud[data-uk-tab-active="dice"], .uk-tab[data-uk-hud-tab="dice"][aria-selected="true"]') !== null,
  // T5 move_in: a charge move made (the web drop commits it)
  // T5 move_in: ChargeController.moved_models non-empty. Z2's staged charge (79a0f60eb) keeps placed models as ghosts
  // and enables Confirm Charge Moves once one is down; before it, a drop / Snap charges at once (charged_this_turn).
  [scriptKey('t5_ere_we_go', 'move_in', 'done:any.0')]: (v, st) => walkPath(st, 'units.U_BOYZ_T.flags.charged_this_turn') === true || first(v.root(), '#confirm-charge:not([disabled])') !== null,
  // T6 pile_in: the pile-in step reached / done
  [scriptKey('t6_krumpin', 'pile_in', 'done:any.2')]: (_v, st) => Number(phaseState(st, 'fight').pile_in_step_11e ?? 0) === 2,
  [scriptKey('t6_krumpin', 'pile_in_move', 'anchor_when:0')]: (v) => first(v.root(), '.uk-prompt[data-uk-dialog="PileInDialog"] [data-uk-submit="board"]:not([disabled])') !== null,
  [scriptKey('t6_krumpin', 'pile_in_move', 'done:any.1')]: (_v, st) => Boolean(((phaseState(st, 'fight').units_that_piled_in ?? {}) as Dict).U_BOYZ_T),
  [scriptKey('t6_krumpin', 'pile_in_move', 'done:any.2')]: (_v, st) => Number(phaseState(st, 'fight').pile_in_step_11e ?? 0) === 2,
  // T6 assign_attacks rewind: backed out of the attack panel (no fighter, no dialog, fighter pick on offer)
  [scriptKey('t6_krumpin', 'assign_attacks', 'rewind')]: (v, st) =>
    String(phaseState(st, 'fight').active_fighter_id ?? '') === '' && first(v.root(), '#AttackAssignmentDialog') === null && first(v.root(), '#actions [data-action-type="SELECT_FIGHTER"]') !== null,
  // T6 enemy_swings: the Custodian Guard wiped out
  [scriptKey('t6_krumpin', 'enemy_swings', 'done:any.1')]: (_v, st) => ((unit(st, 'U_CUSTODIAN_GUARD_T').models ?? []) as Dict[]).filter((m) => m.alive !== false).length === 0,
  // T7 review_missions: the review dialog closed
  [scriptKey('t7_runnin_da_show', 'review_missions', 'done')]: (v) => first(v.root(), '.uk-prompt[data-uk-dialog="SecondaryMissionReviewDialog"]') === null,
  // T7 mission_choice: the guard dialog closed and no pending interaction left for P1. The web keeps the guards
  // prompt in the state (mission_data.guards_prompt_pending, pendingGuardChoice) and may queue its dialog behind
  // another prompt, so the dialog not being on screen yet is not enough.
  [scriptKey('t7_runnin_da_show', 'mission_choice', 'done')]: (v, st) => {
    const active = (walkPath(st, 'secondary_missions.player_state.1.active') ?? []) as Dict[];
    const waiting = active.some((m) => m.pending_interaction || (m.mission_data as Dict | undefined)?.guards_prompt_pending === true);
    return first(v.root(), '.uk-prompt[data-uk-dialog="GuardDialog"]') === null && !waiting;
  },
};

/** The Probe the runner reads. */
export function makeProbe(view: GameView, _lessonId: string, device: () => Device, voice: () => Voice, log: (l: string) => void): Probe {
  listenCamera();
  delete WAGON_FACE.start; // a new lesson run
  delete WAGON_FACE.lifted;
  const warned = new Set<string>();
  return {
    state: () => view.state(),
    device,
    voice,
    script: (key, captured) => {
      const f = SNIPPETS[key];
      if (!f) {
        if (!warned.has(key)) log(`TutorialManager: no web answer for snippet ${key}`);
        warned.add(key);
        return undefined;
      }
      return f(view, view.state(), captured);
    },
    nodeVisible: (path) => {
      const sel = selectorForNode(path);
      return sel !== null && first(view.root(), sel) !== null;
    },
  };
}
