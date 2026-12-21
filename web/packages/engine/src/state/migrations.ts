// .w40ksave format migrations: a port of the migration half of
// 40k/autoloads/StateSerializer.gd (SAVE-3). Each step mutates the parsed save
// dict in place and returns it, exactly as the GDScript does.
//
// Format versions:
//   1.0.0  initial
//   1.1.0  migration system; formations backfill; all top-level sections and
//          player VP/CP fields exist
//   1.2.0  ISS-037: unit stats `invulnerable_save` -> `invuln`
//   1.3.0  renamed 11e dataset ability names -> engine dispatch spellings
//          (ArmyListManager.ABILITY_NAME_CANON)

export const CURRENT_VERSION = '1.3.0';
export const MINIMUM_MIGRATABLE_VERSION = '1.0.0';

type Obj = { [key: string]: unknown };

const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);

/** ArmyListManager.ABILITY_NAME_CANON (40k/autoloads/ArmyListManager.gd). */
export const ABILITY_NAME_CANON: { readonly [name: string]: string } = Object.freeze({
  'Da Jump (Psychic)': 'Da Jump',
});

/** Godot String.to_int(): digits up to the first '.', '-' flips the sign while no digit has been read. */
export function godotStringToInt(s: string): number {
  const dot = s.indexOf('.');
  const to = dot >= 0 ? dot : s.length;
  let integer = 0;
  let sign = 1;
  for (let i = 0; i < to; i++) {
    const c = s[i];
    if (c >= '0' && c <= '9') integer = integer * 10 + (c.charCodeAt(0) - 48);
    else if (integer === 0 && c === '-') sign = -sign;
  }
  return integer * sign;
}

/** StateSerializer._compare_versions: -1, 0 or 1. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.');
  const pb = b.split('.');
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const na = i < pa.length ? godotStringToInt(pa[i]) : 0;
    const nb = i < pb.length ? godotStringToInt(pb[i]) : 0;
    if (na < nb) return -1;
    if (na > nb) return 1;
  }
  return 0;
}

export interface Migration {
  target: string;
  migrate: (data: Obj, log: string[]) => Obj;
}

/** StateSerializer._register_migrations. */
export const MIGRATIONS: { readonly [from: string]: Migration } = Object.freeze({
  '1.0.0': { target: '1.1.0', migrate: migrate_1_0_0_to_1_1_0 },
  '1.1.0': { target: '1.2.0', migrate: migrate_1_1_0_to_1_2_0 },
  '1.2.0': { target: '1.3.0', migrate: migrate_1_2_0_to_1_3_0 },
});

/** StateSerializer._is_version_migratable. */
export function isVersionMigratable(version: string): boolean {
  if (version === CURRENT_VERSION) return true;
  if (compareVersions(version, MINIMUM_MIGRATABLE_VERSION) < 0) return false;
  if (compareVersions(version, CURRENT_VERSION) > 0) return false;
  let cur = version;
  let steps = 0;
  while (cur !== CURRENT_VERSION && steps < 100) {
    const m = MIGRATIONS[cur];
    if (m === undefined) return false;
    cur = m.target;
    steps++;
  }
  return cur === CURRENT_VERSION;
}

export type MigrateResult = { ok: true; data: Obj; steps: number } | { ok: false; error: string };

/**
 * StateSerializer.migrate_save_data. Like Godot, it works on a deep copy
 * (`data.duplicate(true)`) unless the save is already current.
 */
export function migrateSaveData(data: Obj, log: string[] = []): MigrateResult {
  const ser = data._serialization;
  if (!isObj(ser)) return { ok: false, error: 'Cannot migrate data without _serialization metadata' };
  const version = typeof ser.version === 'string' ? ser.version : '';
  if (version === '') return { ok: false, error: 'Cannot migrate data with empty version' };
  if (version === CURRENT_VERSION) return { ok: true, data, steps: 0 };
  if (compareVersions(version, MINIMUM_MIGRATABLE_VERSION) < 0) {
    return { ok: false, error: `Save version ${version} is too old to migrate (minimum: ${MINIMUM_MIGRATABLE_VERSION})` };
  }
  if (compareVersions(version, CURRENT_VERSION) > 0) {
    return { ok: false, error: `Save version ${version} is newer than current ${CURRENT_VERSION} — cannot downgrade` };
  }
  log.push(`Migrating save from version ${version} to ${CURRENT_VERSION}`);
  let migrated = structuredClone(data);
  let cur = version;
  let count = 0;
  while (cur !== CURRENT_VERSION && count < 100) {
    const m = MIGRATIONS[cur];
    if (m === undefined) return { ok: false, error: `No migration registered for version ${cur}` };
    log.push(`Running migration ${cur} -> ${m.target}`);
    migrated = m.migrate(migrated, log);
    if (Object.keys(migrated).length === 0) return { ok: false, error: `Migration ${cur} -> ${m.target} returned empty data` };
    (migrated._serialization as Obj).version = m.target;
    cur = m.target;
    count++;
  }
  if (count >= 100) return { ok: false, error: 'Migration chain exceeded safety limit (100)' };
  return { ok: true, data: migrated, steps: count };
}

/** Godot `v > 0` style comparison on a JSON value (numbers and bools compare numerically). */
function num(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return Number.NaN;
}

export function migrate_1_0_0_to_1_1_0(data: Obj, log: string[] = []): Obj {
  if (!(Object.hasOwn(data, 'factions'))) data.factions = {};
  if (!(Object.hasOwn(data, 'unit_visuals'))) data.unit_visuals = {};
  if (!(Object.hasOwn(data, 'phase_log'))) data.phase_log = [];
  if (!(Object.hasOwn(data, 'history'))) data.history = [];

  if (Object.hasOwn(data, 'meta') && isObj(data.meta)) {
    const meta = data.meta;
    if (!(Object.hasOwn(meta, 'battle_round'))) {
      meta.battle_round = Object.hasOwn(meta, 'turn_number') ? meta.turn_number : 1;
      log.push(`1.0.0->1.1.0: added battle_round = ${String(meta.battle_round)}`);
    }
    const savedPhase = Object.hasOwn(meta, 'phase') ? meta.phase : 0;
    if (num(savedPhase) > 0) {
      if (!(Object.hasOwn(meta, 'formations_declared'))) meta.formations_declared = true;
      if (!(Object.hasOwn(meta, 'formations_p1_confirmed'))) meta.formations_p1_confirmed = true;
      if (!(Object.hasOwn(meta, 'formations_p2_confirmed'))) meta.formations_p2_confirmed = true;
      if (!(Object.hasOwn(meta, 'formations'))) meta.formations = defaultFormations();
    }
    meta.version = '1.1.0';
  }

  if (Object.hasOwn(data, 'players') && isObj(data.players)) {
    for (const key of Object.keys(data.players)) {
      const p = data.players[key];
      if (isObj(p)) {
        if (!(Object.hasOwn(p, 'bonus_cp_gained_this_round'))) p.bonus_cp_gained_this_round = 0;
        if (!(Object.hasOwn(p, 'primary_vp'))) p.primary_vp = 0;
        if (!(Object.hasOwn(p, 'secondary_vp'))) p.secondary_vp = 0;
      }
    }
  }
  return data;
}

export function migrate_1_1_0_to_1_2_0(data: Obj, log: string[] = []): Obj {
  let normalized = 0;
  const units = isObj(data.units) ? data.units : {};
  for (const id of Object.keys(units)) {
    const unit = units[id];
    const meta = isObj(unit) && isObj(unit.meta) ? unit.meta : null;
    const stats = meta !== null && isObj(meta.stats) ? meta.stats : null;
    if (stats === null || !(Object.hasOwn(stats, 'invulnerable_save'))) continue;
    const v = stats.invulnerable_save;
    delete stats.invulnerable_save;
    const invuln = Object.hasOwn(stats, 'invuln') ? stats.invuln : 0;
    if (!(Object.hasOwn(stats, 'invuln')) || (num(v) > 0 && (num(invuln) === 0 || num(v) < num(stats.invuln)))) {
      stats.invuln = v;
    }
    normalized++;
  }
  log.push(`1.1.0->1.2.0: normalized ${normalized} invuln entries`);
  return data;
}

export function migrate_1_2_0_to_1_3_0(data: Obj, log: string[] = []): Obj {
  let renamed = 0;
  const units = isObj(data.units) ? data.units : {};
  for (const id of Object.keys(units)) {
    const unit = units[id];
    const meta = isObj(unit) && isObj(unit.meta) ? unit.meta : null;
    const abilities = meta !== null && Array.isArray(meta.abilities) ? meta.abilities : [];
    for (const ability of abilities) {
      if (!isObj(ability)) continue;
      const name = Object.hasOwn(ability, 'name') ? ability.name : '';
      const canon = typeof name === 'string' && Object.hasOwn(ABILITY_NAME_CANON, name) ? ABILITY_NAME_CANON[name] : '';
      if (canon !== '') {
        ability.name = canon;
        renamed++;
      }
    }
  }
  log.push(`1.2.0->1.3.0: canonicalized ${renamed} ability names`);
  return data;
}

/** The formations default both GameState.load_from_snapshot and migration 1.0.0 -> 1.1.0 write. */
export function defaultFormations(): Obj {
  return {
    '1': { leader_attachments: {}, transport_embarkations: {}, reserves: [] },
    '2': { leader_attachments: {}, transport_embarkations: {}, reserves: [] },
  };
}
