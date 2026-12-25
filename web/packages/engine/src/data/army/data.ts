// The 40kdc records the army loader reads (EnhancementRules11e.gd:30-31,
// OrkEnhancements11e.gd:56-57: data/40kdc/enhancements.json and
// detachments.json), reduced at build time to the fields those modules read
// (src/data/army/build.ts -> generated/army-40kdc.json). Record order and
// field order are the file's.
import type { Obj } from './godot.ts';

export const ENHANCEMENT_FIELDS = [
  'id',
  'name',
  'detachment_id',
  'keyword_restrictions',
  'upgrade_tag',
  'keyword_restriction_groups',
  'exclusion_keywords',
  'rules_text',
  'superseded_by_codex',
  'granted_weapon',
] as const;

export const DETACHMENT_FIELDS = [
  'id',
  'name',
  'faction_id',
  'enhancement_ids',
  'detachment_points',
  'force_dispositions',
  'tags',
  'superseded_by_codex',
] as const;

export interface ArmyDataTables {
  enhancements: Obj[];
  detachments: Obj[];
}

/** Keep only `fields` of each record, in the record's own key order. */
export function reduceRecords(records: unknown[], fields: readonly string[]): Obj[] {
  const want = new Set(fields);
  return records.map((r) => {
    const o: Obj = {};
    for (const k of Object.keys(r as Obj)) if (want.has(k)) o[k] = (r as Obj)[k];
    return o;
  });
}

/** Build-time reduction of the parsed 40kdc files. */
export function reduceTables(enhancements: unknown[], detachments: unknown[]): ArmyDataTables {
  return {
    enhancements: reduceRecords(enhancements, ENHANCEMENT_FIELDS),
    detachments: reduceRecords(detachments, DETACHMENT_FIELDS),
  };
}
