// phases/FormationsPhase.gd: "Declare Battle Formations" (leader attachments,
// transport embarkations, reserves, Warlord), applied as one diff batch when
// both players confirm. Node members -> phase_state.formations
// (player_formations, players_confirmed, current_declaring_player; int player
// keys -> "1"/"2").
//
// Codex sites (ctx.codex; neutral with nothing registered):
//   warlord_block_reason + player_detachments (CustodesKatah Anathema Psykana,
//   SW Murderfang), splittable_units (SW), forced_reserves (SM Drop Pod
//   Assault), formation_choices (SM Thunderhawk Insertion / Cerebrex: AI picks
//   at confirm), live_army_problems / names_from_faction (log only, skipped).
// DEFECT (copied, plan §10.3): when the SECOND player's CONFIRM auto-designates
// their only CHARACTER as Warlord, _build_formation_changes (same result) then
// re-writes every character's live is_warlord (still false), so the auto
// designation is overwritten in the same batch (FormationsPhase.gd:798-812, 1240-1249).
// SW11E_SPLIT_UNIT goes to SWAbilities11e (split_block_reason / split_diffs, session Z3b).
// SM11E_FORMATION_GRANT (Thunderhawk Insertion / Cerebrex Logic Engine) and an
// AI seat's formation picks at CONFIRM go to SMAbilitiesC (formation_choices /
// formation_candidates / formation_block_reason / formation_diffs /
// ai_formation_pick; FormationsPhase.gd:593-610, :771-783, :1373-1379); with no
// SMAbilitiesC registered the action is UnportedRuleError. CharacterAttachmentManager.attachment_role (2.5) comes
// through ctx.services (default: src/rules/attachments.ts), reached only when two
// characters share a bodyguard.

import type { Change } from '../../core/diff.ts';
import { gameLog } from '../../core/game-log.ts';
import { completePhase } from '../../core/phase-machine.ts';
import type { Action, EngineContext, ProcessResult, State, Validation } from '../../core/registry.ts';
import type { Tx } from '../../core/tx.ts';
import { Phase, UnitStatus } from '../../state/schema.ts';
import { FORMATIONS_DEFAULT } from '../state.generated.ts';
import { clone, createResult, currentPlayer, getUnit, isEmpty, local, setLocal, setupPhaseHandler, unitsForPlayer } from '../base.ts';
import type { Dict } from '../base.ts';
import { servicesOf } from '../services.ts';
import { godotDefect } from '../../engine/defects.ts';
import { unported } from '../unported.ts';
import { charactersForPlayer, eligibleBodyguardsForCharacter, gdInt, reservesPointsValue, totalArmyPoints, totalUnitCount, transportsForPlayer, unitHasDeepStrike } from './queries.ts';

const S = 'formations';

export const FORMATIONS_ACTIONS = [
  'DECLARE_LEADER_ATTACHMENT',
  'DECLARE_TRANSPORT_EMBARKATION',
  'DECLARE_RESERVES',
  'UNDECLARE_LEADER_ATTACHMENT',
  'UNDECLARE_TRANSPORT_EMBARKATION',
  'UNDECLARE_RESERVES',
  'DESIGNATE_WARLORD',
  'SW11E_SPLIT_UNIT',
  'SM11E_FORMATION_GRANT',
  'CONFIRM_FORMATIONS',
  'END_FORMATIONS',
] as const;

interface PlayerFormation {
  leader_attachments: { [characterId: string]: string };
  transport_embarkations: { [transportId: string]: string[] };
  reserves: Array<{ unit_id: string; reserve_type: string; attached_character_ids?: string[] }>;
}

const keywordsOf = (u: Dict): unknown[] => (Array.isArray(u?.meta?.keywords) ? u.meta.keywords : []);
const nameOf = (state: State, id: string): string => String(getUnit(state, id).meta?.name ?? id);
const emptyFormation = (): PlayerFormation => ({ leader_attachments: {}, transport_embarkations: {}, reserves: [] });

function formationsOf(state: State): { [player: string]: PlayerFormation } {
  return (local<Dict>(state, S).player_formations ?? {}) as { [player: string]: PlayerFormation };
}

function formationOf(state: State, player: number): PlayerFormation {
  return formationsOf(state)[String(player)] ?? (emptyFormation() as PlayerFormation);
}

/** `int(action.get("player", get_current_player()))`. */
function actionPlayer(state: State, action: Action): number {
  return Object.prototype.hasOwnProperty.call(action, 'player') ? gdInt(action.player) : currentPlayer(state);
}

/** FormationsPhase._is_player_confirmed: the node flag, or meta.formations_pN_confirmed. */
function isConfirmed(state: State, player: number): boolean {
  if (local<Dict>(state, S).players_confirmed?.[String(player)]) return true;
  return Boolean(state.meta?.[`formations_p${player}_confirmed`] ?? false);
}

const declaredAttached = (state: State, id: string, p: number): boolean => Object.prototype.hasOwnProperty.call(formationOf(state, p).leader_attachments ?? {}, id);
const declaredEmbarked = (state: State, id: string, p: number): boolean => Object.values(formationOf(state, p).transport_embarkations ?? {}).some((ids) => ids.includes(id));
const declaredInReserves = (state: State, id: string, p: number): boolean => (formationOf(state, p).reserves ?? []).some((e) => (e.unit_id ?? '') === id);

/** FormationsPhase._capacity_weighted_model_count. */
function capacityWeightedModelCount(ctx: EngineContext, state: State, unit: Dict, transport: Dict): number {
  const multipliers = !isEmpty(transport) ? ((transport.transport_data?.capacity_multipliers ?? {}) as Dict) : {};
  const kws = keywordsOf(unit);
  let per = 1;
  for (const kw of Object.keys(multipliers)) {
    if (kws.includes(kw)) {
      per = gdInt(multipliers[kw]);
      break;
    }
  }
  if (!isEmpty(transport)) per = Math.max(per, gdInt(ctx.codex.sum('transport_space_per_model', { ctx, state }, unit)));
  return ((unit.models ?? []) as Dict[]).filter((m) => (m.alive ?? true) !== false).length * per;
}

function modelCountWithAttached(ctx: EngineContext, state: State, unitId: string, player: number, transport: Dict): number {
  let n = capacityWeightedModelCount(ctx, state, getUnit(state, unitId), transport);
  const la = formationOf(state, player).leader_attachments ?? {};
  for (const c of Object.keys(la)) if (la[c] === unitId) n += capacityWeightedModelCount(ctx, state, getUnit(state, c), transport);
  return n;
}

/** FormationsPhase._reserve_attached_characters: action ids, then declared attachments, then live ones. */
function reserveAttachedCharacters(state: State, unitId: string, player: number, action: Dict = {}): string[] {
  const out: string[] = [];
  for (const c of (action.attached_character_ids ?? []) as unknown[]) {
    const cid = String(c);
    if (cid !== '' && !out.includes(cid)) out.push(cid);
  }
  const la = formationOf(state, player).leader_attachments ?? {};
  for (const c of Object.keys(la)) if (String(la[c]) === unitId && !out.includes(c)) out.push(c);
  for (const c of (getUnit(state, unitId).attachment_data?.attached_characters ?? []) as unknown[]) if (!out.includes(String(c))) out.push(String(c));
  return out;
}

/** FormationsPhase._get_declared_reserves_points (FormationsPhase.gd:943): declared reserves + their riders, Skyborne Loons AIRCRAFT excluded. */
export function declaredReservesPoints(ctx: EngineContext, state: State, player: number): number {
  let total = 0;
  for (const e of formationOf(state, player).reserves ?? []) {
    total += reservesPointsValue(ctx, state, getUnit(state, e.unit_id ?? ''));
    for (const c of reserveAttachedCharacters(state, e.unit_id ?? '', player, e)) total += Number(getUnit(state, c).meta?.points ?? 0);
  }
  return gdInt(total);
}

/** FormationsPhase._get_declared_reserves_count (FormationsPhase.gd:956): each declared unit plus its attached characters. */
export function declaredReservesCount(state: State, player: number): number {
  return (formationOf(state, player).reserves ?? []).reduce((n, e) => n + 1 + reserveAttachedCharacters(state, e.unit_id ?? '', player, e).length, 0);
}

function hasBodyguardAbility(u: Dict): boolean {
  return ((u.meta?.abilities ?? []) as unknown[]).some((ab) => (typeof ab === 'string' ? ab : ab !== null && typeof ab === 'object' ? String((ab as Dict).name ?? '') : '').toLowerCase() === 'bodyguard');
}

/** FormationsPhase._get_all_characters_for_player (CHARACTER keyword, Leader or not). */
function allCharacters(state: State, player: number): string[] {
  return Object.keys(state.units ?? {}).filter((id) => (state.units[id].owner ?? 0) == player && keywordsOf(state.units[id]).includes('CHARACTER'));
}

/** FormationsPhase._cus11e_warlord_block_reason: codex warlord restrictions ("" = may be Warlord). */
function warlordBlockReason(ctx: EngineContext, state: State, unitId: string, player: number): string {
  if (!ctx.codex.has('warlord_block_reason')) return '';
  const u = { ...getUnit(state, unitId), id: unitId };
  const dets = ctx.codex.concat('player_detachments', { ctx, state }, player);
  return String(ctx.codex.first('warlord_block_reason', { ctx, state }, u, dets) ?? '');
}

const warlordEligible = (ctx: EngineContext, state: State, ids: string[], player: number): string[] => ids.filter((c) => warlordBlockReason(ctx, state, c, player) === '');

/** FormationsPhase._find_supreme_commander_unit (exported for the AI's warlord pick: findSupremeCommanderUnit). */
function supremeCommander(state: State, player: number): string {
  for (const id of Object.keys(state.units ?? {})) {
    const u = state.units[id];
    if ((u.owner ?? 0) != player) continue;
    for (const ab of (u.meta?.abilities ?? []) as unknown[]) {
      const n = typeof ab === 'string' ? ab : ab !== null && typeof ab === 'object' ? String((ab as Dict).name ?? '') : '';
      if (n.toLowerCase() === 'supreme commander') return id;
    }
  }
  return '';
}

function validateWarlordDesignation(ctx: EngineContext, state: State, player: number): Validation {
  const all = allCharacters(state, player);
  for (const id of all) {
    if (getUnit(state, id).meta?.is_warlord) {
      const r = warlordBlockReason(ctx, state, id, player);
      if (r !== '') return { valid: false, errors: [r] };
    }
  }
  const chars = warlordEligible(ctx, state, all, player);
  if (chars.length === 0) return { valid: true, errors: [] };
  const warlords = chars.filter((c) => getUnit(state, c).meta?.is_warlord);
  if (warlords.length === 1) {
    const sc = supremeCommander(state, player);
    if (sc !== '' && sc !== warlords[0]) return { valid: false, errors: [`${nameOf(state, sc)} has Supreme Commander and must be your Warlord`] };
    return { valid: true, errors: [] };
  }
  if (warlords.length > 1) {
    return { valid: false, errors: [`Player ${player} has multiple warlords designated (${warlords.map((w) => nameOf(state, w)).join(', ')}). Exactly one CHARACTER must be the Warlord.`] };
  }
  if (chars.length === 1) return { valid: true, errors: [] };
  return { valid: false, errors: [`Player ${player} has no Warlord designated. One of these CHARACTER units must be the Warlord: ${chars.map((c) => nameOf(state, c)).join(', ')}`] };
}

function autoWarlordId(ctx: EngineContext, state: State, player: number): string {
  const all = allCharacters(state, player);
  if (all.some((c) => getUnit(state, c).meta?.is_warlord)) return '';
  const chars = warlordEligible(ctx, state, all, player);
  return chars.length === 1 ? chars[0] : '';
}

// ── validation ─────────────────────────────────────────────────────────

function validateLeader(ctx: EngineContext, state: State, action: Action): Validation {
  const errors: string[] = [];
  const cid = String(action.character_id ?? '');
  const bid = String(action.bodyguard_id ?? '');
  if (cid === '') errors.push('Missing character_id');
  if (bid === '') errors.push('Missing bodyguard_id');
  if (errors.length > 0) return { valid: false, errors };
  const ch = getUnit(state, cid);
  const bg = getUnit(state, bid);
  if (isEmpty(ch)) return { valid: false, errors: ['Character unit not found: ' + cid] };
  if (isEmpty(bg)) return { valid: false, errors: ['Bodyguard unit not found: ' + bid] };
  const player = actionPlayer(state, action);
  if ((ch.owner ?? 0) != player) errors.push('Character does not belong to declaring player');
  if ((bg.owner ?? 0) != player) errors.push('Bodyguard does not belong to declaring player');
  if (!keywordsOf(ch).includes('CHARACTER')) errors.push('Unit is not a CHARACTER: ' + cid);
  const canLead = [...((ch.meta?.leader_data?.can_lead ?? []) as unknown[])];
  for (const x of servicesOf(ctx).CharacterAttachmentManager.get_enhancement_can_lead_extras(ctx, state, ch)) if (!canLead.includes(x)) canLead.push(x);
  if (canLead.length === 0) errors.push('Character has no Leader ability: ' + cid);
  const bgKws = keywordsOf(bg);
  if (bgKws.includes('CHARACTER')) errors.push('Cannot attach to another CHARACTER unit');
  if (canLead.length > 0) {
    const upper = bgKws.map((k) => String(k).toUpperCase());
    if (!canLead.some((k) => upper.includes(String(k).toUpperCase()))) errors.push('Character cannot lead this unit type');
  }
  const la = formationOf(state, player).leader_attachments ?? {};
  if (Object.prototype.hasOwnProperty.call(la, cid)) errors.push('Character already declared as attached to: ' + String(la[cid]));
  const existing = Object.keys(la).filter((c) => la[c] === bid);
  if (existing.length > 0) {
    // 11e: one LEADER and one SUPPORT per bodyguard.
    const cam = servicesOf(ctx).CharacterAttachmentManager;
    const role = cam.attachment_role(ctx, state, ch);
    const same = existing.filter((e) => cam.attachment_role(ctx, state, getUnit(state, e)) === role);
    // GODOT DEFECT Z1-BG1: Godot's 11e check (FormationsPhase.gd:240-247) never reads Bodyguard, so Boyz
    // cannot take the second LEADER unit their datasheet allows (CharacterAttachmentManager.can_attach does: cap 2).
    // godotDefect false = fixed: a Bodyguard unit's leader slot holds two (rules/attachments.ts canAttach).
    const cap = role === 'leader' && !godotDefect(ctx, 'Z1-BG1') && hasBodyguardAbility(bg) ? 2 : 1;
    if (same.length >= cap) {
      errors.push(cap > 1 ? `Bodyguard already has ${cap} ${role} units attached (Bodyguard limit): ${same.join(', ')}` : `Bodyguard already has a ${role} unit attached: ${same[0]}`);
    }
  }
  if (declaredEmbarked(state, cid, player)) errors.push('Character is already declared as embarked in a transport');
  if (declaredInReserves(state, cid, player)) errors.push('Character is already declared as in reserves');
  if (errors.length === 0 && declaredInReserves(state, bid, player)) {
    const charPoints = Number(ch.meta?.points ?? 0);
    const totalPoints = totalArmyPoints(state, player);
    const maxPoints = Math.trunc(totalPoints * 0.5);
    const reserved = declaredReservesPoints(ctx, state, player);
    if (reserved + charPoints > maxPoints) {
      errors.push(`Exceeds 50% reserves points limit: attaching to a reserved unit would put ${reserved} + ${Math.trunc(charPoints)} > ${maxPoints} (of ${totalPoints} total) in reserves`);
    }
    const totalUnits = totalUnitCount(state, player);
    const maxUnits = Math.trunc(totalUnits * 0.5);
    const reservedUnits = declaredReservesCount(state, player);
    // GODOT DEFECT RES-UNIT-CAP (switch): 11e 20.01 caps points only; Godot also caps the unit count.
    if (godotDefect(ctx, 'RES-UNIT-CAP') && reservedUnits + 1 > maxUnits) errors.push(`Exceeds 50% reserves unit limit: attaching to a reserved unit would put ${reservedUnits} + 1 > ${maxUnits} (of ${totalUnits} total units) in reserves`);
  }
  return { valid: errors.length === 0, errors };
}

function validateTransport(ctx: EngineContext, state: State, action: Action): Validation {
  const errors: string[] = [];
  const tid = String(action.transport_id ?? '');
  const unitIds = (action.unit_ids ?? []) as string[];
  if (tid === '') errors.push('Missing transport_id');
  if (unitIds.length === 0) errors.push('No units specified for embarkation');
  if (errors.length > 0) return { valid: false, errors };
  const t = getUnit(state, tid);
  if (isEmpty(t)) return { valid: false, errors: ['Transport not found: ' + tid] };
  const player = actionPlayer(state, action);
  if ((t.owner ?? 0) != player) return { valid: false, errors: ['Transport does not belong to declaring player'] };
  if (!Object.prototype.hasOwnProperty.call(t, 'transport_data')) return { valid: false, errors: ['Unit is not a transport: ' + tid] };
  const td = t.transport_data as Dict;
  const capacity = Number(td.capacity ?? 0);
  const capKw = (td.capacity_keywords ?? []) as unknown[];
  const exclKw = (td.excluded_keywords ?? []) as unknown[];
  let total = 0;
  for (const id of unitIds) {
    const u = getUnit(state, id);
    if (isEmpty(u)) {
      errors.push('Unit not found: ' + id);
      continue;
    }
    if ((u.owner ?? 0) != player) {
      errors.push('Unit does not belong to declaring player: ' + id);
      continue;
    }
    if (capKw.length > 0 && !capKw.every((k) => keywordsOf(u).includes(k))) {
      errors.push(`Unit missing required transport keyword (${JSON.stringify(capKw).replaceAll(',', ', ')}): ${id}`);
      continue;
    }
    const excl = exclKw.find((k) => keywordsOf(u).includes(k));
    if (excl !== undefined) {
      errors.push(`Unit has excluded keyword ${String(excl)} and cannot embark: ${id}`);
      continue;
    }
    if (declaredAttached(state, id, player)) errors.push('Unit already declared as a leader attachment: ' + id);
    if (declaredInReserves(state, id, player)) errors.push('Unit already declared in reserves: ' + id);
    if (declaredEmbarked(state, id, player)) errors.push('Unit already declared as embarked: ' + id);
    total += modelCountWithAttached(ctx, state, id, player, t);
  }
  let existing = 0;
  for (const e of (formationOf(state, player).transport_embarkations ?? {})[tid] ?? []) existing += modelCountWithAttached(ctx, state, e, player, t);
  if (existing + total > capacity) errors.push(`Exceeds transport capacity: ${existing} + ${total} > ${Math.trunc(capacity)}`);
  return { valid: errors.length === 0, errors };
}

function validateReserves(ctx: EngineContext, state: State, action: Action): Validation {
  const errors: string[] = [];
  const id = String(action.unit_id ?? '');
  const type = action.reserve_type ?? 'strategic_reserves';
  if (id === '') return { valid: false, errors: ['Missing unit_id'] };
  const u = getUnit(state, id);
  if (isEmpty(u)) return { valid: false, errors: ['Unit not found: ' + id] };
  const player = actionPlayer(state, action);
  if ((u.owner ?? 0) != player) return { valid: false, errors: ['Unit does not belong to declaring player'] };
  if (type === 'deep_strike' && !unitHasDeepStrike(ctx, state, id)) errors.push('Unit does not have Deep Strike ability');
  if (declaredAttached(state, id, player)) errors.push('Unit already declared as a leader attachment');
  if (declaredEmbarked(state, id, player)) errors.push('Unit already declared as embarked');
  if (declaredInReserves(state, id, player)) errors.push('Unit already declared in reserves');
  let points = reservesPointsValue(ctx, state, u);
  const riders = reserveAttachedCharacters(state, id, player, action);
  for (const c of riders) points += Number(getUnit(state, c).meta?.points ?? 0);
  const totalPoints = totalArmyPoints(state, player);
  const maxPoints = Math.trunc(totalPoints * 0.5);
  const current = declaredReservesPoints(ctx, state, player);
  if (current + points > maxPoints) errors.push(`Exceeds 50% reserves points limit: ${current} + ${Math.trunc(points)} > ${maxPoints} (of ${totalPoints} total)`);
  const totalUnits = totalUnitCount(state, player);
  const maxUnits = Math.trunc(totalUnits * 0.5);
  const count = declaredReservesCount(state, player);
  const incoming = 1 + riders.length;
  // GODOT DEFECT RES-UNIT-CAP (switch): Godot also caps reserves at 50% of UNITS, last edition's rule; 11e 20.01 caps points only.
  if (godotDefect(ctx, 'RES-UNIT-CAP') && count + incoming > maxUnits) errors.push(`Exceeds 50% reserves unit limit: ${count} + ${incoming} > ${maxUnits} (of ${totalUnits} total units)`);
  return { valid: errors.length === 0, errors };
}

function validateWarlord(ctx: EngineContext, state: State, action: Action): Validation {
  const id = String(action.unit_id ?? '');
  if (id === '') return { valid: false, errors: ['Missing unit_id'] };
  const u = getUnit(state, id);
  if (isEmpty(u)) return { valid: false, errors: ['Unit not found: ' + id] };
  const player = actionPlayer(state, action);
  if ((u.owner ?? 0) != player) return { valid: false, errors: ['Unit does not belong to declaring player'] };
  if (!keywordsOf(u).includes('CHARACTER')) return { valid: false, errors: ['Only CHARACTER units can be designated as Warlord'] };
  const r = warlordBlockReason(ctx, state, id, player);
  if (r !== '') return { valid: false, errors: [r] };
  if (isConfirmed(state, player)) return { valid: false, errors: ['Cannot modify formations after confirming'] };
  const sc = supremeCommander(state, player);
  if (sc !== '' && sc !== id) return { valid: false, errors: [`${nameOf(state, sc)} has Supreme Commander and must be your Warlord`] };
  return { valid: true, errors: [] };
}

function validate(ctx: EngineContext, state: State, action: Action): Validation {
  const player = actionPlayer(state, action);
  const f = formationOf(state, player);
  switch (String(action.type ?? '')) {
    case 'DECLARE_LEADER_ATTACHMENT':
      return validateLeader(ctx, state, action);
    case 'DECLARE_TRANSPORT_EMBARKATION':
      return validateTransport(ctx, state, action);
    case 'DECLARE_RESERVES':
      return validateReserves(ctx, state, action);
    case 'UNDECLARE_LEADER_ATTACHMENT': {
      const cid = String(action.character_id ?? '');
      if (cid === '') return { valid: false, errors: ['Missing character_id'] };
      if (!Object.prototype.hasOwnProperty.call(f.leader_attachments ?? {}, cid)) return { valid: false, errors: ['Character not declared as attached'] };
      if (isConfirmed(state, player)) return { valid: false, errors: ['Cannot modify formations after confirming'] };
      return { valid: true, errors: [] };
    }
    case 'UNDECLARE_TRANSPORT_EMBARKATION': {
      const tid = String(action.transport_id ?? '');
      if (tid === '') return { valid: false, errors: ['Missing transport_id'] };
      if (!Object.prototype.hasOwnProperty.call(f.transport_embarkations ?? {}, tid)) return { valid: false, errors: ['Transport has no declared embarkations'] };
      if (isConfirmed(state, player)) return { valid: false, errors: ['Cannot modify formations after confirming'] };
      return { valid: true, errors: [] };
    }
    case 'UNDECLARE_RESERVES': {
      const id = String(action.unit_id ?? '');
      if (id === '') return { valid: false, errors: ['Missing unit_id'] };
      if (!declaredInReserves(state, id, player)) return { valid: false, errors: ['Unit not declared in reserves'] };
      if (isConfirmed(state, player)) return { valid: false, errors: ['Cannot modify formations after confirming'] };
      return { valid: true, errors: [] };
    }
    case 'DESIGNATE_WARLORD':
      return validateWarlord(ctx, state, action);
    case 'SW11E_SPLIT_UNIT': {
      // FormationsPhase._validate_sw11e_split_unit (FormationsPhase.gd:568-576): SWAbilities11e.split_block_reason.
      if (isConfirmed(state, player)) return { valid: false, errors: ['Cannot modify formations after confirming'] };
      if (!ctx.codex.has('split_block_reason')) return unported('Phase 3 codex (Space Wolves)', 'FormationsPhase._validate_sw11e_split_unit (SWAbilities11e.split_block_reason)');
      const reason = String(ctx.codex.firstOf('split_block_reason', ['SWAbilities11e'], { ctx, state }, String(action.unit_id ?? ''), player, f.leader_attachments ?? {}) ?? '');
      if (reason !== '') return { valid: false, errors: [reason] };
      return { valid: true, errors: [] };
    }
    case 'SM11E_FORMATION_GRANT': {
      // FormationsPhase._validate_sm11e_formation_grant (FormationsPhase.gd:593-601): SMAbilitiesC.formation_block_reason.
      if (isConfirmed(state, player)) return { valid: false, errors: ['Cannot modify formations after confirming'] };
      if (!ctx.codex.has('formation_block_reason')) return unported('Phase 3 codex (Space Marines)', 'FormationsPhase._validate_sm11e_formation_grant (SMAbilitiesC.formation_block_reason)');
      const reason = String(ctx.codex.firstOf('formation_block_reason', ['SMAbilitiesC'], { ctx, state }, player, String(action.holder_id ?? ''), String(action.slug ?? ''), String(action.unit_id ?? '')) ?? '');
      if (reason !== '') return { valid: false, errors: [reason] };
      return { valid: true, errors: [] };
    }
    case 'CONFIRM_FORMATIONS': {
      if (isConfirmed(state, player)) return { valid: false, errors: ['Player already confirmed formations'] };
      const w = validateWarlordDesignation(ctx, state, player);
      if (!w.valid) return w;
      return { valid: true, errors: [] };
    }
    case 'END_FORMATIONS':
      if (!isConfirmed(state, 1)) return { valid: false, errors: ['Player 1 has not confirmed formations'] };
      if (!isConfirmed(state, 2)) return { valid: false, errors: ['Player 2 has not confirmed formations'] };
      return { valid: true, errors: [] };
    default:
      return { valid: false, errors: ['Unknown action type: ' + String(action.type ?? '')] };
  }
}

// ── processing ──────────────────────────────────────────────────────────

function setFormation(tx: Tx, player: number, f: PlayerFormation): void {
  tx.apply('phase_local', [setLocal(S, `player_formations.${player}`, f)]);
}

const copyFormation = (f: PlayerFormation): PlayerFormation => JSON.parse(JSON.stringify(f)) as PlayerFormation;

/** FormationsPhase._build_formation_changes (both players). Mutates `formations` like Godot (forced reserves appended). */
function buildFormationChanges(ctx: EngineContext, state: State, formations: { [p: string]: PlayerFormation }): Change[] {
  const changes: Change[] = [];
  const tm = servicesOf(ctx).TransportManager;
  for (const player of [1, 2]) {
    const f = formations[String(player)];
    const bodyguardChars: { [bg: string]: string[] } = {};
    for (const c of Object.keys(f.leader_attachments)) {
      const bg = f.leader_attachments[c];
      (bodyguardChars[bg] ??= []).push(c);
      changes.push({ op: 'set', path: `units.${c}.attached_to`, value: bg });
    }
    for (const bg of Object.keys(bodyguardChars)) {
      const existing = [...((getUnit(state, bg).attachment_data?.attached_characters ?? []) as string[]), ...bodyguardChars[bg]];
      changes.push({ op: 'set', path: `units.${bg}.attachment_data.attached_characters`, value: existing });
    }
    for (const tid of Object.keys(f.transport_embarkations)) {
      const embark: string[] = [];
      for (const id of f.transport_embarkations[tid]) {
        // _attached_unit_group_for_embark: resolve to the bodyguard through the pending attachments first.
        let root = id;
        for (const bg of Object.keys(bodyguardChars)) {
          if (bodyguardChars[bg].includes(id)) {
            root = bg;
            break;
          }
        }
        const group = tm.get_attached_unit_group(ctx, state, root);
        for (const c of bodyguardChars[root] ?? []) if (!group.includes(c)) group.push(c);
        for (const g of group) if (!embark.includes(g)) embark.push(g);
      }
      for (const id of embark) {
        changes.push({ op: 'set', path: `units.${id}.embarked_in`, value: tid });
        changes.push({ op: 'set', path: `units.${id}.status`, value: UnitStatus.DEPLOYED });
      }
      const cur = [...((getUnit(state, tid).transport_data?.embarked_units ?? []) as string[])];
      for (const id of embark) if (!cur.includes(id)) cur.push(id);
      changes.push({ op: 'set', path: `units.${tid}.transport_data.embarked_units`, value: cur });
    }
    f.reserves.push(...(ctx.codex.concat('forced_reserves', { ctx, state }, player, f.reserves) as PlayerFormation['reserves']));
    for (const e of f.reserves) {
      changes.push({ op: 'set', path: `units.${e.unit_id}.status`, value: UnitStatus.IN_RESERVES });
      changes.push({ op: 'set', path: `units.${e.unit_id}.reserve_type`, value: e.reserve_type });
      for (const c of e.attached_character_ids ?? []) {
        changes.push({ op: 'set', path: `units.${c}.status`, value: UnitStatus.IN_RESERVES });
        changes.push({ op: 'set', path: `units.${c}.reserve_type`, value: e.reserve_type });
      }
    }
  }
  for (const player of [1, 2]) {
    for (const c of allCharacters(state, player)) changes.push({ op: 'set', path: `units.${c}.meta.is_warlord`, value: state.units[c].meta?.is_warlord ?? false });
  }
  changes.push({ op: 'set', path: 'meta.formations', value: { '1': formations['1'], '2': formations['2'] } });
  changes.push({ op: 'set', path: 'meta.formations_declared', value: true });
  return changes;
}

function process(ctx: EngineContext, state: State, action: Action, tx: Tx): ProcessResult {
  const player = actionPlayer(state, action);
  const f = copyFormation(formationOf(state, player));
  switch (String(action.type ?? '')) {
    case 'DECLARE_LEADER_ATTACHMENT':
      f.leader_attachments[String(action.character_id ?? '')] = String(action.bodyguard_id ?? '');
      setFormation(tx, player, f);
      return createResult(true, []);
    case 'DECLARE_TRANSPORT_EMBARKATION': {
      const tid = String(action.transport_id ?? '');
      (f.transport_embarkations[tid] ??= []).push(...((action.unit_ids ?? []) as string[]));
      setFormation(tx, player, f);
      return createResult(true, []);
    }
    case 'DECLARE_RESERVES': {
      const id = String(action.unit_id ?? '');
      const riders = reserveAttachedCharacters(state, id, player, action);
      f.reserves.push({ unit_id: id, reserve_type: String(action.reserve_type ?? 'strategic_reserves'), attached_character_ids: riders });
      setFormation(tx, player, f);
      return createResult(true, []);
    }
    case 'UNDECLARE_LEADER_ATTACHMENT':
      delete f.leader_attachments[String(action.character_id ?? '')];
      setFormation(tx, player, f);
      return createResult(true, []);
    case 'UNDECLARE_TRANSPORT_EMBARKATION':
      delete f.transport_embarkations[String(action.transport_id ?? '')];
      setFormation(tx, player, f);
      return createResult(true, []);
    case 'UNDECLARE_RESERVES': {
      const i = f.reserves.findIndex((e) => (e.unit_id ?? '') === action.unit_id);
      if (i >= 0) f.reserves.splice(i, 1);
      setFormation(tx, player, f);
      return createResult(true, []);
    }
    case 'DESIGNATE_WARLORD': {
      const id = String(action.unit_id ?? '');
      const changes: Change[] = [];
      for (const c of allCharacters(state, player)) if (c !== id) changes.push({ op: 'set', path: `units.${c}.meta.is_warlord`, value: false });
      changes.push({ op: 'set', path: `units.${id}.meta.is_warlord`, value: true });
      return createResult(true, changes);
    }
    case 'SW11E_SPLIT_UNIT': {
      // FormationsPhase._process_sw11e_split_unit (FormationsPhase.gd:578-587): SWAbilities11e.split_diffs.
      if (!ctx.codex.has('split_diffs')) return unported('Phase 3 codex (Space Wolves)', 'FormationsPhase._process_sw11e_split_unit (SWAbilities11e.split_diffs)');
      const res = (ctx.codex.firstOf('split_diffs', ['SWAbilities11e'], { ctx, state }, String(action.unit_id ?? '')) ?? {}) as Dict;
      if (Object.prototype.hasOwnProperty.call(res, 'error')) return createResult(false, [], String(res.error));
      const splitLog = String(res.log ?? '');
      ctx.logger.info(`[${String(state.meta?.phase ?? Phase.FORMATIONS)}][INFO] ${splitLog}`); // log_phase_message
      // GameEventLog.add_player_entry(int(action.get("player", get_current_player())), log) (FormationsPhase.gd:584-586)
      gameLog(ctx, gdInt(action.player ?? currentPlayer(state)), splitLog);
      return createResult(true, (res.diffs ?? []) as Change[]);
    }
    case 'SM11E_FORMATION_GRANT': {
      // FormationsPhase._process_sm11e_formation_grant (FormationsPhase.gd:603-610): SMAbilitiesC.formation_diffs.
      if (!ctx.codex.has('formation_diffs')) return unported('Phase 3 codex (Space Marines)', 'FormationsPhase._process_sm11e_formation_grant (SMAbilitiesC.formation_diffs)');
      const res = (ctx.codex.firstOf('formation_diffs', ['SMAbilitiesC'], { ctx, state }, String(action.holder_id ?? ''), String(action.slug ?? ''), String(action.unit_id ?? '')) ?? {}) as Dict;
      ctx.logger.info(`[${String(state.meta?.phase ?? Phase.FORMATIONS)}][INFO] ${String(res.log ?? '')}`); // log_phase_message
      // (Z5) GameEventLog.add_player_entry(action.player ?? current player, res.log) (FormationsPhase.gd:607-609).
      gameLog(ctx, player, String(res.log ?? ''));
      return createResult(true, (res.diffs ?? []) as Change[]);
    }
    case 'CONFIRM_FORMATIONS': {
      tx.apply('phase_local', [setLocal(S, `players_confirmed.${player}`, true)]);
      const changes: Change[] = [];
      // FormationsPhase.gd:771-783: an AI player takes its Thunderhawk Insertion / Cerebrex Logic Engine pick when it
      // confirms; each pick's diffs are applied at once (PhaseManager.apply_state_changes) and returned.
      if (ctx.seats.isAi(player) && ctx.codex.has('formation_choices')) {
        const henv = { ctx, state };
        const fch = (ctx.codex.firstOf('formation_choices', ['SMAbilitiesC'], henv, player) ?? {}) as Dict;
        for (const hid of Object.keys(fch)) {
          for (const slug of (fch[hid] ?? []) as unknown[]) {
            const pick = String(ctx.codex.firstOf('ai_formation_pick', ['SMAbilitiesC'], henv, hid, String(slug)) ?? '');
            if (pick === '') continue;
            const fres = (ctx.codex.firstOf('formation_diffs', ['SMAbilitiesC'], henv, hid, String(slug), pick) ?? {}) as Dict;
            const d = (fres.diffs ?? []) as Change[];
            tx.apply('mid_action', d);
            changes.push(...d);
            ctx.logger.info(`[${String(state.meta?.phase ?? Phase.FORMATIONS)}][INFO] AI: ${String(fres.log ?? '')}`);
          }
        }
      }
      const auto = autoWarlordId(ctx, state, player);
      if (auto !== '') changes.push({ op: 'set', path: `units.${auto}.meta.is_warlord`, value: true });
      changes.push({ op: 'set', path: `meta.formations_p${player}_confirmed`, value: true });
      const declaring = Number(local<Dict>(state, S).current_declaring_player ?? 1);
      if (player === declaring) {
        const other = 3 - declaring;
        if (!isConfirmed(state, other)) {
          tx.apply('phase_local', [setLocal(S, 'current_declaring_player', other)]);
          changes.push({ op: 'set', path: 'meta.active_player', value: other });
        }
      }
      if (isConfirmed(state, 1) && isConfirmed(state, 2)) {
        // The auto-warlord diff of this action is not applied yet: Godot's build reads is_warlord from live state too.
        const formations = { '1': copyFormation(formationOf(state, 1)), '2': copyFormation(formationOf(state, 2)) };
        changes.push(...buildFormationChanges(ctx, state, formations));
        tx.apply('phase_local', [setLocal(S, 'player_formations', formations)]);
      }
      return createResult(true, changes);
    }
    case 'END_FORMATIONS':
      completePhase(ctx, state, tx);
      return createResult(true, []);
    default:
      return createResult(false, [], 'Unknown action type: ' + String(action.type ?? ''));
  }
}

/** FormationsPhase._player_has_declaration_options. */
function hasDeclarationOptions(ctx: EngineContext, state: State, player: number): boolean {
  if (charactersForPlayer(ctx, state, player).length > 0) return true;
  if (transportsForPlayer(state, player).length > 0) return true;
  if ((ctx.codex.concat('splittable_units', { ctx, state }, player) as unknown[]).length > 0) return true;
  return unitsForPlayer(state, player).length > 1;
}

export const formationsPhase = setupPhaseHandler({
  phase: Phase.FORMATIONS,
  section: S,
  defaults: () => clone(FORMATIONS_DEFAULT),
  actionTypes: FORMATIONS_ACTIONS,
  onEnter(ctx, state, tx) {
    const confirmed: Dict = {};
    for (const p of [1, 2]) confirmed[String(p)] = Boolean(state.meta?.[`formations_p${p}_confirmed`] ?? false);
    tx.apply('phase_enter', [setLocal(S, 'player_formations', { '1': emptyFormation(), '2': emptyFormation() }), setLocal(S, 'players_confirmed', confirmed)]);
    if (confirmed['1'] && confirmed['2']) return { complete: 'deferred' };
    if (!hasDeclarationOptions(ctx, state, 1) && !hasDeclarationOptions(ctx, state, 2)) {
      tx.apply('phase_enter', [
        { op: 'set', path: 'meta.formations', value: { '1': emptyFormation(), '2': emptyFormation() } },
        { op: 'set', path: 'meta.formations_declared', value: true },
      ]);
      return { complete: 'deferred' };
    }
    tx.apply('phase_enter', [setLocal(S, 'current_declaring_player', 1), { op: 'set', path: 'meta.active_player', value: 1 }]);
  },
  validate,
  process,
  shouldComplete: (_ctx, state) => isConfirmed(state, 1) && isConfirmed(state, 2),
  availableActions: (ctx, state) => formationsAvailableActions(ctx, state),
});

/** FormationsPhase.get_available_actions (FormationsPhase.gd:1303-1497). */
export function formationsAvailableActions(ctx: EngineContext, state: State): Dict[] {
  const out: Dict[] = [];
  const cur = currentPlayer(state);
  if (isConfirmed(state, cur)) {
    if (isConfirmed(state, 1) && isConfirmed(state, 2)) out.push({ type: 'END_FORMATIONS', description: 'End Formations Phase' });
    return out;
  }
  const f = formationOf(state, cur);
  for (const c of charactersForPlayer(ctx, state, cur)) {
    if (Object.prototype.hasOwnProperty.call(f.leader_attachments ?? {}, c)) continue;
    for (const bg of eligibleBodyguardsForCharacter(ctx, state, c)) {
      const on = Object.keys(f.leader_attachments ?? {}).filter((x) => f.leader_attachments[x] === bg);
      if (on.length >= 1 && !godotDefect(ctx, 'Z1-BG1')) {
        // GODOT DEFECT Z1-BG1 fixed: offer what the 11e check accepts (a free role slot; Bodyguard: two leaders).
        const cam = servicesOf(ctx).CharacterAttachmentManager;
        const role = cam.attachment_role(ctx, state, getUnit(state, c));
        const same = on.filter((x) => cam.attachment_role(ctx, state, getUnit(state, x)) === role).length;
        if (same >= (role === 'leader' && hasBodyguardAbility(getUnit(state, bg)) ? 2 : 1)) continue;
      } else if (on.length >= 1) {
        const bgu = getUnit(state, bg);
        const canDual = hasBodyguardAbility(bgu) && ((bgu.models ?? []) as unknown[]).length >= 20;
        if (!canDual || on.length >= 2) continue;
        if (!keywordsOf(getUnit(state, c)).includes('WARBOSS') && !keywordsOf(getUnit(state, on[0])).includes('WARBOSS')) continue;
      }
      out.push({ type: 'DECLARE_LEADER_ATTACHMENT', character_id: c, bodyguard_id: bg, player: cur, description: `Attach ${nameOf(state, c)} to ${nameOf(state, bg)}` });
    }
  }
  // WP-S4: Space Wolves unit splits (Old Greymanes / Let Loose the Wolves), FormationsPhase.gd:1367-1371.
  const henv = { ctx, state };
  for (const sp of ctx.codex.concatOf('splittable_units', ['SWAbilities11e'], henv, cur) as unknown[]) {
    const spId = String(sp);
    if (String(ctx.codex.firstOf('split_block_reason', ['SWAbilities11e'], henv, spId, cur, f.leader_attachments ?? {}) ?? '') !== '') continue;
    const kind = String(ctx.codex.firstOf('split_kind', ['SWAbilities11e'], henv, spId) ?? '');
    const label = String(ctx.codex.firstOf('display', ['SWAbilities11e'], henv, kind) ?? kind);
    out.push({ type: 'SW11E_SPLIT_UNIT', unit_id: spId, player: cur, description: `Split ${nameOf(state, spId)} (${label})` });
  }
  // WP-M4c: Thunderhawk Insertion / Cerebrex Logic Engine picks (FormationsPhase.gd:1373-1379).
  const smcCh = (ctx.codex.firstOf('formation_choices', ['SMAbilitiesC'], henv, cur) ?? {}) as Dict;
  for (const hid of Object.keys(smcCh)) {
    for (const slug of (smcCh[hid] ?? []) as unknown[]) {
      for (const cand of ctx.codex.concatOf('formation_candidates', ['SMAbilitiesC'], henv, hid, String(slug)) as unknown[]) {
        out.push({ type: 'SM11E_FORMATION_GRANT', holder_id: hid, slug: String(slug), unit_id: String(cand), player: cur,
          description: `${String(ctx.codex.firstOf('display', ['SMAbilitiesC'], henv, String(slug)) ?? slug)}: ${String(getUnit(state, String(cand)).meta?.name ?? cand)}` });
      }
    }
  }
  for (const c of Object.keys(f.leader_attachments ?? {})) out.push({ type: 'UNDECLARE_LEADER_ATTACHMENT', character_id: c, player: cur, description: `Undo: ${nameOf(state, c)} attachment` });
  for (const tid of transportsForPlayer(state, cur)) {
    const t = getUnit(state, tid);
    const capacity = Number(t.transport_data?.capacity ?? 0);
    const already = (f.transport_embarkations ?? {})[tid] ?? [];
    let count = 0;
    for (const e of already) count += modelCountWithAttached(ctx, state, e, cur, t);
    let eligible = false;
    if (count < capacity) {
      for (const [uid] of unitsForPlayer(state, cur)) {
        if (uid === tid || declaredAttached(state, uid, cur) || declaredEmbarked(state, uid, cur) || declaredInReserves(state, uid, cur)) continue;
        eligible = true;
        break;
      }
    }
    if (eligible) {
      out.push({ type: 'DECLARE_TRANSPORT_EMBARKATION', transport_id: tid, player: cur, description: `Embark units in ${nameOf(state, tid)}`, declared_unit_ids: [...already], remaining_capacity: capacity - count });
    }
  }
  for (const [id] of unitsForPlayer(state, cur)) {
    if (declaredAttached(state, id, cur) || declaredEmbarked(state, id, cur) || declaredInReserves(state, id, cur)) continue;
    const riders = reserveAttachedCharacters(state, id, cur);
    if (unitHasDeepStrike(ctx, state, id)) out.push({ type: 'DECLARE_RESERVES', unit_id: id, reserve_type: 'deep_strike', player: cur, attached_character_ids: [...riders], description: `Deep Strike ${nameOf(state, id)}` });
    out.push({ type: 'DECLARE_RESERVES', unit_id: id, reserve_type: 'strategic_reserves', player: cur, attached_character_ids: [...riders], description: `Strategic Reserves ${nameOf(state, id)}` });
  }
  for (const e of f.reserves ?? []) out.push({ type: 'UNDECLARE_RESERVES', unit_id: e.unit_id, player: cur, attached_character_ids: [...(e.attached_character_ids ?? [])], description: `Undo: ${nameOf(state, e.unit_id)} reserves` });
  const chars = warlordEligible(ctx, state, allCharacters(state, cur), cur);
  // GODOT DEFECT Y2-5 (copied): offered for every non-Warlord CHARACTER even when a Supreme Commander
  // must be the Warlord (_validate_designate_warlord then refuses them). Fixed: with a Supreme Commander
  // ("If this model is in your army, it must be your WARLORD") only that unit is offered.
  const sc = godotDefect(ctx, 'Y2-5') ? '' : supremeCommander(state, cur);
  // GODOT DEFECT WARLORD-BLOCKED (copied): nothing is offered when only one CHARACTER may be the Warlord, also when the list
  // names another one who may not (Anathema Psykana): the battle formations can then never be confirmed. Fixed: that one is offered.
  const stuck = !godotDefect(ctx, 'WARLORD-BLOCKED') && allCharacters(state, cur).some((c) => getUnit(state, c).meta?.is_warlord && !chars.includes(c));
  if (chars.length > 1 || stuck) for (const c of chars) if (!getUnit(state, c).meta?.is_warlord && (sc === '' || c === sc)) out.push({ type: 'DESIGNATE_WARLORD', unit_id: c, player: cur, description: `Designate ${nameOf(state, c)} as Warlord` });
  out.push({ type: 'CONFIRM_FORMATIONS', player: cur, description: 'Confirm Battle Formations' });
  return out;
}

/** FormationsPhase._find_supreme_commander_unit: the player's unit that must be the Warlord ('' when none). */
export const findSupremeCommanderUnit = (state: State, player: number): string => supremeCommander(state, player);
