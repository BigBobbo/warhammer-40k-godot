// SM / SW parity inventory (session Z5, .llm/sm-sw-parity-audit.md): every rule table of the
// Godot Space Marines / Space Wolves codex scripts (ability slugs + datasheets + window
// abilities, stratagem IDS / IMPLEMENTED / AI_KIND, detachments, rules, enhancements) equals the
// TS port's, keys in the same order (offers and rule lists iterate them).
// Oracle: test/fixtures/godot-sm-sw-inventory.json.gz (40k/tools/parity/export_sm_sw_inventory.gd).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as AA from '../src/codex/space_marines/abilities-a-core.ts';
import * as AK from '../src/codex/space_marines/abilities-a-cards.ts';
import * as BB from '../src/codex/space_marines/abilities-b-core.ts';
import * as BK from '../src/codex/space_marines/abilities-b-cards.ts';
import * as CC from '../src/codex/space_marines/abilities-c.ts';
import * as DA from '../src/codex/space_marines/detachments-a.ts';
import * as DB from '../src/codex/space_marines/detachments-b.ts';
import * as GA from '../src/codex/space_marines/codex-b-action.ts';
import * as GC from '../src/codex/space_marines/codex-b-combat.ts';
import { SM_DISPATCHER } from '../src/codex/space_marines/codex.ts';
import * as WA from '../src/codex/space_wolves/abilities-core.ts';
import * as WK from '../src/codex/space_wolves/abilities-cards.ts';
import * as WD from '../src/codex/space_wolves/detachments.ts';
import { SW_DISPATCHER } from '../src/codex/space_wolves/codex.ts';
import { ENHANCEMENTS as SW_ENHANCEMENTS } from '../src/data/army/listbuild/sw-enhancements.ts';
import type { CodexStratagemGroup } from '../src/codex/dispatcher.ts';
import { readFixture } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';

const G: Obj = readFixture(new URL('./fixtures/godot-sm-sw-inventory.json.gz', import.meta.url)).modules;

/** Deep equality that also requires the same key order at every level. */
function ordered(a: unknown, b: unknown, at: string, bad: string[]): void {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      bad.push(`${at}: ${JSON.stringify(a).slice(0, 120)} != ${JSON.stringify(b).slice(0, 120)}`);
      return;
    }
    a.forEach((x, i) => ordered(x, b[i], `${at}[${i}]`, bad));
    return;
  }
  if (a !== null && typeof a === 'object' && b !== null && typeof b === 'object') {
    const ka = Object.keys(a as Obj);
    const kb = Object.keys(b as Obj);
    if (ka.join('\u0000') !== kb.join('\u0000')) {
      bad.push(`${at}: keys ${JSON.stringify(ka).slice(0, 160)} != ${JSON.stringify(kb).slice(0, 160)}`);
      return;
    }
    for (const k of ka) ordered((a as Obj)[k], (b as Obj)[k], `${at}.${k}`, bad);
    return;
  }
  if (a !== b) bad.push(`${at}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
}

const TABLES: Array<[string, string, unknown]> = [
  ['SMAbilitiesA', 'NAMES', AA.NAMES], ['SMAbilitiesA', 'DISPLAY', AA.DISPLAY], ['SMAbilitiesA', 'DATASHEETS', AA.DATASHEETS], ['SMAbilitiesA', 'WINDOW_ABILITIES', AK.WINDOW_ABILITIES], ['SMAbilitiesA', 'PSYCHIC_LEVELS', AA.PSYCHIC_LEVELS],
  ['SMAbilitiesB', 'NAMES', BB.NAMES], ['SMAbilitiesB', 'DISPLAY', BB.DISPLAY], ['SMAbilitiesB', 'DATASHEETS', BB.DATASHEETS], ['SMAbilitiesB', 'WARGEAR_ABILITIES', BB.WARGEAR_ABILITIES], ['SMAbilitiesB', 'WINDOW_ABILITIES', BK.WINDOW_ABILITIES], ['SMAbilitiesB', 'PSYCHIC_LEVELS', BB.PSYCHIC_LEVELS],
  ['SMAbilitiesC', 'ABILITIES', CC.ABILITIES], ['SMAbilitiesC', 'DISPLAY', CC.DISPLAY], ['SMAbilitiesC', 'SHEETS', CC.SHEETS], ['SMAbilitiesC', 'WARGEAR_ITEMS', CC.WARGEAR_ITEMS], ['SMAbilitiesC', 'WINDOW_ABILITIES', CC.WINDOW_ABILITIES],
  ['SMDetachmentsA', 'DETACHMENTS', DA.DETACHMENTS], ['SMDetachmentsA', 'RULE_NAMES', DA.RULE_NAMES], ['SMDetachmentsA', 'ENHANCEMENTS', DA.ENHANCEMENTS],
  ['SMDetachmentsB', 'DETACHMENTS', DB.DETACHMENTS], ['SMDetachmentsB', 'RULE_NAMES', DB.RULE_NAMES], ['SMDetachmentsB', 'ENHANCEMENTS', DB.ENHANCEMENTS], ['SMDetachmentsB', 'MASTERY', DB.MASTERY],
  ['SWAbilities11e', 'NAMES', WA.NAMES], ['SWAbilities11e', 'DISPLAY', WA.DISPLAY], ['SWAbilities11e', 'WINDOW_ABILITIES', WK.WINDOW_ABILITIES], ['SWAbilities11e', 'PSYCHIC_LEVELS', WA.PSYCHIC_LEVELS],
  ['SWDetachments11e', 'RULE_NAMES', WD.RULE_NAMES],
  ['SWEnhancements11e', 'ENHANCEMENTS', SW_ENHANCEMENTS],
];

test('SM / SW inventory: every ability / detachment / enhancement table equals Godot (content and order)', () => {
  const bad: string[] = [];
  for (const [mod, key, ts] of TABLES) {
    assert.ok(Object.hasOwn(G[mod] ?? {}, key), `Godot ${mod}.${key} exported`);
    ordered(G[mod][key], JSON.parse(JSON.stringify(ts)), `${mod}.${key}`, bad);
  }
  assert.deepEqual(bad.slice(0, 10), [], `${bad.length} differences`);
});

test('SM / SW inventory: every stratagem group registers Godot\'s IDS / IMPLEMENTED / AI_KIND, with rules and AI for each implemented row', () => {
  const sm = new Map(SM_DISPATCHER.groups.map((g) => [g.name, g]));
  const sw = new Map(SW_DISPATCHER.groups.map((g) => [g.name, g]));
  const groups: Array<[string, CodexStratagemGroup | undefined]> = [
    ['SMCodexACombat', sm.get('SMCodexACombat')], ['SMCodexACommand', sm.get('SMCodexACommand')], ['SMCodexAMovement', sm.get('SMCodexAMovement')],
    ['SMCodexBAction', GA.smCodexBAction], ['SMCodexBCombat', GC.smCodexBCombat],
    ['SWCodexCombat', sw.get('SWCodexCombat')], ['SWCodexCommand', sw.get('SWCodexCommand')], ['SWCodexMovement', sw.get('SWCodexMovement')],
  ];
  const bad: string[] = [];
  let rows = 0;
  for (const [name, g] of groups) {
    assert.ok(g !== undefined, `${name} registered`);
    ordered(G[name].IDS, [...g!.ids], `${name}.IDS`, bad);
    ordered(G[name].IMPLEMENTED, { ...g!.implemented }, `${name}.IMPLEMENTED`, bad);
    ordered(G[name].AI_KIND, { ...(g!.aiKind ?? {}) }, `${name}.AI_KIND`, bad);
    for (const [csv, impl] of Object.entries(G[name].IMPLEMENTED as Obj)) {
      if (impl !== true) continue;
      rows++;
      if (g!.ported !== undefined && !g!.ported.includes(csv)) bad.push(`${name} ${csv}: implemented in Godot, not in the TS ported list`);
      for (const fn of ['eligibleTargets', 'validate', 'apply', 'aiScore'] as const) if (typeof g![fn] !== 'function') bad.push(`${name}.${fn} missing`);
    }
  }
  assert.deepEqual(bad.slice(0, 10), [], `${bad.length} differences`);
  assert.equal(rows, 48 + 12, 'every implemented SM (48) and SW (12) codex stratagem row');
});
