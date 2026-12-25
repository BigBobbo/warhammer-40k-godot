// src/rules/transports.ts, attachments.ts and disembark-move.ts against
// Godot's real TransportManager / CharacterAttachmentManager / DisembarkMove.
//
// Oracle: test/fixtures/godot-transport-attach-goldens.json.gz, written by
// 40k/tools/parity/export_transport_attach_goldens.gd (header of that file:
// how to regenerate). Per army in 40k/armies it holds the base units (the
// army loaded for player 1 and 2) and a script of steps that this test
// replays in order:
//   reset / poke   the same state set-up Godot did
//   hooks          codex values in Godot's current state (recorded by calling
//                  the real codex functions); recorder implementations answer
//                  the TS call sites from this table
//   call           a query: exact result
//   write          a manager write: TS diffs applied, then every touched unit
//                  (minus meta) must equal Godot's, key order included
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readGolden, assertGoldenEqual, plain } from './support/godot-golden.ts';
import type { Golden } from './support/godot-golden.ts';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import { createContext } from '../src/engine/context.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import { GodotVector2 } from '../src/state/schema.ts';
import * as T from '../src/rules/transports.ts';
import * as A from '../src/rules/attachments.ts';
import * as D from '../src/rules/disembark-move.ts';
import type { RulesEnv } from '../src/rules/transports.ts';

type G = { [k: string]: Golden };
type Dict = { [k: string]: any };

const GOLD = readGolden('godot-transport-attach-goldens.json.gz') as G;
const names = plain(GOLD.army_names) as string[];
const armies = GOLD.armies as { [k: string]: G };

/** Recorder codex: every hook the ported call sites use answers from Godot's recorded table. */
function recorderCodex(table: Map<string, unknown>, stats: Map<string, number>, current: { onDisembarked: unknown[] }): CodexHooks {
  const look = (key: string, neutral: unknown): any => {
    if (!table.has(key)) return neutral;
    const hook = key.split('|')[0];
    stats.set(hook, (stats.get(hook) ?? 0) + 1);
    return table.get(key);
  };
  const id = (u: Dict): string => String(u?.id ?? '');
  return new CodexHooks()
    .register('embark_blocked', (_e, u) => look(`embark_blocked|${id(u)}`, false), 'recorded')
    .register('embark_block_reason', (_e, tid) => look(`embark_block_reason|${tid}`, ''), 'recorded')
    .register('transport_allows_shock_disembark', (_e, t) => look(`transport_allows_shock_disembark|${id(t)}`, false), 'recorded')
    .register('transport_grants_assault_disembark', (_e, t) => look(`transport_grants_assault_disembark|${id(t)}`, false), 'recorded')
    .register('transport_space_per_model', (_e, u) => look(`transport_space_per_model|${id(u)}`, 0), 'recorded')
    .register('transport_space', (_e, uid, cost) => look(`transport_space|${uid}`, cost), 'recorded')
    .register('leader_extras', (_e, c) => look(`leader_extras|${id(c)}`, []), 'recorded')
    .register('leader_becomes_support', (_e, c) => look(`leader_becomes_support|${id(c)}`, false), 'recorded')
    .register('attach_block_reason', (_e, c, b) => look(`attach_block_reason|${id(c)}|${id(b)}`, ''), 'recorded')
    .register('on_unit_disembarked', () => {
      const d = current.onDisembarked;
      if (d.length > 0) stats.set('on_unit_disembarked', (stats.get('on_unit_disembarked') ?? 0) + 1);
      return d;
    }, 'recorded');
}

const ids = (us: Dict[]): string[] => us.map((u) => String(u.id ?? ''));
const vec2 = (v: { x: number; y: number }): GodotVector2 => new GodotVector2(v.x, v.y);
const sansMeta = (u: Dict): Dict => {
  const o: Dict = {};
  for (const k of Object.keys(u ?? {})) if (k !== 'meta') o[k] = u[k];
  return o;
};

function callFn(env: RulesEnv, fn: string, args: any[]): unknown {
  const us = env.state.units as Dict;
  const modelRef = (ref: any[]): Dict => ({ ...cloneValue(us[ref[0]].models[ref[1]]), rotation: ref[2] });
  switch (fn) {
    case 'get_attached_unit_group': return T.getAttachedUnitGroup(env, args[0]);
    case 'get_disembark_group': return T.getDisembarkGroup(env, args[0]);
    case 'is_attached_passenger': return T.isAttachedPassenger(env, args[0]);
    case 'can_embark': return T.canEmbark(env, args[0], args[1]);
    case 'can_disembark': return T.canDisembark(env, args[0]);
    case '_get_unit_capacity_cost': return T.unitCapacityCost(env, us[args[0]], us[args[1]]);
    case '_get_embarked_model_count': return T.embarkedModelCount(env, args[0]);
    case '_get_model_transport_slots': return T.modelTransportSlots(us[args[0]], us[args[0]].models[args[1]]);
    case '_get_alive_model_count': return T.aliveModelSlots(us[args[0]]);
    case '_has_required_keywords': return T.hasRequiredKeywords(us[args[0]], args[1]);
    case '_has_any_excluded_keyword': return T.hasAnyExcludedKeyword(env, us[args[0]], args[1]);
    case 'get_embarkable_units': return ids(T.getEmbarkableUnits(env, args[0], args[1]));
    case 'get_embarked_units': return ids(T.getEmbarkedUnits(env, args[0]));
    case 'get_embarked_unit_ids': return T.getEmbarkedUnitIds(env, args[0]);
    case 'is_transport_with_embarked':
    case 'is_transport_with_embarked_units': return T.isTransportWithEmbarked(env, args[0]);
    case 'has_firing_deck': return T.hasFiringDeck(env, args[0]);
    case 'get_firing_deck_capacity': return T.firingDeckCapacity(env, args[0]);
    case '_get_transport_bounding_radius_px': return T.transportBoundingRadiusPx(us[args[0]]);
    case '_get_transport_center': return vec2(T.transportCenter(us[args[0]]));
    case 'align_disembark_positions': return Object.fromEntries(T.alignDisembarkPositions(us[args[0]], args[1]));
    case 'is_position_within_disembark_range': return T.isPositionWithinDisembarkRange(args[0], modelRef(args[1]), us[args[2]], args[3]);
    case 'is_model_within_embark_range': return T.isModelWithinEmbarkRange({ ...modelRef(args[1]), position: args[0] }, us[args[2]], args[3]);
    case 'is_unit_within_embark_range': return T.isUnitWithinEmbarkRange(us[args[0]], us[args[1]], args[2]);
    case 'can_attach': return A.canAttach(env, args[0], args[1]);
    case 'attachment_role': return A.attachmentRole(env, us[args[0]]);
    case 'attached_unit_keywords': return A.attachedUnitKeywords(env, args[0]);
    case 'get_enhancement_can_lead_extras': return A.enhancementCanLeadExtras(env, us[args[0]]);
    case 'get_attachable_characters': return ids(A.getAttachableCharacters(env, args[0], args[1]));
    case 'get_alive_bodyguard_model_count': return A.aliveBodyguardModelCount(env, args[0]);
    case 'disembark.eligible': return D.disembarkEligible(env, args[0]);
    case 'disembark.select_mode': return D.disembarkSelectMode(env, args[0], args[1]);
    case 'disembark.setup_distance_inches': return D.disembarkSetupDistanceInches(args[0]);
    case 'disembark.after_moving_effects': return D.disembarkAfterMovingEffects(args[0], args[1]);
    case 'disembark.mode_ids': return [...D.DISEMBARK_MODE_IDS];
    case 'emergency_disembark.eligible': return D.emergencyDisembarkEligible(env, args[0]);
    case 'emergency_disembark.setup_distance_inches': return D.emergencyDisembarkSetupDistanceInches();
    case 'emergency_disembark.after_moving_effects': return D.emergencyDisembarkAfterMovingEffects(args[0]);
  }
  throw new Error(`no TS mapping for Godot call ${fn}`);
}

function writeFn(env: RulesEnv, fn: string, args: any[]): T.WriteResult {
  switch (fn) {
    case 'embark_unit': return T.embarkUnit(env, args[0], args[1]);
    case 'disembark_unit': return T.disembarkUnit(env, args[0], args[1]);
    case 'reset_disembark_flags': return T.resetDisembarkFlags(env);
    case 'attach_character': return A.attachCharacter(env, args[0], args[1]);
    case 'detach_character': return A.detachCharacter(env, args[0]);
    case 'check_bodyguard_destroyed': return A.checkBodyguardDestroyed(env, args[0]);
  }
  throw new Error(`no TS mapping for Godot write ${fn}`);
}

const totals = { calls: 0, writes: 0, fns: new Map<string, number>(), hooks: new Map<string, number>() };

test('golden covers every army file', () => {
  assert.equal(names.length, 17);
  assert.deepEqual(Object.keys(armies), names);
});

for (const name of names) {
  test(`army ${name}: every Godot step reproduced`, () => {
    const army = armies[name];
    const base = plain(army.units) as Dict;
    const table = new Map<string, unknown>();
    const current = { onDisembarked: [] as unknown[] };
    const codex = recorderCodex(table, totals.hooks, current);
    const ctx = createContext({ registry: new PhaseRegistry(), codex });
    const state: Dict = { units: cloneValue(base) };
    const env: RulesEnv = { ctx, state };
    const steps = army.steps as G[];
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const op = step.op as string;
      const where = `${name} step ${i} (${op} ${String(step.fn ?? step.path ?? '')} ${JSON.stringify(plain(step.args ?? null))?.slice(0, 160)})`;
      if (op === 'reset') {
        state.units = cloneValue(base);
      } else if (op === 'poke') {
        const r = applyChanges(state, [{ op: 'set', path: step.path as string, value: plain(step.value) }]);
        assert.equal(r.issues.length, 0, `${where}: poke failed`);
      } else if (op === 'hooks') {
        const set = plain(step.set) as Dict;
        for (const k of Object.keys(set)) table.set(k, set[k]);
        for (const k of plain(step.unset) as string[]) table.delete(k);
      } else if (op === 'call') {
        const fn = step.fn as string;
        const out = callFn(env, fn, plain(step.args) as any[]);
        assertGoldenEqual(out, step.out, where);
        totals.calls++;
        totals.fns.set(fn, (totals.fns.get(fn) ?? 0) + 1);
      } else if (op === 'write') {
        const fn = step.fn as string;
        current.onDisembarked = (plain(step.hook_on_unit_disembarked ?? []) as unknown[]) ?? [];
        const res = writeFn(env, fn, plain(step.args) as any[]);
        current.onDisembarked = [];
        const r = applyChanges(state, res.diffs);
        assert.equal(r.issues.length, 0, `${where}: diffs did not apply: ${JSON.stringify(r.issues).slice(0, 300)}`);
        const after = step.after as G;
        for (const uid of plain(step.touched) as string[]) {
          assertGoldenEqual(sansMeta(state.units[uid]), after[uid], `${where} unit ${uid}`);
        }
        totals.writes++;
        totals.fns.set(fn, (totals.fns.get(fn) ?? 0) + 1);
      } else {
        throw new Error(`${where}: unknown op`);
      }
    }
  });
}

test('coverage: every Godot step ran, every ported entry point exercised', () => {
  const counts = plain(GOLD.counts) as { calls: number; writes: number };
  assert.equal(totals.calls, counts.calls);
  assert.equal(totals.writes, counts.writes);
  for (const fn of [
    'can_embark', 'can_disembark', 'embark_unit', 'disembark_unit', 'can_attach', 'attach_character', 'detach_character',
    'check_bodyguard_destroyed', 'get_embarkable_units', 'get_attachable_characters', 'is_position_within_disembark_range',
    'is_unit_within_embark_range', 'align_disembark_positions', 'reset_disembark_flags', 'disembark.select_mode',
  ]) {
    assert.ok((totals.fns.get(fn) ?? 0) > 0, `${fn} never exercised`);
  }
  console.log(`# transports/attachments: ${totals.calls} calls, ${totals.writes} writes; non-neutral codex answers used: ${JSON.stringify(Object.fromEntries(totals.hooks))}`);
});
