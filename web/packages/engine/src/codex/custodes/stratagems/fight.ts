// CustodesCodexFight.gd (769 lines): the Codex: Adeptus Custodes (11e)
// stratagems of the FIGHT group: handler API (:124-335), targets / checks
// (:382-604) and the effect consumers the engine hooks read (:617-769).
// Godot mutates GameState in place in clear(); here clear returns the net
// writes as diffs (inPlaceDiffs over a copy of the units).

import type { Change } from '../../../core/diff.ts';
import { inPlaceDiffs } from '../../common.ts';
import type { CodexStratagemGroup, CodexValidation } from '../../dispatcher.ts';
import type { HookEnv } from '../../hooks.ts';
import {
  KW_CUSTODES,
  activePlayer,
  arrOr,
  attachedGroupIds,
  clampf,
  ctxHeads,
  dictOr,
  engagedEnemyIds,
  enemyHeads,
  eraseFlags,
  flagsOf,
  friendlyHeads,
  gbool,
  gds,
  gint,
  groupDistanceInches,
  groupEngagedWith,
  groupHasKeyword,
  groupInRangeOfAnyObjective,
  groupLabel,
  groupPoints,
  groupUnion,
  gstr,
  hasAnyKeyword,
  hasKeyword,
  headId,
  isBelowStartingStrength,
  isOnBattlefield,
  logError,
  logInfo,
  logPlayerEntry,
  modelWithinInchesOfObj,
  nearestEnemyInches,
  objectiveController,
  objectives,
  phaseName,
  rollDice,
  setFlagDiffs,
  targetEntry,
  unit,
  unitName,
  units,
} from './common.ts';
import type { Dict } from './common.ts';
import { custodesStratagemDeps } from './deps.ts';
import { unitDistanceInches } from '../../common.ts';
import { dist as f32dist, vec as f32vec } from '../../../compat/f32.ts';
import { godotDefect } from '../../../engine/defects.ts';

export const IDS = [
  'anathema-blademastery-null-maiden-vigil',
  'duty-unto-death-auric-champions',
  'grim-responsibility-shadowkeepers',
  'shield-of-honour-guardians-of-the-throne',
  'avenge-the-fallen-honoured-companions',
  'emperors-domain-honoured-companions',
  'bearers-of-his-light-emissaries-imperatus',
  'slayers-of-nightmares-emissaries-imperatus',
  'indomitable-guardians-shadowkeepers',
  'lightning-wrath-dread-host',
  'honoured-interred-might-of-the-moritoi',
] as const;

export const IMPLEMENTED: { readonly [k: string]: boolean } = Object.fromEntries(IDS.map((i) => [i, true]));

export const AI_KIND: { readonly [k: string]: string } = {
  'anathema-blademastery-null-maiden-vigil': 'offensive',
  'duty-unto-death-auric-champions': 'defensive',
  'grim-responsibility-shadowkeepers': 'offensive',
  'shield-of-honour-guardians-of-the-throne': 'defensive',
  'avenge-the-fallen-honoured-companions': 'offensive',
  'emperors-domain-honoured-companions': 'utility',
  'bearers-of-his-light-emissaries-imperatus': 'offensive',
  'slayers-of-nightmares-emissaries-imperatus': 'offensive',
  'indomitable-guardians-shadowkeepers': 'utility',
  'lightning-wrath-dread-host': 'utility',
  'honoured-interred-might-of-the-moritoi': 'offensive',
};

export const W_SELECTED_TO_FIGHT = 'unit_selected_to_fight';
export const W_ENEMY_TARGETS_FIGHT = 'enemy_targets_unit_fight';
export const W_FIGHT_START = 'fight_phase_start';
export const W_ENEMY_HAS_FOUGHT = 'enemy_has_fought';
export const W_PILE_IN = 'unit_selected_to_pile_in';
export const W_CONSOLIDATE = 'unit_selected_to_consolidate';

export const FLAG_LETHAL_HITS_MELEE = 'effect_lethal_hits_melee';
export const FLAG_SUSTAINED_HITS_MELEE = 'effect_sustained_hits_melee';
export const FLAG_BLADEMASTERY = 'cus11e_anathema_blademastery';
export const BM_SUSTAINED = 'sustained_hits';
export const BM_LETHAL = 'lethal_hits';
export const FLAG_GRIM = 'cus11e_grim_responsibility';
export const FLAG_SHIELD_OF_HONOUR = 'cus11e_shield_of_honour';
export const FLAG_AVENGE = 'cus11e_avenge_the_fallen';
export const FLAG_EMPERORS_DOMAIN = 'cus11e_emperors_domain';
export const FLAG_BEARERS = 'cus11e_bearers_of_his_light';
export const FLAG_SLAYERS = 'cus11e_slayers_of_nightmares';
export const FLAG_INDOMITABLE = 'cus11e_indomitable_guardians';
export const FLAG_INDOMITABLE_HAD_FF = 'cus11e_indomitable_had_ff';
export const FLAG_FIGHTS_FIRST = 'fights_first';
export const FLAG_LIGHTNING_WRATH = 'cus11e_lightning_wrath';
export const FLAG_HONOURED_INTERRED = 'cus11e_honoured_interred';
export const FLAG_FOD_MODE = 'ork11e_fod_mode';
export const FLAG_FOD_SOURCE = 'ork11e_fod_source';
export const FOD_MODE_DUTY = 'cus11e_duty_unto_death';
export const DUTY_PASS = 3;

const SHIELD_OF_HONOUR_RANGE_IN = 6.0;
const HONOURED_INTERRED_AURA_IN = 6.0;
const AVENGE_BONUS_A = 2;

const csvOf = (strat: Dict): string => gstr(strat?.csv_id ?? '');
const no = (reason: string): CodexValidation => ({ ok: false, reason });
const OK = (): CodexValidation => ({ ok: true, reason: '' });

/** CustodesCodexFight._log(player, msg): the module's log_info line + the player's Game Log entry. */
function log(env: HookEnv, player: number, msg: string): void {
  logPlayerEntry(env, player, '[CustodesCodexFight] ' + msg, msg);
}

// ===========================================================================
// Handler API
// ===========================================================================

export function eligibleTargets(env: HookEnv, strat: Dict, player: number, windowId: string, ctx: Dict): Dict[] {
  const csv = csvOf(strat);
  const out: Dict[] = [];
  for (const uid of candidates(env, csv, player, windowId, ctx)) {
    if (!check(env, csv, player, uid, windowId, ctx).ok) continue;
    out.push(targetEntry(env.state, uid, entryExtra(csv)));
  }
  return out;
}

export function validate(env: HookEnv, strat: Dict, player: number, targetUnitId: string, ctx: Dict): CodexValidation {
  const csv = csvOf(strat);
  const windowId = gstr(ctx.window_id ?? '');
  if (!(IMPLEMENTED[csv] ?? false)) return no(`${gds(strat.name ?? '?')} is not yet mechanically implemented`);
  if (targetUnitId === '') {
    if (csv === 'honoured-interred-might-of-the-moritoi') {
      for (const uid of friendlyHeads(env.state, player)) if (check(env, csv, player, uid, windowId, ctx).ok) return OK();
      return no('HONOURED INTERRED: no friendly ADEPTUS CUSTODES DREADNOUGHT unit on the battlefield');
    }
    return no(`${gds(strat.name ?? '?')} needs a target unit`);
  }
  return check(env, csv, player, targetUnitId, windowId, ctx);
}

export function apply(env: HookEnv, strat: Dict, targetUnitId: string, ctx: Dict): Change[] {
  const s = env.state;
  const csv = csvOf(strat);
  const head = headId(s, targetUnitId);
  const group = attachedGroupIds(s, head);
  const player = gint(unit(s, head).owner, 0);
  const label = groupLabel(s, head);
  switch (csv) {
    case 'anathema-blademastery-null-maiden-vigil': {
      let variant = gstr(ctx.variant_id ?? BM_SUSTAINED);
      const diffs: Change[] = [];
      if (variant === BM_LETHAL) diffs.push(...setFlagDiffs(group, FLAG_LETHAL_HITS_MELEE, true));
      else {
        variant = BM_SUSTAINED;
        diffs.push(...setFlagDiffs(group, FLAG_SUSTAINED_HITS_MELEE, true));
      }
      diffs.push(...setFlagDiffs(group, FLAG_BLADEMASTERY, variant));
      log(env, player, `ANATHEMA BLADEMASTERY: ${label}'s attacks have ${variant === BM_LETHAL ? '[LETHAL HITS]' : '[SUSTAINED HITS 1]'}`);
      return diffs;
    }
    case 'duty-unto-death-auric-champions': {
      const d = setFlagDiffs(group, FLAG_FOD_MODE, FOD_MODE_DUTY);
      d.push(...setFlagDiffs(group, FLAG_FOD_SOURCE, 'DUTY UNTO DEATH'));
      log(env, player, `DUTY UNTO DEATH: a model of ${label} destroyed before the unit has fought rolls a D6 (+1 for a CHARACTER model) — on a 3+ it is not removed until the unit has fought / the end of the phase`);
      return d;
    }
    case 'grim-responsibility-shadowkeepers':
      log(env, player, `GRIM RESPONSIBILITY: ${label}'s melee attacks have [LETHAL HITS: CHARACTER/MONSTER]`);
      return setFlagDiffs(group, FLAG_GRIM, true);
    case 'shield-of-honour-guardians-of-the-throne':
      log(env, player, `SHIELD OF HONOUR: enemy models engaged with ${label} that do not target it with all of their attacks have -1 to hit and -1 to wound (this phase)`);
      return setFlagDiffs(group, FLAG_SHIELD_OF_HONOUR, true);
    case 'avenge-the-fallen-honoured-companions':
      log(env, player, `AVENGE THE FALLEN: ${label}'s melee attacks (excluding CHARACTER models) have +2 A`);
      return setFlagDiffs(group, FLAG_AVENGE, AVENGE_BONUS_A);
    case 'emperors-domain-honoured-companions':
      log(env, player, `EMPEROR'S DOMAIN: ${label} may use the objective consolidation mode regardless of the Before Moving restrictions`);
      return setFlagDiffs(group, FLAG_EMPERORS_DOMAIN, true);
    case 'bearers-of-his-light-emissaries-imperatus':
      log(env, player, `BEARERS OF HIS LIGHT: ${label}'s melee attacks ignore modifiers to hit and wound rolls`);
      return setFlagDiffs(group, FLAG_BEARERS, true);
    case 'slayers-of-nightmares-emissaries-imperatus':
      log(env, player, `SLAYERS OF NIGHTMARES: ${label}'s melee attacks vs a unit with a higher T have +1 to wound`);
      return setFlagDiffs(group, FLAG_SLAYERS, true);
    case 'indomitable-guardians-shadowkeepers': {
      const ig: Change[] = [];
      for (const gid of group) {
        const hadFf = gbool(flagsOf(unit(s, gid))[FLAG_FIGHTS_FIRST] ?? false);
        ig.push({ op: 'set', path: `units.${gid}.flags.${FLAG_INDOMITABLE_HAD_FF}`, value: hadFf } as Change);
      }
      ig.push(...setFlagDiffs(group, FLAG_FIGHTS_FIRST, true));
      ig.push(...setFlagDiffs(group, FLAG_INDOMITABLE, true));
      log(env, player, `INDOMITABLE GUARDIANS: ${label} has Fights First and must be the next unit Player ${player} selects to fight`);
      return ig;
    }
    case 'lightning-wrath-dread-host': {
      const roll = gint(rollDice(env, 1, 3)[0]);
      const inches = roll + 3;
      log(env, player, `LIGHTNING WRATH: ${label} rolls D3 = ${roll} — its pile-in move is up to ${inches}"`);
      return setFlagDiffs(group, FLAG_LIGHTNING_WRATH, inches);
    }
    case 'honoured-interred-might-of-the-moritoi':
      log(env, player, `HONOURED INTERRED: friendly ADEPTUS CUSTODES units within 6" of ${label} can re-roll hit rolls of 1 (this phase)`);
      return setFlagDiffs(group, FLAG_HONOURED_INTERRED, true);
  }
  logError(env, `CustodesCodexFight: apply() called for unimplemented ${csv}`);
  return [];
}

export function clear(env: HookEnv, strat: Dict, unitId: string): Change[] {
  const csv = csvOf(strat);
  const group = attachedGroupIds(env.state, unitId);
  const diffs = inPlaceDiffs(env.state, (work) => {
    const all = units(work);
    switch (csv) {
      case 'anathema-blademastery-null-maiden-vigil':
        for (const gid of group) {
          const flags = dictOr(dictOr(all[gid]).flags);
          const v = gstr(flags[FLAG_BLADEMASTERY] ?? '');
          if (v === BM_LETHAL) delete flags[FLAG_LETHAL_HITS_MELEE];
          else if (v === BM_SUSTAINED) delete flags[FLAG_SUSTAINED_HITS_MELEE];
          delete flags[FLAG_BLADEMASTERY];
        }
        break;
      case 'duty-unto-death-auric-champions':
        eraseFlags(work, group, [FLAG_FOD_MODE, FLAG_FOD_SOURCE]);
        break;
      case 'grim-responsibility-shadowkeepers': eraseFlags(work, group, [FLAG_GRIM]); break;
      case 'shield-of-honour-guardians-of-the-throne': eraseFlags(work, group, [FLAG_SHIELD_OF_HONOUR]); break;
      case 'avenge-the-fallen-honoured-companions': eraseFlags(work, group, [FLAG_AVENGE]); break;
      case 'emperors-domain-honoured-companions': eraseFlags(work, group, [FLAG_EMPERORS_DOMAIN]); break;
      case 'bearers-of-his-light-emissaries-imperatus': eraseFlags(work, group, [FLAG_BEARERS]); break;
      case 'slayers-of-nightmares-emissaries-imperatus': eraseFlags(work, group, [FLAG_SLAYERS]); break;
      case 'indomitable-guardians-shadowkeepers':
        for (const gid of group) {
          const f2 = dictOr(dictOr(all[gid]).flags);
          if (Object.hasOwn(f2, FLAG_INDOMITABLE) && !gbool(f2[FLAG_INDOMITABLE_HAD_FF] ?? false)) delete f2[FLAG_FIGHTS_FIRST];
          delete f2[FLAG_INDOMITABLE];
          delete f2[FLAG_INDOMITABLE_HAD_FF];
        }
        break;
      case 'lightning-wrath-dread-host': eraseFlags(work, group, [FLAG_LIGHTNING_WRATH]); break;
      case 'honoured-interred-might-of-the-moritoi': eraseFlags(work, group, [FLAG_HONOURED_INTERRED]); break;
    }
  });
  logInfo(env, `CustodesCodexFight: ${gds(strat.name ?? csv)} expired on ${gds(group)}`);
  return diffs;
}

export function variantCpCost(_strat: Dict, _variant: string): number {
  return -1;
}

export function variantLabel(strat: Dict, variantId: string): string {
  if (csvOf(strat) === 'anathema-blademastery-null-maiden-vigil') return variantId === BM_LETHAL ? '[LETHAL HITS]' : '[SUSTAINED HITS 1]';
  return '';
}

export function allowsBattleShockedTarget(): boolean {
  return false;
}

export function aiScore(env: HookEnv, strat: Dict, player: number, targetUnitId: string, _windowId: string, _ctx: Dict): number {
  const s = env.state;
  const csv = csvOf(strat);
  const uid = headId(s, targetUnitId);
  const engaged = engagedEnemyIds(env, uid);
  switch (csv) {
    case 'anathema-blademastery-null-maiden-vigil':
    case 'avenge-the-fallen-honoured-companions':
      return engaged.length > 0 && hasMelee(env, uid) ? 2.5 : 0.0;
    case 'grim-responsibility-shadowkeepers':
      for (const eid of engaged) if (groupHasKeyword(s, eid, 'CHARACTER') || groupHasKeyword(s, eid, 'MONSTER')) return 2.5;
      return 0.0;
    case 'slayers-of-nightmares-emissaries-imperatus': {
      const myT = toughness(s, uid);
      for (const eid of engaged) if (toughness(s, eid) > myT) return 2.5;
      return 0.0;
    }
    case 'bearers-of-his-light-emissaries-imperatus':
      for (const eid of engaged) {
        const ef = flagsOf(unit(s, eid));
        if (gbool(ef.effect_minus_one_hit_defense_melee ?? false) || gbool(ef.effect_minus_one_wound_defense ?? false) || gbool(ef.cus11e_katah_kaptaris ?? false)) return 2.2;
      }
      return 0.0;
    case 'duty-unto-death-auric-champions':
      if (custodesStratagemDeps(env.ctx).group_selected_to_fight(env, uid)) return 0.0;
      return clampf(groupPoints(s, uid) / 100.0, 0.0, 4.0);
    case 'shield-of-honour-guardians-of-the-throne':
      return engaged.length >= 2 ? 1.6 : 0.0;
    case 'indomitable-guardians-shadowkeepers':
      return engaged.length > 0 ? 2.5 : 0.0;
    case 'lightning-wrath-dread-host':
      return modelsBetween(s, uid, 3.0, 6.0) > 0 ? 1.8 : 0.0;
    case 'emperors-domain-honoured-companions':
      if (engaged.length === 0) return 0.0;
      for (const obj of objectives(s)) {
        const oid = gstr(obj.id ?? '');
        if (objectiveController(s, oid) !== player && groupWithinInchesOfObjective(s, uid, obj, 3.0 + 3.0)) return 1.6;
      }
      return 0.0;
    // GODOT DEFECT AI1-8 (copied; fix plan .llm/defect-fix-plan.md): the proactive AI never uses HONOURED INTERRED (max score 1.5 < threshold 2.0).
    case 'honoured-interred-might-of-the-moritoi': {
      let near = 0;
      for (const fid of friendlyHeads(s, player)) {
        if (groupDistanceInches(s, uid, fid) <= HONOURED_INTERRED_AURA_IN && nearestEnemyInches(s, groupUnion(s, fid)) <= 12.0) near += 1;
      }
      // GODOT DEFECT AI1-8: Godot scores 1.5, under the proactive use threshold (2.0), so the AI never uses it.
      // Fixed: 2.2 (over the threshold) for two Custodes units in the aura with an enemy within 12".
      if (near < 2) return 0.0;
      return godotDefect(env.ctx, 'AI1-8') ? 1.5 : 2.2;
    }
  }
  return 0.0;
}

/** Alive models of the group whose nearest enemy model is in (lo, hi] inches. */
function modelsBetween(s: Dict, unitId: string, lo: number, hi: number): number {
  let count = 0;
  const player = gint(unit(s, unitId).owner, 0);
  const enemies = enemyHeads(s, player).map((eid) => groupUnion(s, eid));
  for (const gid of attachedGroupIds(s, unitId)) {
    for (const m0 of arrOr(unit(s, gid).models)) {
      const m = dictOr(m0);
      if (!gbool(m.alive ?? true) || m.position === null || m.position === undefined) continue;
      const single = { models: [m] };
      let best = Infinity;
      for (const e of enemies) best = Math.min(best, unitDistanceInches(single, e));
      if (best > lo && best <= hi) count += 1;
    }
  }
  return count;
}

/** _group_within_inches_of_objective: centre-to-centre px distance / 40 (Measurement.px_to_inches). */
function groupWithinInchesOfObjective(s: Dict, unitId: string, obj: Dict, inches: number): boolean {
  const op = obj.position;
  if (op === null || op === undefined) return false;
  const ox = Number(dictOr(op).x ?? 0);
  const oy = Number(dictOr(op).y ?? 0);
  for (const gid of attachedGroupIds(s, unitId)) {
    for (const m0 of arrOr(unit(s, gid).models)) {
      const m = dictOr(m0);
      if (!gbool(m.alive ?? true) || m.position === null || m.position === undefined) continue;
      const p = dictOr(m.position);
      // Vector2(float(x), float(y)).distance_to(op) (float32), then Measurement.px_to_inches (/ 40).
      const d = f32dist(f32vec(Number(p.x ?? 0), Number(p.y ?? 0)), f32vec(ox, oy));
      if (d / 40.0 <= inches) return true;
    }
  }
  return false;
}

// ===========================================================================
// Targets / checks
// ===========================================================================

function candidates(env: HookEnv, csv: string, player: number, windowId: string, ctx: Dict): string[] {
  const s = env.state;
  switch (csv) {
    case 'anathema-blademastery-null-maiden-vigil':
    case 'grim-responsibility-shadowkeepers':
    case 'avenge-the-fallen-honoured-companions':
    case 'bearers-of-his-light-emissaries-imperatus':
    case 'slayers-of-nightmares-emissaries-imperatus':
      if (windowId !== W_SELECTED_TO_FIGHT) return [];
      return [headId(s, gstr(ctx.unit_id ?? ''))];
    case 'duty-unto-death-auric-champions':
      if (windowId !== W_ENEMY_TARGETS_FIGHT) return [];
      return ctxHeads(s, ctx.target_unit_ids ?? []);
    case 'shield-of-honour-guardians-of-the-throne':
      return windowId === W_FIGHT_START ? friendlyHeads(s, player) : [];
    case 'indomitable-guardians-shadowkeepers':
      return windowId === W_ENEMY_HAS_FOUGHT ? friendlyHeads(s, player) : [];
    case 'lightning-wrath-dread-host':
      return windowId === W_PILE_IN ? [headId(s, gstr(ctx.unit_id ?? ''))] : [];
    case 'emperors-domain-honoured-companions':
      return windowId === W_CONSOLIDATE ? [headId(s, gstr(ctx.unit_id ?? ''))] : [];
    case 'honoured-interred-might-of-the-moritoi':
      return friendlyHeads(s, player);
  }
  return [];
}

function entryExtra(csv: string): Dict {
  if (csv === 'anathema-blademastery-null-maiden-vigil') {
    return {
      require_variant: true,
      ai_variant: BM_LETHAL,
      variants: [
        { id: BM_SUSTAINED, label: '[SUSTAINED HITS 1]', cp_cost: 1 },
        { id: BM_LETHAL, label: 'Or: [LETHAL HITS]', cp_cost: 1 },
      ],
    };
  }
  return {};
}

function check(env: HookEnv, csv: string, player: number, targetUnitId: string, windowId: string, ctx: Dict): CodexValidation {
  const s = env.state;
  const name = displayName(csv);
  const uid = headId(s, targetUnitId);
  const u = unit(s, uid);
  if (Object.keys(u).length === 0) return no(`${name}: unit ${targetUnitId} not found`);
  if (gint(u.owner, 0) !== player) return no(`${name}: ${unitName(s, uid)} is not your unit`);
  if (!isOnBattlefield(u)) return no(`${name}: ${unitName(s, uid)} is not on the battlefield`);
  const deps = custodesStratagemDeps(env.ctx);
  switch (csv) {
    case 'anathema-blademastery-null-maiden-vigil':
      if (windowId !== '' && windowId !== W_SELECTED_TO_FIGHT) return no(`${name} is used when a VIGILATOR SQUAD unit is selected to fight`);
      if (!groupHasKeyword(s, uid, 'VIGILATOR SQUAD')) return no(`${name} can only target a VIGILATOR SQUAD unit`);
      break;
    case 'duty-unto-death-auric-champions':
      if (windowId !== '' && windowId !== W_ENEMY_TARGETS_FIGHT) return no(`${name} is used when an enemy unit targets one of your units in melee`);
      if (!groupHasKeyword(s, uid, KW_CUSTODES)) return no(`${name} can only target an ADEPTUS CUSTODES unit`);
      if (windowId !== '' && !ctxHeads(s, ctx.target_unit_ids ?? []).includes(uid)) return no(`${name}: ${unitName(s, uid)} is not a target of that enemy unit's attacks`);
      if (deps.group_selected_to_fight(env, uid)) return no(`${name}: ${unitName(s, uid)} has already been selected to fight this phase`);
      break;
    case 'grim-responsibility-shadowkeepers':
      if (windowId !== '' && windowId !== W_SELECTED_TO_FIGHT) return no(`${name} is used when an ADEPTUS CUSTODES INFANTRY unit is selected to fight`);
      if (!(groupHasKeyword(s, uid, KW_CUSTODES) && groupHasKeyword(s, uid, 'INFANTRY'))) return no(`${name} can only target an ADEPTUS CUSTODES INFANTRY unit`);
      break;
    case 'shield-of-honour-guardians-of-the-throne':
      if (windowId !== '' && windowId !== W_FIGHT_START) return no(`${name} is used at the start of the Fight phase`);
      if (!groupHasKeyword(s, uid, KW_CUSTODES) || !(groupHasKeyword(s, uid, 'INFANTRY') || groupHasKeyword(s, uid, 'MOUNTED'))) return no(`${name} can only target an ADEPTUS CUSTODES INFANTRY or MOUNTED unit`);
      if (nearestEnemyInches(s, groupUnion(s, uid)) > SHIELD_OF_HONOUR_RANGE_IN + 0.001) return no(`${name}: no enemy unit within 6" of ${unitName(s, uid)} (no enemy model can be engaged with it this phase)`);
      break;
    case 'avenge-the-fallen-honoured-companions':
      if (windowId !== '' && windowId !== W_SELECTED_TO_FIGHT) return no(`${name} is used when a TRUSTED SENTINEL unit is selected to fight`);
      if (!groupHasKeyword(s, uid, 'TRUSTED SENTINEL')) return no(`${name} can only target a TRUSTED SENTINEL unit`);
      if (!isBelowStartingStrength(s, uid)) return no(`${name}: ${unitName(s, uid)} is not below its starting strength`);
      break;
    case 'emperors-domain-honoured-companions':
      if (windowId !== '' && windowId !== W_CONSOLIDATE) return no(`${name} is used when a TRUSTED SENTINEL unit is selected to make a consolidation move`);
      if (!groupHasKeyword(s, uid, 'TRUSTED SENTINEL')) return no(`${name} can only target a TRUSTED SENTINEL unit`);
      if (!objectiveWithin(s, uid, 3.0)) return no(`${name}: no objective within 3" of ${unitName(s, uid)}`);
      break;
    case 'bearers-of-his-light-emissaries-imperatus':
    case 'slayers-of-nightmares-emissaries-imperatus':
      if (windowId !== '' && windowId !== W_SELECTED_TO_FIGHT) return no(`${name} is used when an ADEPTUS CUSTODES unit is selected to fight`);
      if (!groupHasKeyword(s, uid, KW_CUSTODES)) return no(`${name} can only target an ADEPTUS CUSTODES unit`);
      break;
    case 'indomitable-guardians-shadowkeepers':
      if (windowId !== '' && windowId !== W_ENEMY_HAS_FOUGHT) return no(`${name} is used in your opponent's Fight phase when an enemy unit has fought`);
      if (!groupHasKeyword(s, uid, KW_CUSTODES)) return no(`${name} can only target an ADEPTUS CUSTODES unit`);
      if (!groupInRangeOfAnyObjective(s, uid)) return no(`${name}: ${unitName(s, uid)} is not within range of an objective`);
      if (!deps.group_eligible_to_fight(env, uid)) return no(`${name}: ${unitName(s, uid)} is not eligible to fight`);
      break;
    case 'lightning-wrath-dread-host':
      if (windowId !== '' && windowId !== W_PILE_IN) return no(`${name} is used when an ADEPTUS CUSTODES unit is selected to make a pile-in move`);
      if (!groupHasKeyword(s, uid, KW_CUSTODES)) return no(`${name} can only target an ADEPTUS CUSTODES unit`);
      break;
    case 'honoured-interred-might-of-the-moritoi': {
      if (!(groupHasKeyword(s, uid, KW_CUSTODES) && groupHasKeyword(s, uid, 'DREADNOUGHT'))) return no(`${name} can only target an ADEPTUS CUSTODES DREADNOUGHT unit`);
      const pn = phaseName(s);
      if (pn === 'shooting' && player !== activePlayer(s)) return no(`${name} can only be used in YOUR Shooting phase (or either Fight phase)`);
      if (pn !== 'shooting' && pn !== 'fight') return no(`${name} can only be used in your Shooting phase or the Fight phase`);
      break;
    }
    default:
      return no(`${name} is not yet mechanically implemented`);
  }
  return OK();
}

export function displayName(csv: string): string {
  switch (csv) {
    case 'anathema-blademastery-null-maiden-vigil': return 'ANATHEMA BLADEMASTERY';
    case 'duty-unto-death-auric-champions': return 'DUTY UNTO DEATH';
    case 'grim-responsibility-shadowkeepers': return 'GRIM RESPONSIBILITY';
    case 'shield-of-honour-guardians-of-the-throne': return 'SHIELD OF HONOUR';
    case 'avenge-the-fallen-honoured-companions': return 'AVENGE THE FALLEN';
    case 'emperors-domain-honoured-companions': return "EMPEROR'S DOMAIN";
    case 'bearers-of-his-light-emissaries-imperatus': return 'BEARERS OF HIS LIGHT';
    case 'slayers-of-nightmares-emissaries-imperatus': return 'SLAYERS OF NIGHTMARES';
    case 'indomitable-guardians-shadowkeepers': return 'INDOMITABLE GUARDIANS';
    case 'lightning-wrath-dread-host': return 'LIGHTNING WRATH';
    case 'honoured-interred-might-of-the-moritoi': return 'HONOURED INTERRED';
  }
  return csv;
}

function hasMelee(env: HookEnv, unitId: string): boolean {
  const deps = custodesStratagemDeps(env.ctx);
  for (const gid of attachedGroupIds(env.state, unitId)) if (Object.keys(deps.get_unit_melee_weapons(env, gid, env.state)).length > 0) return true;
  return false;
}

function toughness(s: Dict, unitId: string): number {
  const head = headId(s, unitId);
  return gint(dictOr(dictOr(unit(s, head).meta).stats).toughness, 0);
}

function objectiveWithin(s: Dict, unitId: string, inches: number): boolean {
  for (const obj of objectives(s)) {
    for (const gid of attachedGroupIds(s, unitId)) {
      for (const m0 of arrOr(unit(s, gid).models)) {
        const m = dictOr(m0);
        if (!gbool(m.alive ?? true) || m.position === null || m.position === undefined) continue;
        if (modelWithinInchesOfObj(s, m, obj, inches)) return true;
      }
    }
  }
  return false;
}

// ===========================================================================
// Effect consumers (CustodesCodex11e engine hooks)
// ===========================================================================

export interface HitFx {
  minus: boolean;
  reroll_ones: boolean;
  ignore_minus: boolean;
  sources: string[];
}

export interface WoundFx {
  plus: boolean;
  minus: boolean;
  ignore_minus: boolean;
  sources: string[];
}

export function hitRollEffects(env: HookEnv, out: HitFx, attacker: Dict, target: Dict, isMelee: boolean): void {
  if (isMelee) {
    const soh = shieldOfHonourPenalty(env, attacker, target);
    if (soh !== '') {
      out.minus = true;
      out.sources.push(`Shield of Honour (${soh})`);
    }
    if (gbool(flagsOf(attacker)[FLAG_BEARERS] ?? false)) {
      out.ignore_minus = true;
      out.sources.push('Bearers of His Light');
    }
  }
  const hi = honouredInterredSource(env.state, attacker);
  if (hi !== '') {
    out.reroll_ones = true;
    out.sources.push(`Honoured Interred (${unitName(env.state, hi)})`);
  }
}

export function woundRollEffects(env: HookEnv, out: WoundFx, attacker: Dict, target: Dict, isMelee: boolean, _strength: number, tough: number): void {
  if (!isMelee) return;
  const s = env.state;
  const af = flagsOf(attacker);
  const soh = shieldOfHonourPenalty(env, attacker, target);
  if (soh !== '') {
    out.minus = true;
    out.sources.push(`Shield of Honour (${soh})`);
  }
  if (gbool(af[FLAG_BEARERS] ?? false)) {
    out.ignore_minus = true;
    out.sources.push('Bearers of His Light');
  }
  if (gbool(af[FLAG_SLAYERS] ?? false)) {
    let myT = toughness(s, gstr(attacker.id ?? ''));
    if (myT <= 0) myT = gint(dictOr(dictOr(attacker.meta).stats).toughness, 0);
    const theirT = tough > 0 ? tough : toughness(s, gstr(target.id ?? ''));
    if (theirT > myT) {
      out.plus = true;
      out.sources.push(`Slayers of Nightmares (T${theirT} > T${myT})`);
    }
  }
}

/** SHIELD OF HONOUR: the SoH unit's name when the batch takes the penalty ("" = none). */
export function shieldOfHonourPenalty(env: HookEnv, attacker: Dict, target: Dict): string {
  const s = env.state;
  const attackerOwner = gint(attacker.owner, 0);
  const attackerId = gstr(attacker.id ?? '');
  const targetHead = headId(s, gstr(target.id ?? ''));
  const all = units(s);
  for (const uid of Object.keys(all)) {
    const su = dictOr(all[uid]);
    if (gint(su.owner, 0) === attackerOwner || !gbool(flagsOf(su)[FLAG_SHIELD_OF_HONOUR] ?? false)) continue;
    const sohHead = headId(s, uid);
    if (!groupEngagedWith(env, attackerId, sohHead)) continue;
    if (targetHead !== sohHead) return unitName(s, sohHead);
    if (attackerAlsoTargetsOtherThan(env, attackerId, sohHead)) return unitName(s, sohHead);
  }
  return '';
}

function attackerAlsoTargetsOtherThan(env: HookEnv, attackerId: string, sohHead: string): boolean {
  const attacks = custodesStratagemDeps(env.ctx).fight_confirmed_attacks(env);
  if (attacks === null) return false;
  const mine = attachedGroupIds(env.state, attackerId);
  for (const a of attacks) {
    if (!mine.includes(gstr(dictOr(a).attacker ?? ''))) continue;
    if (headId(env.state, gstr(dictOr(a).target ?? '')) !== sohHead) return true;
  }
  return false;
}

/** The DREADNOUGHT whose HONOURED INTERRED aura covers the attacker ("" = none). */
export function honouredInterredSource(s: Dict, attacker: Dict): string {
  const owner = gint(attacker.owner, 0);
  if (owner === 0 || !hasKeyword(attacker, KW_CUSTODES)) return '';
  const all = units(s);
  for (const uid of Object.keys(all)) {
    const su = dictOr(all[uid]);
    if (gint(su.owner, 0) !== owner || !gbool(flagsOf(su)[FLAG_HONOURED_INTERRED] ?? false)) continue;
    if (!isOnBattlefield(su)) continue;
    if (uid === gstr(attacker.id ?? '') || unitDistanceInches(attacker, su) <= HONOURED_INTERRED_AURA_IN + 0.001) return uid;
  }
  return '';
}

export function bonusMeleeAttacksPerModel(attacker: Dict): number {
  const bonus = gint(flagsOf(attacker)[FLAG_AVENGE] ?? 0, 0);
  if (bonus <= 0 || hasKeyword(attacker, 'CHARACTER')) return 0;
  return bonus;
}

export function meleeLethalHits(s: Dict, attacker: Dict, target: Dict): boolean {
  if (!gbool(flagsOf(attacker)[FLAG_GRIM] ?? false)) return false;
  const th = headId(s, gstr(target.id ?? ''));
  return groupHasKeyword(s, th, 'CHARACTER') || groupHasKeyword(s, th, 'MONSTER') || hasAnyKeyword(target, ['CHARACTER', 'MONSTER']);
}

export function forcedNextFighter(env: HookEnv, player: number): string {
  const all = units(env.state);
  const deps = custodesStratagemDeps(env.ctx);
  for (const uid of Object.keys(all)) {
    const u = dictOr(all[uid]);
    if (gint(u.owner, 0) !== player || !gbool(flagsOf(u)[FLAG_INDOMITABLE] ?? false)) continue;
    const head = headId(env.state, uid);
    if (deps.group_eligible_to_fight(env, head)) return head;
  }
  return '';
}

export function pileInInches(s: Dict, unitId: string): number {
  let best = 0.0;
  for (const gid of attachedGroupIds(s, unitId)) best = Math.max(best, Number(flagsOf(unit(s, gid))[FLAG_LIGHTNING_WRATH] ?? 0));
  return best;
}

export function consolidationObjectiveOverride(s: Dict, unitId: string): boolean {
  for (const gid of attachedGroupIds(s, unitId)) if (gbool(flagsOf(unit(s, gid))[FLAG_EMPERORS_DOMAIN] ?? false)) return true;
  return false;
}

export function fodRoll(s: Dict, unitId: string, _modelIndex: number): Dict {
  if (hasKeyword(unit(s, unitId), 'CHARACTER')) return { mod: 1, note: '+1 CHARACTER model', pass: DUTY_PASS };
  return { mod: 0, note: '', pass: DUTY_PASS };
}

export const custodesCodexFight: CodexStratagemGroup = {
  name: 'CustodesCodexFight',
  ids: IDS,
  implemented: IMPLEMENTED,
  // Every row this group's rule functions answer (all of Godot's IMPLEMENTED; the stratagem goldens cover each).
  // Written out, not IDS: a row added to IDS later is unported until it is listed here (dispatcher guard).
  ported: ["anathema-blademastery-null-maiden-vigil", "duty-unto-death-auric-champions", "grim-responsibility-shadowkeepers", "shield-of-honour-guardians-of-the-throne", "avenge-the-fallen-honoured-companions", "emperors-domain-honoured-companions", "bearers-of-his-light-emissaries-imperatus", "slayers-of-nightmares-emissaries-imperatus", "indomitable-guardians-shadowkeepers", "lightning-wrath-dread-host", "honoured-interred-might-of-the-moritoi"],
  aiKind: AI_KIND,
  eligibleTargets,
  validate,
  apply,
  clear,
  variantCpCost,
  variantLabel,
  allowsBattleShockedTarget,
  aiScore,
};
