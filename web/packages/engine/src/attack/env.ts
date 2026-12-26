// The attack pipeline's injected context (checklist 2.6).
//
// Godot's attack bodies read four things besides the board they are given:
// the codex layer (ctx.codex hooks), the weapon catalog / loadout resolver
// (get_weapon_profile, get_unit_weapons, _ensure_loadout_resolved), the
// targeting / LoS port (session O: _filter_eligible_model_ids, half range,
// _has_los_to_target_unit, TerrainManager cover) and the debug log. AttackEnv
// carries them; phases build one per action with createAttackEnv.

import type { HookEnv } from '../codex/hooks.ts';
import type { EngineContext } from '../engine/context.ts';
import type { Tx } from '../core/tx.ts';
import type { LoadoutContext } from '../data/loadout/stamping.ts';
import { getUnitWeapons } from '../data/loadout/stamping.ts';
import * as W from '../weapons/index.ts';
import type { WeaponTables } from '../weapons/catalog.ts';
import { attachedUnitKeywords } from '../rules/attached.ts';
import { resolveBearerModel } from '../rules/model-stats.ts';
import { unitHas } from '../rules/unit-abilities.ts';
import { createTargetingDeps } from '../rules/targeting-deps.ts';
import type { TargetingDeps } from '../rules/targeting.ts';
import type { TargetingMemo } from '../rules/visibility.ts';
import { str } from '../compat/format.ts';

type Dict = { [key: string]: any };

export interface AttackEnv extends HookEnv {
  /** get_weapon_profile's tables (legacy WEAPON_PROFILES). */
  readonly tables: WeaponTables;
  /** The loadout resolver (get_unit_weapons / _ensure_loadout_resolved / _get_model_weapon_ids). */
  readonly loadout: LoadoutContext;
  /** Session O's targeting deps (eligibility filter, LoS, half range, terrain). */
  readonly targeting: TargetingDeps;
  /**
   * GODOT DEFECT Z3-2 (fixed): the action's Tx, where the attack sites write the Custodes Magna Imperator / Auriferous
   * Orb ledgers (applied at once and kept in the action's result, so undo and the net peer see them). Absent for a
   * read-only / scratch env (previews, the AI, a board copy): the ledger then goes straight into env.state.
   */
  readonly ledgerTx?: Tx;
}

export interface AttackEnvOptions {
  memo?: TargetingMemo;
  /** The action's Tx for the attack sites' ledger writes (AttackEnv.ledgerTx). */
  ledgerTx?: Tx | null;
}

/** The live-game AttackEnv: real weapon / unit / engagement / visibility deps, codex hooks from ctx. */
export function createAttackEnv(ctx: EngineContext, state: Dict, loadout: LoadoutContext, opts: AttackEnvOptions = {}): AttackEnv {
  const tables: WeaponTables = { legacy: loadout.legacy };
  const hook: HookEnv = { ctx, state };
  const targeting = createTargetingDeps({
    weapons: {
      getWeaponProfile: (wid: string, board: Dict) => W.getWeaponProfile(wid, board, tables) as Dict,
      fromWeapon: (p: Dict) => W.fromWeapon(p),
      hasLethalHits: (wid: string, board: Dict) => W.hasLethalHits(wid, board, {}, tables),
      hasSustainedHits: (wid: string, board: Dict) => W.hasSustainedHits(wid, board, {}, tables),
      getAntiKeywordData: (wid: string, board: Dict) => W.getAntiKeywordData(wid, board, tables) as unknown as Dict[],
      getUnitWeapons: (uid: string, board: Dict) => getUnitWeapons(uid, board, loadout),
    },
    units: {
      unitHas: (u: Dict, a: string) => unitHas(u, a),
      unitHasKeyword: (u: Dict, k: string) => W.unitHasKeyword(u, k),
      // The live game always has the CharacterAttachmentManager node (D-ENV-1).
      attachedUnitKeywords: (uid: string, board: Dict) => attachedUnitKeywords(uid, board),
      resolveBearerModel: (a: Dict, b: string, board: Dict) => resolveBearerModel(a, b, board),
    },
    tables,
    env: hook,
    memo: opts.memo,
    log: (line: string) => ctx.logger.debug(line),
  });
  return opts.ledgerTx ? { ctx, state, tables, loadout, targeting, ledgerTx: opts.ledgerTx } : { ctx, state, tables, loadout, targeting };
}

/** print(...) / DebugLogger: never required for correctness. */
export function log(env: HookEnv, line: string): void {
  env.ctx.logger.debug(line);
}

/** get_weapon_profile(weapon_id, board) with the env's tables. */
export function profileOf(env: AttackEnv, weaponId: string, board: Dict): Dict {
  return W.getWeaponProfile(weaponId, board, env.tables) as Dict;
}

/**
 * RulesEngine._apply_diff_to_board (RulesEngine.gd:2094): one {path, value}
 * write into the board in place; a path that does not resolve is skipped. The
 * op is ignored (Godot sets the value for every op).
 */
export function applyDiffToBoard(board: Dict, diff: Dict): void {
  const path = str(diff.path ?? '');
  const value = diff.value;
  const parts = path.split('.');
  if (parts.length < 2) return;
  let current: any = board;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (isValidInt(key)) {
      const idx = Number(key);
      if (Array.isArray(current) && idx < current.length) current = current[idx];
      else return;
    } else if (isPlainDict(current) && Object.hasOwn(current, key)) current = current[key];
    else return;
  }
  const last = parts[parts.length - 1];
  if (isValidInt(last)) {
    const idx = Number(last);
    if (Array.isArray(current) && idx < current.length) current[idx] = value;
  } else if (isPlainDict(current)) current[last] = value;
}

function isPlainDict(v: unknown): v is Dict {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** String.is_valid_int: optional sign then digits only. */
export function isValidInt(s: string): boolean {
  return /^[+-]?[0-9]+$/.test(s);
}

/** improve_ap (RulesEngine.gd:10690): signed / zero AP moves down (AP 0 -> -1); a legacy positive magnitude grows. */
export function improveAp(ap: number, by: number): number {
  if (by <= 0) return ap;
  return ap > 0 ? ap + by : ap - by;
}

/** worsen_ap (RulesEngine.gd:10695): towards 0, never past it. */
export function worsenAp(ap: number, by: number): number {
  if (by <= 0 || ap === 0) return ap;
  return ap > 0 ? Math.max(0, ap - by) : Math.min(0, ap + by);
}
