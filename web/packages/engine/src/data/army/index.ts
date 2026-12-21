// Army data domain (checklist 1.5): army JSON -> the army Godot holds after
// ArmyListManager.load_army_list, the army -> state step, and the 11e
// detachment / enhancement construction checks. Pure: tables are injected
// (generated/army-40kdc.json, built by ./build.ts).
export type { ArmyDataTables } from './data.ts';
export { reduceTables, ENHANCEMENT_FIELDS, DETACHMENT_FIELDS } from './data.ts';
export {
  loadArmyList,
  loadArmyListDetailed,
  validateArmyConstructionPoints,
  validateWeaponAbilities,
  parseTransportData,
  parseFiringDeckValue,
  expectedModelCount,
  parseCompositionEntry,
  assignDisplayNames,
  UNIT_STATUS,
  STANDARD_GAME_SIZES,
} from './load.ts';
export type { ArmyLoadContext, ArmyLoadResult, ConstructionResult } from './load.ts';
export { applyArmyToGameState } from './apply.ts';
export type { ArmyState } from './apply.ts';
export {
  detKey,
  namesFromArmy,
  namesFromFaction,
  factionOf,
  playerDetachments,
  playerDetachmentKeys,
  playerHas,
  dpPool,
  records as detachmentRecords,
  constructionProblems,
  allowedDispositions,
  allowedDispositionsFor,
  declaredDisposition,
} from './army-detachments.ts';
export {
  norm as enhancementNorm,
  findDetachment,
  findEnhancement,
  enhancementExists,
  parseRestriction,
  expandAlternatives,
  bearerViolation,
  bearerProblem,
  isUpgrade,
  onePerArmy,
  armyDetachmentNames,
  validateArmyEnhancements,
} from './enhancement-rules.ts';
export { validateAbilities, ABILITY_REGISTRY } from './ability-registry.ts';
