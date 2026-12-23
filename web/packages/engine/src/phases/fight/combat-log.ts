// FightPhase._emit_verbose_melee_combat_log and its detail helpers (FightPhase.gd:6143-6281), with the fight's combat
// headers and Result lines (:1216, :1408, :1759, :1942-1944, :2434-2436): the Game Log lines
// (GameEventLog.add_combat_header / add_combat_detail / add_combat_result) a melee resolution writes. UI only: the lines
// go out as game_log_entry events (core/game-log.ts gameLogEntry), nothing is written to the state.

import type { EngineContext } from '../../core/registry.ts';
import { gameLogEntry } from '../../core/game-log.ts';
import { str as gdStr } from '../../compat/format.ts';
import { formatDiceRolls } from '../shooting/combat-log.ts';

type Dict = { [k: string]: any };
type Ctx = Pick<EngineContext, 'logger'>;

const has = (d: Dict, k: string): boolean => d !== null && typeof d === 'object' && Object.prototype.hasOwnProperty.call(d, k);
const get = (d: Dict, k: string, dflt: unknown): any => (has(d, k) ? d[k] : dflt);
const int = (v: unknown): number => Math.trunc(Number(v ?? 0)) || 0;
const detail = (ctx: Ctx, text: string): void => gameLogEntry(ctx, 'combat_detail', text);

/** add_combat_header (the activation's "fights" line, a staged weapon's line). */
export function meleeHeader(ctx: Ctx, text: string): void {
  gameLogEntry(ctx, 'combat_header', text);
}

/** add_combat_result (:1216: an activation that ends with no enemy in Engagement Range). */
export function meleeResultLine(ctx: Ctx, text: string): void {
  gameLogEntry(ctx, 'combat_result', text);
}

/** The "  Result: N model(s) destroyed" / "  Result: No models destroyed" line (:6168-6173, :1940-1944, :2432-2436). */
export function meleeCasualtiesResult(ctx: Ctx, casualties: number): void {
  if (casualties > 0) meleeResultLine(ctx, `  Result: ${casualties} ${casualties === 1 ? 'model' : 'models'} destroyed`);
  else meleeResultLine(ctx, '  Result: No models destroyed');
}

/** _emit_melee_hit_detail (:6175). */
export function meleeHitDetail(ctx: Ctx, db: Dict): void {
  const threshold = gdStr(get(db, 'threshold', '?'));
  const rollsRaw = (get(db, 'rolls_raw', []) ?? []) as unknown[];
  const successes = int(get(db, 'successes', 0));
  const total = rollsRaw.length;
  const weaponName = gdStr(get(db, 'weapon_name', ''));
  if (weaponName !== '') {
    let attacksDesc = `${total} attacks`;
    if (get(db, 'variable_attacks', false) === true) attacksDesc = `${gdStr(get(db, 'attacks_notation', '?'))} → ${total} attacks`;
    detail(ctx, `  Weapon: ${weaponName} — ${attacksDesc}`);
  }
  detail(ctx, `  To Hit: needed ${threshold} — rolled ${formatDiceRolls(rollsRaw)} — ${successes}/${total} hit`);
  const rerolls = (get(db, 'rerolls', []) ?? []) as Dict[];
  if (rerolls.length > 0) detail(ctx, `    Re-rolls: ${rerolls.map((rr) => `${int(get(rr, 'original', 0))}→${int(get(rr, 'rerolled_to', get(rr, 'new', 0)))}`).join(', ')}`);
  const crits = int(get(db, 'critical_hits', 0));
  if (crits > 0) {
    const parts = [`${crits} critical hit(s)`];
    if (get(db, 'lethal_hits_weapon', false) === true) parts.push('Lethal Hits (crits auto-wound)');
    if (get(db, 'sustained_hits_weapon', false) === true) parts.push(`Sustained Hits: +${int(get(db, 'sustained_bonus_hits', 0))} bonus`);
    detail(ctx, `    Criticals: ${parts.join(' | ')}`);
  }
}

/** _emit_melee_wound_detail (:6205). */
export function meleeWoundDetail(ctx: Ctx, db: Dict): void {
  const threshold = gdStr(get(db, 'threshold', '?'));
  const rollsRaw = (get(db, 'rolls_raw', []) ?? []) as unknown[];
  const successes = int(get(db, 'successes', 0));
  const total = rollsRaw.length;
  const autoWounds = int(get(db, 'lethal_hits_auto_wounds', 0));
  if (autoWounds > 0) detail(ctx, `  Lethal Hits: ${autoWounds} auto-wound(s)`);
  if (total > 0) {
    const fromRolls = int(get(db, 'wounds_from_rolls', successes - autoWounds));
    detail(ctx, `  To Wound: needed ${threshold} — rolled ${formatDiceRolls(rollsRaw)} — ${fromRolls}/${total} wounded`);
  }
  const mod = int(get(db, 'wound_modifier_net', 0));
  if (mod !== 0) detail(ctx, `    Wound modifier: ${mod >= 0 ? '+' : ''}${mod}`);
  const wrr = (get(db, 'wound_rerolls', []) ?? []) as Dict[];
  if (wrr.length > 0) detail(ctx, `    Re-rolls: ${wrr.map((r) => `${int(get(r, 'original', 0))}→${int(get(r, 'rerolled_to', get(r, 'new', 0)))}`).join(', ')}`);
  if (get(db, 'anti_keyword_active', false) === true) detail(ctx, `    Anti-keyword: critical wounds on ${int(get(db, 'critical_wound_threshold', 6))}+`);
  const dw = int(get(db, 'critical_wounds', 0));
  if (get(db, 'devastating_wounds_weapon', false) === true && dw > 0) detail(ctx, `    DEVASTATING WOUNDS: ${dw} bypass saves`);
  detail(ctx, `  Total wounds caused: ${successes}`);
}

/** _emit_melee_save_detail (:6247). */
export function meleeSaveDetail(ctx: Ctx, sb: Dict): void {
  const targetName = gdStr(get(sb, 'target_unit_name', 'Unknown'));
  const threshold = gdStr(get(sb, 'threshold', '?'));
  const rollsRaw = (get(sb, 'rolls_raw', []) ?? []) as unknown[];
  const passed = int(get(sb, 'successes', 0));
  const failed = int(get(sb, 'failed', 0));
  const apMag = Math.abs(int(get(sb, 'ap', 0)));
  const saveType = get(sb, 'using_invuln', false) === true ? `Invulnerable Save ${threshold}` : `Armour Save ${threshold} (AP ${apMag === 0 ? '0' : `-${apMag}`})`;
  detail(ctx, `  ${targetName} Saves vs ${gdStr(get(sb, 'weapon_name', ''))}: ${saveType} — rolled ${formatDiceRolls(rollsRaw)} — ${passed} passed, ${failed} failed`);
}

/** _emit_melee_fnp_detail (:6273). */
export function meleeFnpDetail(ctx: Ctx, fb: Dict): void {
  const targetName = gdStr(get(fb, 'target_unit_name', 'Unknown'));
  const threshold = gdStr(get(fb, 'threshold', '?'));
  const rollsRaw = (get(fb, 'rolls_raw', []) ?? []) as unknown[];
  detail(ctx, `  ${targetName} Feel No Pain ${threshold}: rolled ${formatDiceRolls(rollsRaw)} — ${int(get(fb, 'wounds_prevented', 0))}/${int(get(fb, 'total_wounds', 0))} prevented`);
}

/** _emit_verbose_melee_combat_log (:6143): the hit / wound blocks, the save / FNP blocks, then the Result line. */
export function emitVerboseMeleeCombatLog(ctx: Ctx, diceData: readonly Dict[], saveBlocks: readonly Dict[], casualties: number): void {
  for (const db of diceData) {
    const c = gdStr(get(db, 'context', ''));
    if (c === 'resolution_start') continue;
    if (c === 'to_hit' || c === 'hit_roll') meleeHitDetail(ctx, db);
    else if (c === 'auto_hit') detail(ctx, `  To Hit: Auto-hit — ${int(get(db, 'successes', get(db, 'total_attacks', 0)))} hits`);
    else if (c === 'to_wound' || c === 'wound_roll') meleeWoundDetail(ctx, db);
  }
  for (const sb of saveBlocks) {
    const c = gdStr(get(sb, 'context', ''));
    if (c === 'save_roll' || c === 'save') meleeSaveDetail(ctx, sb);
    else if (c === 'feel_no_pain') meleeFnpDetail(ctx, sb);
  }
  meleeCasualtiesResult(ctx, casualties);
}

/** The save / FNP lines of saves applied after a pause (:1931-1939, :2426-2431): save_roll_melee read as save_roll. */
export function meleeSaveBlocksDetail(ctx: Ctx, blocks: readonly Dict[]): void {
  for (const sb of blocks) {
    const c = gdStr(get(sb, 'context', ''));
    if (c === 'save_roll_melee' || c === 'save_roll' || c === 'save') meleeSaveDetail(ctx, sb);
    else if (c === 'feel_no_pain') meleeFnpDetail(ctx, sb);
  }
}
