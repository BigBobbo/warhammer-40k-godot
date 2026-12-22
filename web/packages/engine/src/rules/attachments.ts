// Character attachment (checklist 2.5): CharacterAttachmentManager.gd (311
// lines) as pure functions. Validation and every write (attach, detach,
// detach-on-bodyguard-destruction) live here; the writes come back as
// Godot-format diffs in the order Godot mutated the units (see transports.ts
// for the conventions). Read-only attached-unit helpers used by targeting /
// damage (RulesEngine's attached queries) belong to src/rules/attached.ts.
//
// Oracle: test/transports-attachments.test.ts against
// 40k/tools/parity/export_transport_attach_goldens.gd (every leader x every
// unit of both players in every army, role slots after a first attach, the
// bodyguard partly and wholly destroyed, attached units boarding transports).
//
// Ported (CharacterAttachmentManager.gd line numbers):
//   get_enhancement_can_lead_extras 22, can_attach 29, attachment_role 144,
//   attached_unit_keywords 157, attach_character 182 (diffs),
//   detach_character 206 (diffs), get_attachable_characters 232,
//   check_bodyguard_destroyed 272 (diffs), get_alive_bodyguard_model_count 301;
//   UnitAbilities.has_datasheet_ability (scripts/rules/UnitAbilities.gd:51),
//   which can_attach / attachment_role call.
// Codex call sites (ctx.codex): leader_extras (OrkEnhancements11e +
// SWEnhancements11e, :25-26), attach_block_reason (SWEnhancements11e, :102),
// leader_becomes_support (SMAbilitiesC, :149).
// LeaderPairingsLoader (canonical Wahapedia pairings, issue #378) comes from
// ctx.data.leaderPairings (a LeaderPairings, src/data/leaders); absent = the
// autoload missing in Godot (no canonical keywords).

import type { Change } from '../core/diff.ts';
import { applyChanges, cloneValue } from '../core/diff.ts';
import { truthy } from '../core/queries.ts';
import { UnitStatus } from '../state/schema.ts';
import { gdFormat, str } from '../compat/format.ts';
import { toLower, toUpper } from '../data/godot-string.ts';
import { LeaderPairings } from '../data/leaders/pairings.ts';
import type { LeaderPairingsData } from '../data/leaders/pairings.ts';
import type { RulesEnv, Validity, WriteResult } from './transports.ts';

type Dict = { [key: string]: any };

const has = (d: Dict | null | undefined, k: string): boolean => d != null && typeof d === 'object' && Object.hasOwn(d, k);
const get = (d: Dict | null | undefined, k: string, dflt: unknown): any => (has(d, k) ? (d as Dict)[k] : dflt);
const isEmpty = (d: Dict): boolean => Object.keys(d).length === 0;
const arrayHas = (arr: readonly unknown[], v: unknown): boolean => arr.some((x) => x === v);
const keywordsOf = (u: Dict): unknown[] => get(get(u, 'meta', {}), 'keywords', []) as unknown[];
const log = (env: RulesEnv, msg: string): void => env.ctx.logger.debug(msg);

function getUnit(env: RulesEnv, unitId: string): Dict {
  const us = (env.state.units ?? {}) as Dict;
  return Object.hasOwn(us, unitId) && us[unitId] != null ? us[unitId] : {};
}

/** UnitAbilities.has_datasheet_ability: meta.abilities (String or {name}) by case-insensitive name. */
export function hasDatasheetAbility(unit: Dict, abilityName: string): boolean {
  const wanted = toLower(abilityName);
  for (const ability of get(get(unit, 'meta', {}), 'abilities', []) as unknown[]) {
    let n = '';
    if (typeof ability === 'string') n = ability;
    else if (ability !== null && typeof ability === 'object' && !Array.isArray(ability)) n = str(get(ability as Dict, 'name', ''));
    if (toLower(n) === wanted) return true;
  }
  return false;
}

/** The canonical pairings table from ctx.data.leaderPairings (LeaderPairings or its raw data), or null. */
export function leaderPairingsOf(env: RulesEnv): LeaderPairings | null {
  const lp = (env.ctx.data as Dict).leaderPairings;
  if (lp === undefined || lp === null) return null;
  if (lp instanceof LeaderPairings) return lp;
  return new LeaderPairings(lp as LeaderPairingsData);
}

/** get_enhancement_can_lead_extras (:22): enhancement "LEADER: <unit>" lines (Kill Kommanda, Kaptin's Hat, Wolf-Touched). */
export function enhancementCanLeadExtras(env: RulesEnv, character: Dict): unknown[] {
  return env.ctx.codex.concat('leader_extras', env, character) as unknown[];
}

/** attachment_role (:144): "support" with the Support ability (or the codex Leader -> Support swap), else "leader". */
export function attachmentRole(env: RulesEnv, character: Dict): 'leader' | 'support' {
  if (hasDatasheetAbility(character, 'support')) return 'support';
  if (env.ctx.codex.any('leader_becomes_support', env, character)) return 'support';
  return 'leader';
}

/** can_attach (:29), 11e role slots (19.01 / 24.22 / 24.34; Bodyguard: a second leader). */
export function canAttach(env: RulesEnv, characterId: string, bodyguardId: string): Validity {
  const character = getUnit(env, characterId);
  const bodyguard = getUnit(env, bodyguardId);
  if (isEmpty(character)) return { valid: false, reason: 'Character unit not found' };
  if (isEmpty(bodyguard)) return { valid: false, reason: 'Bodyguard unit not found' };
  if (!arrayHas(keywordsOf(character), 'CHARACTER')) return { valid: false, reason: 'Unit is not a CHARACTER' };

  const leaderData = get(get(character, 'meta', {}), 'leader_data', {}) as Dict;
  let canLead: unknown[] = [...(get(leaderData, 'can_lead', []) as unknown[])];
  for (const extra of enhancementCanLeadExtras(env, character)) if (!arrayHas(canLead, extra)) canLead.push(extra);
  const lp = leaderPairingsOf(env);
  const canonical: string[] = lp ? lp.getCanonicalCanLeadKeywords(str(get(get(character, 'meta', {}), 'name', ''))) : [];
  if (canLead.length === 0) {
    if (canonical.length === 0) return { valid: false, reason: 'Character has no Leader ability' };
    canLead = canonical;
  } else {
    for (const kw of canonical) {
      if (!canLead.some((e) => toUpper(str(e)) === toUpper(kw))) canLead.push(kw);
    }
  }

  const bgKeywords = keywordsOf(bodyguard);
  const upperBg = bgKeywords.map((kw) => toUpper(str(kw)));
  const bgName = toUpper(str(get(get(bodyguard, 'meta', {}), 'name', '')));
  if (bgName !== '' && !upperBg.includes(bgName)) upperBg.push(bgName);
  if (!canLead.some((k) => upperBg.includes(toUpper(str(k))))) {
    return { valid: false, reason: gdFormat('Unit does not have a compatible keyword (%s)', [str(canLead)]) };
  }
  const swBlock = str(env.ctx.codex.first('attach_block_reason', env, character, bodyguard) ?? '');
  if (swBlock !== '') return { valid: false, reason: swBlock };

  if (get(character, 'owner', 0) !== get(bodyguard, 'owner', 0)) {
    return { valid: false, reason: 'Character and bodyguard belong to different players' };
  }
  if (get(character, 'attached_to', null) !== null) return { valid: false, reason: 'Character is already attached to another unit' };

  const attached = get(get(bodyguard, 'attachment_data', {}), 'attached_characters', []) as unknown[];
  const newRole = attachmentRole(env, character);
  const cap = newRole === 'leader' && hasDatasheetAbility(bodyguard, 'bodyguard') ? 2 : 1;
  let count = 0;
  for (const existingId of attached) {
    const existing = getUnit(env, str(existingId));
    if (!isEmpty(existing) && attachmentRole(env, existing) === newRole) count++;
  }
  if (count >= cap) {
    if (cap > 1) return { valid: false, reason: gdFormat('Unit already has %d attached leader units (Bodyguard limit)', [cap]) };
    return { valid: false, reason: gdFormat('Unit already has an attached %s unit (19.01)', [newRole]) };
  }
  if (arrayHas(bgKeywords, 'CHARACTER')) return { valid: false, reason: 'Cannot attach to another CHARACTER unit' };
  return { valid: true };
}

/**
 * attached_unit_keywords (:157), 19.03: an attached unit has every keyword of
 * its component units (bodyguard + characters; a character queried directly
 * also gets its bodyguard's). First-seen order.
 */
export function attachedUnitKeywords(env: RulesEnv, unitId: string): unknown[] {
  const unit = getUnit(env, unitId);
  if (isEmpty(unit)) return [];
  const out: unknown[] = [...keywordsOf(unit)];
  for (const charId of get(get(unit, 'attachment_data', {}), 'attached_characters', []) as unknown[]) {
    for (const kw of keywordsOf(getUnit(env, str(charId)))) if (!arrayHas(out, kw)) out.push(kw);
  }
  const raw = get(unit, 'attached_to', null);
  const attachedTo = raw !== null ? str(raw) : '';
  if (attachedTo !== '') {
    for (const kw of keywordsOf(getUnit(env, attachedTo))) if (!arrayHas(out, kw)) out.push(kw);
  }
  return out;
}

/** attach_character (:182) as diffs; invalid -> no diffs. */
export function attachCharacter(env: RulesEnv, characterId: string, bodyguardId: string): WriteResult {
  const v = canAttach(env, characterId, bodyguardId);
  if (!v.valid) {
    log(env, `CharacterAttachmentManager: Cannot attach: ${v.reason}`);
    return { diffs: [], events: [] };
  }
  const bodyguard = getUnit(env, bodyguardId);
  const diffs: Change[] = [{ op: 'set', path: `units.${characterId}.attached_to`, value: bodyguardId }];
  if (!has(bodyguard, 'attachment_data')) {
    diffs.push({ op: 'set', path: `units.${bodyguardId}.attachment_data`, value: { attached_characters: [characterId] } });
  } else {
    const list = [...((get(bodyguard.attachment_data, 'attached_characters', []) as unknown[]) ?? []), characterId];
    diffs.push({ op: 'set', path: `units.${bodyguardId}.attachment_data.attached_characters`, value: list });
  }
  log(env, `CharacterAttachmentManager: Character ${characterId} attached to bodyguard ${bodyguardId}`);
  return { diffs, events: [{ type: 'phase_signal', name: 'attach_completed', data: { bodyguard_id: bodyguardId, character_id: characterId } }] };
}

/** detach_character (:206) as diffs; a character that is not attached -> no diffs. */
export function detachCharacter(env: RulesEnv, characterId: string): WriteResult {
  const character = getUnit(env, characterId);
  if (isEmpty(character) || get(character, 'attached_to', null) === null) {
    log(env, 'CharacterAttachmentManager: Cannot detach: character not attached');
    return { diffs: [], events: [] };
  }
  const bodyguardId = str(character.attached_to);
  const bodyguard = getUnit(env, bodyguardId);
  const diffs: Change[] = [{ op: 'set', path: `units.${characterId}.attached_to`, value: null }];
  if (!isEmpty(bodyguard) && has(bodyguard, 'attachment_data')) {
    const chars = [...((get(bodyguard.attachment_data, 'attached_characters', []) as unknown[]) ?? [])];
    const at = chars.indexOf(characterId);
    if (at >= 0) chars.splice(at, 1);
    diffs.push({ op: 'set', path: `units.${bodyguardId}.attachment_data.attached_characters`, value: chars });
  }
  log(env, `CharacterAttachmentManager: Character ${characterId} detached from bodyguard ${bodyguardId}`);
  return { diffs, events: [{ type: 'phase_signal', name: 'detach_completed', data: { character_id: characterId } }] };
}

/** get_attachable_characters (:232): the player's undeployed, unattached, not embarked CHARACTERs that can lead the unit. */
export function getAttachableCharacters(env: RulesEnv, bodyguardId: string, player: number): Dict[] {
  const out: Dict[] = [];
  const bodyguard = getUnit(env, bodyguardId);
  if (isEmpty(bodyguard)) return out;
  if (arrayHas(keywordsOf(bodyguard), 'CHARACTER')) return out;
  const us = (env.state.units ?? {}) as Dict;
  for (const uid of Object.keys(us)) {
    const unit = us[uid];
    if (get(unit, 'owner', 0) !== player) continue;
    if (!arrayHas(keywordsOf(unit), 'CHARACTER')) continue;
    if (get(unit, 'status', '') !== UnitStatus.UNDEPLOYED) continue;
    if (get(unit, 'attached_to', null) !== null) continue;
    if (get(unit, 'embarked_in', null) !== null) continue;
    if (canAttach(env, uid, bodyguardId).valid) out.push(unit);
  }
  return out;
}

/**
 * check_bodyguard_destroyed (:272): when no model of the bodyguard unit is
 * alive, every attached character is detached (becomes its own unit). The
 * detaches run one after the other on the updated state, as in Godot.
 */
export function checkBodyguardDestroyed(env: RulesEnv, bodyguardId: string): WriteResult {
  const bodyguard = getUnit(env, bodyguardId);
  if (isEmpty(bodyguard)) return { diffs: [], events: [] };
  const attached = get(get(bodyguard, 'attachment_data', {}), 'attached_characters', []) as unknown[];
  if (attached.length === 0) return { diffs: [], events: [] };
  for (const m of get(bodyguard, 'models', []) as Dict[]) if (truthy(get(m, 'alive', true))) return { diffs: [], events: [] };
  log(env, `CharacterAttachmentManager: All bodyguard models destroyed in ${bodyguardId}, detaching characters`);
  // A scratch state holding only the units the detaches read and write.
  const us = (env.state.units ?? {}) as Dict;
  const scratchUnits: Dict = {};
  const keep = (id: string): void => {
    if (Object.hasOwn(us, id) && !Object.hasOwn(scratchUnits, id)) scratchUnits[id] = cloneValue(us[id]);
  };
  keep(bodyguardId);
  for (const c of attached) {
    keep(str(c));
    const to = get(get(us, str(c), {}), 'attached_to', null);
    if (to !== null) keep(str(to));
  }
  const scratch: RulesEnv = { ctx: env.ctx, state: { units: scratchUnits } };
  const out: WriteResult = { diffs: [], events: [] };
  for (const charId of [...attached]) {
    const r = detachCharacter(scratch, str(charId));
    applyChanges(scratch.state, r.diffs);
    out.diffs.push(...r.diffs);
    out.events.push(...r.events);
    log(env, `CharacterAttachmentManager: Character ${str(charId)} is now an independent unit`);
  }
  return out;
}

/** get_alive_bodyguard_model_count (:301). */
export function aliveBodyguardModelCount(env: RulesEnv, bodyguardId: string): number {
  const bodyguard = getUnit(env, bodyguardId);
  if (isEmpty(bodyguard)) return 0;
  let n = 0;
  for (const m of get(bodyguard, 'models', []) as Dict[]) if (truthy(get(m, 'alive', true))) n++;
  return n;
}
