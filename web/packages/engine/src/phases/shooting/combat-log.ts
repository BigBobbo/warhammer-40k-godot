// ShootingPhase._emit_verbose_combat_log and its detail helpers (ShootingPhase.gd:7913-8118): the Game Log lines
// (GameEventLog.add_combat_detail / add_combat_result) a shooting resolution writes from its dice blocks. UI only: the
// lines go out as game_log_entry events (core/game-log.ts gameLogEntry), nothing is written to the state.

import type { EngineContext, State } from '../../core/registry.ts';
import { gameLogEntry } from '../../core/game-log.ts';
import { str as gdStr } from '../../compat/format.ts';

type Dict = { [k: string]: any };

const has = (d: Dict, k: string): boolean => d !== null && typeof d === 'object' && Object.prototype.hasOwnProperty.call(d, k);
const get = (d: Dict, k: string, dflt: unknown): any => (has(d, k) ? d[k] : dflt);
const int = (v: unknown): number => Math.trunc(Number(v ?? 0)) || 0;
const signed = (n: number): string => `${n >= 0 ? '+' : ''}${n}`;

/** GameEventLog._format_dice_rolls: "[3, 5, 2, 6]", "[]" for none. */
export function formatDiceRolls(rolls: unknown): string {
  const a = Array.isArray(rolls) ? rolls : [];
  return a.length === 0 ? '[]' : `[${a.map((r) => gdStr(r)).join(', ')}]`;
}

const sameRolls = (a: unknown[], b: unknown[]): boolean => a.length === b.length && a.every((v, i) => Number(v) === Number(b[i]));

/** _emit_hit_detail_log (:7963). */
function hitDetail(ctx: Pick<EngineContext, 'logger'>, db: Dict): void {
  const weaponName = gdStr(get(db, 'weapon_name', ''));
  const threshold = gdStr(get(db, 'threshold', '?'));
  const rollsRaw = (get(db, 'rolls_raw', []) ?? []) as unknown[];
  const rollsModified = (get(db, 'rolls_modified', []) ?? []) as unknown[];
  const successes = int(get(db, 'successes', 0));
  const totalAttacks = rollsRaw.length;
  let attacksDesc = `${totalAttacks} attacks`;
  if (get(db, 'variable_attacks', false)) attacksDesc = `${gdStr(get(db, 'attacks_notation', '?'))} → ${totalAttacks} attacks`;
  const rf = int(get(db, 'rapid_fire_bonus', 0));
  if (rf > 0) attacksDesc += ` (incl. +${rf} Rapid Fire)`;
  const blast = int(get(db, 'blast_bonus_attacks', 0));
  if (blast > 0) attacksDesc += ` (incl. +${blast} Blast vs ${int(get(db, 'target_model_count', 0))} models)`;
  if (weaponName !== '') gameLogEntry(ctx, 'combat_detail', `  Weapon: ${weaponName} — ${attacksDesc}`);
  gameLogEntry(ctx, 'combat_detail', `  To Hit: needed ${threshold} — rolled ${formatDiceRolls(rollsRaw)} — ${successes}/${totalAttacks} hit`);
  if (rollsModified.length > 0 && !sameRolls(rollsModified, rollsRaw)) gameLogEntry(ctx, 'combat_detail', `    Modified rolls: ${formatDiceRolls(rollsModified)}`);
  const mods: string[] = [];
  if (get(db, 'heavy_bonus_applied', false)) mods.push('Heavy +1');
  if (get(db, 'bgnt_penalty_applied', false)) mods.push('Big Guns Never Tire -1');
  if (get(db, 'indirect_fire_applied', false)) mods.push('Indirect Fire -1');
  if (get(db, 'conversion_active', false)) mods.push(`Conversion ${int(get(db, 'critical_hit_threshold', 6))}+`);
  if (mods.length > 0) gameLogEntry(ctx, 'combat_detail', `    Hit modifiers: ${mods.join(', ')}`);
  const rerolls = (get(db, 'rerolls', []) ?? []) as Dict[];
  if (rerolls.length > 0) gameLogEntry(ctx, 'combat_detail', `    Re-rolls: ${rerolls.map((rr) => `${int(get(rr, 'original', 0))}→${int(get(rr, 'rerolled_to', get(rr, 'new', 0)))}`).join(', ')}`);
  const crits = int(get(db, 'critical_hits', 0));
  if (crits > 0) {
    const parts = [`${crits} critical hit(s)`];
    if (get(db, 'lethal_hits_weapon', false)) parts.push('Lethal Hits active (crits auto-wound)');
    if (get(db, 'sustained_hits_weapon', false)) parts.push(`Sustained Hits: +${int(get(db, 'sustained_bonus_hits', 0))} bonus hit(s)`);
    gameLogEntry(ctx, 'combat_detail', `    Criticals: ${parts.join(' | ')}`);
  }
}

/** _emit_wound_detail_log (:8036). */
function woundDetail(ctx: Pick<EngineContext, 'logger'>, db: Dict): void {
  const threshold = gdStr(get(db, 'threshold', '?'));
  const rollsRaw = (get(db, 'rolls_raw', []) ?? []) as unknown[];
  const successes = int(get(db, 'successes', 0));
  const total = rollsRaw.length;
  const autoWounds = int(get(db, 'lethal_hits_auto_wounds', 0));
  if (autoWounds > 0) gameLogEntry(ctx, 'combat_detail', `  Lethal Hits: ${autoWounds} auto-wound(s) (no roll needed)`);
  if (total > 0) {
    const fromRolls = int(get(db, 'wounds_from_rolls', successes - autoWounds));
    gameLogEntry(ctx, 'combat_detail', `  To Wound: needed ${threshold} — rolled ${formatDiceRolls(rollsRaw)} — ${fromRolls}/${total} wounded`);
  }
  const net = int(get(db, 'wound_modifier_net', 0));
  if (net !== 0) gameLogEntry(ctx, 'combat_detail', `    Wound modifier: ${signed(net)}`);
  const wr = (get(db, 'wound_rerolls', []) ?? []) as Dict[];
  if (wr.length > 0) {
    const src = get(db, 'twin_linked_weapon', false) ? 'Twin-linked' : 'Re-roll';
    gameLogEntry(ctx, 'combat_detail', `    ${src}: ${wr.map((r) => `${int(get(r, 'original', 0))}→${int(get(r, 'rerolled_to', get(r, 'new', 0)))}`).join(', ')}`);
  }
  if (get(db, 'anti_keyword_active', false)) gameLogEntry(ctx, 'combat_detail', `    Anti-keyword: critical wounds on ${int(get(db, 'critical_wound_threshold', 6))}+`);
  const dw = int(get(db, 'critical_wounds', 0));
  if (get(db, 'devastating_wounds_weapon', false) && dw > 0) gameLogEntry(ctx, 'combat_detail', `    DEVASTATING WOUNDS: ${dw} wound(s) bypass saves`);
  gameLogEntry(ctx, 'combat_detail', `  Total wounds caused: ${successes}`);
}

/** _emit_save_detail_log (:8081). */
function saveDetail(ctx: Pick<EngineContext, 'logger'>, sb: Dict): void {
  const target = gdStr(get(sb, 'target_unit_name', 'Unknown'));
  const threshold = gdStr(get(sb, 'threshold', '?'));
  const ap = Math.abs(int(get(sb, 'ap', 0)));
  const type = get(sb, 'using_invuln', false) ? `Invulnerable Save ${threshold}` : `Armour Save ${threshold} (AP ${ap === 0 ? '0' : `-${ap}`})`;
  gameLogEntry(ctx, 'combat_detail', `  ${target} Saves vs ${gdStr(get(sb, 'weapon_name', ''))}: ${type} — rolled ${formatDiceRolls(get(sb, 'rolls_raw', []))} — ${int(get(sb, 'successes', 0))} passed, ${int(get(sb, 'failed', 0))} failed`);
}

/** _emit_fnp_detail_log (:8107). */
function fnpDetail(ctx: Pick<EngineContext, 'logger'>, fb: Dict): void {
  gameLogEntry(ctx, 'combat_detail', `  ${gdStr(get(fb, 'target_unit_name', 'Unknown'))} Feel No Pain ${gdStr(get(fb, 'threshold', '?'))}: rolled ${formatDiceRolls(get(fb, 'rolls_raw', []))} — ${int(get(fb, 'wounds_prevented', 0))}/${int(get(fb, 'total_wounds', 0))} wounds prevented`);
}

/**
 * ShootingPhase._emit_verbose_combat_log(shooter_id, dice_data, save_dice_blocks, casualties, phase_type) (:7913): the
 * hit / wound / GROT SHIELDS lines of `diceData`, the save / Feel No Pain lines of `saveBlocks`, and for
 * "shooting_saves" the result line with the save tally.
 */
export function emitVerboseCombatLog(ctx: Pick<EngineContext, 'logger'>, _state: State, diceData: readonly Dict[], saveBlocks: readonly Dict[], casualties: number, phaseType: string): void {
  for (const db of diceData) {
    const c = gdStr(get(db, 'context', ''));
    if (c === 'resolution_start') continue;
    if (c === 'to_hit' || c === 'hit_roll') hitDetail(ctx, db);
    else if (c === 'auto_hit') gameLogEntry(ctx, 'combat_detail', `  To Hit: Torrent — ${int(get(db, 'total_attacks', 0))} automatic hit(s)`);
    else if (c === 'to_wound' || c === 'wound_roll') woundDetail(ctx, db);
    else if (c === 'grot_shields' && gdStr(get(db, 'message', '')) !== '') gameLogEntry(ctx, 'combat_result', `  ${gdStr(get(db, 'message', ''))}`);
  }
  let passed = 0;
  let rolled = 0;
  for (const sb of saveBlocks) {
    const c = gdStr(get(sb, 'context', ''));
    if (c === 'save_roll' || c === 'save') {
      saveDetail(ctx, sb);
      passed += int(get(sb, 'successes', 0));
      rolled += int(get(sb, 'successes', 0)) + int(get(sb, 'failed', get(sb, 'fails', 0)));
    } else if (c === 'feel_no_pain') fnpDetail(ctx, sb);
  }
  if (phaseType === 'shooting_saves') {
    const tally = rolled > 0 ? ` (${passed}/${rolled} saves passed)` : '';
    gameLogEntry(ctx, 'combat_result', casualties > 0 ? `  Result: ${casualties} ${casualties === 1 ? 'model' : 'models'} destroyed${tally}` : `  Result: No models destroyed${tally}`);
  }
}
