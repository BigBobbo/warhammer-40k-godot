// Ability table and effects vocabulary (checklist 1.5 "export" items):
// UnitAbilityManager.ABILITY_EFFECTS (40k/autoloads/UnitAbilityManager.gd:57)
// and every constant of EffectPrimitives.gd (effect type names, durations,
// _EFFECT_FLAG_MAP, _INSTANT_EFFECTS). They are GDScript constants, so the
// shipped data (generated/abilities-tables.json) is Godot's own dump
// (40k/tools/parity/datagoldens/abilities.gd). Applying effects
// (EffectPrimitives.apply_effects & co) is rules code: Phase 2 item 8.

type Obj = { [k: string]: any };

export interface AbilityTablesData {
  /** ability name -> definition, declaration order */
  ABILITY_EFFECTS: { [name: string]: Obj };
  /** EffectPrimitives constants, declaration order */
  EFFECT_PRIMITIVES: { [name: string]: any };
}

export class AbilityTables {
  readonly d: AbilityTablesData;
  constructor(d: AbilityTablesData) {
    this.d = d;
  }
  /** UnitAbilityManager.get_ability_effect_definition: the stored dict or {}. */
  getAbilityEffectDefinition(name: string): Obj {
    return Object.hasOwn(this.d.ABILITY_EFFECTS, name) ? this.d.ABILITY_EFFECTS[name] : {};
  }
  /** UnitAbilityManager.is_ability_implemented */
  isAbilityImplemented(name: string): boolean {
    const def = this.getAbilityEffectDefinition(name);
    return Object.hasOwn(def, 'implemented') ? def.implemented : false;
  }
  /** UnitAbilityManager.get_implemented_abilities (table order) */
  getImplementedAbilities(): string[] {
    return Object.keys(this.d.ABILITY_EFFECTS).filter((n) => Boolean(this.d.ABILITY_EFFECTS[n].implemented));
  }
  /** An EffectPrimitives constant (e.g. "GRANT_INVULN" -> "grant_invuln"). */
  effectConstant(name: string): any {
    return this.d.EFFECT_PRIMITIVES[name];
  }
}
