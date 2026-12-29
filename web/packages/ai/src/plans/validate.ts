// PlanValidator.gd: static validation of the `wh40k_ai_plan` v1 format
// (40k/docs/PLAN_FORMAT.md). File IO is replaced by the injected PlanEnvData
// (src/data.ts): zone files, layout ids and plan armies are pre-built data.
//
// Coordinates: plan positions are authored in the player-1 frame, in inches;
// seat 2 mirrors them [x, y] -> [44 - x, 60 - y]. Vector2 values are float32.

import { gdFormat, godotSort, str, vec, type V } from '@w40k/engine/compat';
import { OFFICIAL_BOARDS } from '@w40k/engine/data';
import { isPointInPolygonPx } from '@w40k/engine/geometry';
import { placement } from '@w40k/engine/phases/setup';
import type { PlanEnvData } from '../data.ts';
import { gdFloat, gdInt, get, has, isEmpty, stripEdges, type Dict } from '../gd.ts';

export const FORMAT_TAG = 'wh40k_ai_plan';
export const SCHEMA_VERSION = 1;
export const BOARD_WIDTH_IN = 44.0;
export const BOARD_HEIGHT_IN = 60.0;
export const VERBS = ['HOLD_OBJECTIVE', 'PUSH_CENTER', 'SCREEN', 'RESERVE_UNTIL', 'HUNT_CHARACTERS'] as const;
export const RESERVED_VERBS: Readonly<Record<string, string>> = { TRADE: 'reserved for v2 (no per-unit parameter mechanism exists yet)' };
export const RESERVE_ROUND_MIN = 2;
export const RESERVE_ROUND_MAX = 3;
export const RESERVES_FRACTION = 0.5;

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  coverage: Dict;
}

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Map);
const isNum = (v: unknown): boolean => typeof v === 'number';

/** mirror_inches(x, y): player-1 frame -> player-2 frame (float32 Vector2). */
export function mirrorInches(x: number, y: number): V {
  return vec(BOARD_WIDTH_IN - x, BOARD_HEIGHT_IN - y);
}

/** zone_json(zone_id): the parsed zone file, {} when absent. */
export function zoneJson(env: PlanEnvData | undefined, zoneId: string): Dict {
  if (zoneId === '' || env === undefined) return {};
  const z = env.zones[zoneId];
  return isDict(z) ? z : {};
}

/** zone_exists */
export function zoneExists(env: PlanEnvData | undefined, zoneId: string): boolean {
  const d = zoneJson(env, zoneId);
  const zones = get(d, 'zones', null);
  return Array.isArray(zones) && zones.length > 0;
}

/** layout_exists; the web game's official boards count too (they have no Godot layout file). */
export function layoutExists(env: PlanEnvData | undefined, layoutId: string): boolean {
  if (layoutId === '' || env === undefined) return false;
  return env.layoutIds.includes(layoutId) || Object.hasOwn(OFFICIAL_BOARDS, layoutId);
}

/** get_zone_polygon(zone_id, player): the zone polygon in INCHES (float32). */
export function getZonePolygon(env: PlanEnvData | undefined, zoneId: string, player: number): V[] {
  const poly: V[] = [];
  for (const zone of get(zoneJson(env, zoneId), 'zones', []) as unknown[]) {
    if (!isDict(zone)) continue;
    if (gdInt(get(zone, 'player', 0)) !== player) continue;
    for (const point of get(zone, 'poly', []) as unknown[]) {
      if (isDict(point)) poly.push(vec(gdFloat(get(point, 'x', 0.0)), gdFloat(get(point, 'y', 0.0))));
      else if (Array.isArray(point) && point.length >= 2) poly.push(vec(gdFloat(point[0]), gdFloat(point[1])));
    }
    break;
  }
  return poly;
}

/** point_in_zone */
export function pointInZone(p: V, poly: readonly V[]): boolean {
  if (poly.length < 3) return false;
  return isPointInPolygonPx(p, poly);
}

/** validate_plan(data, army = {}); unitCap: also Godot's 50%-of-units reserves cap (GODOT DEFECT RES-UNIT-CAP). */
export function validatePlan(env: PlanEnvData | undefined, data: unknown, army: Dict = {}, unitCap = true): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isDict(data)) {
    errors.push('Plan root is not a Dictionary');
    return { valid: false, errors, warnings, coverage: {} };
  }
  const plan = data;

  // --- Envelope
  if (get(plan, 'format', '') !== FORMAT_TAG) errors.push(`Missing or invalid 'format' field (expected '${FORMAT_TAG}')`);
  if (!has(plan, 'version') || !isNum(plan.version)) errors.push("Missing or invalid 'version' field (expected integer)");
  else if (gdInt(plan.version) !== SCHEMA_VERSION) errors.push(gdFormat('Unsupported plan version %d (this build understands version %d)', [gdInt(plan.version), SCHEMA_VERSION]));
  if (stripEdges(str(get(plan, 'name', ''))) === '') errors.push("Missing or empty 'name'");

  // --- Keys
  let keys = get(plan, 'keys', {});
  if (!isDict(keys)) {
    errors.push("'keys' must be a Dictionary");
    keys = {};
  }
  const armyFile = str(get(keys, 'army_file', ''));
  if (armyFile === '') errors.push('keys.army_file is required (the army list this plan is authored for)');
  const zoneId = str(get(keys, 'deployment_zone_id', ''));
  if (zoneId === '') errors.push('keys.deployment_zone_id is required');
  else if (!zoneExists(env, zoneId)) errors.push(`Unknown deployment_zone_id '${zoneId}' (no usable res://deployment_zones/${zoneId}.json)`);
  const layoutId = str(get(keys, 'terrain_layout_id', ''));
  if (layoutId !== '' && !layoutExists(env, layoutId)) errors.push(`Unknown terrain_layout_id '${layoutId}' (no res://terrain_layouts/${layoutId}.json)`);

  const polyP1 = getZonePolygon(env, zoneId, 1);
  const polyP2 = getZonePolygon(env, zoneId, 2);
  if (zoneExists(env, zoneId) && (polyP1.length < 3 || polyP2.length < 3)) errors.push(`Deployment zone '${zoneId}' did not yield two usable polygons`);

  // --- Deployment
  let deployment = get(plan, 'deployment', {});
  if (!isDict(deployment)) {
    errors.push("'deployment' must be a Dictionary");
    deployment = {};
  }
  let order = get(deployment, 'order', []);
  if (!Array.isArray(order)) {
    errors.push('deployment.order must be an Array');
    order = [];
  }
  const seenOrder = new Map<string, boolean>();
  (order as unknown[]).forEach((o, i) => {
    const oid = str(o);
    if (oid === '') errors.push(`deployment.order[${i}] is empty`);
    else if (seenOrder.has(oid)) errors.push(`deployment.order lists '${oid}' more than once`);
    else seenOrder.set(oid, true);
  });

  let placements = get(deployment, 'placements', []);
  if (!Array.isArray(placements)) {
    errors.push('deployment.placements must be an Array');
    placements = [];
  }
  const placed = new Map<string, boolean>();
  (placements as unknown[]).forEach((placement, i) => {
    if (!isDict(placement)) {
      errors.push(`deployment.placements[${i}] is not a Dictionary`);
      return;
    }
    const unitId = str(get(placement, 'unit', ''));
    if (unitId === '') {
      errors.push(`deployment.placements[${i}] missing 'unit'`);
      return;
    }
    if (placed.has(unitId)) errors.push(`deployment.placements has more than one entry for '${unitId}'`);
    placed.set(unitId, true);
    const models = get(placement, 'models_inches', []);
    if (!Array.isArray(models) || models.length === 0) {
      errors.push(`Placement '${unitId}' has no 'models_inches'`);
      return;
    }
    let inP1 = 0, inP2 = 0, off = 0;
    models.forEach((raw, m) => {
      if (!Array.isArray(raw) || raw.length < 2) {
        errors.push(gdFormat("Placement '%s' model %d is not an [x, y] pair", [unitId, m]));
        return;
      }
      const px = gdFloat(raw[0]);
      const py = gdFloat(raw[1]);
      if (px < 0.0 || px > BOARD_WIDTH_IN || py < 0.0 || py > BOARD_HEIGHT_IN) off += 1;
      if (pointInZone(vec(px, py), polyP1)) inP1 += 1;
      if (pointInZone(mirrorInches(px, py), polyP2)) inP2 += 1;
    });
    if (off > 0) errors.push(gdFormat("Placement '%s' has %d model position(s) off the %.0fx%.0f board", [unitId, off, BOARD_WIDTH_IN, BOARD_HEIGHT_IN]));
    if (polyP1.length >= 3 && inP1 === 0) errors.push(`Placement '${unitId}' has no model inside the player-1 '${zoneId}' deployment zone`);
    else if (polyP1.length >= 3 && inP1 < models.length) {
      warnings.push(gdFormat("Placement '%s': %d of %d models sit outside the player-1 zone polygon (deployment requires wholly-within — the consumer will repair or fall back)", [unitId, models.length - inP1, models.length]));
    }
    if (polyP2.length >= 3 && inP2 === 0) errors.push(`Placement '${unitId}' does not land inside the player-2 zone after the seat-2 transform [44-x, 60-y] — a seat-2 consumer would degrade to the formula`);
    const note = placementCoherencyNote(unitId, models, get(armyUnits(army), unitId, {}) as Dict);
    if (note !== '') warnings.push(note);
  });

  for (const oid of seenOrder.keys()) {
    if (!placed.has(oid)) warnings.push(`deployment.order lists '${oid}' but there is no placement for it (it will deploy via the formula in that slot)`);
  }
  for (const pid of placed.keys()) {
    if (!seenOrder.has(pid)) warnings.push(`Placement '${pid}' is not in deployment.order (it will deploy after the ordered units)`);
  }

  // --- Reserves
  let reserves = get(deployment, 'reserves', []);
  if (!Array.isArray(reserves)) {
    errors.push('deployment.reserves must be an Array');
    reserves = [];
  }
  const reserveRounds = new Map<string, number>();
  (reserves as unknown[]).forEach((entry, i) => {
    if (!isDict(entry)) {
      errors.push(`deployment.reserves[${i}] is not a Dictionary`);
      return;
    }
    const unitId = str(get(entry, 'unit', ''));
    if (unitId === '') {
      errors.push(`deployment.reserves[${i}] missing 'unit'`);
      return;
    }
    if (reserveRounds.has(unitId)) errors.push(`deployment.reserves lists '${unitId}' more than once`);
    if (!has(entry, 'arrival_round')) {
      errors.push(`deployment.reserves entry '${unitId}' missing 'arrival_round'`);
      return;
    }
    const arrival = gdInt(get(entry, 'arrival_round', 0));
    if (arrival < RESERVE_ROUND_MIN || arrival > RESERVE_ROUND_MAX) {
      errors.push(gdFormat("deployment.reserves entry '%s' has arrival_round %d (expected %d-%d)", [unitId, arrival, RESERVE_ROUND_MIN, RESERVE_ROUND_MAX]));
    }
    reserveRounds.set(unitId, arrival);
    if (placed.has(unitId)) errors.push(`'${unitId}' is both placed on the board and declared in reserves`);
  });

  // --- Embarkations / attachments
  let embarkations = get(deployment, 'embarkations', []);
  if (!Array.isArray(embarkations)) {
    errors.push('deployment.embarkations must be an Array');
    embarkations = [];
  }
  const embarked = new Map<string, string>();
  (embarkations as unknown[]).forEach((entry, i) => {
    if (!isDict(entry)) {
      errors.push(`deployment.embarkations[${i}] is not a Dictionary`);
      return;
    }
    const unitId = str(get(entry, 'unit', ''));
    const transportId = str(get(entry, 'transport', ''));
    if (unitId === '' || transportId === '') {
      errors.push(`deployment.embarkations[${i}] needs both 'unit' and 'transport'`);
      return;
    }
    if (unitId === transportId) errors.push(`deployment.embarkations[${i}]: '${unitId}' cannot embark inside itself`);
    if (embarked.has(unitId)) errors.push(`deployment.embarkations lists '${unitId}' more than once`);
    embarked.set(unitId, transportId);
  });

  let attachments = get(deployment, 'attachments', []);
  if (!Array.isArray(attachments)) {
    errors.push('deployment.attachments must be an Array');
    attachments = [];
  }
  const attachedChars = new Map<string, string>();
  (attachments as unknown[]).forEach((entry, i) => {
    if (!isDict(entry)) {
      errors.push(`deployment.attachments[${i}] is not a Dictionary`);
      return;
    }
    const charId = str(get(entry, 'character', ''));
    const bodyId = str(get(entry, 'bodyguard', ''));
    if (charId === '' || bodyId === '') {
      errors.push(`deployment.attachments[${i}] needs both 'character' and 'bodyguard'`);
      return;
    }
    if (charId === bodyId) errors.push(`deployment.attachments[${i}]: '${charId}' cannot attach to itself`);
    if (attachedChars.has(charId)) errors.push(`deployment.attachments lists character '${charId}' more than once`);
    attachedChars.set(charId, bodyId);
  });

  // --- Earmarks
  let earmarks = get(plan, 'earmarks', []);
  if (!Array.isArray(earmarks)) {
    errors.push("'earmarks' must be an Array");
    earmarks = [];
  }
  const earmarked = new Map<string, string>();
  (earmarks as unknown[]).forEach((entry, i) => {
    if (!isDict(entry)) {
      errors.push(`earmarks[${i}] is not a Dictionary`);
      return;
    }
    const unitId = str(get(entry, 'unit', ''));
    if (unitId === '') {
      errors.push(`earmarks[${i}] missing 'unit'`);
      return;
    }
    if (earmarked.has(unitId)) errors.push(`earmarks lists '${unitId}' more than once (one earmark per unit in v1)`);
    const verb = str(get(entry, 'verb', ''));
    earmarked.set(unitId, verb);
    if (verb === '') {
      errors.push(`Earmark for '${unitId}' missing 'verb'`);
      return;
    }
    if (Object.hasOwn(RESERVED_VERBS, verb)) {
      errors.push(`Earmark verb '${verb}' on '${unitId}' is ${RESERVED_VERBS[verb]}`);
      return;
    }
    if (!(VERBS as readonly string[]).includes(verb)) {
      errors.push(`Unknown earmark verb '${verb}' on '${unitId}' (expected one of ${VERBS.join(', ')})`);
      return;
    }
    if (verb === 'HOLD_OBJECTIVE') {
      if (str(get(entry, 'target', '')) === '') errors.push(`Earmark HOLD_OBJECTIVE on '${unitId}' requires a 'target' objective id`);
    } else if (verb === 'RESERVE_UNTIL') {
      if (!has(entry, 'round')) errors.push(`Earmark RESERVE_UNTIL on '${unitId}' requires a 'round'`);
      else {
        const want = gdInt(get(entry, 'round', 0));
        if (want < RESERVE_ROUND_MIN || want > RESERVE_ROUND_MAX) {
          errors.push(gdFormat("Earmark RESERVE_UNTIL on '%s' has round %d (expected %d-%d)", [unitId, want, RESERVE_ROUND_MIN, RESERVE_ROUND_MAX]));
        }
        if (!reserveRounds.has(unitId)) {
          errors.push(`Earmark RESERVE_UNTIL on '${unitId}' contradicts deployment.reserves: the unit is not listed there (the reserves list is the single source of truth)`);
        } else if (reserveRounds.get(unitId) !== want) {
          errors.push(gdFormat("Earmark RESERVE_UNTIL on '%s' says round %d but deployment.reserves says round %d", [unitId, want, reserveRounds.get(unitId)]));
        }
      }
    }
  });

  // --- Profile fragment
  if (has(plan, 'profile_fragment')) {
    const fragment = plan.profile_fragment;
    if (!isDict(fragment)) errors.push("'profile_fragment' must be a Dictionary");
    else {
      if (has(fragment, 'parameters') && !isDict(fragment.parameters)) errors.push('profile_fragment.parameters must be a Dictionary');
      if (has(fragment, 'rules') && !Array.isArray(fragment.rules)) errors.push('profile_fragment.rules must be an Array');
    }
  }

  // --- Army-dependent checks
  let cover: Dict = {};
  if (!isEmpty(army)) {
    cover = coverage(plan, army);
    for (const w of get(cover, 'warnings', []) as string[]) warnings.push(w);
    for (const e of validateReservesCaps(reserveRounds, attachedChars, army, cover, unitCap)) errors.push(e);
    for (const w of attachmentLegalityNotes(attachedChars, army)) warnings.push(w);
  }
  return { valid: errors.length === 0, errors, warnings, coverage: cover };
}

/** _attachment_legality_notes (PM-F2): warnings for pairings the game can never make. */
export function attachmentLegalityNotes(attachedChars: Map<string, string>, army: Dict): string[] {
  const notes: string[] = [];
  const units = armyUnits(army);
  for (const [charId, bodyId] of attachedChars) {
    const character = get(units, charId, {}) as Dict;
    const bodyguard = get(units, bodyId, {}) as Dict;
    if (isEmpty(character) || isEmpty(bodyguard)) continue;
    const charKw = get(get(character, 'meta', {}), 'keywords', []) as unknown[];
    if (!charKw.includes('CHARACTER')) {
      notes.push(`Attachment '${charId}' -> '${bodyId}': '${charId}' is not a CHARACTER — the game will never offer this attachment and the AI will pick its own pairing`);
      continue;
    }
    const raw = get(get(get(character, 'meta', {}), 'leader_data', {}), 'can_lead', []);
    const canLead: unknown[] = Array.isArray(raw) ? raw.slice() : [];
    for (const enh of get(get(character, 'meta', {}), 'enhancements', []) as unknown[]) {
      const name = (isDict(enh) ? str(get(enh, 'name', '')) : str(enh)).replaceAll('’', "'");
      if (name === 'Kill Kommanda' && !canLead.includes('KOMMANDOS')) canLead.push('KOMMANDOS');
      else if (name === "Kaptin's Hat" && !canLead.includes('FLASH GITZ')) canLead.push('FLASH GITZ');
    }
    if (canLead.length === 0) {
      notes.push(`Attachment '${charId}' -> '${bodyId}': '${charId}' has no Leader ability (empty can_lead) — the game will never offer this attachment and the AI will pick its own pairing`);
      continue;
    }
    const bgKw = (get(get(bodyguard, 'meta', {}), 'keywords', []) as unknown[]).map((k) => str(k).toUpperCase());
    if (bgKw.includes('CHARACTER')) {
      notes.push(`Attachment '${charId}' -> '${bodyId}': the bodyguard is itself a CHARACTER — characters cannot attach to characters`);
      continue;
    }
    if (!canLead.some((k) => bgKw.includes(str(k).toUpperCase()))) {
      notes.push(`Attachment '${charId}' -> '${bodyId}': '${charId}' can lead ${str(canLead)}, and '${bodyId}' has none of those keywords — the attachment will silently not happen`);
    }
  }
  return notes;
}

/** _validate_reserves_caps: the 50% points / unit caps, attached characters counted with their bodyguard. */
export function validateReservesCaps(reserveRounds: Map<string, number>, attachedChars: Map<string, string>, army: Dict, cover: Dict, unitCap = true): string[] {
  const errors: string[] = [];
  const units = armyUnits(army);
  const ids = Object.keys(units);
  if (ids.length === 0) return errors;
  let totalPoints = 0;
  for (const uid of ids) totalPoints += gdInt(get(get(units[uid], 'meta', {}), 'points', 0));
  const totalUnits = ids.length;
  const maxPoints = gdInt(totalPoints * RESERVES_FRACTION);
  const maxUnits = gdInt(totalUnits * RESERVES_FRACTION);
  const matched = get(cover, 'matched', {}) as Dict;
  let reservePoints = 0;
  let reserveUnits = reserveRounds.size;
  for (const planUid of reserveRounds.keys()) {
    const armyUid = str(get(matched, planUid, planUid));
    if (!Object.hasOwn(units, armyUid)) continue;
    reservePoints += gdInt(get(get(units[armyUid], 'meta', {}), 'points', 0));
    for (const [charId, body] of attachedChars) {
      if (body !== planUid) continue;
      const armyChar = str(get(matched, charId, charId));
      if (Object.hasOwn(units, armyChar)) {
        reservePoints += gdInt(get(get(units[armyChar], 'meta', {}), 'points', 0));
        reserveUnits += 1;
      }
    }
  }
  if (reservePoints > maxPoints) errors.push(`deployment.reserves exceeds the 50% points cap: ${reservePoints} > ${maxPoints} (of ${totalPoints} total)`);
  // GODOT DEFECT RES-UNIT-CAP (switch): 11e 20.01 caps points only; Godot also caps the unit count.
  if (unitCap && reserveUnits > maxUnits) errors.push(`deployment.reserves exceeds the 50% unit cap: ${reserveUnits} > ${maxUnits} (of ${totalUnits} total units)`);
  return errors;
}

/** _placement_coherency_note (PM-F4): 11e coherency of a placement, with the army's base sizes. */
export function placementCoherencyNote(unitId: string, modelsInches: unknown[], armyUnit: Dict): string {
  const armyModels = get(armyUnit, 'models', []);
  if (!Array.isArray(armyModels) || armyModels.length < modelsInches.length || modelsInches.length < 2) return '';
  const probe: Dict[] = [];
  for (let i = 0; i < modelsInches.length; i++) {
    const raw = modelsInches[i];
    if (!Array.isArray(raw) || raw.length < 2) return '';
    const src = isDict(armyModels[i]) ? (armyModels[i] as Dict) : {};
    const p = vec(gdFloat(raw[0]) * 40.0, gdFloat(raw[1]) * 40.0);
    probe.push({
      id: str(get(src, 'id', `m${i}`)),
      alive: true,
      rotation: 0.0,
      position: { x: p.x, y: p.y },
      base_mm: get(src, 'base_mm', 32),
      base_type: get(src, 'base_type', null),
      base_dimensions: get(src, 'base_dimensions', {}),
    });
  }
  const result = placement.checkUnitCoherency(probe);
  if (result.coherent) return '';
  return `Placement '${unitId}': ${result.offenders.length} of ${modelsInches.length} models break 11th-edition unit coherency (03.03 — every model within 2" of another AND within 9" of every other model in the unit). The consumer will try to repair the placement and otherwise deploy this unit with the formula instead`;
}

/** _army_units: an army dict ({units}), a snapshot ({state: {units}}) or a bare unit map. */
export function armyUnits(army: Dict): Dict {
  if (has(army, 'units') && isDict(army.units)) return army.units as Dict;
  if (has(army, 'state') && isDict(army.state)) {
    const st = army.state as Dict;
    if (has(st, 'units') && isDict(st.units)) return st.units as Dict;
  }
  return army;
}

/** _collect_plan_units: every distinct unit reference -> {unit_name, role_fallback}. */
export function collectPlanUnits(plan: Dict): Map<string, { unit_name: string; role_fallback: string }> {
  const refs = new Map<string, { unit_name: string; role_fallback: string }>();
  let deployment = get(plan, 'deployment', {});
  if (!isDict(deployment)) deployment = {};
  const add = (s: string): void => {
    if (s !== '' && !refs.has(s)) refs.set(s, { unit_name: '', role_fallback: '' });
  };
  for (const oid of get(deployment, 'order', []) as unknown[]) add(str(oid));
  for (const p of get(deployment, 'placements', []) as unknown[]) {
    if (!isDict(p)) continue;
    const s = str(get(p, 'unit', ''));
    if (s === '') continue;
    add(s);
    const r = refs.get(s)!;
    if (str(get(p, 'unit_name', '')) !== '') r.unit_name = str(p.unit_name);
    if (str(get(p, 'role_fallback', '')) !== '') r.role_fallback = str(p.role_fallback);
  }
  for (const e of get(deployment, 'reserves', []) as unknown[]) if (isDict(e)) add(str(get(e, 'unit', '')));
  for (const e of get(deployment, 'embarkations', []) as unknown[]) if (isDict(e)) for (const fld of ['unit', 'transport']) add(str(get(e, fld, '')));
  for (const e of get(deployment, 'attachments', []) as unknown[]) if (isDict(e)) for (const fld of ['character', 'bodyguard']) add(str(get(e, fld, '')));
  for (const e of get(plan, 'earmarks', []) as unknown[]) {
    if (!isDict(e)) continue;
    const s = str(get(e, 'unit', ''));
    if (s === '') continue;
    add(s);
    const r = refs.get(s)!;
    if (str(get(e, 'unit_name', '')) !== '' && r.unit_name === '') r.unit_name = str(e.unit_name);
  }
  return refs;
}

/** coverage(plan, army): how each plan reference resolves against the army (id, unique name, role fallback, unmatched). */
export function coverage(plan: Dict, army: Dict): Dict {
  const units = armyUnits(army);
  const refs = collectPlanUnits(plan);
  const warnings: string[] = [];
  const matched: Dict = {};
  const matchedBy: Dict = {};
  const unmatched: string[] = [];
  const byName = new Map<string, string[]>();
  for (const uid of Object.keys(units)) {
    const unit = units[uid];
    if (!isDict(unit)) continue;
    const nm = str(get(get(unit, 'meta', {}), 'name', ''));
    if (nm === '') continue;
    if (!byName.has(nm)) byName.set(nm, []);
    byName.get(nm)!.push(uid);
  }
  for (const [ref, hint] of refs) {
    if (Object.hasOwn(units, ref)) {
      matched[ref] = ref;
      matchedBy[ref] = 'id';
      continue;
    }
    const nm = hint.unit_name;
    if (nm !== '' && byName.has(nm)) {
      const cands = byName.get(nm)!;
      if (cands.length === 1) {
        matched[ref] = cands[0];
        matchedBy[ref] = 'name';
        warnings.push(`Plan unit '${ref}' is not in the army; matched by unique name '${nm}' -> '${cands[0]}'`);
        continue;
      }
      warnings.push(`Plan unit '${ref}' is not in the army and its name '${nm}' is ambiguous (${cands.length} units share it) — name matching refused`);
    }
    const role = hint.role_fallback;
    if (role !== '') {
      matchedBy[ref] = 'role_fallback';
      warnings.push(`Plan unit '${ref}' is not in the army; degrading to role_fallback '${role}'`);
      continue;
    }
    unmatched.push(ref);
    warnings.push(`Plan unit '${ref}' is not in the army and has no unit_name/role_fallback — this entry will be ignored`);
  }
  godotSort(unmatched);
  return { units_in_plan: refs.size, units_in_army: Object.keys(units).length, matched, matched_by: matchedBy, unmatched, warnings };
}

/** describe_result */
export function describeResult(r: ValidationResult): string {
  if (!r.valid) return `INVALID — ${r.errors.length} error(s): ${r.errors.join('; ')}`;
  if (r.warnings.length === 0) return 'VALID';
  return `VALID with ${r.warnings.length} warning(s): ${r.warnings.join('; ')}`;
}
