// SMAbilitiesB.gd (WP-M4b), part 2 of 3: the ACTIVATED abilities, offered as
// cards in the stratagem-window framework (window_offers / can_use / use, the
// "start of the phase" entries) and their effects (:1263-1830), plus the AI
// scores. See abilities-b-core.ts for the layout.
//
// Godot's use() applied its diffs itself (GameState.apply_state_changes) and
// returned them; the engine's hooks cannot apply, so use() returns them and
// computes its re-offer on a working copy with them applied (as Godot read the
// applied state).

import { gameLog } from '../../core/game-log.ts';
import { applyChanges, cloneValue } from '../../core/diff.ts';
import type { Change } from '../../core/diff.ts';
import { applyMortalWounds } from '../../damage/mortal-wounds.ts';
import { getAllWindowOffers } from '../../stratagems/offers.ts';
import type { HookEnv } from '../hooks.ts';
import { activePlayer, gint, gstr, isAlive, unit, unitDistanceInches, unitName, units } from '../common.ts';
import type { Dict } from '../common.ts';
import {
  DOCTRINES,
  DOCTRINE_LABELS,
  enemyHeads,
  friendlyHeads,
  groupHasKeyword,
  groupHasMeleeWeapons,
  groupPoints,
  groupUnion,
  cloneSharingStatic,
  isOnBattlefield,
  isSmArmy,
  nearestEnemyInches,
  sm11eLastStrategicAcumen,
  sm11eRecordStrategicAcumen,
} from '../astartes/common.ts';
import {
  DIVINATOR_RANGE_IN,
  F_ACUMEN,
  F_HOMER,
  F_HOMER_DONE,
  F_OPTICS_COVER,
  F_OPTICS_DET,
  F_PRESCIENCE,
  F_SCANNED,
  F_SHATTERED,
  F_SIGNUM,
  F_SUPPRESSED,
  F_UNIT_DOCTRINE,
  F_UNIT_DOCTRINE_EXPIRES,
  F_VEIL,
  FLUIDITY_FALL_BACK_IN,
  HAYWIRE_RANGE_IN,
  KW_AA,
  OPTICS_RANGE_IN,
  PH_CHARGE,
  PH_COMMAND,
  PH_FIGHT,
  PH_MOVEMENT,
  PH_SHOOTING,
  PX_PER_INCH,
  SID_PREFIX,
  SIGNUM_RANGE_IN,
  SPIRITUAL_RANGE_IN,
  TELEPATHIC_RANGE_IN,
  armyUseDiff,
  armyUsedInBattle,
  dist,
  display,
  engaged,
  gdStrArray,
  group,
  groupHolder,
  groupLabelOf,
  groupShocked,
  has,
  head,
  isMv,
  log,
  markBattleUseDiffs,
  phase,
  phaseKey,
  phaseUseDiff,
  psychicReady,
  psychicRoll,
  rollDice,
  round,
  roundUseDiff,
  sortedByDistance,
  stableSort,
  turnUseDiff,
  unitOptions,
  usedInBattle,
  usedThisPhase,
  usedThisRound,
  usedThisTurn,
  visible,
} from './abilities-b-core.ts';
import { autoFallBackDiffs, grantInsvDiffs, homerSpots } from './abilities-b-effects.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

/** window id -> slugs offered there (:1267). */
export const WINDOW_ABILITIES: { readonly [w: string]: readonly string[] } = {
  phase_start: ['teleport_homer', 'strategic_acumen', 'demi_company_commander', 'spiritual_leader', 'rampart', 'prescience', 'force_dome', 'telepathic_assault', 'haywire_mine', 'signum_array'],
  unit_selected_to_move: ['veil_of_time'],
  unit_ended_normal_move: ['prescience', 'force_dome'],
  unit_ended_advance_move: ['prescience', 'force_dome'],
  unit_selected_to_shoot: ['divinator_class_auspexes', 'special_issue_optics', 'haywire_mine', 'telepathic_assault', 'signum_array'],
  unit_has_shot: ['shattered_defences', 'suppression_fire', 'tactical_fluidity'],
  fight_phase_end: ['tactical_fluidity'],
};

/** :1278. */
export const EFFECT_TEXT: { readonly [slug: string]: string } = {
  teleport_homer: 'Start of the battle: set up this unit\'s Teleport Homer token on the battlefield. RAPID INGRESS on this unit set up wholly within 3" of it (and not within 8" of an enemy unit) is -1 CP; the token is then removed. An enemy unit ending a move within 1" removes it.',
  strategic_acumen: 'Your Command phase: select one combat doctrine to be active for this unit until the start of your next Command phase.',
  demi_company_commander: 'Once per turn: a friendly Captain used Strategic Acumen — the doctrine it selected is active for this unit until the start of your next Command phase.',
  spiritual_leader: 'Once per battle round: one friendly battle-shocked ADEPTUS ASTARTES unit within 6" of this model is no longer battle-shocked.',
  rampart: 'Once per battle (per army): this model has a 2+ invulnerable save until the end of the phase.',
  prescience: 'Psychic (level 2): psychic roll (D6; on a 1 this unit is battle-shocked). This unit has +1 Sv until the start of your next turn.',
  force_dome: 'Psychic (level 1): psychic roll (D6; on a 1 this unit is battle-shocked). This unit has a 4+ invulnerable save until the start of your next turn.',
  telepathic_assault: 'Psychic (level 1): psychic roll (D6; on a 1 this unit is battle-shocked). One visible enemy unit within 24" suffers 2D3 mortal wounds.',
  veil_of_time: 'Psychic (level 1): psychic roll (D6; on a 1 this unit is battle-shocked). This unit\'s advance roll is changed to a 6.',
  haywire_mine: 'Once per battle: one visible enemy unit within 6" — roll one D6: on a 2+ it suffers D3 mortal wounds (2D3 if it is a VEHICLE).',
  divinator_class_auspexes: 'Once per phase: one visible enemy unit within 18" of the Incursors is scanned — ranged attacks that target it can re-roll hit rolls of 1 (this phase).',
  special_issue_optics: 'This unit\'s ranged attacks have [IGNORES COVER]; or one enemy unit within 24" has +6" detection range until this unit has shot.',
  signum_array: 'One visible enemy unit within 18" cannot have the benefit of cover (this phase).',
  shattered_defences: 'One enemy MONSTER/VEHICLE unit hit by those attacks: friendly ADEPTUS ASTARTES ranged attacks that target it have +1 AP (this phase).',
  suppression_fire: 'One enemy unit hit by the Twin Macro-accelerator Cannon is suppressed until the start of your next turn: its attacks have -1 to hit.',
  tactical_fluidity: 'Once per battle round: this unengaged unit has shot — it can make a normal move of up to D6"; or, at the end of your opponent\'s Fight phase, this engaged unit can make a fall-back move of up to 6".',
};

/** Windows that can host several uses: re-offered after a use (:1299). */
export const REOFFER_WINDOWS: readonly string[] = ['phase_start'];
export const REOFFER_IF_ABILITY_LEFT: readonly string[] = ['unit_selected_to_shoot', 'unit_has_shot', 'unit_ended_normal_move', 'unit_ended_advance_move'];

export function handlesId(sid: string): boolean {
  return gstr(sid).startsWith(SID_PREFIX);
}

export function slugOf(sid: string): string {
  return gstr(sid).slice(SID_PREFIX.length);
}

export function sidOf(slug: string): string {
  return SID_PREFIX + slug;
}

/**
 * SMAbilitiesB.window_offers (:1303). Godot's `offers_suppressed` static (the ScenarioRunner
 * switch for scenarios that never answer the cards) is ctx.settings.offersSuppressed.
 */
export function windowOffers(env: HookEnv, player: number, windowId: string, ctx: Dict): Dict[] {
  const offers: Dict[] = [];
  if (env.ctx.settings.offersSuppressed || !isSmArmy(env.state, player)) return offers;
  for (const slug of WINDOW_ABILITIES[windowId] ?? []) {
    const targets = targetsFor(env, slug, player, windowId, dictOr(ctx));
    if (targets.length === 0) continue;
    offers.push({
      stratagem_id: sidOf(slug),
      name: display(slug),
      cp_cost: 0,
      cost_text: 'Ability',
      effect_text: EFFECT_TEXT[slug] ?? '',
      type: 'Datasheet ability',
      is_ability: true,
      targets,
    });
  }
  if (offers.length > 0) log(env, `window ${windowId} P${player} — ability offers ${gdStrArray(offers.map((o) => o.name))}`);
  return offers;
}

const PHASE_NAMES: { readonly [p: number]: string } = { [PH_COMMAND]: 'command', [PH_MOVEMENT]: 'movement', [PH_SHOOTING]: 'shooting', [PH_CHARGE]: 'charge', [PH_FIGHT]: 'fight' };

/**
 * SMAbilitiesB.phase_start_entries (:1328): players with a "start of the
 * phase" offer, active player first, never a player already queued in
 * `existing`. Godot skips networked games (NetworkManager.is_networked); the
 * engine has no network layer (Phase 6).
 */
export function phaseStartEntries(env: HookEnv, ph: number, existing: readonly unknown[] = []): Dict[] {
  const out: Dict[] = [];
  if (![PH_COMMAND, PH_MOVEMENT, PH_SHOOTING, PH_CHARGE, PH_FIGHT].includes(ph)) return out;
  const active = activePlayer(env.state);
  const phaseName = PHASE_NAMES[ph];
  for (const p of [active, active === 1 ? 2 : 1]) {
    let dup = false;
    for (const e of existing) if (gint(dictOr(e).player, 0) === p && gstr(dictOr(e).window_id ?? '') === 'phase_start') dup = true;
    if (dup) continue;
    if (windowOffers(env, p, 'phase_start', { phase: phaseName, window_id: 'phase_start' }).length > 0) out.push({ player: p, window_id: 'phase_start', ctx: { phase: phaseName } });
  }
  return out;
}

/** SWCommon.target_entry (the group label, then `extra` merged over it). */
function entry(env: HookEnv, unitId: string, extra: Dict = {}): Dict {
  return { unit_id: unitId, label: unitId !== '' ? groupLabelOf(env, unitId) : 'Use', ...extra };
}

/** SMAbilitiesB._holders (:1354): components of `player` carrying `slug`. */
function holders(env: HookEnv, player: number, slug: string, onBoard = true): string[] {
  const out: string[] = [];
  for (const uid of Object.keys(units(env.state))) {
    const u = unit(env.state, uid);
    if (gint(u.owner, 0) !== player || !has(env, u, slug) || !isAlive(u)) continue;
    if (onBoard && !isOnBattlefield(u)) continue;
    out.push(uid);
  }
  return out;
}

/** SMAbilitiesB._enemies_in_range (:1365). */
function enemiesInRange(env: HookEnv, fromId: string, player: number, rangeIn: number, needVisible = true): string[] {
  const out: string[] = [];
  for (const eid of enemyHeads(env.state, player)) {
    if (dist(env, fromId, eid) > rangeIn + 0.001) continue;
    if (needVisible && !visible(env, fromId, eid)) continue;
    out.push(eid);
  }
  return sortedByDistance(env, fromId, out);
}

/** SMAbilitiesB._ai_doctrine (:1376). */
function aiDoctrine(env: HookEnv, unitId: string): string {
  if (engaged(env, unitId)) return 'tactical';
  if (nearestEnemyInches(env.state, groupUnion(env.state, unitId)) <= 18.0 && groupHasMeleeWeapons(env, env.state, unitId)) return 'assault';
  return 'devastator';
}

function doctrineVariants(env: HookEnv, unitId: string): Dict {
  return { require_variant: true, variants: DOCTRINES.map((d) => ({ id: d, label: DOCTRINE_LABELS[d], cp_cost: 0 })), ai_variant: aiDoctrine(env, unitId) };
}

/** SMAbilitiesB._targets (:1389). */
export function targetsFor(env: HookEnv, slug: string, player: number, windowId: string, ctx: Dict): Dict[] {
  const out: Dict[] = [];
  const s = env.state;
  const ph = phase(env);
  const ownTurn = activePlayer(s) === player;
  const ctxUnit = gstr(ctx.unit_id ?? '');
  switch (slug) {
    case 'teleport_homer': {
      if (windowId !== 'phase_start' || round(env) !== 1) return out;
      const spots = homerSpots(env);
      if (spots.length === 0) return out;
      for (const hid of holders(env, player, slug, false)) {
        const hf = dictOr(unit(s, hid).flags);
        if (Boolean(hf[F_HOMER_DONE] ?? false) || usedInBattle(env, hid, slug)) continue;
        const opts = spots.map((sp) => ({ id: gstr(sp.id), label: gstr(sp.label) }));
        out.push(entry(env, hid, { label: unitName(s, hid), holder: hid, secondary: { kind: 'objective', prompt: `Teleport Homer: where is ${unitName(s, hid)}'s token set up?`, options: opts } }));
      }
      break;
    }
    case 'strategic_acumen': {
      if (windowId !== 'phase_start' || ph !== PH_COMMAND || !ownTurn) return out;
      for (const hid of holders(env, player, slug)) {
        if (usedThisPhase(env, hid, slug)) continue;
        out.push({ ...entry(env, head(env, hid), { holder: hid, label: groupLabelOf(env, hid) }), ...doctrineVariants(env, hid) });
      }
      break;
    }
    case 'demi_company_commander': {
      if (windowId !== 'phase_start' || ph !== PH_COMMAND || !ownTurn) return out;
      const last = sm11eLastStrategicAcumen(s, player);
      if (Object.keys(last).length === 0 || gstr(last.phase_key ?? '') !== phaseKey(env)) return out;
      for (const hid of holders(env, player, slug)) {
        if (usedThisTurn(env, hid, slug)) continue;
        if (head(env, hid) === head(env, gstr(last.captain ?? ''))) continue; // already in the Captain's unit
        out.push(entry(env, head(env, hid), { holder: hid, label: `${groupLabelOf(env, hid)} — ${DOCTRINE_LABELS[gstr(last.doctrine ?? '')] ?? ''}` }));
      }
      break;
    }
    case 'spiritual_leader': {
      if (windowId !== 'phase_start') return out;
      for (const hid of holders(env, player, slug)) {
        if (usedThisRound(env, hid, slug)) continue;
        const cands: string[] = [];
        for (const fid of friendlyHeads(s, player)) {
          if (!groupShocked(env, fid) || !groupHasKeyword(s, fid, KW_AA)) continue;
          if (head(env, fid) === head(env, hid) || unitDistanceInches(unit(s, hid), groupUnion(s, fid)) <= SPIRITUAL_RANGE_IN + 0.001) cands.push(fid);
        }
        if (cands.length === 0) continue;
        out.push(entry(env, head(env, hid), { holder: hid, label: unitName(s, hid), secondary: unitOptions(env, cands, `Spiritual Leader: select one friendly battle-shocked ADEPTUS ASTARTES unit within 6" of ${unitName(s, hid)}`) }));
      }
      break;
    }
    case 'rampart': {
      if (windowId !== 'phase_start' || armyUsedInBattle(env, player, slug)) return out;
      for (const hid of holders(env, player, slug)) out.push(entry(env, head(env, hid), { holder: hid, label: unitName(s, hid) }));
      break;
    }
    case 'prescience':
    case 'force_dome': {
      if (!ownTurn || ph !== PH_MOVEMENT) return out;
      for (const hid of holders(env, player, slug)) {
        if (windowId !== 'phase_start' && head(env, hid) !== head(env, ctxUnit)) continue;
        if (!psychicReady(env, hid, slug)) continue;
        out.push(entry(env, head(env, hid), { holder: hid, label: groupLabelOf(env, hid) }));
      }
      break;
    }
    case 'telepathic_assault': {
      if (!ownTurn || ph !== PH_SHOOTING) return out;
      for (const hid of holders(env, player, slug)) {
        if (windowId === 'unit_selected_to_shoot' && head(env, hid) !== head(env, ctxUnit)) continue;
        if (!psychicReady(env, hid, slug)) continue;
        const cands = enemiesInRange(env, hid, player, TELEPATHIC_RANGE_IN);
        if (cands.length === 0) continue;
        out.push(entry(env, head(env, hid), { holder: hid, label: groupLabelOf(env, hid), secondary: unitOptions(env, cands, 'Telepathic Assault: select one visible enemy unit within 24" (2D3 mortal wounds)') }));
      }
      break;
    }
    case 'veil_of_time': {
      if (windowId !== 'unit_selected_to_move' || !ownTurn || ph !== PH_MOVEMENT) return out;
      if (gstr(ctx.move_type ?? '') !== 'advance') return out;
      const mover = ctxUnit;
      const hid = mover !== '' ? groupHolder(env, mover, slug) : '';
      if (hid === '' || gint(unit(s, hid).owner, 0) !== player || !psychicReady(env, hid, slug)) return out;
      out.push(entry(env, head(env, mover), { holder: hid, label: groupLabelOf(env, hid) }));
      break;
    }
    case 'haywire_mine': {
      if (!ownTurn || ph !== PH_SHOOTING) return out;
      for (const hid of holders(env, player, slug)) {
        if (windowId === 'unit_selected_to_shoot' && head(env, hid) !== head(env, ctxUnit)) continue;
        if (usedInBattle(env, hid, slug)) continue;
        const cands = enemiesInRange(env, hid, player, HAYWIRE_RANGE_IN);
        if (cands.length === 0) continue;
        stableSort(cands, (a, b) => Number(groupHasKeyword(s, a, 'VEHICLE')) > Number(groupHasKeyword(s, b, 'VEHICLE')));
        out.push(entry(env, head(env, hid), { holder: hid, secondary: unitOptions(env, cands, 'Haywire Mine: select one visible enemy unit within 6" (2D3 mortal wounds vs a VEHICLE)') }));
      }
      break;
    }
    case 'divinator_class_auspexes': {
      if (windowId !== 'unit_selected_to_shoot' || !ownTurn || ph !== PH_SHOOTING) return out;
      const shooter = ctxUnit;
      if (shooter === '' || !groupHasKeyword(s, shooter, KW_AA) || gint(unit(s, shooter).owner, 0) !== player) return out;
      for (const hid of holders(env, player, slug)) {
        if (usedThisPhase(env, hid, slug)) continue;
        const cands = enemiesInRange(env, hid, player, DIVINATOR_RANGE_IN);
        if (cands.length === 0) continue;
        out.push(entry(env, head(env, shooter), {
          holder: hid,
          label: `${groupLabelOf(env, shooter)} (scan by ${unitName(s, hid)})`,
          secondary: unitOptions(env, cands, `Divinator-class Auspexes: select one visible enemy unit within 18" of ${unitName(s, hid)} to be scanned`),
        }));
      }
      break;
    }
    case 'special_issue_optics': {
      if (windowId !== 'unit_selected_to_shoot' || !ownTurn || ph !== PH_SHOOTING) return out;
      const shooter2 = ctxUnit;
      const hid2 = shooter2 !== '' ? groupHolder(env, shooter2, slug) : '';
      if (hid2 === '' || usedThisPhase(env, hid2, slug)) return out;
      // Two entries on the same unit (one per option): only the detection option asks for an enemy unit.
      out.push(entry(env, head(env, shooter2), { holder: hid2, label: groupLabelOf(env, hid2), require_variant: true, ai_variant: 'cover', variants: [{ id: 'cover', label: '[IGNORES COVER]', cp_cost: 0 }] }));
      const detCands = enemiesInRange(env, hid2, player, OPTICS_RANGE_IN, false);
      if (detCands.length > 0) {
        out.push(entry(env, head(env, shooter2), {
          holder: hid2,
          label: groupLabelOf(env, hid2),
          require_variant: true,
          ai_variant: 'detection',
          variants: [{ id: 'detection', label: '+6" detection range on an enemy unit', cp_cost: 0 }],
          secondary: unitOptions(env, detCands, 'Special-issue Optics: select one enemy unit within 24" — +6" detection range until this unit has shot'),
        }));
      }
      break;
    }
    case 'signum_array': {
      if (!ownTurn || ph !== PH_SHOOTING) return out;
      for (const hid of holders(env, player, slug)) {
        if (windowId === 'unit_selected_to_shoot' && head(env, hid) !== head(env, ctxUnit)) continue;
        if (usedThisPhase(env, hid, slug)) continue;
        const cands = enemiesInRange(env, hid, player, SIGNUM_RANGE_IN);
        if (cands.length === 0) continue;
        out.push(entry(env, head(env, hid), { holder: hid, label: groupLabelOf(env, hid), secondary: unitOptions(env, cands, 'Signum Array: select one visible enemy unit within 18" — it cannot have the benefit of cover') }));
      }
      break;
    }
    case 'shattered_defences':
    case 'suppression_fire': {
      if (windowId !== 'unit_has_shot' || !ownTurn || ph !== PH_SHOOTING) return out;
      const sh = ctxUnit;
      const hid3 = sh !== '' ? groupHolder(env, sh, slug) : '';
      if (hid3 === '' || usedThisPhase(env, hid3, slug)) return out;
      let hitIds: unknown[] = Array.isArray(ctx.hit_unit_ids) ? ctx.hit_unit_ids : [];
      if (slug === 'suppression_fire') {
        const byW = dictOr(ctx.hit_by_weapon);
        if (Object.keys(byW).length > 0) {
          hitIds = [];
          for (const wk of Object.keys(byW)) {
            if (wk.toLowerCase().replaceAll('_', ' ').replaceAll('-', ' ').includes('macro accelerator')) {
              for (const t of byW[wk] ?? []) if (!hitIds.includes(t)) hitIds.push(t);
            }
          }
        }
      }
      const cands: string[] = [];
      for (const tid of hitIds) {
        const h = head(env, gstr(tid));
        const hu = unit(s, h);
        if (gint(hu.owner, 0) === player || !isAlive(hu) || cands.includes(h)) continue;
        if (slug === 'shattered_defences' && !isMv(env, h)) continue;
        cands.push(h);
      }
      if (cands.length === 0) return out;
      stableSort(cands, (a, b) => groupPoints(s, a) > groupPoints(s, b));
      const prompt = slug === 'shattered_defences' ? `${display(slug)}: select one enemy unit hit by those attacks` : 'Suppression Fire: select one enemy unit hit by the Twin Macro-accelerator Cannon — it is suppressed';
      out.push(entry(env, head(env, sh), { holder: hid3, label: groupLabelOf(env, hid3), secondary: unitOptions(env, cands, prompt) }));
      break;
    }
    case 'tactical_fluidity': {
      if (windowId === 'unit_has_shot') {
        if (!ownTurn || ph !== PH_SHOOTING) return out;
        const sh2 = ctxUnit;
        const hid4 = sh2 !== '' ? groupHolder(env, sh2, slug) : '';
        if (hid4 === '' || usedThisRound(env, hid4, slug) || engaged(env, hid4)) return out;
        out.push(entry(env, head(env, sh2), { holder: hid4, label: `${groupLabelOf(env, hid4)} — normal move up to D6"` }));
      } else if (windowId === 'fight_phase_end') {
        if (ownTurn || ph !== PH_FIGHT) return out;
        for (const hid of holders(env, player, slug)) {
          if (usedThisRound(env, hid, slug) || !engaged(env, hid)) continue;
          out.push(entry(env, head(env, hid), { holder: hid, label: `${groupLabelOf(env, hid)} — fall-back move up to 6"` }));
        }
      }
      break;
    }
  }
  return out;
}

/** SMAbilitiesB.can_use (:1589): StratagemManager.can_use_stratagem for an ability card. */
export function canUse(env: HookEnv, player: number, sid: string, targetUnitId: string, context: Dict): Dict {
  const slug = slugOf(sid);
  for (const t of targetsFor(env, slug, player, gstr(dictOr(context).window_id ?? ''), dictOr(context))) {
    if (gstr(t.unit_id ?? '') === targetUnitId) return { can_use: true, reason: '' };
  }
  return { can_use: false, reason: `${display(slug)} cannot be used on ${unitName(env.state, targetUnitId)} now` };
}

/**
 * SMAbilitiesB.use (:1597): USE_WINDOW_STRATAGEM on an ability. Returns
 * {success, diffs, stratagem_name, cp_cost, followup?}.
 */
export function use(env: HookEnv, player: number, sid: string, targetUnitId: string, contextIn: Dict): Dict {
  const context = dictOr(contextIn);
  const slug = slugOf(sid);
  const windowId = gstr(context.window_id ?? '');
  const variant = gstr(context.variant_id ?? '');
  let chosen: Dict = {};
  for (const t of targetsFor(env, slug, player, windowId, context)) {
    if (gstr(t.unit_id ?? '') !== targetUnitId) continue;
    // Several entries on one unit (Special-issue Optics): the one offering the chosen option.
    if (Object.keys(chosen).length === 0 || ((t.variants ?? []) as Dict[]).some((v) => gstr(v.id ?? '') === variant)) chosen = t;
  }
  if (Object.keys(chosen).length === 0) return { success: false, error: `${display(slug)} cannot be used on ${unitName(env.state, targetUnitId)} now`, diffs: [] };
  if (Boolean(chosen.require_variant ?? false)) {
    if (!((chosen.variants ?? []) as Dict[]).some((v) => gstr(v.id ?? '') === variant)) return { success: false, error: `${display(slug)} needs one of its options`, diffs: [] };
  }
  const secondary = gstr(context.secondary_id ?? '');
  if (Object.hasOwn(chosen, 'secondary')) {
    if (!((dictOr(chosen.secondary).options ?? []) as Dict[]).some((o) => gstr(o.id ?? '') === secondary)) return { success: false, error: `${display(slug)} needs a valid target`, diffs: [] };
  }
  const holder = gstr(chosen.holder ?? targetUnitId);
  const res = applyAbility(env, slug, player, targetUnitId, holder, secondary, variant, context);
  const diffs: Change[] = res.diffs;
  // Godot: GameState.apply_state_changes(diffs) here; the re-offer below reads the applied state.
  const work = cloneSharingStatic(env.state);
  if (diffs.length > 0) applyChanges(work, diffs);
  const we: HookEnv = { ctx: env.ctx, state: work };
  const logText = gstr(res.log ?? '');
  if (logText !== '') {
    log(env, logText);
    gameLog(env.ctx, player, logText);
  }
  const out: Dict = { success: true, diffs, stratagem_name: display(slug), cp_cost: 0 };
  let followup: Dict = dictOr(res.followup);
  if (Object.keys(followup).length === 0 && (REOFFER_WINDOWS.includes(windowId) || REOFFER_IF_ABILITY_LEFT.includes(windowId))) {
    const wctx: Dict = cloneValue(context);
    for (const k of ['secondary_id', 'variant_id', 'variant_label']) delete wctx[k];
    let left: Dict[] = windowOffers(we, player, windowId, wctx);
    if (REOFFER_WINDOWS.includes(windowId) && left.length === 0) left = getAllWindowOffers(env.ctx, work, player, windowId, wctx) as Dict[];
    if (left.length > 0) followup = { type: 'ork11e_reoffer', player, window_id: windowId, ctx: wctx };
  }
  if (Object.keys(followup).length > 0) out.followup = followup;
  return out;
}

/**
 * SMAbilitiesB._mortal_wounds (:1656): the bodyguard first, spilling to the
 * Attached unit's characters (RulesEngine.apply_mortal_wounds per component on
 * a fresh snapshot; FNP rolls only for the first, as Godot passes make_rng()
 * only then).
 */
function mortalWounds(env: HookEnv, unitId: string, mw: number): { diffs: Change[]; casualties: number } {
  const out: { diffs: Change[]; casualties: number } = { diffs: [], casualties: 0 };
  if (mw <= 0) return out;
  let remaining = mw;
  let first = true;
  for (const gid of group(env, head(env, unitId))) {
    if (remaining <= 0) break;
    const u = unit(env.state, gid);
    if (Object.keys(u).length === 0 || !isAlive(u)) continue;
    let pool = 0;
    for (const m of u.models ?? []) if (m.alive ?? true) pool += gint(Object.hasOwn(m, 'current_wounds') ? m.current_wounds : (m.wounds ?? 1), 1);
    const board = cloneSharingStatic(env.state);
    const res = applyMortalWounds({ ctx: env.ctx, state: board }, gid, remaining, board, first ? env.ctx.seeds.make() : null);
    first = false;
    out.diffs.push(...res.diffs);
    out.casualties += gint(res.casualties, 0);
    remaining = Math.max(0, gint(res.wounds_applied, 0) - pool);
  }
  return out;
}

function setDoctrineDiffs(env: HookEnv, unitId: string, doctrine: string, player: number): Change[] {
  const diffs: Change[] = [];
  for (const gid of group(env, unitId)) {
    diffs.push({ op: 'set', path: `units.${gid}.flags.${F_UNIT_DOCTRINE}`, value: doctrine } as Change);
    diffs.push({ op: 'set', path: `units.${gid}.flags.${F_UNIT_DOCTRINE_EXPIRES}`, value: player } as Change);
    diffs.push({ op: 'set', path: `units.${gid}.flags.${F_ACUMEN}`, value: player } as Change);
  }
  return diffs;
}

const setFlags = (ids: readonly string[], flag: string, value: unknown): Change[] => ids.map((uid) => ({ op: 'set', path: `units.${uid}.flags.${flag}`, value }) as Change);

/** GDScript roundi (half away from zero). */
const roundi = (v: number): number => (v < 0 ? -Math.round(-v) : Math.round(v));

/** SMAbilitiesB._apply (:1689): {diffs, log, followup?}. */
function applyAbility(env: HookEnv, slug: string, player: number, uid: string, holder: string, secondary: string, variant: string, ctx: Dict): { diffs: Change[]; log?: string; followup?: Dict } {
  const s = env.state;
  const name = groupLabelOf(env, uid);
  switch (slug) {
    case 'teleport_homer': {
      const spot = homerSpots(env).find((sp) => gstr(sp.id) === secondary);
      if (spot === undefined) return { diffs: [] };
      const diffs = [...setFlags([holder], F_HOMER, { x: Number(spot.x), y: Number(spot.y), label: gstr(spot.label) }), ...setFlags([holder], F_HOMER_DONE, true)];
      return { diffs, log: `Teleport Homer: ${unitName(s, holder)}'s token is set up ${gstr(spot.label).toLowerCase()} (${roundi(Number(spot.x) / PX_PER_INCH)}", ${roundi(Number(spot.y) / PX_PER_INCH)}") — RAPID INGRESS within 3" of it is -1 CP` };
    }
    case 'strategic_acumen': {
      const diffs = setDoctrineDiffs(env, uid, variant, player);
      diffs.push(phaseUseDiff(env, holder, slug));
      diffs.push(sm11eRecordStrategicAcumen(player, holder, variant, phaseKey(env)));
      return { diffs, log: `Strategic Acumen (${unitName(s, holder)}): ${DOCTRINE_LABELS[variant] ?? variant} is active for ${name} until the start of your next Command phase` };
    }
    case 'demi_company_commander': {
      const last = sm11eLastStrategicAcumen(s, player);
      const d = gstr(last.doctrine ?? '');
      const diffs = setDoctrineDiffs(env, uid, d, player);
      diffs.push(turnUseDiff(env, holder, slug));
      return { diffs, log: `Demi-company Commander (${unitName(s, holder)}): ${DOCTRINE_LABELS[d] ?? d} (selected by ${unitName(s, gstr(last.captain ?? ''))}'s Strategic Acumen) is active for ${name} until the start of your next Command phase` };
    }
    case 'spiritual_leader': {
      const diffs: Change[] = group(env, secondary).map((gid) => ({ op: 'set', path: `units.${gid}.flags.battle_shocked`, value: false }) as Change);
      diffs.push(roundUseDiff(env, holder, slug));
      return { diffs, log: `Spiritual Leader (${unitName(s, holder)}): ${groupLabelOf(env, secondary)} is no longer battle-shocked` };
    }
    case 'rampart': {
      const diffs = grantInsvDiffs(env, [holder], 2, slug, player, 'phase');
      diffs.push(armyUseDiff(env, player, slug));
      return { diffs, log: `Rampart: ${unitName(s, holder)} has a 2+ invulnerable save until the end of the phase (once per battle)` };
    }
    case 'prescience': {
      const pr = psychicRoll(env, holder, slug);
      const diffs = pr.diffs;
      for (const gid of group(env, holder)) {
        const gu = unit(s, gid);
        const cur = gint(dictOr(dictOr(gu.meta).stats).save ?? 7, 7);
        const pre = dictOr(gu.flags)[F_PRESCIENCE];
        const prev = isDict(pre) ? gint(pre.prev ?? cur, cur) : cur;
        diffs.push({ op: 'set', path: `units.${gid}.flags.${F_PRESCIENCE}`, value: { player, prev } } as Change);
        diffs.push({ op: 'set', path: `units.${gid}.meta.stats.save`, value: Math.max(2, prev - 1) } as Change);
      }
      return { diffs, log: `Prescience (${unitName(s, holder)}): ${pr.note} — ${name} has +1 Sv until the start of your next turn` };
    }
    case 'force_dome': {
      const pr = psychicRoll(env, holder, slug);
      const diffs = [...pr.diffs, ...grantInsvDiffs(env, group(env, holder), 4, slug, player, 'next_turn')];
      return { diffs, log: `Force Dome (${unitName(s, holder)}): ${pr.note} — ${name} has a 4+ invulnerable save until the start of your next turn` };
    }
    case 'telepathic_assault': {
      const pr = psychicRoll(env, holder, slug);
      // Godot applied the psychic diffs to GameState here and returned only the
      // mortal-wound diffs (GODOT DEFECT Z5-B1, not copyable: the engine's hooks
      // cannot apply, so both are returned; the final state is the same).
      const work = cloneSharingStatic(s);
      if (pr.diffs.length > 0) applyChanges(work, pr.diffs);
      const we: HookEnv = { ctx: env.ctx, state: work };
      const dice = rollDice(env, 2, 3);
      const mw = dice[0] + dice[1];
      const res = mortalWounds(we, secondary, mw);
      return { diffs: [...pr.diffs, ...res.diffs], log: `Telepathic Assault (${unitName(s, holder)}): ${pr.note} — ${groupLabelOf(env, secondary)} suffers 2D3 ${gdStrArray(dice)} = ${mw} mortal wound(s) (${res.casualties} model(s) destroyed)` };
    }
    case 'veil_of_time': {
      const pr = psychicRoll(env, holder, slug);
      const diffs = [...pr.diffs, ...setFlags(group(env, holder), F_VEIL, phaseKey(env))];
      return { diffs, log: `Veil of Time (${unitName(s, holder)}): ${pr.note} — ${name}'s advance roll is changed to a 6` };
    }
    case 'haywire_mine': {
      // Godot marked the UnitAbilityManager ledger in place first (not in the result diffs).
      const mark = markBattleUseDiffs(env, holder, slug);
      const roll = rollDice(env, 1)[0];
      if (roll < 2) return { diffs: mark, log: `Haywire Mine: ${name} rolls ${roll} — no effect on ${groupLabelOf(env, secondary)}` };
      const vehicle = groupHasKeyword(s, secondary, 'VEHICLE');
      const dice = rollDice(env, vehicle ? 2 : 1, 3);
      let mw = 0;
      for (const d of dice) mw += d;
      const res = mortalWounds(env, secondary, mw);
      return { diffs: [...mark, ...res.diffs], log: `Haywire Mine: ${name} rolls ${roll} — ${groupLabelOf(env, secondary)} suffers ${vehicle ? `2D3 ${gdStrArray(dice)}` : `D3 ${gdStrArray(dice)}`} = ${mw} mortal wound(s) (${res.casualties} model(s) destroyed)` };
    }
    case 'divinator_class_auspexes': {
      const diffs = [...setFlags(group(env, secondary), F_SCANNED, { player, source: holder }), phaseUseDiff(env, holder, slug)];
      return { diffs, log: `Divinator-class Auspexes (${unitName(s, holder)}): ${groupLabelOf(env, secondary)} is scanned — ranged attacks that target it can re-roll hit rolls of 1 this phase` };
    }
    case 'special_issue_optics': {
      const diffs: Change[] = [phaseUseDiff(env, holder, slug)];
      if (variant === 'detection') {
        diffs.push(...setFlags(group(env, secondary), F_OPTICS_DET, { by: head(env, holder) }));
        return { diffs, log: `Special-issue Optics and Ammunition (${unitName(s, holder)}): ${groupLabelOf(env, secondary)} has +6" detection range until ${unitName(s, holder)} has shot` };
      }
      diffs.push(...setFlags(group(env, holder), F_OPTICS_COVER, true));
      return { diffs, log: `Special-issue Optics and Ammunition (${unitName(s, holder)}): this unit's ranged attacks have [IGNORES COVER]` };
    }
    case 'signum_array': {
      const diffs = [...setFlags(group(env, secondary), F_SIGNUM, { player }), phaseUseDiff(env, holder, slug)];
      return { diffs, log: `Signum Array (${unitName(s, holder)}): ${groupLabelOf(env, secondary)} cannot have the benefit of cover this phase` };
    }
    case 'shattered_defences': {
      const diffs = [...setFlags(group(env, secondary), F_SHATTERED, { player }), phaseUseDiff(env, holder, slug)];
      return { diffs, log: `Shattered Defences (${unitName(s, holder)}): friendly ADEPTUS ASTARTES ranged attacks that target ${groupLabelOf(env, secondary)} have +1 AP this phase` };
    }
    case 'suppression_fire': {
      const diffs = [...setFlags(group(env, secondary), F_SUPPRESSED, { player, source: 'Suppression Fire' }), phaseUseDiff(env, holder, slug)];
      return { diffs, log: `Suppression Fire (${unitName(s, holder)}): ${groupLabelOf(env, secondary)} is suppressed (-1 to hit) until the start of your next turn` };
    }
    case 'tactical_fluidity': {
      if (gstr(ctx.window_id ?? '') === 'fight_phase_end') {
        const fb = autoFallBackDiffs(env, holder, FLUIDITY_FALL_BACK_IN);
        const diffs = [...fb.diffs, roundUseDiff(env, holder, slug)];
        if (fb.moved <= 0.0) return { diffs, log: `Tactical Fluidity: ${name} found no legal fall-back move (it stays engaged)` };
        return { diffs, log: `Tactical Fluidity: ${name} makes a fall-back move of ${fb.moved.toFixed(1)}" (straight away from the engaged enemy units)` };
      }
      const r = rollDice(env, 1)[0];
      return {
        diffs: [roundUseDiff(env, holder, slug)],
        followup: { type: 'reactive_normal_move', unit_id: head(env, uid), max_inches: r, source: 'Tactical Fluidity' },
        log: `Tactical Fluidity: ${name} rolls D6 = ${r} — normal move of up to ${r}"`,
      };
    }
  }
  return { diffs: [] };
}

// ===========================================================================
// AI (:1806) — synchronous scores (AIDecisionMaker.decide_window_stratagem)
// ===========================================================================

export function aiScore(env: HookEnv, player: number, sid: string, targetUnitId: string, _windowId: string, _ctx: Dict): number {
  const slug = slugOf(sid);
  switch (slug) {
    case 'spiritual_leader':
    case 'haywire_mine':
    case 'telepathic_assault':
    case 'shattered_defences':
    case 'suppression_fire':
      return 3.0;
    case 'strategic_acumen':
    case 'demi_company_commander':
    case 'divinator_class_auspexes':
    case 'special_issue_optics':
    case 'signum_array':
      return 2.0;
    case 'prescience':
    case 'force_dome':
      // Only worth a psychic roll when the enemy can reach this unit soon.
      return nearestEnemyInches(env.state, groupUnion(env.state, targetUnitId)) <= 24.0 ? 2.0 : 0.0;
    case 'veil_of_time':
      return 1.5;
    case 'rampart':
      return phase(env) === PH_FIGHT && activePlayer(env.state) !== player && engaged(env, targetUnitId) ? 2.5 : 0.0;
    case 'teleport_homer':
    case 'tactical_fluidity':
      return 0.0; // placement / repositioning is a plan-level decision
  }
  return 0.0;
}

