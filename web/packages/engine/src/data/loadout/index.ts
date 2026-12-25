// Loadout domain: which weapons a unit/model carries (UnitLoadoutResolver +
// RulesEngine MA-LOADOUT stamping) and the legacy weapon tables.
// Runtime data: src/data/generated/loadout-index.json, loadout-legacy-weapons.json.
export { LoadoutResolver, menuSlugs, parseWargearSlugs } from './resolver.ts';
export type { ResolverOptions } from './resolver.ts';
export type { LoadoutIndex, ModelRole, WargearOption, LoadoutSources } from './ingest.ts';
export { buildLoadoutIndex } from './ingest.ts';
export { slug as loadoutSlug, baseName as weaponBaseName, stripUnitSuffix, LEGACY_NAME_SUFFIX, LEGACY_SLUG_SUFFIX } from './names.ts';
export {
  LOADOUT_RESOLVER_VERSION,
  generateWeaponId,
  getModelWeaponIds,
  ensureLoadoutResolved,
  modelAllowsWeapon,
  roleWeaponMenus,
  kitsMatchWeapons,
  datasheetModelKits,
  positionalRoles,
  loadoutSignature,
  getSpecialWeaponModelIds,
  attachedUnitComponentIds,
  attachedCharacterIds,
  getUnitWeapons,
} from './stamping.ts';
export type { LegacyWeaponTables, LoadoutContext } from './stamping.ts';
export { stampSafeView, unitNeedsLoadoutStamp } from './view.ts';
