// SWCodexCommand.gd (scripts/codex/space_wolves, 271 lines): the Codex:
// Space Marines (11e) SPACE WOLVES Command phase stratagems (WP-S3).
// Dispatcher: SWCodex11e (codex.ts). Both are offered in command_phase_main;
// a use re-offers the window (follow-up ork11e_reoffer).
//
//   BIRTH OF A SAGA   (Champions of Fenris)  the unit has CHARACTER (meta.keywords + marker sw11e_birth_of_a_saga)
//   GRIMNAR'S COMMAND (Saga of the Great Wolf) one combat doctrine for the unit (flags.sw11e_doctrine /
//                     sw11e_doctrine_expires_player + marker sw11e_grimnars_command)
//
// Expiry: StratagemManager's next_own_command_phase active effect -> clear()
// (Godot writes in place; here a diff list).

import { gameLog } from '../../core/game-log.ts';
import type { Change } from '../../core/diff.ts';
import { getFactionStratagemsForPlayer } from '../../stratagems/registry.ts';
import type { HookEnv } from '../hooks.ts';
import type { CodexStratagemGroup } from '../dispatcher.ts';
import { attachedGroupIds, gbool, gint, gstr, groupLabel, groupTargetEntry, hasKeyword, headId, inPlaceDiffs, setFlagDiffs, unit } from '../common.ts';
import type { Dict } from '../common.ts';
import {
  DOCTRINES,
  DOCTRINE_LABELS,
  doctrineActiveId,
  friendlyHeads,
  groupHasKeyword,
  groupHasMeleeWeapons,
  groupHasRangedWeapons,
  groupIsMonsterOrVehicle,
  groupPoints,
  groupUnion,
  hasCombatDoctrines,
  isEngaged,
  isOnBattlefield,
  logInfo,
  nearestEnemyInches,
} from '../astartes/common.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

export const CSV_BIRTH = 'birth-of-a-saga-champions-of-fenris';
export const CSV_GRIMNAR = 'grimnars-command-saga-of-the-great-wolf';

export const W_COMMAND = 'command_phase_main';

/** This component was given CHARACTER. */
export const FLAG_BIRTH = 'sw11e_birth_of_a_saga';
/** The doctrine this stratagem made active. */
export const FLAG_GRIMNAR = 'sw11e_grimnars_command';
/** SWCommon per-unit doctrine key. */
export const FLAG_DOCTRINE = 'sw11e_doctrine';
export const FLAG_DOCTRINE_EXPIRES = 'sw11e_doctrine_expires_player';

const KW_AA = 'ADEPTUS ASTARTES';
const KW_CHARACTER = 'CHARACTER';

type Check = { ok: boolean; reason: string };
const no = (reason: string): Check => ({ ok: false, reason });
const OK: Check = { ok: true, reason: '' };

/** SWCodexCommand._log (Common.log_info + Common.game_log): the debug line as before, and the Game Log entry (core gameLog). */
function log(env: HookEnv, player: number, msg: string): void {
  gameLog(env.ctx, player, msg, `SWCodexCommand: ${msg}`);
}

const doctrineLabel = (d: string): string => DOCTRINE_LABELS[d] ?? d;

function check(state: Dict, csv: string, player: number, targetUnitId: string): Check {
  const sname = csv === CSV_BIRTH ? 'BIRTH OF A SAGA' : "GRIMNAR'S COMMAND";
  const head = headId(state, targetUnitId);
  const u = unit(state, head);
  if (Object.keys(u).length === 0) return no(`${sname} needs a target unit`);
  if (gint(u.owner, 0) !== player) return no(`${sname} must target a unit from your army`);
  if (!isOnBattlefield(u)) return no(`${sname}: that unit is not on the battlefield`);
  if (!groupHasKeyword(state, head, KW_AA)) return no(`${sname} can only target an ADEPTUS ASTARTES unit`);
  if (groupIsMonsterOrVehicle(state, head)) return no(`${sname} cannot target a MONSTER or VEHICLE unit`);
  switch (csv) {
    case CSV_BIRTH:
      if (groupHasKeyword(state, head, KW_CHARACTER)) return no('BIRTH OF A SAGA: that unit already has CHARACTER');
      break;
    case CSV_GRIMNAR:
      if (!hasCombatDoctrines(state, u)) return no("GRIMNAR'S COMMAND: that unit does not have the Combat Doctrines ability");
      break;
  }
  return OK;
}

/** SWCodexCommand._has_character_stratagems */
function hasCharacterStratagems(env: HookEnv, player: number): boolean {
  for (const s of getFactionStratagemsForPlayer(env.ctx, env.state, player)) {
    if (['champions-guidance-champions-of-fenris', 'heroic-resolve-champions-of-fenris'].includes(gstr(s?.csv_id ?? ''))) return true;
  }
  return false;
}

/**
 * SWCodexCommand.ai_doctrine: engaged -> tactical; a melee unit 6-16" from
 * the enemy -> assault; a unit with guns -> devastator; else assault.
 */
export function aiDoctrine(env: HookEnv, state: Dict, unitId: string): string {
  if (isEngaged(state, unitId)) return 'tactical';
  const near = nearestEnemyInches(state, groupUnion(state, unitId));
  if (groupHasMeleeWeapons(env, state, unitId) && near > 6.0 && near <= 16.0) return 'assault';
  if (groupHasRangedWeapons(env, state, unitId)) return 'devastator';
  return 'assault';
}

export const swCodexCommand: CodexStratagemGroup = {
  name: 'SWCodexCommand',
  ids: [CSV_BIRTH, CSV_GRIMNAR],
  implemented: { [CSV_BIRTH]: true, [CSV_GRIMNAR]: true },
  aiKind: { [CSV_BIRTH]: 'utility', [CSV_GRIMNAR]: 'utility' },

  eligibleTargets(env, strat, player, windowId) {
    const state = env.state;
    const csv = gstr(strat?.csv_id ?? '');
    const out: Dict[] = [];
    if (windowId !== W_COMMAND) return out;
    for (const uid of friendlyHeads(state, player)) {
      if (!check(state, csv, player, uid).ok) continue;
      let extra: Dict = {};
      if (csv === CSV_GRIMNAR) {
        // One button per (unit, doctrine): the label names the unit.
        const variants: Dict[] = DOCTRINES.map((d) => ({ id: d, label: `${groupLabel(state, uid)}: ${doctrineLabel(d)}`, cp_cost: gint(strat?.cp_cost ?? 1, 1) }));
        extra = { require_variant: true, ai_variant: aiDoctrine(env, state, uid), variants };
      }
      out.push(groupTargetEntry(state, uid, extra));
    }
    return out;
  },

  validate(env, strat, player, targetUnitId, ctx) {
    const csv = gstr(strat?.csv_id ?? '');
    if (!(this.implemented[csv] ?? false)) return no(`${gstr(strat?.name ?? '?')} is not yet mechanically implemented`);
    if (targetUnitId === '') return no(`${gstr(strat?.name ?? '?')} needs a target unit`);
    const c = check(env.state, csv, player, targetUnitId);
    if (!c.ok) return c;
    if (csv === CSV_GRIMNAR) {
      const v = gstr(ctx?.variant_id ?? '');
      if (v !== '' && !(DOCTRINES as readonly string[]).includes(v)) return no(`GRIMNAR'S COMMAND: unknown combat doctrine '${v}'`);
    }
    return c;
  },

  apply(env, strat, targetUnitId, ctx) {
    const state = env.state;
    const csv = gstr(strat?.csv_id ?? '');
    const head = headId(state, targetUnitId);
    const group = attachedGroupIds(state, head);
    const player = gint(unit(state, head).owner, 0);
    const label = groupLabel(state, head);
    const diffs: Change[] = [];
    switch (csv) {
      case CSV_BIRTH:
        for (const gid of group) {
          const u = unit(state, gid);
          if (hasKeyword(u, KW_CHARACTER)) continue;
          const kws: unknown[] = [...((dictOr(u.meta).keywords ?? []) as unknown[])];
          kws.push(KW_CHARACTER);
          diffs.push({ op: 'set', path: `units.${gid}.meta.keywords`, value: kws } as Change);
          diffs.push({ op: 'set', path: `units.${gid}.flags.${FLAG_BIRTH}`, value: true } as Change);
        }
        log(env, player, `BIRTH OF A SAGA: ${label} has CHARACTER until the start of Player ${player}'s next Command phase`);
        break;
      case CSV_GRIMNAR: {
        let doctrine = gstr(ctx?.variant_id ?? '');
        if (!(DOCTRINES as readonly string[]).includes(doctrine)) {
          doctrine = aiDoctrine(env, state, head);
          logInfo(env, `SWCodexCommand: GRIMNAR'S COMMAND used without a doctrine choice — ${doctrine} picked`);
        }
        diffs.push(...setFlagDiffs(group, FLAG_DOCTRINE, doctrine));
        diffs.push(...setFlagDiffs(group, FLAG_DOCTRINE_EXPIRES, player));
        diffs.push(...setFlagDiffs(group, FLAG_GRIMNAR, doctrine));
        log(env, player, `GRIMNAR'S COMMAND: the ${doctrineLabel(doctrine)} is active for ${label} until the start of Player ${player}'s next Command phase`);
        break;
      }
      default:
        env.ctx.logger.error(`SWCodexCommand: apply() called for unimplemented ${csv}`);
        return [];
    }
    if (gstr(ctx?.window_id ?? '') === W_COMMAND) {
      // Offer the Command-phase window again: the other stratagem may still be used this phase.
      return { diffs, followup: { type: 'ork11e_reoffer', player, window_id: W_COMMAND, ctx: { phase: 'command' } } };
    }
    return diffs;
  },

  clear(env, strat, unitId) {
    const csv = gstr(strat?.csv_id ?? '');
    const group = attachedGroupIds(env.state, unitId);
    // The Attached unit may have changed since (a CHARACTER detached / died): also sweep the target id itself.
    if (!group.includes(unitId)) group.push(unitId);
    const diffs = inPlaceDiffs(env.state, (work) => {
      for (const gid of group) {
        const u = dictOr(work.units?.[gid]);
        const f = u.flags;
        if (!isDict(f)) continue;
        switch (csv) {
          case CSV_BIRTH:
            if (gbool(f[FLAG_BIRTH] ?? false)) {
              const kws = dictOr(u.meta).keywords;
              if (Array.isArray(kws)) {
                for (let i = kws.length - 1; i >= 0; i--) {
                  if (gstr(kws[i]).toUpperCase() === KW_CHARACTER) {
                    kws.splice(i, 1);
                    break;
                  }
                }
              }
              delete f[FLAG_BIRTH];
            }
            break;
          case CSV_GRIMNAR:
            if (Object.hasOwn(f, FLAG_GRIMNAR)) {
              if (gstr(f[FLAG_DOCTRINE] ?? '') === gstr(f[FLAG_GRIMNAR] ?? '')) {
                delete f[FLAG_DOCTRINE];
                delete f[FLAG_DOCTRINE_EXPIRES];
              }
              delete f[FLAG_GRIMNAR];
            }
            break;
        }
      }
    });
    logInfo(env, `SWCodexCommand: ${gstr(strat?.name ?? csv)} expired on [${group.map((g) => `"${g}"`).join(', ')}]`);
    return diffs;
  },

  variantCpCost() {
    return -1;
  },
  variantLabel(strat, variantId) {
    if (gstr(strat?.csv_id ?? '') === CSV_GRIMNAR) return doctrineLabel(variantId);
    return '';
  },
  allowsBattleShockedTarget() {
    return false;
  },

  aiScore(env, strat, player, targetUnitId) {
    const state = env.state;
    const csv = gstr(strat?.csv_id ?? '');
    const uid = headId(state, targetUnitId);
    if (uid === '') return 0.0;
    const near = nearestEnemyInches(state, groupUnion(state, uid));
    switch (csv) {
      case CSV_BIRTH:
        // CHARACTER opens CHAMPION'S GUIDANCE / HEROIC RESOLVE / Epic Challenge to a valuable melee unit that will fight soon.
        if (groupPoints(state, uid) < 100 || !groupHasMeleeWeapons(env, state, uid) || near > 12.0) return 0.0;
        return hasCharacterStratagems(env, player) ? 2.1 : 0.0;
      case CSV_GRIMNAR: {
        const d = aiDoctrine(env, state, uid);
        if (doctrineActiveId(state, uid, d)) return 0.0; // already active through the army-wide doctrine
        if (d === 'tactical') return isEngaged(state, uid) ? 2.2 : 0.0;
        if (d === 'assault') return near > 6.0 && near <= 16.0 ? 2.2 : 0.0;
        return near <= 30.0 ? 2.1 : 0.0;
      }
    }
    return 0.0;
  },
};
