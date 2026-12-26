// The copied-Godot-defect switch (defect fix plan wave 0, .llm/defect-fix-plan.md §1): every
// context is Godot-faithful unless the game's meta.rules_profile says otherwise, and the profile
// travels with the game state (saves, replay contexts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, DEFAULT_SETTINGS } from '../src/engine/context.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import {
  FIXED_DEFECT_IDS, GODOT_DEFECT_IDS, GODOT_FAITHFUL, OPT_IN_DEFECT_IDS, canPlayRulesProfile, godotDefect, godotDefectOn, godotDefectsFor, godotDefectsForState, godotDefectsWithout, isGodotDefectId, withGodotDefectsFixed,
  rulesProfileChange, rulesProfileFixed,
} from '../src/engine/defects.ts';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import { createEngineContext } from '../src/replay/context.ts';
import { loadSave, serializeGameState } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { REPO_40K } from './support/save-roundtrip.ts';

test('a context is Godot-faithful by default: every copied defect reproduced', () => {
  assert.equal(DEFAULT_SETTINGS.godotDefects, GODOT_FAITHFUL);
  const ctx = createContext({ registry: new PhaseRegistry() });
  for (const id of GODOT_DEFECT_IDS) assert.equal(godotDefect(ctx, id), true, id);
  // A settings object without the field (built before the switch existed) reads as faithful too.
  assert.equal(godotDefect({ settings: {} }, 'Y1-2'), true);
  assert.equal(GODOT_FAITHFUL.size, GODOT_DEFECT_IDS.length);
  assert.equal(new Set(GODOT_DEFECT_IDS).size, GODOT_DEFECT_IDS.length, 'ids are unique');
});

test('the fixes this build implements are known ids, sorted and unique; a game with no fixes stamps nothing', () => {
  for (const id of FIXED_DEFECT_IDS) assert.ok(isGodotDefectId(id), id);
  for (const id of ['Y4-10', 'Y4-13'] as const) assert.ok(FIXED_DEFECT_IDS.includes(id), id);
  assert.deepEqual([...FIXED_DEFECT_IDS], [...new Set(FIXED_DEFECT_IDS)].sort(), 'FIXED_DEFECT_IDS sorted and unique');
  assert.deepEqual(rulesProfileChange([]), []);
  assert.deepEqual(rulesProfileChange(), FIXED_DEFECT_IDS.length === 0 ? [] : [{ op: 'set', path: 'meta.rules_profile', value: { fixed: [...FIXED_DEFECT_IDS] } }]);
  assert.deepEqual(rulesProfileChange(['Y1-3', 'Y1-2', 'Y1-3']), [{ op: 'set', path: 'meta.rules_profile', value: { fixed: ['Y1-2', 'Y1-3'] } }]);
});

test('meta.rules_profile: the defects a game plays fixed; absent / malformed = Godot-faithful', () => {
  for (const p of [undefined, null, 'x', [], {}, { fixed: 'Y1-2' }, { fixed: [] }]) assert.equal(godotDefectsFor(p), GODOT_FAITHFUL, JSON.stringify(p));
  const set = godotDefectsFor({ fixed: ['Y1-2', 'FROM-A-NEWER-BUILD'] });
  assert.equal(set.has('Y1-2'), false);
  assert.equal(set.size, GODOT_DEFECT_IDS.length - 1, 'unknown ids do not remove anything');
  assert.deepEqual(rulesProfileFixed({ fixed: ['Y1-2', 7] }), ['Y1-2', '7']);
  assert.equal(isGodotDefectId('Y1-2'), true);
  assert.equal(isGodotDefectId('NOPE'), false);
  assert.equal(godotDefectsForState({ meta: { rules_profile: { fixed: ['R2'] } } }).has('R2'), false);
  assert.equal(godotDefectsForState({}), GODOT_FAITHFUL);
  assert.equal(godotDefectOn({ meta: { rules_profile: { fixed: ['R2'] } } }, 'R2'), false);
  assert.equal(godotDefectOn({ units: {} }, 'R2'), true, 'a board without meta is faithful');
  const w = godotDefectsWithout('Y1-2', 'Y1-3');
  assert.equal(godotDefect({ settings: { godotDefects: w } }, 'Y1-2'), false);
  assert.equal(godotDefect({ settings: { godotDefects: w } }, 'Y1-4'), true);
  assert.equal(w.size, GODOT_DEFECT_IDS.length - 2);
  const fctx = withGodotDefectsFixed(createContext({ registry: new PhaseRegistry() }), 'R2');
  assert.equal(godotDefect(fctx, 'R2'), false);
  assert.equal(godotDefect(fctx, 'R5'), true);
  assert.equal(fctx.settings.offersSuppressed, false, 'other settings kept');
});

test('canPlayRulesProfile: a build plays a game only if it implements every fix the game plays', () => {
  assert.deepEqual(canPlayRulesProfile(undefined), { ok: true, missing: [] });
  // a defect this build does not implement yet: neither fixed by default nor opt-in (the first one; Y1-2 was the
  // example until its fix landed, then AI5-ORK-AGGRESSION until it became an opt-in fix)
  const implemented = [...FIXED_DEFECT_IDS, ...OPT_IN_DEFECT_IDS] as readonly string[];
  const unfixed = GODOT_DEFECT_IDS.find((id) => !implemented.includes(id));
  if (unfixed !== undefined) assert.deepEqual(canPlayRulesProfile({ fixed: [unfixed] }), { ok: false, missing: [unfixed] });
  // every copied defect implemented (wave 13): this build plays a game that fixes all of them
  else assert.deepEqual(canPlayRulesProfile({ fixed: [...GODOT_DEFECT_IDS] }), { ok: true, missing: [] });
  // a build without one of the fixes refuses a game that plays it
  const one = GODOT_DEFECT_IDS[0];
  assert.deepEqual(canPlayRulesProfile({ fixed: [one] }, GODOT_DEFECT_IDS.filter((id) => id !== one)), { ok: false, missing: [one] });
  assert.deepEqual(canPlayRulesProfile({ fixed: ['Y1-2'] }, ['Y1-2', 'Y1-3']), { ok: true, missing: [] });
  assert.deepEqual(canPlayRulesProfile({ fixed: ['FROM-A-NEWER-BUILD'] }, ['Y1-2']), { ok: false, missing: ['FROM-A-NEWER-BUILD'] });
});

test('a game context takes its set from the state (createEngineContext): the sim / what-if / replays follow the game', () => {
  const data = nodeEngineData();
  const faithful = createEngineContext(data, { initialState: { meta: { phase: 7 } } as never });
  assert.equal(faithful.settings.godotDefects, GODOT_FAITHFUL);
  const fixed = createEngineContext(data, { initialState: { meta: { phase: 7, rules_profile: { fixed: ['Y1-2'] } } } as never });
  assert.equal(godotDefect(fixed, 'Y1-2'), false);
  assert.equal(godotDefect(fixed, 'Y1-3'), true);
  // An explicit setting wins over the state (a parity tool forcing Godot-faithful rules).
  const forced = createEngineContext(data, { initialState: { meta: { phase: 7, rules_profile: { fixed: ['Y1-2'] } } } as never }, { settings: { ...DEFAULT_SETTINGS, godotDefects: GODOT_FAITHFUL } });
  assert.equal(godotDefect(forced, 'Y1-2'), true);
  // Other settings still come through.
  const other = createEngineContext(data, { initialState: { meta: { phase: 7 } } as never }, { settings: { ...DEFAULT_SETTINGS, offersSuppressed: true } });
  assert.equal(other.settings.offersSuppressed, true);
  assert.equal(other.settings.godotDefects, GODOT_FAITHFUL);
});

test('the profile is game state: a save keeps it, and a faithful save is byte-identical to before', () => {
  const r = loadSave(readFileSync(new URL('tests/saves/asym_orks_vs_custodes_postdeploy.w40ksave', REPO_40K)), { codec: nodeGzipCodec });
  assert.ok(r.ok);
  const plain = cloneValue(r.state) as Record<string, any>;
  assert.equal(plain.meta.rules_profile, undefined, 'Godot saves carry no profile');
  const before = serializeGameState(plain, { codec: nodeGzipCodec });
  applyChanges(plain, rulesProfileChange([]));
  assert.equal(serializeGameState(plain, { codec: nodeGzipCodec }), before, 'a game that plays no fixes stamps nothing');
  const stamped = cloneValue(r.state) as Record<string, any>;
  applyChanges(stamped, rulesProfileChange(['Y1-2']));
  const back = loadSave(serializeGameState(stamped, { codec: nodeGzipCodec }), { codec: nodeGzipCodec });
  assert.ok(back.ok);
  assert.deepEqual((back.state as Record<string, any>).meta.rules_profile, { fixed: ['Y1-2'] });
  assert.equal(godotDefectsForState(back.state).has('Y1-2'), false);
});
