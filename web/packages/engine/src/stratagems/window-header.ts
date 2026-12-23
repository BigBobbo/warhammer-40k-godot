// The stratagem window's header line, as StratagemDialog shows it (dialogs/StratagemDialog.gd).
//
// windowHeaderText(state, windowId, ctx): StratagemDialog._window_header_text (:140-226), the yellow
// "Header" label of a BasePhase stratagem window. Main._show_stratagem_window_dialog passes the
// window's ctx unchanged (BasePhase._window_pending.ctx = the stratagem_window_opened ctx), so
// windowHeaderText(state, pending.window_id, pending.ctx) is the text of
// /root/StratagemDialog/Content/Header while that window waits.
//
// reactiveHeaderText(state, attackerUnitId): the legacy reactive mode's header (StratagemDialog.setup /
// _build_ui :241-249), named after ShootingPhase.active_shooter_id (_attacking_unit_name).
//
// Pure reads (no state written). Godot goldens: test/fixtures/stratagem-window-headers.json
// (40k/tools/parity/export_window_headers.gd).

import type { State } from '../core/index.ts';
import { str as gdStr } from '../compat/format.ts';
import { gdCapitalize } from '../rules/modifier-ledger.ts';
import { windowWhenText } from './registry.ts';

type Dict = { [key: string]: any };

const has = (o: unknown, k: string): boolean => o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
/** Dictionary.get(k, default). */
const get = (o: Dict, k: string, d: unknown): unknown => (has(o, k) ? o[k] : d);

/** GameState.get_unit_display_name: meta.display_name, else meta.name, else the id ("" ids are not looked up by the header). */
export function unitDisplayName(state: State, unitId: string): string {
  const u = (state as Dict).units?.[unitId];
  if (u === undefined || u === null || (typeof u === 'object' && Object.keys(u).length === 0)) return unitId;
  const meta = (get(u, 'meta', {}) ?? {}) as Dict;
  return gdStr(get(meta, 'display_name', get(meta, 'name', unitId)));
}

/** StratagemDialog._window_header_text for window `windowId` with the window's ctx. */
export function windowHeaderText(state: State, windowId: string, ctx: Dict): string {
  const c = (ctx ?? {}) as Dict;
  const uid = gdStr(get(c, 'unit_id', ''));
  const uName = uid !== '' ? unitDisplayName(state, uid) : '';
  const enemyId = gdStr(get(c, 'attacker_unit_id', get(c, 'enemy_unit_id', '')));
  const enemyName = enemyId !== '' ? unitDisplayName(state, enemyId) : '';
  // Codex: Orks (11e) rule-only windows (WP-O34) name their own header.
  if (gdStr(get(c, 'header', '')) !== '') return gdStr(get(c, 'header', ''));
  switch (windowId) {
    case 'unit_selected_to_fight': if (uName !== '') return `${uName} has been selected to fight`; break;
    case 'unit_selected_to_shoot': if (uName !== '') return `${uName} has been selected to shoot`; break;
    case 'unit_selected_to_move': if (uName !== '') return `${uName} has been selected to move`; break;
    case 'unit_has_shot': if (uName !== '') return `${uName} has shot`; break;
    case 'enemy_targets_unit_shooting':
      if (enemyName !== '') return `Your units are being targeted by ${enemyName}!`;
      return 'Your units are being targeted!';
    case 'enemy_targets_unit_fight': if (enemyName !== '') return `${enemyName} is attacking your units in melee!`; break;
    case 'enemy_has_shot': if (enemyName !== '') return `${enemyName} has shot at your units`; break;
    case 'enemy_ended_move': if (enemyName !== '') return `${enemyName} has ended a move`; break;
    case 'enemy_selected_to_fall_back': if (enemyName !== '') return `${enemyName} has been selected to fall back`; break;
    case 'unit_ended_normal_move': if (uName !== '') return `${uName} has ended a normal move`; break;
    case 'unit_destroyed': if (uName !== '') return `${uName} has been destroyed`; break;
    case 'unit_battle_shocked': if (uName !== '') return `${uName} has become battle-shocked`; break;
    case 'battle_shock_step_start': return 'Your Battle-shock step is starting';
    case 'unit_declares_charge': if (uName !== '') return `${uName} has declared a charge`; break;
    case 'unit_ended_charge_move': if (uName !== '') return `${uName} has ended a charge move`; break;
    case 'enemy_unit_has_attacked': if (enemyName !== '') return `${enemyName} has finished its attacks`; break;
    // Codex: Adeptus Custodes windows (WP-C3, CustodesKatah.gd)
    case 'fight_phase_start': return 'The Fight phase is starting';
    case 'command_phase_main': return 'Your Command phase';
    // Codex: Adeptus Custodes windows (WP-C5, CustodesCodex11e.gd)
    case 'phase_end': return `The ${gdCapitalize(gdStr(get(c, 'phase', '')))} phase is ending`;
    case 'unit_ended_advance_move': if (uName !== '') return `${uName} has ended an advance move`; break;
    case 'unit_selected_to_ingress': if (uName !== '') return `${uName} has been selected to make an ingress move`; break;
    case 'unit_selected_to_pile_in': if (uName !== '') return `${uName} has been selected to pile in`; break;
    case 'unit_selected_to_consolidate': if (uName !== '') return `${uName} has been selected to consolidate`; break;
    case 'enemy_has_fought': if (enemyName !== '') return `${enemyName} has fought`; break;
    case 'charge_phase_start': return "Your opponent's Charge phase is starting";
    case 'charge_phase_end': return "Your opponent's Charge phase is ending";
  }
  return `Stratagem opportunity: ${windowWhenText(windowId)}`;
}

/** StratagemDialog reactive mode (setup, :241-249): named after the shooter when the phase exposes one. */
export function reactiveHeaderText(state: State, attackerUnitId: string): string {
  const name = attackerUnitId !== '' ? unitDisplayName(state, attackerUnitId) : '';
  return name !== '' ? `Your units are being targeted by ${name}!` : 'Your units are being targeted!';
}
