// .w40ksave load/save: a port of the load path that the game's Load menu runs
// (Godot 4.4.1):
//
//   SaveLoadManager._load_game_from_path(path)
//     -> FileAccess.get_as_text()
//     -> StateSerializer.deserialize_game_state(text)        = deserializeGameState()
//          _is_compressed -> base64 + gunzip -> JSON.parse -> _validate_serialized_data
//          -> migrate_save_data -> _validate_unit_data (SAVE-18 repairs)
//          -> _prepare_from_serialization (drop _serialization, Vector2 restore, int fields)
//     -> StateSchema.validate (warn only)                    = validateStateSchema()
//     -> GameState.load_from_snapshot(state)                 = loadFromSnapshot()
//
// and the write side, StateSerializer.serialize_game_state (serializeGameState()).
//
// Values are the GodotValue model from schema.ts (GodotVector2 & co. for the
// non-JSON types). Nothing here reads a clock, a file or a global: the caller
// passes the text/bytes, a gzip codec and (for saving) the timestamp.
//
// What is NOT reproduced (the managers' data, not the serializer):
//   * board.terrain_features of a save with a `board.terrain_layout`: Godot
//     reloads them from the layout file (TerrainManager.load_terrain_layout).
//     With `LoadOptions.layouts` (ctx.data.terrainLayouts) the TS loader does
//     the same; without it, it keeps the saved features and reports the layout
//     in `LoadResult.notes.terrainLayoutReload`. The board is outside the state hash.
//   * stratagem_manager.player_faction_stratagems: StratagemManager.load_state
//     rebuilds the lists from its faction stratagem registry. Outside the hash.

import { godotDefectOn } from '../engine/defects.ts';
import { computeStateHash } from './hash.ts';
import { canonicalizeNumbers, compareCodePoints, godotJsonEscape, godotJsonFloat, godotStringify } from './canonical.ts';
import type { CanonicalValue } from './canonical.ts';
import { godotStringHash } from './hash.ts';
import { parseGodotJsonText } from './godot-json.ts';
import { CURRENT_VERSION, defaultFormations, isVersionMigratable, migrateSaveData } from './migrations.ts';
import { GodotPackedVector2Array, GodotVector2, GodotVector3, Phase, UnitStatus } from './schema.ts';
import type { GodotState, GodotValue } from './schema.ts';

export { CURRENT_VERSION };

type Obj = { [key: string]: unknown };

const isObj = (v: unknown): v is Obj =>
  v !== null &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  !(v instanceof GodotVector2) &&
  !(v instanceof GodotVector3) &&
  !(v instanceof GodotPackedVector2Array);
const has = (o: Obj, k: string): boolean => Object.hasOwn(o, k);
/** Godot Dictionary.get(key, default): the default only when the key is absent (a stored null is returned). */
const get = (o: Obj, k: string, def: unknown): unknown => (Object.hasOwn(o, k) ? o[k] : def);
/** GDScript `int(x)` for a float. */
const gdInt = (x: number): number => Math.trunc(x);

/** StateSerializer.COMPRESSION_SIZE_THRESHOLD (characters of the JSON text). */
export const COMPRESSION_SIZE_THRESHOLD = 50 * 1024;

/** GameState._PHASE_LOG_STRIP_KEYS. */
export const PHASE_LOG_STRIP_KEYS: readonly string[] = ['_replay_diffs', '_ai_thinking_steps', '_ai_decision_records', '_ai_thinking_context'];

/** GameState._max_history_entries on desktop builds (40 on web exports). */
export const DEFAULT_MAX_HISTORY_ENTRIES = 200;

// ------------------------------------------------------------------ codecs

/** gzip as Godot's PackedByteArray.compress / decompress_dynamic(COMPRESSION_GZIP) do it. Injected: the engine has no zlib. */
export interface GzipCodec {
  gzip(data: Uint8Array): Uint8Array;
  gunzip(data: Uint8Array): Uint8Array;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX = new Int16Array(128).fill(-1);
for (let i = 0; i < B64.length; i++) B64_INDEX[B64.charCodeAt(i)] = i;

/** Marshalls.raw_to_base64 (standard alphabet, '=' padding, no line breaks). */
export function bytesToBase64(bytes: Uint8Array): string {
  const out: string[] = [];
  let chunk = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    chunk += B64[b0 >> 2] + B64[((b0 & 3) << 4) | (b1 >> 4)];
    chunk += i + 1 < bytes.length ? B64[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    chunk += i + 2 < bytes.length ? B64[b2 & 63] : '=';
    if (chunk.length >= 8192) {
      out.push(chunk);
      chunk = '';
    }
  }
  out.push(chunk);
  return out.join('');
}

/**
 * Marshalls.base64_to_raw (mbedtls_base64_decode): line breaks are skipped,
 * at most two '=' and only at the end; anything else decodes to nothing
 * (Godot then fails the decompression). Returns null on invalid input.
 */
export function base64ToBytes(text: string): Uint8Array | null {
  const s = text.replace(/\r?\n/g, '');
  let pad = 0;
  while (pad < s.length && s[s.length - 1 - pad] === '=') pad++;
  if (pad > 2 || s.length % 4 !== 0) return null;
  const n = s.length - pad;
  const out = new Uint8Array(Math.floor((s.length / 4) * 3) - pad);
  let o = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < n; i++) {
    const c = s.charCodeAt(i);
    const v = c < 128 ? B64_INDEX[c] : -1;
    if (v < 0) return null;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 0xff;
    }
  }
  return out;
}

// PCRE2 (Godot RegEx) `$` also matches before one final "\n".
const COMPRESSED_RE = /^[A-Za-z0-9+/]+=*\n?$/;

/** StateSerializer._is_compressed. */
export function isCompressed(text: string): boolean {
  if (text.length === 0) return false;
  return COMPRESSED_RE.test(text) && text.length % 4 === 0;
}

/** Godot String.length(): UTF-32 code points. */
function codePointLength(s: string): number {
  let pairs = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        pairs++;
        i++;
      }
    }
  }
  return s.length - pairs;
}

const UTF8_DECODER = new TextDecoder('utf-8');
const UTF8_ENCODER = new TextEncoder();

/** FileAccess.get_as_text(): UTF-8, a leading BOM skipped. */
export function decodeSaveBytes(bytes: Uint8Array): string {
  return UTF8_DECODER.decode(bytes);
}

// ------------------------------------------------------------------ complex types

/** StateSerializer._restore_complex_types: `_type` dicts -> GodotVector2/3/Packed (float32). */
export function restoreComplexTypes(data: unknown): unknown {
  if (Array.isArray(data)) return data.map(restoreComplexTypes);
  if (isObj(data)) {
    if (has(data, '_type')) {
      switch (data._type) {
        case 'Vector2':
          return new GodotVector2(vecComponent(data, 'x'), vecComponent(data, 'y'));
        case 'Vector3':
          return new GodotVector3(vecComponent(data, 'x'), vecComponent(data, 'y'), vecComponent(data, 'z'));
        case 'PackedVector2Array': {
          const items = data.data;
          if (!Array.isArray(items)) throw new Error('PackedVector2Array without a data array');
          return new GodotPackedVector2Array(
            items.map((v) => {
              if (!isObj(v)) throw new Error('PackedVector2Array item is not a dict');
              return new GodotVector2(vecComponent(v, 'x'), vecComponent(v, 'y'));
            }),
          );
        }
        default:
          return data; // unknown _type: returned as-is, not recursed (as Godot)
      }
    }
    const out: Obj = {};
    for (const k of Object.keys(data)) out[k] = restoreComplexTypes(data[k]);
    return out;
  }
  return data;
}

function vecComponent(d: Obj, k: string): number {
  const v = d[k];
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  // Godot raises a script error here (missing key / non-numeric component).
  throw new Error(`Vector component '${k}' is ${v === undefined ? 'missing' : typeof v}`);
}

/** StateSerializer._convert_complex_types: GodotVector2/3/Packed -> `_type` dicts. */
export function convertComplexTypes(data: unknown): unknown {
  if (data instanceof GodotVector2) return { x: data.x, y: data.y, _type: 'Vector2' };
  if (data instanceof GodotVector3) return { x: data.x, y: data.y, z: data.z, _type: 'Vector3' };
  if (data instanceof GodotPackedVector2Array) {
    return { _type: 'PackedVector2Array', data: data.data.map((v) => ({ x: v.x, y: v.y, _type: 'Vector2' })) };
  }
  if (Array.isArray(data)) return data.map(convertComplexTypes);
  if (isObj(data)) {
    const out: Obj = {};
    for (const k of Object.keys(data)) out[k] = convertComplexTypes(data[k]);
    return out;
  }
  return data;
}

/** NetworkManager._sanitize_for_json: Vector2 -> {x,y}, Vector3 -> {x,y,z}, PackedVector2Array -> [{x,y}]. */
export function sanitizeForJson(value: unknown): CanonicalValue {
  if (value instanceof GodotVector2) return { x: value.x, y: value.y };
  if (value instanceof GodotVector3) return { x: value.x, y: value.y, z: value.z };
  if (value instanceof GodotPackedVector2Array) return value.data.map((v) => ({ x: v.x, y: v.y }));
  if (Array.isArray(value)) return value.map(sanitizeForJson);
  if (isObj(value)) {
    const out: { [key: string]: CanonicalValue } = {};
    for (const k of Object.keys(value)) out[k] = sanitizeForJson(value[k]);
    return out;
  }
  return value as CanonicalValue;
}

/** Deep copy that keeps GodotVector2/3 (immutable) and copies PackedVector2Arrays. */
export function deepCopy<T>(value: T): T {
  if (value instanceof GodotPackedVector2Array) return new GodotPackedVector2Array(value.data.slice()) as T;
  if (value instanceof GodotVector2 || value instanceof GodotVector3) return value;
  if (Array.isArray(value)) return value.map(deepCopy) as T;
  if (isObj(value)) {
    const out: Obj = {};
    for (const k of Object.keys(value)) out[k] = deepCopy(value[k]);
    return out as T;
  }
  return value;
}

// ------------------------------------------------------------------ hashes

/** NetworkManager.compute_state_hash() of a loaded GodotState. */
export function godotStateHash(state: GodotState | Obj): number {
  return computeStateHash(sanitizeForJson(state) as { [key: string]: CanonicalValue });
}

/** String.hash(JSON.stringify(_canonicalize_numbers(_sanitize_for_json(value)))) — the per-section hash of the save goldens. */
export function godotValueHash(value: unknown): number {
  return godotStringHash(godotStringify(canonicalizeNumbers(sanitizeForJson(value))));
}

// ------------------------------------------------------------------ validation

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  repairs: string[];
}

/** StateSerializer._validate_serialized_data. */
export function validateSerializedData(data: Obj): ValidationResult {
  const v: ValidationResult = { valid: true, errors: [], warnings: [], repairs: [] };
  if (!has(data, '_serialization')) {
    v.errors.push('Missing serialization metadata');
    v.valid = false;
    return v;
  }
  const info = data._serialization;
  const version = isObj(info) ? get(info, 'version', '') : '';
  if (typeof version !== 'string' || version === '') {
    v.errors.push('Empty version in serialization metadata');
    v.valid = false;
  } else if (!isVersionMigratable(version)) {
    v.errors.push(`Unsupported version: ${version} (current: ${CURRENT_VERSION}, min migratable: 1.0.0)`);
    v.valid = false;
  } else if (version !== CURRENT_VERSION) {
    v.warnings.push(`Save version ${version} will be migrated to ${CURRENT_VERSION}`);
  }
  for (const section of ['meta', 'board', 'units', 'players']) {
    if (!has(data, section)) {
      v.errors.push(`Missing required section: ${section}`);
      v.valid = false;
    }
  }
  if (has(data, 'meta') && isObj(data.meta)) {
    for (const field of ['game_id', 'turn_number', 'active_player', 'phase']) {
      if (!has(data.meta, field)) {
        v.errors.push(`Missing meta field: ${field}`);
        v.valid = false;
      }
    }
  }
  return v;
}

const STAT_FIELDS = ['move', 'toughness', 'save', 'wounds', 'leadership', 'objective_control'];

/** Whether model `index` waits on a fight-on-death roll that kept it (its unit's flags.ork11e_fod_pending, R1-9). */
function fodPendingIndex(unit: Obj, index: number): boolean {
  const flags = get(unit, 'flags', {});
  const pending = isObj(flags) ? get(flags, 'ork11e_fod_pending', []) : [];
  return Array.isArray(pending) && pending.some((p) => gdInt(p) === index);
}

/** StateSerializer._validate_unit_data (SAVE-18): checks + the auto-repairs, mutating `data` in place. */
export function validateUnitData(data: Obj): ValidationResult {
  const v: ValidationResult = { valid: true, errors: [], warnings: [], repairs: [] };
  if (!has(data, 'units') || !isObj(data.units)) return v;
  const units = data.units;
  const allIds = Object.keys(units);
  const idSet = new Set(allIds);

  for (const unitId of allIds) {
    const unit = units[unitId];
    if (!isObj(unit)) {
      v.errors.push(`Unit '${unitId}' is not a Dictionary`);
      v.valid = false;
      continue;
    }
    const prefix = `Unit '${unitId}'`;

    const owner = get(unit, 'owner', -1);
    if (typeof owner !== 'number') {
      v.errors.push(`${prefix}: owner is not a number`);
      v.valid = false;
    } else if (owner !== 1 && owner !== 2) {
      v.errors.push(`${prefix}: owner must be 1 or 2 (got ${owner})`);
      v.valid = false;
    }

    let status = get(unit, 'status', -1);
    if (typeof status === 'number') status = gdInt(status);
    if (typeof status !== 'number') {
      v.errors.push(`${prefix}: status is not a number`);
      v.valid = false;
    } else if (status < 0 || status > 7) {
      v.errors.push(`${prefix}: status ${status} out of range [0-7]`);
      v.valid = false;
    }

    const storedId = get(unit, 'id', '');
    if (storedId !== '' && storedId !== unitId) {
      v.warnings.push(`${prefix}: id field '${String(storedId)}' doesn't match key '${unitId}' — repairing`);
      unit.id = unitId;
      v.repairs.push(`${prefix}: set id to '${unitId}'`);
    }

    const meta = get(unit, 'meta', {});
    if (!isObj(meta)) {
      v.errors.push(`${prefix}: meta is not a Dictionary`);
      v.valid = false;
    } else {
      const name = get(meta, 'name', '');
      if (name === '' || typeof name !== 'string') v.warnings.push(`${prefix}: missing or empty meta.name`);
      if (!Array.isArray(get(meta, 'keywords', []))) {
        v.warnings.push(`${prefix}: meta.keywords is not an Array — repairing to []`);
        meta.keywords = [];
        v.repairs.push(`${prefix}: set keywords to []`);
      }
      const stats = get(meta, 'stats', {});
      if (isObj(stats)) {
        for (const stat of STAT_FIELDS) {
          if (!has(stats, stat)) continue;
          let val = stats[stat];
          if (typeof val === 'number') val = gdInt(val);
          if (typeof val === 'number' && val < 0) {
            v.warnings.push(`${prefix}: stat '${stat}' is negative (${val}) — clamping to 0`);
            stats[stat] = 0;
            v.repairs.push(`${prefix}: clamped ${stat} to 0`);
          }
        }
      }
      const weapons = get(meta, 'weapons', []);
      if (Array.isArray(weapons)) {
        weapons.forEach((w, i) => {
          if (isObj(w) && (!has(w, 'name') || w.name === '')) v.warnings.push(`${prefix}: weapon[${i}] missing name`);
        });
      }
      if (!Array.isArray(get(meta, 'abilities', []))) {
        v.warnings.push(`${prefix}: meta.abilities is not an Array — repairing to []`);
        meta.abilities = [];
        v.repairs.push(`${prefix}: set abilities to []`);
      }
    }

    const models = get(unit, 'models', []);
    if (!Array.isArray(models)) {
      v.errors.push(`${prefix}: models is not an Array`);
      v.valid = false;
    } else if (models.length === 0) {
      v.errors.push(`${prefix}: models array is empty`);
      v.valid = false;
    } else {
      const seen = new Set<unknown>();
      for (let i = 0; i < models.length; i++) {
        const model = models[i];
        if (!isObj(model)) {
          v.errors.push(`${prefix}: model[${i}] is not a Dictionary`);
          v.valid = false;
          continue;
        }
        const mp = `${prefix} model[${i}]`;
        const modelId = get(model, 'id', '');
        if (modelId !== '') {
          if (seen.has(modelId)) v.warnings.push(`${mp}: duplicate model id '${String(modelId)}'`);
          seen.add(modelId);
        }

        let maxW = get(model, 'wounds', 0);
        let curW = get(model, 'current_wounds', 0);
        if (typeof maxW === 'number') maxW = gdInt(maxW);
        if (typeof curW === 'number') curW = gdInt(curW);
        if (typeof maxW === 'number' && maxW < 1) {
          v.warnings.push(`${mp}: wounds < 1 (${maxW}) — setting to 1`);
          model.wounds = 1;
          maxW = 1;
          v.repairs.push(`${mp}: set wounds to 1`);
        }
        if (typeof curW === 'number' && typeof maxW === 'number') {
          if (curW > maxW) {
            v.warnings.push(`${mp}: current_wounds (${curW}) > wounds (${maxW}) — clamping`);
            model.current_wounds = maxW;
            v.repairs.push(`${mp}: clamped current_wounds to ${maxW}`);
          } else if (curW < 0) {
            v.warnings.push(`${mp}: current_wounds negative (${curW}) — setting to 0`);
            model.current_wounds = 0;
            v.repairs.push(`${mp}: set current_wounds to 0`);
          }
        }
        // Uses the pre-clamp local current_wounds, as the GDScript does.
        const alive = get(model, 'alive', true);
        // GODOT DEFECT R1-9: a model a fight-on-death roll keeps on the battlefield (FightPhase._ork11e_fod_intercept: Ork
        // Fight On Death / 'Ard as Nails, SW / SM / Custodes fight-on-death rules; its index in the unit's
        // flags.ork11e_fod_pending until its unit has fought or the phase ends) is alive with 0 wounds, and Godot's
        // repair kills it on every load. Fixed: such a model stays alive (the roll still resolves after the load).
        const fodPending = typeof curW === 'number' && curW <= 0 && alive === true && !godotDefectOn(data, 'R1-9') && fodPendingIndex(unit, i);
        if (fodPending) v.warnings.push(`${mp}: alive=true with current_wounds=${curW} — kept alive (fight-on-death pending)`);
        else if (typeof curW === 'number' && curW <= 0 && alive === true) {
          v.warnings.push(`${mp}: alive=true but current_wounds=${curW} — setting alive=false`);
          model.alive = false;
          v.repairs.push(`${mp}: set alive=false (0 wounds)`);
        } else if (typeof curW === 'number' && curW > 0 && alive === false) {
          // GODOT DEFECT R1-8: a model can be saved dead with wounds left — e.g. a unit destroyed in reserves at the end
          // of Round 3 (ScoringPhase._destroy_remaining_reserves writes only alive=false) — and Godot's loader brings it
          // back to life on every load. Fixed: a destroyed model stays destroyed across save/load (alive and
          // current_wounds left as saved), whatever rule killed it.
          if (godotDefectOn(data, 'R1-8')) {
            v.warnings.push(`${mp}: alive=false but current_wounds=${curW} — setting alive=true`);
            model.alive = true;
            v.repairs.push(`${mp}: set alive=true (${curW} wounds remaining)`);
          } else v.warnings.push(`${mp}: alive=false with current_wounds=${curW} — kept dead (destroyed without damage)`);
        }

        let baseMm = get(model, 'base_mm', 0);
        if (typeof baseMm === 'number') baseMm = gdInt(baseMm);
        if (typeof baseMm === 'number' && baseMm <= 0) {
          v.warnings.push(`${mp}: base_mm <= 0 — setting to 25`);
          model.base_mm = 25;
          v.repairs.push(`${mp}: set base_mm to 25`);
        }

        const kws = isObj(meta) ? get(meta, 'keywords', []) : [];
        let vehicleOrMonster = false;
        if (Array.isArray(kws)) {
          for (const kw of kws) {
            const k = String(kw).toUpperCase();
            if (k === 'VEHICLE' || k === 'MONSTER') {
              vehicleOrMonster = true;
              break;
            }
          }
        }
        if (vehicleOrMonster && typeof baseMm === 'number' && baseMm < 60 && !has(model, 'base_type')) {
          v.warnings.push(`${mp}: VEHICLE/MONSTER unit has small base_mm (${baseMm}) and no base_type`);
        }

        if (!Array.isArray(get(model, 'status_effects', []))) {
          v.warnings.push(`${mp}: status_effects not an Array — repairing to []`);
          model.status_effects = [];
          v.repairs.push(`${mp}: set status_effects to []`);
        }

        const profiles = isObj(meta) ? get(meta, 'model_profiles', {}) : {};
        if (isObj(profiles) && Object.keys(profiles).length > 0) {
          const mType = get(model, 'model_type', null);
          if (mType === null || mType === '') {
            const keys = Object.keys(profiles);
            if (keys.length === 1) {
              v.warnings.push(`${mp}: missing model_type with model_profiles present — auto-setting to '${keys[0]}'`);
              model.model_type = keys[0];
              v.repairs.push(`${mp}: set model_type to '${keys[0]}'`);
            } else {
              v.warnings.push(`${mp}: missing model_type but unit has ${keys.length} model_profiles — cannot auto-repair`);
            }
          } else if (typeof mType === 'string' && !has(profiles, mType)) {
            v.warnings.push(`${mp}: model_type '${mType}' references nonexistent profile key`);
          }
        }
      }
    }

    for (const field of ['embarked_in', 'attached_to']) {
      const ref = get(unit, field, null);
      if (typeof ref === 'string' && ref !== '' && !idSet.has(ref)) {
        v.warnings.push(`${prefix}: ${field} references non-existent unit '${ref}' — clearing`);
        unit[field] = null;
        v.repairs.push(`${prefix}: cleared ${field} (unit not found)`);
      }
    }

    const attachment = get(unit, 'attachment_data', {});
    if (isObj(attachment)) {
      const chars = get(attachment, 'attached_characters', []);
      if (Array.isArray(chars)) {
        const valid = chars.filter((c) => typeof c === 'string' && idSet.has(c));
        for (const c of chars) {
          if (!(typeof c === 'string' && idSet.has(c))) {
            v.warnings.push(`${prefix}: attached_characters references non-existent unit '${String(c)}' — removing`);
            v.repairs.push(`${prefix}: removed invalid attached_character '${String(c)}'`);
          }
        }
        if (valid.length !== chars.length) attachment.attached_characters = valid;
      }
    }

    const transport = get(unit, 'transport_data', {});
    if (isObj(transport)) {
      const emb = get(transport, 'embarked_units', []);
      if (Array.isArray(emb)) {
        const valid = emb.filter((e) => typeof e === 'string' && idSet.has(e));
        for (const e of emb) {
          if (!(typeof e === 'string' && idSet.has(e))) {
            v.warnings.push(`${prefix}: transport embarked_units references non-existent unit '${String(e)}' — removing`);
            v.repairs.push(`${prefix}: removed invalid embarked unit '${String(e)}'`);
          }
        }
        if (valid.length !== emb.length) transport.embarked_units = valid;
      }
    }
  }

  // Attached CHARACTERs ride with their bodyguard (11e 19.03).
  for (const unitId of Object.keys(units)) {
    const unit = units[unitId];
    if (!isObj(unit)) continue;
    const bodyguardId = get(unit, 'attached_to', null);
    if (typeof bodyguardId !== 'string' || bodyguardId === '' || !has(units, bodyguardId)) continue;
    const bodyguard = units[bodyguardId];
    if (!isObj(bodyguard)) continue;
    const bgTransport = get(bodyguard, 'embarked_in', null);
    if (typeof bgTransport !== 'string' || bgTransport === '') continue;
    if (get(unit, 'embarked_in', null) === bgTransport) continue;
    if (!has(units, bgTransport)) continue;

    const rp = `Unit '${unitId}'`;
    v.warnings.push(`${rp}: attached to embarked '${bodyguardId}' but not aboard '${bgTransport}' — embarking it with its bodyguard (19.03)`);
    unit.embarked_in = bgTransport;
    unit.status = UnitStatus.DEPLOYED;
    const models = get(unit, 'models', []);
    if (Array.isArray(models)) for (const m of models) if (isObj(m)) m.position = null;
    const tr = units[bgTransport];
    const td = isObj(tr) ? get(tr, 'transport_data', null) : null;
    if (isObj(td)) {
      const embarked = get(td, 'embarked_units', []);
      if (Array.isArray(embarked) && !embarked.includes(unitId)) {
        embarked.push(unitId);
        td.embarked_units = embarked;
      }
    }
    v.repairs.push(`${rp}: embarked in '${bgTransport}' with bodyguard '${bodyguardId}'`);
  }

  if (has(data, 'players') && isObj(data.players)) {
    for (const pk of Object.keys(data.players)) {
      const player = data.players[pk];
      if (!isObj(player)) continue;
      for (const key of ['cp', 'vp', 'primary_vp', 'secondary_vp']) {
        let val = get(player, key, 0);
        if (typeof val === 'number') val = gdInt(val);
        if (typeof val === 'number' && val < 0) {
          v.warnings.push(`Player '${pk}': ${key} is negative (${val}) — setting to 0`);
          player[key] = 0;
          v.repairs.push(`Player '${pk}': set ${key} to 0`);
        }
      }
    }
  }
  return v;
}

const META_INT_FIELDS = [
  'active_player',
  'phase',
  'turn_number',
  'battle_round',
  'attacker',
  'defender',
  'roll_off_winner',
  'first_player',
  'roll_off_player1_roll',
  'roll_off_player2_roll',
];

/** StateSerializer._normalize_int_fields (every number is a Godot float after JSON.parse, so int() truncates any number). */
export function normalizeIntFields(state: Obj): Obj {
  const units = get(state, 'units', {});
  if (isObj(units)) {
    for (const id of Object.keys(units)) {
      const unit = units[id];
      if (!isObj(unit)) continue;
      for (const f of ['status', 'owner']) if (typeof unit[f] === 'number') unit[f] = gdInt(unit[f] as number);
    }
  }
  const meta = get(state, 'meta', {});
  if (isObj(meta)) {
    for (const f of META_INT_FIELDS) if (typeof meta[f] === 'number') meta[f] = gdInt(meta[f] as number);
  }
  return state;
}

/** StateSchema.validate (ISS-017): shape errors; the load path only warns. */
export function validateStateSchema(state: Obj): string[] {
  const errors: string[] = [];
  for (const key of ['meta', 'board', 'units', 'players', 'factions']) {
    if (!has(state, key)) errors.push(`missing top-level section '${key}'`);
    else if (!isObj(state[key])) errors.push(`section '${key}' has wrong type`);
  }
  const meta = get(state, 'meta', {});
  if (isObj(meta)) {
    for (const key of ['turn_number', 'battle_round', 'active_player', 'phase']) {
      if (!has(meta, key)) errors.push(`missing meta.${key}`);
      else if (typeof meta[key] !== 'number') errors.push(`meta.${key} has wrong type`);
    }
  }
  const units = get(state, 'units', {});
  if (isObj(units)) {
    for (const id of Object.keys(units)) {
      const u = units[id];
      if (!isObj(u)) {
        errors.push(`unit '${id}' is not a Dictionary`);
        continue;
      }
      if (!isObj(get(u, 'meta', null))) errors.push(`unit '${id}' missing meta dict`);
      if (!Array.isArray(get(u, 'models', null))) errors.push(`unit '${id}' missing models array`);
    }
  }
  return errors;
}

// ------------------------------------------------------------------ load

export interface DeserializeOk {
  ok: true;
  state: GodotState;
  compressed: boolean;
  /** `_serialization.version` as written in the file */
  fileVersion: string;
  migrationSteps: number;
  warnings: string[];
  repairs: string[];
  log: string[];
}
export interface DeserializeError {
  ok: false;
  error: string;
  compressed: boolean;
}
export type DeserializeResult = DeserializeOk | DeserializeError;

export interface LoadOptions {
  /** Needed for compressed saves (every save Godot wrote above 50 KB). */
  codec?: GzipCodec;
  /** GameState._max_history_entries: 200 on desktop, 40 on web exports. */
  maxHistoryEntries?: number;
  /**
   * TerrainManager's layouts (ctx.data.terrainLayouts): a save naming a board.terrain_layout gets
   * that layout's features, as Godot's load does. Omitted: the saved features are kept and the
   * layout is reported in notes.terrainLayoutReload.
   */
  layouts?: { load(name: string): { terrain_features: unknown[] } };
  /**
   * loadSave only: return Godot's typed GameState.state (GodotVector2 / GodotPackedVector2Array
   * values) instead of the engine's plain-JSON state. For the save-format parity oracles; never
   * hand such a state to the rules.
   */
  godotTypes?: boolean;
}

/** StateSerializer.deserialize_game_state(text). */
export function deserializeGameState(text: string, opts: LoadOptions = {}): DeserializeResult {
  if (text.length === 0) return { ok: false, error: 'Empty JSON string provided', compressed: false };
  const compressed = isCompressed(text);
  let jsonText = text;
  if (compressed) {
    const raw = base64ToBytes(text);
    if (opts.codec === undefined) return { ok: false, error: 'Compressed save needs a gzip codec', compressed };
    let out = '';
    if (raw !== null && raw.length > 0) {
      try {
        out = UTF8_DECODER.decode(opts.codec.gunzip(raw));
      } catch {
        out = '';
      }
    }
    if (out.length === 0) return { ok: false, error: 'Failed to decompress save data', compressed };
    jsonText = out;
  }

  let parsed: unknown;
  try {
    parsed = parseGodotJsonText(jsonText);
  } catch (e) {
    return { ok: false, error: `JSON parse error: ${(e as Error).message}`, compressed };
  }
  if (!isObj(parsed)) return { ok: false, error: 'Parsed data is not a dictionary', compressed };
  let data: Obj = parsed;

  const validation = validateSerializedData(data);
  if (!validation.valid) return { ok: false, error: `Validation failed: ${validation.errors.join('; ')}`, compressed };

  const log: string[] = [];
  const ser = get(data, '_serialization', {});
  const fileVersion = isObj(ser) && typeof ser.version === 'string' ? ser.version : CURRENT_VERSION;
  let steps = 0;
  if (fileVersion !== CURRENT_VERSION) {
    const m = migrateSaveData(data, log);
    if (!m.ok) return { ok: false, error: `Migration failed for version ${fileVersion}: ${m.error}`, compressed };
    data = m.data;
    steps = m.steps;
  }

  const unitValidation = validateUnitData(data);
  if (!unitValidation.valid) {
    return { ok: false, error: `Unit data validation failed: ${unitValidation.errors.join('; ')}`, compressed };
  }

  let state: Obj;
  try {
    const copy: Obj = { ...data };
    delete copy._serialization;
    state = restoreComplexTypes(copy) as Obj;
  } catch (e) {
    // Godot stops the load with a script error on these (malformed _type dicts).
    return { ok: false, error: `Type restore failed: ${(e as Error).message}`, compressed };
  }
  normalizeIntFields(state);
  return {
    ok: true,
    state: state as GodotState,
    compressed,
    fileVersion,
    migrationSteps: steps,
    warnings: [...validation.warnings, ...unitValidation.warnings],
    repairs: unitValidation.repairs,
    log,
  };
}

export interface LoadNotes {
  /** board.terrain_layout Godot would reload terrain_features from (TerrainManager); the TS state keeps the saved features (no LoadOptions.layouts). */
  terrainLayoutReload?: string;
  /** board.terrain_layout whose features were loaded (LoadOptions.layouts), as Godot does. */
  terrainLayoutLoaded?: string;
  /** true when the save has a stratagem_manager dump: Godot rebuilds its player_faction_stratagems lists from the faction registry. */
  stratagemListsRebuilt: boolean;
  /** StateSchema.validate warnings (Godot only warns). */
  schemaErrors: string[];
  /** Command-phase save without command_start_resolved: Godot will run the start-of-Command steps on phase entry. */
  commandStartPending: boolean;
}

/** The pure part of GameState.load_from_snapshot(snapshot): returns the new GameState.state. */
export function loadFromSnapshot(snapshot: GodotState | Obj, opts: LoadOptions = {}): { state: GodotState; notes: LoadNotes } {
  const maxHistory = opts.maxHistoryEntries ?? DEFAULT_MAX_HISTORY_ENTRIES;
  const state = deepCopy(snapshot) as Obj;
  const notes: LoadNotes = { stratagemListsRebuilt: false, schemaErrors: [], commandStartPending: false };

  // MEM-1: strip heavy action payloads from history / phase_log; cap history.
  if (Array.isArray(state.history)) {
    const history = state.history as unknown[];
    for (const entry of history) {
      if (isObj(entry) && Array.isArray(get(entry, 'actions', null))) {
        for (const a of entry.actions as unknown[]) if (isObj(a)) for (const k of PHASE_LOG_STRIP_KEYS) delete a[k];
      }
    }
    while (history.length > maxHistory) history.shift();
  }
  if (Array.isArray(state.phase_log)) {
    for (const a of state.phase_log as unknown[]) if (isObj(a)) for (const k of PHASE_LOG_STRIP_KEYS) delete a[k];
  }

  const meta = has(state, 'meta') && isObj(state.meta) ? state.meta : null;
  if (meta !== null) {
    const phase = get(meta, 'phase', -1);
    if (typeof phase === 'number' && gdInt(phase) === Phase.COMMAND && !has(meta, 'command_start_resolved')) {
      notes.commandStartPending = true;
    }
    const savedPhase = get(meta, 'phase', Phase.FORMATIONS);
    if (typeof savedPhase === 'number' && savedPhase > Phase.FORMATIONS) {
      if (!has(meta, 'formations_declared')) meta.formations_declared = true;
      if (!has(meta, 'formations_p1_confirmed')) meta.formations_p1_confirmed = true;
      if (!has(meta, 'formations_p2_confirmed')) meta.formations_p2_confirmed = true;
      if (!has(meta, 'formations')) meta.formations = defaultFormations();
    }
  }

  // TerrainManager: reload from the layout, or restore dict-format features.
  if (has(state, 'board') && isObj(state.board)) {
    const board = state.board;
    const layout = get(board, 'terrain_layout', '');
    const features = get(board, 'terrain_features', []);
    if (layout !== '') {
      if (opts.layouts !== undefined) {
        // TerrainManager.load_terrain_layout(layout) (unknown ids fall back as Godot's do), which
        // mirrors its features into board.terrain; then load_from_snapshot copies them into
        // board.terrain_features when any were loaded (GameState.gd 1736-1760).
        const loaded = opts.layouts.load(String(layout));
        board.terrain = deepCopy(loaded.terrain_features);
        if (loaded.terrain_features.length > 0) board.terrain_features = deepCopy(loaded.terrain_features);
        notes.terrainLayoutLoaded = String(layout);
      } else {
        notes.terrainLayoutReload = String(layout);
      }
    } else if (Array.isArray(features) && features.length > 0) {
      board.terrain_features = restoreTerrainTypes(features);
    }
  }

  // FactionAbilityManager.load_state writes into the state.
  const fam = get(state, 'faction_ability_manager', null);
  if (isObj(fam)) {
    const loot = get(fam, 'loot_objective', { '1': '', '2': '' });
    if (isObj(loot) && isObj(state.board)) {
      const board = state.board;
      for (const pk of Object.keys(loot)) {
        if (loot[pk] !== '') {
          if (!has(board, 'loot_objective')) board.loot_objective = {};
          (board.loot_objective as Obj)[pk] = loot[pk];
        }
      }
    }
    const bw = get(fam, 'bionik_workshop_results', {});
    if (isObj(bw)) {
      const units = get(state, 'units', {});
      for (const bearerId of Object.keys(bw)) {
        const d = bw[bearerId];
        if (!isObj(d)) continue;
        const combined = get(d, 'combined_unit_id', '');
        if (combined === '' || typeof combined !== 'string' || !isObj(units)) continue;
        const unit = get(units, combined, {});
        if (!isObj(unit) || Object.keys(unit).length === 0) continue;
        if (!has(unit, 'flags')) unit.flags = {};
        const flags = unit.flags as Obj;
        flags.bionik_workshop_bonus = get(d, 'bonus_type', '');
        flags.bionik_workshop_bearer = bearerId;
      }
    }
  }
  if (isObj(get(state, 'stratagem_manager', null))) notes.stratagemListsRebuilt = true;

  return { state: state as GodotState, notes };
}

/** GameState._restore_terrain_types: dict-format polygon/position/size/walls -> Godot types. */
export function restoreTerrainTypes(features: unknown[]): unknown[] {
  return features.map((feature) => {
    if (!isObj(feature)) return feature;
    const f = deepCopy(feature);
    const poly = get(f, 'polygon', null);
    if (Array.isArray(poly) && poly.length > 0 && isObj(poly[0]) && has(poly[0], 'x')) {
      f.polygon = new GodotPackedVector2Array(poly.map((pt) => new GodotVector2(num(get(pt as Obj, 'x', 0)), num(get(pt as Obj, 'y', 0)))));
    }
    for (const k of ['position', 'size']) {
      const p = get(f, k, null);
      if (isObj(p) && has(p, 'x')) f[k] = new GodotVector2(num(get(p, 'x', 0)), num(get(p, 'y', 0)));
    }
    const walls = get(f, 'walls', []);
    if (Array.isArray(walls)) {
      for (const wall of walls) {
        if (!isObj(wall)) continue;
        for (const k of ['start', 'end']) {
          const p = get(wall, k, null);
          if (isObj(p) && has(p, 'x')) wall[k] = new GodotVector2(num(get(p, 'x', 0)), num(get(p, 'y', 0)));
        }
      }
    }
    return f;
  });
}

function num(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  throw new Error(`expected a number, got ${typeof v}`);
}

export type LoadResult =
  | ({ ok: true; state: GodotState; notes: LoadNotes } & Omit<DeserializeOk, 'ok' | 'state'>)
  | DeserializeError;

/**
 * SaveLoadManager._load_game_from_path, minus the file IO: save text or bytes -> the new GameState.state,
 * as the engine's plain-JSON state (sanitizeForJson, the form every engine path and the replay
 * bundles use): Godot's PackedVector2Array terrain polygons / Vector2 positions become {x, y}
 * dicts here, so no caller can hand a GodotPackedVector2Array to the rules (polyToPx would read
 * it as [] — terrain invisible: no hidden, no cover, no LoS blocking). Hash-neutral:
 * godotStateHash sanitizes the same way.
 */
export function loadSave(input: string | Uint8Array, opts: LoadOptions = {}): LoadResult {
  const text = typeof input === 'string' ? input : decodeSaveBytes(input);
  const d = deserializeGameState(text, opts);
  if (!d.ok) return d;
  const schemaErrors = validateStateSchema(d.state as unknown as Obj);
  const { state, notes } = loadFromSnapshot(d.state, opts);
  notes.schemaErrors = schemaErrors;
  const { ok: _ok, state: _s, ...rest } = d;
  return { ok: true, state: opts.godotTypes ? state : (sanitizeForJson(state) as unknown as GodotState), notes, ...rest };
}

// ------------------------------------------------------------------ save

export interface SaveOptions {
  /** `_serialization.timestamp` (unix seconds). The engine has no clock: the caller passes it. Default 0. */
  timestamp?: number;
  /** StateSerializer.pretty_print (default true: tab-indented). */
  prettyPrint?: boolean;
  /** StateSerializer.compression_enabled (default true; applies at >= 50 KB). Needs `codec`. */
  compression?: boolean;
  codec?: GzipCodec;
}

/** StateSerializer.serialize_game_state(state): the text of a .w40ksave. */
export function serializeGameState(state: GodotState | Obj, opts: SaveOptions = {}): string {
  const serializable = convertComplexTypes(deepCopy(state)) as Obj;
  serializable._serialization = {
    version: CURRENT_VERSION,
    timestamp: opts.timestamp ?? 0,
    game_version: CURRENT_VERSION,
    serializer: 'StateSerializer',
  };
  const pretty = opts.prettyPrint ?? true;
  const json = stringifyGodotJson(serializable, pretty ? '\t' : '');
  const compression = opts.compression ?? true;
  if (compression && codePointLength(json) >= COMPRESSION_SIZE_THRESHOLD) {
    if (opts.codec === undefined) throw new Error('serializeGameState: a save of this size is compressed and needs a gzip codec');
    return bytesToBase64(opts.codec.gzip(UTF8_ENCODER.encode(json)));
  }
  return json;
}

/**
 * Godot 4.4.1 JSON.stringify(value, indent) with sort_keys and without
 * full_precision. Integral numbers below 2^53 print as ints (a loaded TS
 * state cannot tell 3 from 3.0; Godot parses both to the same float).
 */
export function stringifyGodotJson(value: unknown, indent = ''): string {
  const out: string[] = [];
  writeJson(value, indent, 0, out);
  return out.join('');
}

function writeJson(v: unknown, indent: string, level: number, out: string[]): void {
  if (v === null || v === undefined) {
    out.push('null');
  } else if (typeof v === 'boolean') {
    out.push(v ? 'true' : 'false');
  } else if (typeof v === 'number') {
    if (Number.isInteger(v) && Math.abs(v) < 9007199254740992) out.push(String(v));
    else out.push(godotJsonFloat(v));
  } else if (typeof v === 'string') {
    out.push('"', godotJsonEscape(v), '"');
  } else if (v instanceof GodotVector2 || v instanceof GodotVector3 || v instanceof GodotPackedVector2Array) {
    throw new Error('stringifyGodotJson: convert Godot types first (convertComplexTypes)');
  } else if (Array.isArray(v)) {
    if (v.length === 0) {
      out.push('[]');
      return;
    }
    const nl = indent === '' ? '' : '\n';
    out.push('[', nl);
    for (let i = 0; i < v.length; i++) {
      if (i > 0) out.push(',', nl);
      out.push(indent.repeat(level + 1));
      writeJson(v[i], indent, level + 1, out);
    }
    out.push(nl, indent.repeat(level), ']');
  } else if (typeof v === 'object') {
    const o = v as Obj;
    const keys = Object.keys(o).sort(compareCodePoints);
    const nl = indent === '' ? '' : '\n';
    if (keys.length === 0) {
      // Godot 4.4.1 short-circuits empty Arrays to "[]" but not empty
      // Dictionaries: they print "{" + "\n" + "\n" + indent + "}" when indented.
      out.push('{', nl, nl, indent.repeat(level), '}');
      return;
    }
    const colon = indent === '' ? ':' : ': ';
    out.push('{', nl);
    for (let i = 0; i < keys.length; i++) {
      if (i > 0) out.push(',', nl);
      out.push(indent.repeat(level + 1), '"', godotJsonEscape(keys[i]), '"', colon);
      writeJson(o[keys[i]], indent, level + 1, out);
    }
    out.push(nl, indent.repeat(level), '}');
  } else {
    throw new Error(`stringifyGodotJson: unsupported value ${typeof v}`);
  }
}

/** For callers that hold a GodotValue tree. */
export type { GodotValue };
