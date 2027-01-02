// The melee attack assignment dialog (Godot 40k/dialogs/AttackAssignmentDialog.gd): its model, ported
// line for line, without the Godot widgets. One dialog assigns the attacks of the whole ATTACHED unit
// (19.03): the eligible models are split into loadout SECTIONS (models carrying the same melee weapons,
// per component unit), each picks ONE weapon (or is Split between weapons / targets) and a target it is
// engaged with (11e "Select Targets": each target must be engaged with the model that has that weapon).
// The dialog opens on the "Best Weapons" plan (best weapon per section, spread across the engaged units
// so no target is drowned in more damage than it has wounds); "All to Target" points every section at
// the selected target, clamping a section that cannot reach it to what it can (with a redirect note);
// the assignments resolve in an order the attacker sets (04.03 / 05.04, ▲▼); "Fight!" confirms
// (_on_confirmed: Extra Attacks weapons auto-added per carrying component) and FightController sends
// one BATCH_FIGHT_ACTIONS {ASSIGN_ATTACKS × n, CONFIRM_AND_RESOLVE_ATTACKS, ROLL_DICE}; "◀ Back"
// sends CANCEL_FIGHTER_SELECTION; with no target, "End Fight (No Targets)" sends SKIP_UNIT.
//
// Pure: reads the state (never writes it). The board renders it (attackDialogHtml) and keeps one
// instance per activation. Not ported: the controller (pad) navigation and the window layout sizing.
import type { EngineContext } from '@w40k/engine/engine';
import { godotDefect } from '@w40k/engine/engine';
import { gdFormat } from '@w40k/engine/compat';
import { attachedUnitComponentIds, generateWeaponId } from '@w40k/engine/data';
import { getMeleeWeaponSwingers, meleeCleavePreview, unitHasMeleeWeapon } from '@w40k/engine/attack';
import { weaponDataHasExtraAttacks } from '@w40k/engine/weapons';
import { attachedUnitModels } from '@w40k/engine/rules';
import { eligibleMeleeModelIndices, modelsEngagedWithTarget } from '@w40k/engine/rules/fight';
import { getUnitFnp } from '@w40k/engine/damage';
import { fightMeleeTargetsForComponent } from '@w40k/engine/phases/fight';
import { modelDistanceInches } from '@w40k/engine/rules/transports';
import { engagementRangeInches } from '@w40k/engine/geometry';
import { previewEnv } from '@w40k/engine/preview/shooting';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, units, weapons)
type Dict = { [key: string]: any };

/** Godot Dictionary.get(key, default): the default only when the key is absent. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Godot-shaped JSON values
const gget = (d: unknown, k: string, def: unknown): any => (d !== null && typeof d === 'object' && Object.prototype.hasOwnProperty.call(d, k) ? (d as Dict)[k] : def);
const gstr = (v: unknown): string => (v === null || v === undefined ? '<null>' : String(v));

export const ORDER_TOOLTIP = 'Weapons resolve top to bottom (11e 04.03). Damage does not carry between models (05.04), so a big-damage profile is wasted if it lands on a model that is already nearly dead — swing it while the target is fresh, and let the chip attacks finish off whatever it wounded.';

/** "<unit_id>#<model index>" (_mk / _mk_unit / _mk_index). */
const mk = (ownerId: string, modelIndex: number): string => `${ownerId}#${modelIndex}`;
export const mkUnit = (key: string): string => {
  const sep = key.lastIndexOf('#');
  return sep > 0 ? key.substring(0, sep) : key;
};
export const mkIndex = (key: string): string => {
  const sep = key.lastIndexOf('#');
  return sep > 0 ? key.substring(sep + 1) : key;
};

/** One line of a section's plan. */
export interface AadLine {
  weapon: string;
  count: number;
  target: string;
}

/** A loadout section (_groups entry, widget fields dropped). */
export interface AadGroup {
  key: string;
  owner: string;
  weapons: string[];
  models: string[];
  labels: string[];
  label: string;
  split: boolean;
  lines: AadLine[];
  /** the targets every model of the section is itself engaged with (GODOT DEFECT FIGHT-MODEL-TARGET fixed); absent: the component's */
  reach?: string[];
}

/** One attack assignment (attacker = the component unit, models = its model indices as strings). */
export interface AadAssignment {
  attacker: string;
  weapon: string;
  target: string;
  models?: string[];
}

// ── static damage model (AttackAssignmentDialog.damage_breakdown and helpers) ─────────────────

const isValidInt = (s: string): boolean => /^[+-]?\d+$/.test(s);
const isValidFloat = (s: string): boolean => /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(s);
/** GDScript round(): half away from zero. */
const gdRoundHalfAway = (x: number): number => Math.sign(x) * Math.round(Math.abs(x));
const clampf = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/** _parse_stat_int */
export function parseStatInt(raw: string): number {
  let s = raw.trim();
  if (s === '') return 4;
  if (s === 'S' || s === 'U' || s === 'User') return 4;
  if (s.endsWith('+')) s = s.substring(0, s.length - 1);
  if (isValidInt(s)) return Number.parseInt(s, 10);
  if (isValidFloat(s)) return gdRoundHalfAway(Number.parseFloat(s));
  return 4;
}

/** _average_dice_notation: "D6+1" -> 4.5, "2D3" -> 4, "3" -> 3. */
export function averageDiceNotation(raw: string): number {
  let s = raw.trim().toUpperCase().replaceAll(' ', '');
  if (s === '') return 1.0;
  if (isValidInt(s)) return Number.parseInt(s, 10);
  const plusIdx = s.indexOf('+');
  let bonus = 0.0;
  if (plusIdx >= 0) {
    const after = s.substring(plusIdx + 1);
    if (isValidInt(after)) bonus = Number.parseInt(after, 10);
    s = s.substring(0, plusIdx);
  }
  const dIdx = s.indexOf('D');
  if (dIdx < 0) return 1.0 + bonus;
  const nStr = s.substring(0, dIdx);
  const xStr = s.substring(dIdx + 1);
  const n = isValidInt(nStr) ? Number.parseInt(nStr, 10) : 1;
  const x = isValidInt(xStr) ? Number.parseInt(xStr, 10) : 6;
  return (n * (x + 1.0)) / 2.0 + bonus;
}

/** _wound_threshold */
export function woundThreshold(s: number, t: number): number {
  if (s >= t * 2) return 2;
  if (s > t) return 3;
  if (s === t) return 4;
  if (s * 2 <= t) return 6;
  return 5;
}

const UNMODELLED_ABILITIES: { [id: string]: string } = {
  sustained_hits: 'Sustained Hits',
  lethal_hits: 'Lethal Hits',
  devastating_wounds: 'Devastating Wounds',
  twin_linked: 'Twin-linked',
  anti: 'Anti-X',
  lance: 'Lance',
  melta: 'Melta',
  blast: 'Blast',
};

/**
 * AttackAssignmentDialog.damage_breakdown: the expected hit -> wound -> save -> damage chain of
 * `swingingModels` models with `weapon` against `targetUnit` (no re-rolls / modifiers / abilities),
 * and how much of it can land (wounds left in the target's pool). {} when either is missing.
 */
export function damageBreakdown(weapon: Dict, targetUnit: Dict, swingingModels: number, fnpOverride = -1, poolModels: Dict[] = [], cleave = 0): Dict {
  if (!weapon || Object.keys(weapon).length === 0 || !targetUnit || Object.keys(targetUnit).length === 0) return {};
  const stats: Dict = gget(gget(targetUnit, 'meta', {}), 'stats', {});
  const models = Math.max(1, swingingModels);
  const attacksStr = gstr(gget(weapon, 'attacks', '1'));
  const attacksAvg = averageDiceNotation(attacksStr);
  const totalAttacks = attacksAvg * models + cleave;
  const skillInt = parseStatInt(gstr(gget(weapon, 'skill', gget(weapon, 'weapon_skill', gget(weapon, 'ws', gget(weapon, 'bs', '4'))))));
  const pHit = clampf((7 - skillInt) / 6.0, 1.0 / 6.0, 5.0 / 6.0);
  const expectedHits = totalAttacks * pHit;
  const strengthInt = parseStatInt(gstr(gget(weapon, 'strength', '4')));
  const targetT = Math.max(1, parseStatInt(gstr(gget(stats, 'toughness', 4))));
  const woundNeed = woundThreshold(strengthInt, targetT);
  const pWound = (7 - woundNeed) / 6.0;
  const expectedWounds = expectedHits * pWound;
  const apInt = parseStatInt(gstr(gget(weapon, 'ap', '0')));
  const apPenalty = Math.abs(apInt);
  let targetSave = parseStatInt(gstr(gget(stats, 'save', 5)));
  if (targetSave <= 0) targetSave = 7;
  let targetInvuln = parseStatInt(gstr(gget(stats, 'invuln', 7)));
  if (targetInvuln <= 0) targetInvuln = 7;
  const modifiedSave = Math.min(7, targetSave + apPenalty);
  const effectiveSave = Math.min(modifiedSave, targetInvuln);
  const pUnsaved = clampf((effectiveSave - 1) / 6.0, 0.0, 1.0);
  const expectedUnsaved = expectedWounds * pUnsaved;
  const damageStr = gstr(gget(weapon, 'damage', '1'));
  const damageAvg = averageDiceNotation(damageStr);
  const fnp = fnpOverride >= 0 ? fnpOverride : parseStatInt(gstr(gget(stats, 'fnp', 0)));
  let pDamageThrough = 1.0;
  if (fnp >= 2 && fnp <= 6) pDamageThrough = clampf((fnp - 1) / 6.0, 0.0, 1.0);
  const expectedDamage = expectedUnsaved * damageAvg * pDamageThrough;
  let aliveModels = 0;
  let woundsPerModel = 0;
  const tModels = (gget(targetUnit, 'models', []) ?? []) as Dict[];
  for (const m of tModels) {
    if (!gget(m, 'alive', true)) continue;
    aliveModels += 1;
    woundsPerModel = Math.max(woundsPerModel, Math.trunc(Number(gget(m, 'wounds', 1))));
  }
  if (woundsPerModel <= 0) woundsPerModel = Math.max(1, parseStatInt(gstr(gget(stats, 'wounds', 1))));
  if (aliveModels <= 0) aliveModels = Math.max(1, tModels.length);
  const damagePerWound = Math.min(damageAvg, woundsPerModel) * pDamageThrough;
  const expectedSlain = Math.min(aliveModels, (expectedUnsaved * damagePerWound) / woundsPerModel);
  const wastedDamage = Math.max(0.0, expectedUnsaved * (damageAvg - woundsPerModel) * pDamageThrough);
  const poolSource = poolModels.length > 0 ? poolModels : tModels;
  let woundsRemaining = 0.0;
  for (const m of poolSource) {
    if (!gget(m, 'alive', true)) continue;
    woundsRemaining += Math.max(0.0, Number(gget(m, 'current_wounds', gget(m, 'wounds', woundsPerModel))));
  }
  if (woundsRemaining <= 0.0) woundsRemaining = aliveModels * woundsPerModel;
  const effectiveUncapped = expectedUnsaved * damagePerWound;
  const effectiveDamage = Math.min(effectiveUncapped, woundsRemaining);
  const overkillDamage = Math.max(0.0, expectedDamage - effectiveDamage);
  const unmodelled: string[] = [];
  for (const ability of (gget(weapon, 'abilities', []) ?? []) as unknown[]) {
    let aid = '';
    if (ability !== null && typeof ability === 'object' && !Array.isArray(ability)) aid = gstr(gget(ability, 'id', ''));
    else if (typeof ability === 'string') aid = ability;
    if (Object.prototype.hasOwnProperty.call(UNMODELLED_ABILITIES, aid) && !unmodelled.includes(UNMODELLED_ABILITIES[aid])) unmodelled.push(UNMODELLED_ABILITIES[aid]);
  }
  return {
    weapon_name: gstr(gget(weapon, 'name', '?')),
    target_name: gstr(gget(gget(targetUnit, 'meta', {}), 'name', 'target')),
    models,
    attacks_str: attacksStr,
    attacks_avg: attacksAvg,
    total_attacks: totalAttacks,
    skill: skillInt,
    p_hit: pHit,
    expected_hits: expectedHits,
    strength: strengthInt,
    toughness: targetT,
    wound_need: woundNeed,
    p_wound: pWound,
    expected_wounds: expectedWounds,
    ap: apInt,
    target_save: targetSave,
    target_invuln: targetInvuln,
    modified_save: modifiedSave,
    effective_save: effectiveSave,
    uses_invuln: targetInvuln < modifiedSave,
    p_unsaved: pUnsaved,
    expected_unsaved: expectedUnsaved,
    damage_str: damageStr,
    damage_avg: damageAvg,
    fnp,
    p_damage_through: pDamageThrough,
    expected_damage: expectedDamage,
    wounds_per_model: woundsPerModel,
    alive_models: aliveModels,
    expected_slain: expectedSlain,
    wasted_damage: wastedDamage,
    wounds_remaining: woundsRemaining,
    effective_uncapped: effectiveUncapped,
    effective_damage: effectiveDamage,
    overkill_damage: overkillDamage,
    unmodelled,
  };
}

/** _bd_num: "3" for a whole number, else "%.1f". */
export function bdNum(v: number): string {
  return isEqualApprox(v, gdRoundHalfAway(v)) ? gdFormat('%d', [Math.trunc(gdRoundHalfAway(v))]) : gdFormat('%.1f', [v]);
}
const bdAp = (ap: number): string => (ap === 0 ? 'AP0' : `AP-${Math.abs(ap)}`);
/** Godot is_equal_approx (CMP_EPSILON 0.00001, relative). */
function isEqualApprox(a: number, b: number): boolean {
  if (a === b) return true;
  let tolerance = 0.00001 * Math.abs(a);
  if (tolerance < 0.00001) tolerance = 0.00001;
  return Math.abs(a - b) < tolerance;
}

// ── the dialog model ───────────────────────────────────────────────────────────────────────────

export class AttackAssignmentModel {
  readonly unitId: string;
  /** target id -> {name, ...} (FightPhase._get_eligible_melee_targets), in its order */
  readonly eligibleTargets: Dict;
  readonly title: string;
  groupUnitIds: string[] = [];
  componentTargets: { [componentId: string]: string[] } = {};
  eligibleModels: string[] = [];
  modelKeyUnit: { [key: string]: string } = {};
  aliveCount = 0;
  weaponCarriers: { [weaponId: string]: string[] } = {};
  weaponById: { [weaponId: string]: Dict } = {};
  extraAttacksWeapons: Dict[] = [];
  /** regular (non-Extra-Attacks) melee weapons some eligible model carries: 0 = the unit fights with its Extra Attacks weapons alone */
  regularWeaponCount = 0;
  groups: AadGroup[] = [];
  focusedGroup = 0;
  assignments: AadAssignment[] = [];
  /** the TargetList selection (index into eligibleTargets' keys) */
  selectedTargetIndex = 0;
  /** the ExtraAttacksTargetList selection (-1: none / no list) */
  eaTargetIndex = -1;
  /** the last ToastManager message (redirect / Best Weapons), '' none */
  toast = '';
  /** a push_warning the confirm raised ('' none) */
  warning = '';
  private orderKeys: string[] = [];
  /** _update_assignments_display has run (it runs on every _rebuild_assignments; never when the dialog
   *  opened with no section or no target: AssignmentsDisplay and the order rows stay empty then). */
  private viewBuilt = false;
  private naturalFirstTarget = '';
  private readonly env;
  private readonly ctx: EngineContext;
  private readonly state: Dict;

  constructor(ctx: EngineContext, state: Dict, fighterId: string, targets: Dict) {
    this.ctx = ctx;
    this.state = state;
    this.unitId = fighterId;
    this.eligibleTargets = targets;
    this.env = previewEnv(ctx, state);
    this.title = `Assign Attacks: ${this.attachedDisplayName(fighterId)}`;
    this.build();
  }

  private unit(id: string): Dict {
    return (gget(gget(this.state, 'units', {}), id, {}) ?? {}) as Dict;
  }

  /** FightPhase._fight_attached_display_name: "Custodian Guard + Blade Champion". */
  private attachedDisplayName(unitId: string): string {
    const meta = gget(this.unit(unitId), 'meta', {});
    const name = gstr(gget(meta, 'display_name', gget(meta, 'name', unitId)));
    const names: string[] = [];
    for (const c of (gget(gget(this.unit(unitId), 'attachment_data', {}), 'attached_characters', []) ?? []) as unknown[]) {
      const cu = this.unit(String(c));
      if (Object.keys(cu).length === 0) continue;
      const cm = gget(cu, 'meta', {});
      names.push(gstr(gget(cm, 'display_name', gget(cm, 'name', String(c)))));
    }
    return names.length === 0 ? name : `${name} + ${names.join(', ')}`;
  }

  targetIds(): string[] {
    return Object.keys(this.eligibleTargets);
  }

  /** _build_ui's model part (the widgets are attackDialogHtml's). */
  private build(): void {
    this.groupUnitIds = attachedUnitComponentIds(this.unitId, this.state);
    this.buildComponentTargets();
    this.eligibleModels = [];
    this.modelKeyUnit = {};
    this.aliveCount = 0;
    for (const memberId of this.groupUnitIds) {
      const member = this.unit(memberId);
      for (const idx of eligibleMeleeModelIndices(member, this.state)) {
        const key = mk(memberId, Math.trunc(Number(idx)));
        this.eligibleModels.push(key);
        this.modelKeyUnit[key] = memberId;
      }
      for (const model of (gget(member, 'models', []) ?? []) as Dict[]) if (gget(model, 'alive', true)) this.aliveCount += 1;
    }
    // T3-3: regular vs Extra Attacks melee weapons across the components (one entry per weapon id)
    let regular: Dict[] = [];
    this.extraAttacksWeapons = [];
    const seen = new Set<string>();
    for (const memberId of this.groupUnitIds) {
      for (const weapon of (gget(gget(this.unit(memberId), 'meta', {}), 'weapons', []) ?? []) as Dict[]) {
        if (gstr(gget(weapon, 'type', '')).toLowerCase() !== 'melee') continue;
        const seenId = generateWeaponId(gstr(gget(weapon, 'name', '')), gstr(gget(weapon, 'type', '')));
        if (seen.has(seenId)) continue;
        seen.add(seenId);
        if (weaponDataHasExtraAttacks(weapon)) this.extraAttacksWeapons.push(weapon);
        else regular.push(weapon);
      }
    }
    // MA-LOADOUT (melee): who carries what; a weapon no eligible model carries is omitted
    this.weaponCarriers = {};
    this.weaponById = {};
    const carried: Dict[] = [];
    for (const weapon of regular) {
      const wid = generateWeaponId(gstr(gget(weapon, 'name', '')), gstr(gget(weapon, 'type', '')));
      const carriers: string[] = [];
      for (const memberId of this.groupUnitIds) {
        const member = this.unit(memberId);
        if (!unitHasMeleeWeapon(this.env, member, wid)) continue;
        const memberEligible = this.memberEligible(memberId);
        for (const idx of getMeleeWeaponSwingers(this.env, member, wid, memberEligible, [])) carriers.push(mk(memberId, Math.trunc(Number(idx))));
      }
      if (carriers.length === 0) continue;
      this.weaponCarriers[wid] = carriers;
      this.weaponById[wid] = weapon;
      carried.push(weapon);
    }
    regular = carried;
    this.regularWeaponCount = regular.length;
    this.buildGroups();
    // ExtraAttacksTargetList: shown with more than one target, first selected
    if (this.extraAttacksWeapons.length > 0 && this.targetIds().length > 1) this.eaTargetIndex = 0;
    this.selectedTargetIndex = 0;
    this.setFocusedGroup(0);
    if (this.targetIds().length > 0) this.applyBestPlan(this.selectedTargetId());
  }

  private memberEligible(memberId: string): number[] {
    const out: number[] = [];
    for (const key of this.eligibleModels) if ((this.modelKeyUnit[key] ?? '') === memberId) out.push(Math.trunc(Number(mkIndex(key))));
    return out;
  }

  /**
   * GODOT DEFECT FIGHT-MODEL-TARGET: the dialog offers a model whatever its unit is engaged with. 04.02: "Each target must be
   * engaged with the model that has that weapon." Fixed: the targets this very model is engaged with (null: faithful).
   */
  private modelReach(key: string): string[] | null {
    if (godotDefect(this.ctx, 'FIGHT-MODEL-TARGET')) return null; // GODOT DEFECT FIGHT-MODEL-TARGET fixed
    const owner = this.modelKeyUnit[key] ?? this.unitId;
    return (this.componentTargets[owner] ?? []).filter((t) => modelsEngagedWithTarget(this.unit(owner), t, this.state).includes(Math.trunc(Number(mkIndex(key)))));
  }

  /** _build_groups */
  private buildGroups(): void {
    this.groups = [];
    const bySignature = new Map<string, AadGroup>();
    for (const key of this.eligibleModels) {
      const ownerId = this.modelKeyUnit[key] ?? this.unitId;
      const idx = Math.trunc(Number(mkIndex(key)));
      const weapons: string[] = [];
      for (const wid of Object.keys(this.weaponCarriers)) if (this.weaponCarriers[wid].includes(key)) weapons.push(wid);
      if (weapons.length === 0) continue;
      weapons.sort();
      const reach = this.modelReach(key);
      if (reach !== null && reach.length === 0) continue;
      const signature = `${ownerId}|${weapons.join('|')}${reach === null ? '' : `@${reach.join(',')}`}`;
      let g = bySignature.get(signature);
      if (g === undefined) {
        g = { key: signature, owner: ownerId, weapons, models: [], labels: [], label: '', split: false, lines: [], ...(reach === null ? {} : { reach }) };
        bySignature.set(signature, g);
      }
      g.models.push(key);
      const ownerUnit = this.unit(ownerId);
      const ownerModels = (gget(ownerUnit, 'models', []) ?? []) as Dict[];
      let label = this.modelTypeLabel(ownerUnit, idx < ownerModels.length ? ownerModels[idx] : {});
      if (label === '' && this.groupUnitIds.length > 1) {
        const om = gget(ownerUnit, 'meta', {});
        label = gstr(gget(om, 'display_name', gget(om, 'name', ownerId)));
      }
      if (label !== '' && !g.labels.includes(label)) g.labels.push(label);
    }
    const orderOf = new Map<string, number>();
    this.groupUnitIds.forEach((id, i) => orderOf.set(id, i));
    const big = 1 << 30;
    const sigs = [...bySignature.keys()];
    sigs.sort((a, b) => {
      const ga = bySignature.get(a)!;
      const gb = bySignature.get(b)!;
      const ua = orderOf.get(ga.owner) ?? big;
      const ub = orderOf.get(gb.owner) ?? big;
      if (ua !== ub) return ua < ub ? -1 : 1;
      const fa = ga.models.length ? Math.trunc(Number(mkIndex(ga.models[0]))) : big;
      const fb = gb.models.length ? Math.trunc(Number(mkIndex(gb.models[0]))) : big;
      if (fa !== fb) return fa < fb ? -1 : 1;
      return ga.key < gb.key ? -1 : ga.key > gb.key ? 1 : 0;
    });
    for (const sig of sigs) {
      const g = bySignature.get(sig)!;
      g.label = g.labels.length ? g.labels.join(' / ') : 'Models';
      this.groups.push(g);
    }
    // the same models with the same weapons, apart only by whom they stand at: say so
    for (const g of this.groups) {
      const twin = this.groups.some((x) => x !== g && x.owner === g.owner && x.weapons.join('|') === g.weapons.join('|'));
      if (twin && g.reach) g.label += ` at ${g.reach.map((t) => this.targetName(t)).join(' + ')}`;
    }
  }

  /** _model_type_label */
  private modelTypeLabel(unit: Dict, model: Dict): string {
    const modelType = gstr(gget(model, 'model_type', ''));
    if (modelType === '') return '';
    const profiles = gget(gget(unit, 'meta', {}), 'model_profiles', {}) ?? {};
    if (Object.prototype.hasOwnProperty.call(profiles, modelType)) return gstr(gget(profiles[modelType], 'label', capitalize(modelType)));
    return capitalize(modelType);
  }

  /** _build_component_targets (FightPhase.melee_targets_for_component per component). */
  private buildComponentTargets(): void {
    this.componentTargets = {};
    const candidates = this.targetIds();
    for (const memberId of this.groupUnitIds) this.componentTargets[memberId] = fightMeleeTargetsForComponent(this.ctx, this.state as never, memberId, candidates);
  }

  /** _carriers_across_group */
  carriersAcrossGroup(weaponId: string): string[] {
    if (Object.prototype.hasOwnProperty.call(this.weaponCarriers, weaponId)) return this.weaponCarriers[weaponId];
    const out: string[] = [];
    for (const memberId of this.groupUnitIds) {
      const member = this.unit(memberId);
      const memberEligible = this.memberEligible(memberId);
      if (memberEligible.length === 0) continue;
      if (unitHasMeleeWeapon(this.env, member, weaponId)) {
        for (const idx of getMeleeWeaponSwingers(this.env, member, weaponId, memberEligible, [])) out.push(mk(memberId, Math.trunc(Number(idx))));
        continue;
      }
      if (!this.unitDatasheetListsWeapon(member, weaponId)) continue;
      for (const idx of memberEligible) out.push(mk(memberId, idx));
    }
    return out;
  }

  private unitDatasheetListsWeapon(unit: Dict, weaponId: string): boolean {
    for (const w of (gget(gget(unit, 'meta', {}), 'weapons', []) ?? []) as Dict[]) if (generateWeaponId(gstr(gget(w, 'name', '')), gstr(gget(w, 'type', ''))) === weaponId) return true;
    return false;
  }

  /** _selected_target_id */
  selectedTargetId(): string {
    const ids = this.targetIds();
    if (ids.length > 0) return ids[this.selectedTargetIndex >= 0 && this.selectedTargetIndex < ids.length ? this.selectedTargetIndex : 0];
    return '';
  }

  /** The TargetList click (item_selected). */
  selectTarget(targetId: string): void {
    const i = this.targetIds().indexOf(targetId);
    if (i >= 0) this.selectedTargetIndex = i;
  }

  /** The ExtraAttacksTargetList click. */
  selectExtraAttacksTarget(targetId: string): void {
    const i = this.targetIds().indexOf(targetId);
    if (i >= 0 && this.eaTargetIndex >= 0) this.eaTargetIndex = i;
  }

  /** _build_sitting_out_rows: alive models not in engagement range, per component, with the nearest enemy (inches). */
  sittingOutRows(): Array<{ unit_id: string; name: string; count: number; nearest: number }> {
    const rows: Array<{ unit_id: string; name: string; count: number; nearest: number }> = [];
    for (const memberId of this.groupUnitIds) {
      const member = this.unit(memberId);
      const models = (gget(member, 'models', []) ?? []) as Dict[];
      const eligibleIdx = new Set(this.memberEligible(memberId));
      let count = 0;
      let nearest = Infinity;
      for (let i = 0; i < models.length; i++) {
        if (!gget(models[i], 'alive', true)) continue;
        if (eligibleIdx.has(i)) continue;
        count += 1;
        const d = this.nearestEnemyDistanceInches(member, models[i]);
        if (d < nearest) nearest = d;
      }
      if (count === 0) continue;
      const mm = gget(member, 'meta', {});
      rows.push({ unit_id: memberId, name: gstr(gget(mm, 'display_name', gget(mm, 'name', memberId))), count, nearest });
    }
    return rows;
  }

  private nearestEnemyDistanceInches(ownerUnit: Dict, model: Dict): number {
    let best = Infinity;
    const ownerSide = gstr(gget(ownerUnit, 'owner', 0));
    const units = gget(this.state, 'units', {}) as Dict;
    for (const otherId of Object.keys(units)) {
      const other = units[otherId] as Dict;
      if (gstr(gget(other, 'owner', 0)) === ownerSide) continue;
      for (const em of (gget(other, 'models', []) ?? []) as Dict[]) {
        if (!gget(em, 'alive', true)) continue;
        const d = modelDistanceInches(model, em);
        if (d < best) best = d;
      }
    }
    return best;
  }

  /** _targets_for_group */
  targetsForGroup(gi: number): string[] {
    if (gi < 0 || gi >= this.groups.length) return this.targetIds();
    const own = this.groups[gi].reach;
    if (own !== undefined) return own;
    const ownerId = this.groups[gi].owner;
    if (!Object.prototype.hasOwnProperty.call(this.componentTargets, ownerId)) return this.targetIds();
    return this.componentTargets[ownerId];
  }

  private groupCanReach(gi: number, targetId: string): boolean {
    return targetId !== '' && this.targetsForGroup(gi).includes(targetId);
  }

  /** _clamp_target_for_group: the preferred target when the section can reach it, else its best reachable one. */
  clampTargetForGroup(gi: number, preferred: string): string {
    if (this.groupCanReach(gi, preferred)) return preferred;
    const reachable = this.targetsForGroup(gi);
    if (reachable.length === 0) return preferred;
    let bestId = reachable[0];
    let bestScore = -1.0;
    const g = this.groups[gi];
    for (const tid of reachable) {
      const wid = this.bestWeaponForGroup(gi, tid);
      if (wid === '') continue;
      const score = this.estimateExpectedDamage(wid, tid, g.models.length, g.owner);
      if (score > bestScore) {
        bestScore = score;
        bestId = tid;
      }
    }
    return bestId;
  }

  /** _clamp_target_for_component */
  private clampTargetForComponent(componentId: string, preferred: string): string {
    if (!Object.prototype.hasOwnProperty.call(this.componentTargets, componentId)) return preferred;
    const reachable = this.componentTargets[componentId];
    if (reachable.length === 0 || reachable.includes(preferred)) return preferred;
    return reachable[0];
  }

  /** _component_regular_target */
  private componentRegularTarget(componentId: string): string {
    for (const a of this.assignments) if (a.attacker === componentId && a.target !== '') return a.target;
    return '';
  }

  /** _plan_has_redirected_sections */
  planHasRedirectedSections(): boolean {
    const selected = this.selectedTargetId();
    if (selected === '') return false;
    for (let gi = 0; gi < this.groups.length; gi++) if (!this.groupCanReach(gi, selected)) return true;
    return false;
  }

  /** _components_disagree_on_targets: no single target is legal for every section. */
  componentsDisagreeOnTargets(): boolean {
    if (this.groups.length < 2) return false;
    for (const tid of this.targetIds()) {
      let all = true;
      for (let gi = 0; gi < this.groups.length; gi++) {
        if (!this.groupCanReach(gi, tid)) {
          all = false;
          break;
        }
      }
      if (all) return false;
    }
    return true;
  }

  /** _apply_best_plan: the greedy wound-spread plan, one model at a time. */
  applyBestPlan(targetId: string): void {
    if (this.groups.length === 0 || this.targetIds().length === 0) return;
    const targets: string[] = [];
    if (targetId !== '' && Object.prototype.hasOwnProperty.call(this.eligibleTargets, targetId)) targets.push(targetId);
    for (const tid of this.targetIds()) if (!targets.includes(tid)) targets.push(tid);
    const pool: { [tid: string]: number } = {};
    for (const tid of targets) pool[tid] = this.targetWoundsRemaining(tid);
    if (this.extraAttacksWeapons.length > 0) {
      const eaTarget = this.extraAttacksTargetId();
      if (Object.prototype.hasOwnProperty.call(pool, eaTarget)) {
        for (const weapon of this.extraAttacksWeapons) {
          const eaWid = generateWeaponId(gstr(gget(weapon, 'name', '')), gstr(gget(weapon, 'type', '')));
          const eaBd = this.damageBreakdown(eaWid, eaTarget, this.carriersAcrossGroup(eaWid).length);
          pool[eaTarget] = Math.max(0.0, pool[eaTarget] - Number(gget(eaBd, 'effective_uncapped', 0.0)));
        }
      }
    }
    const perModel = new Map<string, number>();
    const perModelRaw = new Map<string, number>();
    for (let gi = 0; gi < this.groups.length; gi++) {
      const g = this.groups[gi];
      const reach = this.targetsForGroup(gi);
      for (const wid of g.weapons) {
        for (const tid of targets) {
          if (!reach.includes(tid)) continue;
          const bd = this.damageBreakdown(wid, tid, 1, g.owner);
          if (Object.keys(bd).length === 0) continue;
          const key = `${gi}|${wid}|${tid}`;
          perModel.set(key, Number(gget(bd, 'effective_uncapped', 0.0)));
          perModelRaw.set(key, Number(gget(bd, 'expected_damage', 0.0)));
        }
      }
    }
    const modelsLeft = this.groups.map((g) => g.models.length);
    const plans: AadLine[][] = this.groups.map(() => []);
    // gi -> "weapon|target" -> models, in first-placement order (a Godot Dictionary)
    const placedByCell: Array<Map<string, number>> = this.groups.map(() => new Map());
    for (;;) {
      let bestKey = '';
      let bestValue = 0.0;
      let bestGi = -1;
      let bestWid = '';
      let bestTid = '';
      let bestRaw = -1.0;
      for (let gi = 0; gi < this.groups.length; gi++) {
        if (modelsLeft[gi] <= 0) continue;
        const g = this.groups[gi];
        for (const wid of g.weapons) {
          for (const tid of targets) {
            const key = `${gi}|${wid}|${tid}`;
            if (!perModel.has(key)) continue;
            const pm = perModel.get(key)!;
            if (pm <= 0.0) continue;
            const headroom = pool[tid] ?? 0.0;
            if (headroom <= 0.0) continue;
            const value = Math.min(pm, headroom);
            if (value > bestValue + 0.00001 || (Math.abs(value - bestValue) <= 0.00001 && (perModelRaw.get(key) ?? 0.0) > bestRaw)) {
              bestValue = value;
              bestRaw = perModelRaw.get(key) ?? 0.0;
              bestKey = key;
              bestGi = gi;
              bestWid = wid;
              bestTid = tid;
            }
          }
        }
      }
      if (bestKey === '') break;
      const cell = `${bestWid}|${bestTid}`;
      placedByCell[bestGi].set(cell, (placedByCell[bestGi].get(cell) ?? 0) + 1);
      pool[bestTid] = Math.max(0.0, pool[bestTid] - perModel.get(bestKey)!);
      modelsLeft[bestGi] -= 1;
    }
    for (let gi = 0; gi < this.groups.length; gi++) {
      for (const [cell, n] of placedByCell[gi]) {
        const parts = cell.split('|');
        plans[gi].push({ weapon: parts[0], count: n, target: parts.length > 1 ? parts[1] : '' });
      }
    }
    for (let gi = 0; gi < this.groups.length; gi++) {
      if (modelsLeft[gi] <= 0) continue;
      const fallbackTid = this.clampTargetForGroup(gi, targets[0]);
      if (fallbackTid === '' || !this.targetsForGroup(gi).includes(fallbackTid)) continue;
      const rawBest = this.bestRawWeaponForGroup(gi, fallbackTid);
      if (rawBest === '') continue;
      plans[gi].push({ weapon: rawBest, count: modelsLeft[gi], target: fallbackTid });
      modelsLeft[gi] = 0;
    }
    for (let gi = 0; gi < this.groups.length; gi++) {
      if (plans[gi].length === 0) continue;
      this.groups[gi].lines = plans[gi];
      this.groups[gi].split = plans[gi].length > 1;
    }
    this.rebuildAssignments();
  }

  /** _target_wounds_remaining: wounds left across the target (its attached characters included). */
  targetWoundsRemaining(targetId: string): number {
    if (targetId === '') return 0.0;
    let models = attachedUnitModels(targetId, this.state) as Dict[];
    if (models.length === 0) models = (gget(this.unit(targetId), 'models', []) ?? []) as Dict[];
    let total = 0.0;
    for (const m of models) {
      if (!gget(m, 'alive', true)) continue;
      total += Math.max(0.0, Number(gget(m, 'current_wounds', gget(m, 'wounds', 1))));
    }
    return total;
  }

  /** _best_weapon_for_group */
  bestWeaponForGroup(gi: number, targetId: string, committed = 0.0): string {
    const g = this.groups[gi];
    const headroom = Math.max(0.0, this.targetWoundsRemaining(targetId) - committed);
    let bestId = '';
    let bestScore = -1.0;
    let bestRaw = -1.0;
    for (const wid of g.weapons) {
      const bd = this.damageBreakdown(wid, targetId, g.models.length, g.owner);
      if (Object.keys(bd).length === 0) continue;
      const score = Math.min(Number(gget(bd, 'effective_uncapped', 0.0)), headroom);
      const raw = Number(gget(bd, 'expected_damage', 0.0));
      if (score > bestScore + 0.00001 || (Math.abs(score - bestScore) <= 0.00001 && raw > bestRaw)) {
        bestScore = score;
        bestRaw = raw;
        bestId = wid;
      }
    }
    return bestId;
  }

  /** _best_raw_weapon_for_group */
  private bestRawWeaponForGroup(gi: number, targetId: string): string {
    const g = this.groups[gi];
    let bestId = '';
    let bestScore = -1.0;
    for (const wid of g.weapons) {
      const score = this.estimateExpectedDamage(wid, targetId, g.models.length, g.owner);
      if (score > bestScore) {
        bestScore = score;
        bestId = wid;
      }
    }
    return bestId;
  }

  /** _rebuild_assignments: the sections' lines -> assignments per component, merged per (attacker, weapon, target). */
  rebuildAssignments(): void {
    this.assignments = [];
    const merged = new Map<string, AadAssignment>();
    for (const g of this.groups) {
      let cursor = 0;
      for (const line of g.lines) {
        const count = Math.trunc(Number(line.count ?? 0));
        if (count <= 0) continue;
        const wid = line.weapon;
        const tid = line.target;
        if (wid === '' || tid === '') continue;
        const picked: string[] = [];
        for (let i = 0; i < count; i++) {
          if (cursor >= g.models.length) break;
          picked.push(g.models[cursor]);
          cursor += 1;
        }
        if (picked.length === 0) continue;
        const byOwner = new Map<string, string[]>();
        for (const key of picked) {
          const owner = mkUnit(key);
          if (!byOwner.has(owner)) byOwner.set(owner, []);
          byOwner.get(owner)!.push(mkIndex(key));
        }
        for (const [owner, idxs] of byOwner) {
          const key = `${owner}|${wid}|${tid}`;
          const hit = merged.get(key);
          if (hit) hit.models!.push(...idxs);
          else {
            const entry: AadAssignment = { attacker: owner, weapon: wid, target: tid, models: idxs };
            merged.set(key, entry);
            this.assignments.push(entry);
          }
        }
      }
    }
    this.naturalFirstTarget = this.assignments.length ? this.assignments[0].target : '';
    this.applySavedOrder();
    this.viewBuilt = true;
  }

  private static assignmentKey(a: AadAssignment): string {
    return `${a.attacker}|${a.weapon}|${a.target}`;
  }

  /** _apply_saved_order: keep the player's ▲▼ order across a rebuild (new entries after their predecessor). */
  private applySavedOrder(): void {
    if (this.orderKeys.length === 0 || this.assignments.length < 2) {
      this.rememberOrder();
      return;
    }
    const ranked: Array<{ rank: number; build: number; a: AadAssignment }> = [];
    let lastRank = -1.0;
    for (let i = 0; i < this.assignments.length; i++) {
      const known = this.orderKeys.indexOf(AttackAssignmentModel.assignmentKey(this.assignments[i]));
      let rank: number;
      if (known >= 0) {
        rank = known;
        lastRank = rank;
      } else rank = lastRank + 0.5;
      ranked.push({ rank, build: i, a: this.assignments[i] });
    }
    ranked.sort((x, y) => (x.rank !== y.rank ? (x.rank < y.rank ? -1 : 1) : x.build - y.build));
    this.assignments = ranked.map((r) => r.a);
    this.rememberOrder();
  }

  private rememberOrder(): void {
    this.orderKeys = this.assignments.map((a) => AttackAssignmentModel.assignmentKey(a));
  }

  /** _on_order_move (▲ dir -1 / ▼ dir +1) */
  moveOrder(index: number, dir: number): void {
    const dest = index + dir;
    if (index < 0 || index >= this.assignments.length || dest < 0 || dest >= this.assignments.length) return;
    const moved = this.assignments[index];
    this.assignments[index] = this.assignments[dest];
    this.assignments[dest] = moved;
    this.rememberOrder();
  }

  private lineTarget(g: AadGroup, weaponId: string): string {
    for (const line of g.lines) if (line.weapon === weaponId) return line.target;
    return this.selectedTargetId();
  }

  /** _target_name */
  targetName(targetId: string): string {
    if (targetId === '' || !Object.prototype.hasOwnProperty.call(this.eligibleTargets, targetId)) return '—';
    return gstr(gget(this.eligibleTargets[targetId], 'name', targetId));
  }

  /** _set_focused_group */
  setFocusedGroup(gi: number): void {
    if (this.groups.length === 0) return;
    this.focusedGroup = Math.min(Math.max(gi, 0), this.groups.length - 1);
  }

  /** _on_group_weapon_selected: the section's WeaponList click (un-splits it onto that weapon). */
  selectGroupWeapon(gi: number, weaponId: string): void {
    const g = this.groups[gi];
    if (!g || !g.weapons.includes(weaponId)) return;
    this.setFocusedGroup(gi);
    let tid = this.lineTarget(g, weaponId);
    if (tid === '') tid = this.selectedTargetId();
    tid = this.clampTargetForGroup(gi, tid);
    g.split = false;
    g.lines = [{ weapon: weaponId, count: g.models.length, target: tid }];
    this.rebuildAssignments();
  }

  /** _on_group_target_cycle: the section's → target button (next reachable target). */
  cycleGroupTarget(gi: number): void {
    const g = this.groups[gi];
    const keys = this.targetsForGroup(gi);
    if (!g || keys.length < 2) return;
    let current = '';
    for (const line of g.lines) {
      if (line.count > 0) {
        current = line.target;
        break;
      }
    }
    const next = keys[(keys.indexOf(current) + 1) % keys.length];
    for (const line of g.lines) line.target = next;
    this.rebuildAssignments();
  }

  /** _on_line_target_cycle: a split row's → target button. */
  cycleLineTarget(gi: number, li: number): void {
    const g = this.groups[gi];
    const keys = this.targetsForGroup(gi);
    if (!g || keys.length < 2 || li < 0 || li >= g.lines.length) return;
    const line = g.lines[li];
    line.target = keys[(keys.indexOf(line.target) + 1) % keys.length];
    this.rebuildAssignments();
  }

  /** _split_row_lines: the rows a split section shows (its lines, or one zero row per weapon). */
  splitRowLines(g: AadGroup): AadLine[] {
    if (g.lines.length > 0) return g.lines;
    return g.weapons.map((wid) => ({ weapon: wid, count: 0, target: this.selectedTargetId() }));
  }

  /** The targets a section may be split between: every unit target (Godot), or those its own models reach (FIGHT-MODEL-TARGET fixed). */
  splitTargets(gi: number): string[] {
    return this.groups[gi]?.reach ?? this.targetIds();
  }

  /** _on_split_toggled: Split… / Merge */
  toggleSplit(gi: number): void {
    const g = this.groups[gi];
    if (!g) return;
    this.setFocusedGroup(gi);
    if (g.split) {
      let bestWid = '';
      let bestCount = -1;
      let bestTid = '';
      for (const line of g.lines) {
        if (line.count > bestCount) {
          bestCount = line.count;
          bestWid = line.weapon;
          bestTid = line.target;
        }
      }
      if (bestTid === '') bestTid = this.lineTarget(g, bestWid);
      g.split = false;
      g.lines = [{ weapon: bestWid, count: g.models.length, target: bestTid }];
    } else {
      const currentWid = g.lines.length ? g.lines[0].weapon : g.weapons[0];
      const tid = this.lineTarget(g, currentWid);
      const lines: AadLine[] = [];
      if (g.weapons.length > 1) {
        for (const wid of g.weapons) lines.push({ weapon: wid, count: wid === currentWid ? g.models.length : 0, target: tid });
      } else {
        const keys = this.splitTargets(gi);
        const nextTid = keys.length > 1 ? keys[(keys.indexOf(tid) + 1) % keys.length] : tid;
        lines.push({ weapon: currentWid, count: g.models.length, target: tid });
        lines.push({ weapon: currentWid, count: 0, target: nextTid });
      }
      g.split = true;
      g.lines = lines;
    }
    this.rebuildAssignments();
  }

  /** _on_split_count_changed: a split row's count; the other rows rebalance so the total stays the section size. */
  setSplitCount(gi: number, li: number, value: number): void {
    const g = this.groups[gi];
    if (!g || li < 0 || li >= g.lines.length) return;
    const size = g.models.length;
    g.lines[li].count = Math.min(Math.max(Math.trunc(value), 0), size);
    let total = 0;
    for (const line of g.lines) total += line.count;
    if (total > size) {
      let excess = total - size;
      for (let i = g.lines.length - 1; i >= 0; i--) {
        if (excess <= 0) break;
        if (i === li) continue;
        const take = Math.min(excess, g.lines[i].count);
        g.lines[i].count -= take;
        excess -= take;
      }
    } else if (total < size) {
      const remainder = size - total;
      let placed = false;
      for (let i = 0; i < g.lines.length; i++) {
        if (i === li) continue;
        g.lines[i].count += remainder;
        placed = true;
        break;
      }
      if (!placed) g.lines[li].count += remainder;
    }
    this.setFocusedGroup(gi);
    this.rebuildAssignments();
  }

  private notifyRedirect(g: AadGroup, wanted: string, used: string): void {
    this.toast = `${g.label || 'Section'} is not in Engagement Range of ${this.targetName(wanted)} — swinging at ${this.targetName(used)}`;
  }

  /** _on_assign_pressed: "Add Assignment" (the focused section's selected weapon at the selected target). */
  assign(weaponId: string): void {
    const gi = this.focusedGroup;
    const g = this.groups[gi];
    const targetId = this.selectedTargetId();
    if (!g || weaponId === '' || targetId === '') {
      this.warning = 'Select both weapon and target';
      return;
    }
    const clamped = this.clampTargetForGroup(gi, targetId);
    if (clamped !== targetId) this.notifyRedirect(g, targetId, clamped);
    g.split = false;
    g.lines = [{ weapon: weaponId, count: g.models.length, target: clamped }];
    this.rebuildAssignments();
  }

  /** The focused section's selected weapon (its WeaponList selection: its single line's weapon). */
  focusedWeapon(): string {
    const g = this.groups[this.focusedGroup];
    return g && !g.split && g.lines.length ? g.lines[0].weapon : '';
  }

  /** _on_all_to_target_pressed: every section at the selected target, each clamped to what it can reach. */
  allToTarget(): void {
    const targetId = this.selectedTargetId();
    if (targetId === '') {
      this.warning = 'Select a target first';
      return;
    }
    for (let gi = 0; gi < this.groups.length; gi++) {
      const g = this.groups[gi];
      const clamped = this.clampTargetForGroup(gi, targetId);
      if (clamped !== targetId) this.notifyRedirect(g, targetId, clamped);
      if (g.lines.length === 0) {
        const best = this.bestWeaponForGroup(gi, clamped);
        if (best !== '') g.lines = [{ weapon: best, count: g.models.length, target: clamped }];
        continue;
      }
      for (const line of g.lines) line.target = clamped;
    }
    this.rebuildAssignments();
  }

  /** _on_best_krump_pressed: "Best Weapons ✨" */
  bestWeapons(): void {
    const targetId = this.selectedTargetId();
    const redirected = this.planHasRedirectedSections();
    this.applyBestPlan(targetId);
    const tids: string[] = [];
    for (const a of this.assignments) if (!tids.includes(a.target)) tids.push(a.target);
    if (redirected) this.toast = '✨ Best weapon per section — some are locked with a different enemy and swing at that instead';
    else if (tids.length > 1) this.toast = `✨ Best weapons — attacks spread across ${tids.length} targets to avoid overkill`;
    else this.toast = '✨ Best weapon picked for each section';
  }

  /** _get_extra_attacks_target_id */
  extraAttacksTargetId(): string {
    const ids = this.targetIds();
    if (this.eaTargetIndex >= 0 && this.eaTargetIndex < ids.length) return ids[this.eaTargetIndex];
    if (ids.length === 1) return ids[0];
    if (this.naturalFirstTarget !== '') return this.naturalFirstTarget;
    if (this.assignments.length) return this.assignments[0].target || ids[0];
    return ids[0];
  }

  /** _estimate_expected_damage */
  estimateExpectedDamage(weaponId: string, targetId: string, swingingModels = -1, preferUnitId = ''): number {
    return Number(gget(this.damageBreakdown(weaponId, targetId, swingingModels, preferUnitId), 'expected_damage', 0.0));
  }

  /** [CLEAVE X] dice of `models` strikers (24.06). Only with CLEAVE-PER-MODEL fixed: Godot's panel counts none. */
  private cleaveDice(weaponId: string, targetId: string, models: number, ownerId: string): number {
    // GODOT DEFECT CLEAVE-PER-MODEL (copied): Godot's panel counts no [CLEAVE] dice. Fixed (24.06): shown.
    if (targetId === '' || godotDefect(this.ctx, 'CLEAVE-PER-MODEL')) return 0;
    return meleeCleavePreview(this.env as never, ownerId || this.unitId, targetId, weaponId, this.state as never, models);
  }

  /** _damage_breakdown: the weapon profile from the components (preferUnitId first) against the target. */
  damageBreakdown(weaponId: string, targetId: string, swingingModels = -1, preferUnitId = ''): Dict {
    if (this.unitId === '' || targetId === '') return {};
    const targetUnit = this.unit(targetId);
    if (Object.keys(targetUnit).length === 0) return {};
    const searchOrder: string[] = [];
    if (preferUnitId !== '') searchOrder.push(preferUnitId);
    for (const memberId of this.groupUnitIds.length ? this.groupUnitIds : [this.unitId]) if (!searchOrder.includes(memberId)) searchOrder.push(memberId);
    let weapon: Dict = {};
    for (const memberId of searchOrder) {
      for (const w of (gget(gget(this.unit(memberId), 'meta', {}), 'weapons', []) ?? []) as Dict[]) {
        const wname = gget(w, 'name', '');
        const wid = generateWeaponId(gstr(wname), gstr(gget(w, 'type', '')));
        if (wid === weaponId || wname === weaponId) {
          weapon = w;
          break;
        }
      }
      if (Object.keys(weapon).length > 0) break;
    }
    if (Object.keys(weapon).length === 0) return {};
    const swinging = swingingModels < 0 ? this.carriersAcrossGroup(weaponId).length : swingingModels;
    const poolModels = attachedUnitModels(targetId, this.state) as Dict[];
    const cleave = this.cleaveDice(weaponId, targetId, Math.max(1, swinging), preferUnitId);
    const bd = damageBreakdown(weapon, targetUnit, swinging, getUnitFnp(targetUnit, this.env as never), poolModels, cleave);
    if (cleave > 0) bd.cleave = cleave;
    bd.target_name = this.targetName(targetId);
    return bd;
  }

  // ── confirm / back / skip ──────────────────────────────────────────────────

  /**
   * _on_confirmed: the assignments to send (Extra Attacks weapons auto-added per carrying component),
   * or null with `warning` set when nothing can be sent (no assignment; Extra Attacks alone, T3-3).
   */
  confirmAssignments(): AadAssignment[] | null {
    this.warning = '';
    if (this.assignments.length === 0 && this.extraAttacksWeapons.length === 0) {
      this.warning = 'No attacks assigned';
      return null;
    }
    // GODOT DEFECT Z1-KR1 (copied; fix plan .llm/defect-fix-plan.md; ledger Y4-20): Godot's _on_confirmed
    // (AttackAssignmentDialog.gd:2782, T3-3) refuses Extra Attacks weapons alone, even for a unit with NO other melee
    // weapon (the Kill Rig), which can then never fight from the dialog. Fixed: 24.11 selects all [EXTRA ATTACKS]
    // weapons and another melee weapon "if possible" (txt:3705-3720); with none, the unit fights with them.
    if (this.assignments.length === 0 && this.extraAttacksWeapons.length > 0 && (godotDefect(this.ctx, 'Z1-KR1') || this.regularWeaponCount > 0)) {
      this.warning = 'Extra Attacks weapons must be used IN ADDITION to another weapon — assign a regular weapon first';
      return null;
    }
    const out: AadAssignment[] = this.assignments.map((a) => ({ ...a, models: a.models ? [...a.models] : undefined }));
    if (this.extraAttacksWeapons.length > 0) {
      const eaTargetId = this.extraAttacksTargetId();
      for (const weapon of this.extraAttacksWeapons) {
        const weaponId = generateWeaponId(gstr(gget(weapon, 'name', 'Unknown')), gstr(gget(weapon, 'type', '')));
        const byOwner = new Map<string, string[]>();
        for (const key of this.carriersAcrossGroup(weaponId)) {
          const owner = mkUnit(key);
          if (!byOwner.has(owner)) byOwner.set(owner, []);
          byOwner.get(owner)!.push(mkIndex(key));
        }
        if (byOwner.size === 0) {
          out.push({ attacker: this.unitId, weapon: weaponId, target: eaTargetId });
          continue;
        }
        for (const [owner, idxs] of byOwner) {
          let t = this.componentRegularTargetIn(out, owner);
          if (t === '') t = this.clampTargetForComponent(owner, eaTargetId);
          if (!godotDefect(this.ctx, 'FIGHT-MODEL-TARGET')) { // GODOT DEFECT FIGHT-MODEL-TARGET fixed: each model at an enemy it reaches
            const byTarget = new Map<string, string[]>();
            for (const i of idxs) {
              const reach = this.modelReach(mk(owner, Number(i))) ?? [];
              const at = reach.includes(t) ? t : reach.includes(eaTargetId) ? eaTargetId : reach[0];
              if (at !== undefined) byTarget.set(at, [...(byTarget.get(at) ?? []), i]);
            }
            for (const [at, models] of byTarget) out.push({ attacker: owner, weapon: weaponId, target: at, models });
            continue;
          }
          out.push({ attacker: owner, weapon: weaponId, target: t, models: idxs });
        }
      }
    }
    return out;
  }

  /** _component_regular_target over the list being built (Godot appends to `assignments` itself). */
  private componentRegularTargetIn(list: AadAssignment[], componentId: string): string {
    for (const a of list) if (a.attacker === componentId && a.target !== '') return a.target;
    return this.componentRegularTarget(componentId);
  }

  /** FightController._on_attacks_confirmed: the one BATCH_FIGHT_ACTIONS that assigns and resolves. */
  confirmAction(player: number): Dict | null {
    const list = this.confirmAssignments();
    if (list === null) return null;
    const subActions: Dict[] = list.map((a) => ({ type: 'ASSIGN_ATTACKS', unit_id: a.attacker, target_id: a.target, weapon_id: a.weapon, attacking_models: a.models ?? [], player }));
    subActions.push({ type: 'CONFIRM_AND_RESOLVE_ATTACKS', player });
    subActions.push({ type: 'ROLL_DICE', player });
    return { type: 'BATCH_FIGHT_ACTIONS', sub_actions: subActions, player };
  }

  /** "◀ Back — Pick Another Unit" (FightController._on_attack_dialog_selection_cancelled). */
  backAction(player: number): Dict {
    return { type: 'CANCEL_FIGHTER_SELECTION', unit_id: this.unitId, player };
  }

  /** "End Fight (No Targets)" (FightController._on_attack_dialog_skip_requested: SKIP_UNIT). */
  skipAction(player: number): Dict {
    return { type: 'SKIP_UNIT', unit_id: this.unitId, actor_unit_id: this.unitId, player };
  }

  // ── display text (the dialog's labels) ─────────────────────────────────────

  /** EligibleCountLabel */
  eligibleCountText(): string {
    return this.eligibleModels.length < this.aliveCount ? `Models in engagement range: ${this.eligibleModels.length}/${this.aliveCount}` : `All ${this.aliveCount} models in engagement range`;
  }

  /** SittingOutNote ('' when every alive model fights). */
  sittingOutText(): string {
    const rows = this.sittingOutRows();
    if (rows.length === 0) return '';
    const parts = rows.map((r) => (r.nearest < Infinity ? gdFormat('%s ×%d (nearest enemy %.1f")', [r.name, r.count, r.nearest]) : gdFormat('%s ×%d', [r.name, r.count])));
    const er = engagementRangeInches();
    const erText = isEqualApprox(er, gdRoundHalfAway(er)) ? String(Math.trunc(gdRoundHalfAway(er))) : gdFormat('%.1f', [er]);
    return `Not fighting — outside Engagement Range (${erText}"): ${parts.join(', ')}`;
  }

  /** GroupsHeader */
  groupsHeaderText(): string {
    return this.groups.length > 1 ? 'Each section picks ONE melee weapon (a model only fights with one):' : 'Select ONE Weapon (a model only fights with one melee weapon):';
  }

  /**
   * The weapon as the component `ownerId` has it: weaponById holds one entry per id for the whole Attached unit, and a
   * leader's weapon can share its name with the bodyguard's and differ (LEADER-WEAPON: the dice use the striker's own).
   */
  weaponOf(weaponId: string, ownerId = ''): Dict {
    // GODOT DEFECT LEADER-WEAPON (copied): the panel lists the unit's profile. Fixed (04.01): the striker's own.
    if (ownerId !== '' && !godotDefect(this.ctx, 'LEADER-WEAPON')) {
      for (const w of (gget(gget(this.unit(ownerId), 'meta', {}), 'weapons', []) ?? []) as Dict[]) if (generateWeaponId(gstr(gget(w, 'name', '')), gstr(gget(w, 'type', ''))) === weaponId) return w;
    }
    return this.weaponById[weaponId] ?? {};
  }

  /** A weapon list row: "Choppa (A:3 S:4 AP:-1 D:1)". */
  weaponRowText(weaponId: string, ownerId = ''): string {
    const w = this.weaponOf(weaponId, ownerId);
    return `${gstr(gget(w, 'name', weaponId))} (A:${gstr(gget(w, 'attacks', '1'))} S:${gstr(gget(w, 'strength', 'User'))} AP:${gstr(gget(w, 'ap', '0'))} D:${gstr(gget(w, 'damage', '1'))})`;
  }

  /** GroupTargetButton text: "→ Boyz", "→ (mixed)", "→ —". */
  groupTargetButtonText(gi: number): string {
    const tids: string[] = [];
    for (const line of this.groups[gi].lines) if (line.count > 0 && !tids.includes(line.target)) tids.push(line.target);
    if (tids.length === 1) return `→ ${this.targetName(tids[0])}`;
    if (tids.length === 0) return '→ —';
    return '→ (mixed)';
  }

  /** GroupSummary: "≈9 attacks · E[D]≈3.2". */
  groupSummaryText(gi: number): string {
    const g = this.groups[gi];
    let atks = 0.0;
    let ed = 0.0;
    for (const line of g.lines) {
      if (line.count <= 0) continue;
      const w = this.weaponOf(line.weapon, g.owner);
      atks += averageDiceNotation(gstr(gget(w, 'attacks', '1'))) * line.count + this.cleaveDice(line.weapon, line.target, line.count, g.owner);
      ed += this.estimateExpectedDamage(line.weapon, line.target, line.count, g.owner);
    }
    return `≈${atks !== Math.floor(atks) ? gdFormat('%.1f', [atks]) : gdFormat('%d', [Math.trunc(atks)])} attacks · E[D]≈${gdFormat('%.1f', [ed])}`;
  }

  /** _commit_effective: how much of this assignment can still land on its target (pools shared in order). */
  private static commitEffective(bd: Dict, targetId: string, committed: { [t: string]: number }, pools: { [t: string]: number }): number {
    if (Object.keys(bd).length === 0) return 0.0;
    if (!Object.prototype.hasOwnProperty.call(pools, targetId)) pools[targetId] = Number(gget(bd, 'wounds_remaining', 0.0));
    const already = committed[targetId] ?? 0.0;
    const uncapped = Number(gget(bd, 'effective_uncapped', 0.0));
    committed[targetId] = already + uncapped;
    return clampf(pools[targetId] - already, 0.0, uncapped);
  }

  private static landsSuffix(raw: number, lands: number): string {
    return raw - lands < 0.05 ? '' : gdFormat(' · ≈%.1f lands', [lands]);
  }

  /** _rebuild_order_rows + _update_assignments_display: the order rows, the extra-attacks rows, the totals and the overkill warning. */
  assignmentsView(): { rows: Array<{ text: string; up: boolean; down: boolean }>; extra: string[]; total: string; wasted: string; overkill: string } {
    if (!this.viewBuilt) return { rows: [], extra: [], total: '', wasted: '', overkill: '' };
    const committed: { [t: string]: number } = {};
    const pools: { [t: string]: number } = {};
    let expected = 0.0;
    let effective = 0.0;
    const rows = this.assignments.map((a, i) => {
      const swinging = (a.models ?? []).length;
      const bd = this.damageBreakdown(a.weapon, a.target, swinging, a.attacker);
      const ed = Number(gget(bd, 'expected_damage', 0.0));
      expected += ed;
      const lands = AttackAssignmentModel.commitEffective(bd, a.target, committed, pools);
      effective += lands;
      const w = this.weaponById[a.weapon] ?? {};
      return {
        text: gdFormat('%d. %s → %s (%d model%s)  E[D]≈%.1f%s', [i + 1, gstr(gget(w, 'name', a.weapon)), this.targetName(a.target), swinging, swinging === 1 ? '' : 's', ed, AttackAssignmentModel.landsSuffix(ed, lands)]),
        up: i > 0,
        down: i < this.assignments.length - 1,
      };
    });
    const extra: string[] = [];
    if (this.extraAttacksWeapons.length > 0) {
      const eaTarget = this.extraAttacksTargetId();
      for (const weapon of this.extraAttacksWeapons) {
        const name = gstr(gget(weapon, 'name', 'Unknown'));
        const wid = generateWeaponId(name, gstr(gget(weapon, 'type', '')));
        const carriers = this.carriersAcrossGroup(wid);
        const bd = this.damageBreakdown(wid, eaTarget, carriers.length);
        const ed = Number(gget(bd, 'expected_damage', 0.0));
        expected += ed;
        const lands = AttackAssignmentModel.commitEffective(bd, eaTarget, committed, pools);
        effective += lands;
        extra.push(gdFormat('- %s → %s (%d model%s) [Extra Attacks — resolves last, E[D]≈%.1f%s]', [name, this.targetName(eaTarget), carriers.length, carriers.length === 1 ? '' : 's', ed, AttackAssignmentModel.landsSuffix(ed, lands)]));
      }
    }
    let total = '';
    let wasted = '';
    let overkill = '';
    if (expected > 0.0) {
      total = gdFormat('Total expected damage: %.1f', [expected]);
      const w = Math.max(0.0, expected - effective);
      if (w >= 0.05) wasted = gdFormat('≈%.1f lands · ≈%.1f thrown away', [effective, w]);
      const saturated: string[] = [];
      for (const tid of Object.keys(committed)) {
        const pledged = committed[tid];
        const pool = pools[tid] ?? 0.0;
        if (pledged > pool + 0.05) saturated.push(`${this.targetName(tid)} has ≈${bdNum(pool)} wound${Math.abs(pool - 1.0) < 0.05 ? '' : 's'} left but ≈${bdNum(pledged)} damage aimed at it`);
      }
      if (saturated.length) overkill = `⚠ Overkill — ${saturated.join('; ')}. The surplus does NOT carry to another unit: re-target a section (→) or Split… it.`;
    }
    return { rows, extra, total, wasted, overkill };
  }

  /** _breakdown_rows + _render_breakdown_table / _render_breakdown_footnotes, as plain rows. */
  breakdownView(): Array<{ head: string; rows: Array<[string, string, string, string]>; notes: string[] }> {
    const items: Array<{ weapon: string; target: string; models: number; owner: string; extra: boolean }> = this.assignments.map((a) => ({ weapon: a.weapon, target: a.target, models: (a.models ?? []).length, owner: a.attacker, extra: false }));
    if (this.extraAttacksWeapons.length > 0) {
      const ea = this.extraAttacksTargetId();
      for (const weapon of this.extraAttacksWeapons) {
        const wid = generateWeaponId(gstr(gget(weapon, 'name', '')), gstr(gget(weapon, 'type', '')));
        const carriers = this.carriersAcrossGroup(wid);
        items.push({ weapon: wid, target: ea, models: carriers.length, owner: carriers.length ? mkUnit(carriers[0]) : '', extra: true });
      }
    }
    const out: Array<{ head: string; rows: Array<[string, string, string, string]>; notes: string[] }> = [];
    for (const it of items) {
      const bd = this.damageBreakdown(it.weapon, it.target, it.models, it.owner);
      if (Object.keys(bd).length === 0) continue;
      const s = (n: number): string => (n === 1 ? '' : 's');
      const pct = (p: number): string => gdFormat('%.0f%%', [p * 100.0]);
      let save: string;
      if (bd.effective_save >= 7) save = `Sv ${bd.target_save}+ ${bdAp(bd.ap)} → no save`;
      else if (bd.uses_invuln) save = `${bd.target_invuln}++ invuln (ignores ${bdAp(bd.ap)})`;
      else save = `Sv ${bd.target_save}+ ${bdAp(bd.ap)} → ${bd.modified_save}+`;
      const rows: Array<[string, string, string, string]> = [
        ['ATTACKS', `${bd.attacks_str} each × ${bd.models} model${s(bd.models)}${bd.cleave ? ` + ${bd.cleave} Cleave` : ''}`, '—', `${bdNum(bd.total_attacks)} attacks`],
        ['HIT', `WS ${bd.skill}+`, pct(bd.p_hit), `${bdNum(bd.expected_hits)} hits`],
        ['WOUND', `S${bd.strength} vs T${bd.toughness} → ${bd.wound_need}+`, pct(bd.p_wound), `${bdNum(bd.expected_wounds)} wounds`],
        ['SAVE', save, `${pct(bd.p_unsaved)} fail`, `${bdNum(bd.expected_unsaved)} unsaved`],
        ['DAMAGE', `${bd.damage_str} per unsaved wound`, '—', `${bdNum(bd.expected_damage / Math.max(0.0001, bd.p_damage_through))} damage`],
      ];
      if (bd.fnp >= 2 && bd.fnp <= 6) rows.push(['FNP', `Feel No Pain ${bd.fnp}+`, `${pct(1.0 - bd.p_damage_through)} ignored`, `${bdNum(bd.expected_damage)} damage`]);
      rows.push(['SLAIN', `${bd.wounds_per_model} wound${s(bd.wounds_per_model)} per model`, '—', `≈${bdNum(bd.expected_slain)} of ${bd.alive_models} slain`]);
      rows.push(['LANDS', `${gstr(gget(bd, 'target_name', 'target'))} has ${bdNum(Number(gget(bd, 'wounds_remaining', 0.0)))} wound${isEqualApprox(Number(gget(bd, 'wounds_remaining', 0.0)), 1.0) ? '' : 's'} left`, '—', `≈${bdNum(Number(gget(bd, 'effective_damage', 0.0)))} of ${bdNum(bd.expected_damage)} damage`]);
      const notes: string[] = [];
      if (bd.wasted_damage >= 0.05) notes.push(`⚠ ${bd.damage_str} damage per wound vs ${bd.wounds_per_model}-wound models — ≈${bdNum(bd.wasted_damage)} of the ${bdNum(bd.expected_damage)} damage is lost to overkill.`);
      const poolWaste = Math.max(0.0, Number(gget(bd, 'effective_uncapped', 0.0)) - Number(gget(bd, 'wounds_remaining', 0.0)));
      if (poolWaste >= 0.05) notes.push(`⚠ This alone is ≈${bdNum(poolWaste)} more damage than ${gstr(gget(bd, 'target_name', 'the target'))} has wounds left (${bdNum(Number(gget(bd, 'wounds_remaining', 0.0)))}) — the surplus is wasted, it does not carry over to another unit.`);
      notes.push(`Not modelled: ${[...(bd.unmodelled as string[]), 're-rolls / modifiers / cover / stratagems'].join(', ')}.`);
      out.push({ head: `⚔ ${bd.weapon_name} → ${this.targetName(it.target)} · ${it.models} model${s(it.models)}${it.extra ? ' · Extra Attacks' : ''}`, rows, notes });
    }
    return out;
  }

  /** A deterministic snapshot of the plan (tests / goldens). */
  snapshot(): Dict {
    return {
      groups: this.groups.map((g) => ({ owner: g.owner, weapons: [...g.weapons], models: [...g.models], label: g.label, split: g.split, lines: g.lines.map((l) => ({ ...l })) })),
      assignments: this.assignments.map((a) => ({ attacker: a.attacker, weapon: a.weapon, target: a.target, models: [...(a.models ?? [])] })),
      component_targets: structuredClone(this.componentTargets),
    };
  }
}

/** Godot String.capitalize: "boss_nob" -> "Boss Nob" (snake / camel case split into capitalised words). */
export function capitalize(s: string): string {
  const spaced = s
    .replace(/_/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim();
  return spaced
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.substring(1).toLowerCase())
    .join(' ');
}

// ── the board's rendering of the dialog (ids / names mirror the Godot nodes the scenarios click) ─────

const escHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The dialog's HTML. `mine`: this seat assigns (else the buttons are disabled); `breakdownOpen`: the damage breakdown is unfolded. */
export function attackDialogHtml(m: AttackAssignmentModel, opts: { mine: boolean; breakdownOpen: boolean }): string {
  const dis = opts.mine ? '' : ' disabled';
  const ids = m.targetIds();
  const out: string[] = [`<div id="AttackAssignmentDialog" class="aad" data-unit="${escHtml(m.unitId)}" data-groups="${m.groups.length}" data-targets="${ids.length}"><div class="aad-title" id="aad-title"><b>${escHtml(m.title)}</b></div><div id="Content">`];
  out.push(`<div id="EligibleCountLabel">${escHtml(m.eligibleCountText())}</div>`);
  const sitting = m.sittingOutText();
  if (sitting) out.push(`<div id="SittingOutNote" class="aad-warn" title="Only models engaged with an enemy can be selected to fight (11e). These models are too far away to swing this activation — pile in closer next time, or accept that this part of the unit sits the fight out.">${escHtml(sitting)}</div>`);
  if (m.extraAttacksWeapons.length > 0) {
    out.push('<div class="aad-ea"><div>Extra Attacks (auto-included with any weapon choice):</div>');
    for (const w of m.extraAttacksWeapons) out.push(`<div class="aad-ea-row"><b>+ ${escHtml(gstr(gget(w, 'name', 'Unknown')))}</b> (A:${escHtml(gstr(gget(w, 'attacks', '1')))} S:${escHtml(gstr(gget(w, 'strength', 'User')))} AP:${escHtml(gstr(gget(w, 'ap', '0')))} D:${escHtml(gstr(gget(w, 'damage', '1')))}) <i>[Extra Attacks]</i></div>`);
    if (m.eaTargetIndex >= 0) {
      out.push(`<div>Extra Attacks target:</div><div id="ExtraAttacksTargetList" class="aad-list">`);
      ids.forEach((tid, i) => out.push(`<button data-ui="aad-ea-target" data-target="${escHtml(tid)}" class="${i === m.eaTargetIndex ? 'on' : ''}"${dis}>${escHtml(m.targetName(tid))}</button>`));
      out.push('</div>');
    }
    out.push('</div>');
  }
  out.push(`<div id="GroupsHeader">${escHtml(m.groupsHeaderText())}</div><div id="GroupsBox">`);
  m.groups.forEach((g, gi) => {
    const reach = m.targetsForGroup(gi);
    const canSplit = g.models.length > 1 && (g.weapons.length > 1 || m.splitTargets(gi).length > 1);
    out.push(`<div class="aad-group${gi === m.focusedGroup ? ' focused' : ''}" id="Group${gi}" data-group="${gi}" data-split="${g.split}"><div class="aad-group-head"><span id="Group${gi}-GroupLabel" class="aad-group-label">${escHtml(`${g.label} ×${g.models.length}`)}</span> `);
    out.push(`<button data-ui="aad-group-target" data-group="${gi}" id="Group${gi}-GroupTargetButton" title="${escHtml(`Click to send this section at a different target (in Engagement Range of it: ${reach.map((t) => m.targetName(t)).join(', ')})`)}"${reach.length < 2 || !opts.mine ? ' disabled' : ''}>${escHtml(m.groupTargetButtonText(gi))}</button>`);
    if (canSplit) out.push(` <button data-ui="aad-split" data-group="${gi}" id="Group${gi}-SplitButton" title="Divide this section between several weapons or several targets"${dis}>${g.split ? 'Merge' : 'Split…'}</button>`);
    out.push('</div>');
    if (!g.split) {
      const sel = g.lines.length ? g.lines[0].weapon : '';
      out.push(`<div class="aad-list" id="Group${gi}-WeaponList">`);
      for (const wid of g.weapons) out.push(`<button data-ui="aad-weapon" data-group="${gi}" data-weapon="${escHtml(wid)}" class="${wid === sel ? 'on' : ''}"${dis}>${escHtml(m.weaponRowText(wid, g.owner))}</button>`);
      out.push('</div>');
    } else {
      out.push(`<div class="aad-split" id="Group${gi}-SplitBox">`);
      const seen = new Map<string, number>();
      m.splitRowLines(g).forEach((line, li) => {
        seen.set(line.weapon, (seen.get(line.weapon) ?? 0) + 1);
        const suffix = seen.get(line.weapon) === 1 ? '' : `_${seen.get(line.weapon)}`;
        const w = m.weaponById[line.weapon] ?? {};
        out.push(`<div class="aad-split-row" id="SplitRow_${escHtml(line.weapon + suffix)}" data-line="${li}"><span>${escHtml(gstr(gget(w, 'name', line.weapon)))}</span> <button data-ui="aad-count" data-group="${gi}" data-line="${li}" data-delta="-1"${line.count <= 0 || !opts.mine ? ' disabled' : ''}>−</button><span class="aad-count" id="Count_${escHtml(line.weapon + suffix)}">${line.count}</span><button data-ui="aad-count" data-group="${gi}" data-line="${li}" data-delta="1"${line.count >= g.models.length || !opts.mine ? ' disabled' : ''}>+</button> <button data-ui="aad-line-target" data-group="${gi}" data-line="${li}" id="LineTarget_${escHtml(line.weapon + suffix)}" title="Click to send this row's models at a different target"${m.splitTargets(gi).length < 2 || !opts.mine ? ' disabled' : ''}>→ ${escHtml(m.targetName(line.target))}</button></div>`);
      });
      out.push('</div>');
    }
    out.push(`<div class="aad-summary hint" id="Group${gi}-GroupSummary">${escHtml(m.groupSummaryText(gi))}</div></div>`);
  });
  out.push('</div><div>Target:</div><div id="TargetList" class="aad-list">');
  ids.forEach((tid, i) => out.push(`<button data-ui="aad-target" data-target="${escHtml(tid)}" class="${i === m.selectedTargetIndex ? 'on' : ''}"${dis}>${escHtml(`${m.targetName(tid)} (in engagement range)`)}</button>`));
  out.push('</div>');
  if (m.componentsDisagreeOnTargets()) out.push('<div id="SplitEngagementNote" class="aad-warn">This unit\'s sections are locked with different enemies — each can only attack what IT is in Engagement Range of, so a section may not follow the target picked above.</div>');
  const none = ids.length === 0;
  const nd = none || !opts.mine ? ' disabled' : '';
  out.push('<div id="ButtonContainer" class="aad-buttons">');
  out.push(`<button data-ui="aad-best" id="BestKrumpButton" title="Auto-pick the best melee weapon for each section and spread the sections across the engaged units, so no target is given more damage than it has wounds left"${nd}>Best Weapons ✨</button>`);
  out.push(`<button data-ui="aad-assign" id="AssignButton" title="Point the highlighted section's selected weapon at the selected target"${nd}>Add Assignment</button>`);
  out.push(`<button data-ui="aad-all" id="AllToTargetButton" title="Send every section at the selected target (each keeps its own weapon)"${nd}>All to Target</button>`);
  out.push(`<button data-ui="aad-confirm" id="ConfirmButton" class="aad-fight"${nd}>Fight!</button>`);
  if (none) out.push(`<button data-ui="aad-skip" id="SkipFightButton" title="End this unit's activation — it has no one to attack"${dis}>End Fight (No Targets)</button>`);
  out.push(`<button data-ui="aad-back" id="BackToSelectionButton" title="Un-pick this unit and choose a different one to fight (nothing is assigned yet)"${dis}>◀ Back — Pick Another Unit</button></div>`);
  if (none) out.push('<div id="NoTargetsLabel">No enemy units within Engagement Range — this unit cannot make melee attacks.</div>');
  if (m.warning) out.push(`<div id="aad-warning" class="bad">${escHtml(m.warning)}</div>`);
  if (m.toast) out.push(`<div id="aad-toast" class="hint">${escHtml(m.toast)}</div>`);
  out.push(`<div id="AssignmentsLabel" title="${escHtml(ORDER_TOOLTIP)}">Assignments — resolve in this order:</div><div id="OrderHintLabel" class="hint" title="${escHtml(ORDER_TOOLTIP)}">▲▼ reorders. Weapons swing top to bottom — put the big-damage profile first while the target is fresh.</div>`);
  const v = m.assignmentsView();
  out.push('<div id="AssignmentOrderBox">');
  v.rows.forEach((r, i) => out.push(`<div class="aad-order-row" id="OrderRow${i}"><button data-ui="aad-order" data-idx="${i}" data-dir="-1" id="OrderRow${i}-MoveUp" title="${escHtml(ORDER_TOOLTIP)}"${r.up && opts.mine ? '' : ' disabled'}>▲</button><button data-ui="aad-order" data-idx="${i}" data-dir="1" id="OrderRow${i}-MoveDown" title="${escHtml(ORDER_TOOLTIP)}"${r.down && opts.mine ? '' : ' disabled'}>▼</button> <span class="aad-order-label">${escHtml(r.text)}</span></div>`));
  out.push('</div><div id="AssignmentsDisplay">');
  for (const l of v.extra) out.push(`<div>${escHtml(l)}</div>`);
  if (v.total) out.push(`<div><b>${escHtml(v.total)}</b>${v.wasted ? ` <span class="aad-warn">${escHtml(v.wasted)}</span>` : ''}</div>`);
  if (v.overkill) out.push(`<div class="aad-warn">${escHtml(v.overkill)}</div>`);
  out.push('</div>');
  out.push(`<button data-ui="aad-breakdown" id="BreakdownToggleButton" class="aad-flat" title="Show how each E[D] figure is built: attacks → hits → wounds → failed saves → damage → models slain">${opts.breakdownOpen ? '▼ Hide damage breakdown' : '▶ Show damage breakdown'}</button>`);
  if (opts.breakdownOpen) {
    out.push('<div id="BreakdownDisplay">');
    const items = m.breakdownView();
    if (items.length === 0) out.push('<i>Nothing assigned yet — pick a weapon for a section above.</i>');
    for (const it of items) {
      out.push(`<div class="aad-bd-head"><b>${escHtml(it.head)}</b></div><table class="aad-bd"><tr><th>STEP</th><th>NEEDS</th><th>CHANCE</th><th>EXPECTED</th></tr>`);
      for (const [a, b, c, d] of it.rows) out.push(`<tr><td><b>${escHtml(a)}</b></td><td>${escHtml(b)}</td><td>${escHtml(c)}</td><td>${escHtml(d)}</td></tr>`);
      out.push('</table>');
      for (const n of it.notes) out.push(`<div class="hint">${escHtml(n)}</div>`);
    }
    out.push('</div>');
  }
  out.push('</div></div>');
  return out.join('');
}

/**
 * A click inside the dialog (data-ui="aad-*"): the model change, or the action to dispatch
 * ({action}) for Fight! / Back / Skip. Returns null when nothing is to be sent.
 */
export function attackDialogClick(m: AttackAssignmentModel, ui: string, el: { dataset: { [k: string]: string | undefined } }, player: number): { action: Dict } | null {
  const gi = Number(el.dataset.group ?? -1);
  const li = Number(el.dataset.line ?? -1);
  m.toast = '';
  if (ui !== 'aad-confirm') m.warning = '';
  switch (ui) {
    case 'aad-weapon':
      m.selectGroupWeapon(gi, String(el.dataset.weapon ?? ''));
      return null;
    case 'aad-group-target':
      m.setFocusedGroup(gi);
      m.cycleGroupTarget(gi);
      return null;
    case 'aad-split':
      m.toggleSplit(gi);
      return null;
    case 'aad-count': {
      const g = m.groups[gi];
      if (g && g.lines[li]) m.setSplitCount(gi, li, g.lines[li].count + Number(el.dataset.delta ?? 0));
      return null;
    }
    case 'aad-line-target':
      m.setFocusedGroup(gi);
      m.cycleLineTarget(gi, li);
      return null;
    case 'aad-target':
      m.selectTarget(String(el.dataset.target ?? ''));
      return null;
    case 'aad-ea-target':
      m.selectExtraAttacksTarget(String(el.dataset.target ?? ''));
      m.rebuildAssignments();
      return null;
    case 'aad-best':
      m.bestWeapons();
      return null;
    case 'aad-assign':
      m.assign(m.focusedWeapon());
      return null;
    case 'aad-all':
      m.allToTarget();
      return null;
    case 'aad-order':
      m.moveOrder(Number(el.dataset.idx ?? -1), Number(el.dataset.dir ?? 0));
      return null;
    case 'aad-confirm': {
      const a = m.confirmAction(player);
      return a === null ? null : { action: a };
    }
    case 'aad-back':
      return { action: m.backAction(player) };
    case 'aad-skip':
      return { action: m.skipAction(player) };
    default:
      return null;
  }
}
