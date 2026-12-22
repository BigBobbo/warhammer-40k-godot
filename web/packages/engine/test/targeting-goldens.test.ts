// Parity: ranged targeting (checklist 2.2) against Godot's real functions.
// Oracle: test/fixtures/godot-targeting-goldens.json.gz, written by
// 40k/tools/parity/export_targeting_goldens.gd (see its header for what each
// section records). TARGETING_GOLDENS=/abs/path.json overrides the fixture.
//
//   generated  synthetic boards (stored whole; layout boards load their 11e
//              layout through src/data's TerrainLayouts)
//   replay     states before sampled SHOOT actions of the committed replay
//              bundles, rebuilt here by the same diff-only replay
//
// Codex values Godot's codex modules returned inside these functions are
// recorded per unit (`codex`) and fed back as ctx.codex hook implementations.
//
// Regenerate (clean 40k/ tree; delete the .uid files Godot creates afterwards):
//   export PATH="$HOME/bin:$PATH"
//   godot --headless --path 40k -s tools/parity/export_targeting_goldens.gd -- --out=/tmp/tg.json
//   gzip -9 -n -c /tmp/tg.json > web/packages/engine/test/fixtures/godot-targeting-goldens.json.gz
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGolden, plain } from './support/godot-golden.ts';
import { targetingDeps } from './support/targeting-deps.ts';
import { parseGodotJson, applyStateChanges } from '../src/state/index.ts';
import { GENERATED_DIR } from '../src/data/build.ts';
import { TerrainLayouts } from '../src/data/terrain/index.ts';
import type { TerrainLayoutFiles } from '../src/data/terrain/index.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import type { HookEnv } from '../src/codex/hooks.ts';
import { createContext } from '../src/engine/index.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import * as T from '../src/rules/targeting.ts';
import type { TargetingDeps } from '../src/rules/targeting.ts';
import { unitSightLine } from '../src/rules/visibility.ts';
import { checkUnitsInEngagementRange, isTargetInFriendlyEngagement, isTargetWithinEngagementRange, isUnitEngaged } from '../src/rules/engagement.ts';
import { availableShootingTypes, getShootingType, SELECTABLE_ORDER } from '../src/rules/shootingtypes/index.ts';
import { getCriticalHitThreshold, indirectHitFailBand11e } from '../src/rules/thresholds.ts';
import { validateShoot } from '../src/validate/shoot.ts';
import { chargeTargetIneligibilityReason, chargeTargetsWithin12 } from '../src/rules/charge-targets.ts';

type Obj = { [k: string]: any };
const TYPES = [...SELECTABLE_ORDER, 'snap'];

function loadGolden(): Obj {
  const override = process.env.TARGETING_GOLDENS;
  const buf = readFileSync(override ?? new URL('./fixtures/godot-targeting-goldens.json.gz', import.meta.url));
  const text = (override !== undefined && !override.endsWith('.gz') ? buf : gunzipSync(buf)).toString('utf8');
  return plain(parseGolden(text)) as Obj;
}

const G = loadGolden();

// ── value normalisation (Godot's writer spells non-finite floats as strings) ──

function norm(v: unknown): unknown {
  if (typeof v === 'number') {
    if (Number.isNaN(v)) return 'NaN';
    if (v === Infinity) return 'Infinity';
    if (v === -Infinity) return '-Infinity';
    return v;
  }
  if (Array.isArray(v)) return v.map(norm);
  if (v !== null && typeof v === 'object') {
    const o: Obj = {};
    for (const k of Object.keys(v)) o[k] = norm((v as Obj)[k]);
    return o;
  }
  return v;
}

/** Godot typed values from src/data (GodotVector2, GodotPackedVector2Array) as the state's JSON form. */
function stateJson(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stateJson);
  if (v !== null && typeof v === 'object') {
    const name = (v as object).constructor?.name ?? '';
    if (name === 'GodotPackedVector2Array') return ((v as Obj).data as Obj[]).map((p) => ({ x: p.x, y: p.y }));
    if (name === 'GodotVector2') return { x: (v as Obj).x, y: (v as Obj).y };
    const o: Obj = {};
    for (const k of Object.keys(v)) o[k] = stateJson((v as Obj)[k]);
    return o;
  }
  return v;
}

let layouts: TerrainLayouts | null = null;
function layoutTerrain(id: string): unknown[] {
  layouts ??= new TerrainLayouts(JSON.parse(readFileSync(GENERATED_DIR + 'terrain-layouts.json', 'utf8')) as TerrainLayoutFiles);
  return stateJson(layouts.load(id).terrain_features) as unknown[];
}

// ── codex: the recorded answers as hook implementations ─────────────────

function codexEnv(record: Obj, board: Obj): HookEnv {
  const of = (unit: unknown): Obj => (record[String((unit as Obj)?.id ?? '')] ?? {}) as Obj;
  const val = (unit: unknown, key: string, neutral: unknown): any => of(unit)[key] ?? neutral;
  const wval = (unit: unknown, profile: unknown, key: string): any => of(unit).weapons?.[String((profile as Obj)?.name ?? '')]?.[key];
  const codex = new CodexHooks();
  for (const src of ['ork', 'sw', 'sm']) codex.register('conditional_lone_operative', (_e, u) => val(u, `conditional_lone_operative.${src}`, false), src);
  codex.register('cannot_be_hidden', (_e, u) => val(u, 'cannot_be_hidden', false), 'golden');
  codex.register('detection_range_bonus', (_e, u) => val(u, 'detection_range_bonus', 0), 'golden');
  codex.register('grants_close_quarters', (_e, u) => val(u, 'grants_close_quarters', false), 'golden');
  codex.register('unit_ranged_assault_11e', (_e, u) => val(u, 'unit_ranged_assault_11e', false), 'golden');
  codex.register('grants', (_e, u, what) => val(u, `grants.${what}`, false), 'golden');
  codex.register('may_select_advanced_unit_to_shoot', (_e, u) => val(u, 'may_select_advanced_unit_to_shoot', false), 'golden');
  for (const src of ['ork_det', 'sw_rules', 'sw_ab', 'sm_c']) codex.register('ranged_attacks_have_assault', (_e, u) => val(u, `ranged_attacks_have_assault.${src}`, false), src);
  for (const src of ['cus_det', 'ork_enh', 'sw_rules']) codex.register('fall_back_allows_shoot', (_e, u) => val(u, `fall_back_allows_shoot.${src}`, false), src);
  codex.register('full_range_rapid_fire', (_e, u) => val(u, 'full_range_rapid_fire', false), 'golden');
  codex.register('blocks_snap_shooting_at', (_e, u) => val(u, 'blocks_snap_shooting_at', false), 'golden');
  codex.register('range_bonus_inches', (_e, u, p) => wval(u, p, 'range_bonus_inches') ?? 0, 'golden');
  codex.register('range_bonus', (_e, u, p) => wval(u, p, 'range_bonus') ?? 0, 'golden');
  codex.register('weapon_gets_close_quarters', (_e, p, u) => wval(u, p, 'weapon_gets_close_quarters') ?? false, 'golden');
  return { ctx: createContext({ registry: new PhaseRegistry(), codex }), state: board };
}

// ── the same queries as the exporter ────────────────────────────────────

function sight(a: string, t: string, board: Obj, d: TargetingDeps): Obj {
  const sl = unitSightLine(a, t, board, d);
  const o: Obj = { has_los: sl.has_los, from: [sl.from.x, sl.from.y], to: [sl.to.x, sl.to.y] };
  if (sl.block_at !== undefined) o.block_at = [sl.block_at.x, sl.block_at.y];
  return o;
}

function unitQueries(board: Obj, shooters: string[], d: TargetingDeps): Obj {
  const units = board.units as Obj;
  const engaged: Obj = {};
  for (const uid of Object.keys(units)) engaged[uid] = isUnitEngaged(uid, board);
  const erPairs: Obj = {};
  const ids = Object.keys(units);
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      if ((units[ids[i]].owner ?? 0) === (units[ids[j]].owner ?? 0)) continue;
      if (checkUnitsInEngagementRange(units[ids[i]], units[ids[j]], board)) erPairs[`${ids[i]}|${ids[j]}`] = true;
    }
  }
  const per: Obj = {};
  for (const sid of shooters) {
    const s = units[sid];
    const reasons: Obj = {};
    for (const t of TYPES) reasons[t] = getShootingType(t)!.eligible(sid, board, d).reasons;
    const rec: Obj = {
      types: { available: availableShootingTypes(sid, board, d), reasons },
      eligible: T.getEligibleTargets(sid, board, d),
      first_match: Object.keys(T.getEligibleTargets(sid, board, d, true)),
      max_range: T.maxRangedWeaponRangeInches(sid, board, d),
    };
    const vs: Obj = {};
    for (const tid of Object.keys(units)) {
      const t = units[tid];
      if ((t.owner ?? 0) === (s.owner ?? 0)) continue;
      const ex = T.explainTargetIneligibility(sid, tid, board, d);
      vs[tid] = {
        code: ex.code,
        reason: ex.reason,
        sight: sight(sid, tid, board, d),
        in_er: isTargetWithinEngagementRange(sid, tid, board),
        friendly_eng: isTargetInFriendlyEngagement(tid, sid, s.owner ?? 0, units, board),
        min_dist: T.minDistanceToTargetRules(sid, tid, board),
        reach: T.unitWithinWeaponReach(sid, tid, board, d),
        bgnt_penalty: T.bigGunsNeverTirePenaltyApplies(s, t, board),
      };
    }
    rec.vs = vs;
    per[sid] = rec;
  }
  return { engaged, er_pairs: erPairs, shooters: per };
}

function weaponQueries(board: Obj, actorId: string, d: TargetingDeps): Obj {
  const units = board.units as Obj;
  const actor = units[actorId];
  const uw = d.getUnitWeapons(actorId, board);
  const bearers = new Map<string, string[]>();
  for (const mid of Object.keys(uw)) for (const wid of uw[mid]) bearers.set(wid, [...(bearers.get(wid) ?? []), mid]);
  const per: Obj = {};
  for (const [wid, bs] of bearers) {
    const profile = d.getWeaponProfile(wid, board);
    const wa: Obj = {};
    for (const t of TYPES) {
      const r = getShootingType(t)!.weaponAllowed(profile, actor, board, d);
      wa[t] = [r.allowed, r.reason];
    }
    const vs: Obj = {};
    for (const tid of Object.keys(units)) {
      const t = units[tid];
      if ((t.owner ?? 0) === (actor.owner ?? 0)) continue;
      const vis = T.checkTargetVisibility(actorId, tid, wid, board, d);
      const ta: Obj = {};
      const hc: Obj = {};
      for (const ty of TYPES) {
        const r = getShootingType(ty)!.targetAllowed(actorId, tid, profile, board, d);
        ta[ty] = [r.allowed, r.reason];
        hc[ty] = getShootingType(ty)!.hitConsequences(profile, actorId, tid, board, d);
      }
      vs[tid] = {
        visible: vis.visible,
        vis_reason: vis.reason,
        esm: T.getEligibleShooterModels(actorId, wid, tid, board, d),
        blast: T.validateBlastTargeting(actorId, tid, wid, board, d),
        crit: getCriticalHitThreshold(wid, actor, t, bs, board, d),
        half: T.countModelsInHalfRange(actor, t, wid, bs, board, d, false),
        half_rf: T.countModelsInHalfRange(actor, t, wid, bs, board, d, true),
        target_allowed: ta,
        hit: hc,
      };
    }
    per[wid] = { has_indirect_fire: T.hasIndirectFire(wid, board, d), cq: T.isCloseQuartersWeapon(wid, board, d), weapon_allowed: wa, vs };
  }
  return { unit_weapons: uw, weapons: per };
}

function validateRecord(action: Obj, board: Obj, d: TargetingDeps): Obj {
  const v = validateShoot(action, board, d);
  const actorId = String(action.actor_unit_id ?? '');
  const bands = ((action.payload?.assignments ?? []) as Obj[]).map((a) => {
    const tid = String(a.target_unit_id ?? '');
    return Object.hasOwn(board.units, actorId) && Object.hasOwn(board.units, tid) ? indirectHitFailBand11e(actorId, tid, board, d) : null;
  });
  return { valid: v.valid, errors: v.errors, fail_bands: bands };
}

/** Compare one recorded case, section by section (first difference names the path). */
function compareCase(label: string, got: Obj, want: Obj): void {
  for (const k of Object.keys(want)) {
    if (k === 'id' || k === 'board' || k === 'actions' || k === 'codex' || k === 'index' || k === 'actor' || k === 'weapon_actor') continue;
    assert.deepEqual(norm(got[k]), want[k], `${label} ${k}`);
  }
}

function shootersOf(c: Obj): string[] {
  return Object.keys(c.units.shooters);
}

// ── generated ───────────────────────────────────────────────────────────

for (const c of G.generated as Obj[]) {
  test(`generated ${c.id}`, () => {
    const board = structuredClone(c.board) as Obj;
    if (board.layout !== undefined) board.terrain_features = layoutTerrain(board.layout);
    const d = targetingDeps({ env: codexEnv(c.codex, board) });
    const got: Obj = { units: unitQueries(board, shootersOf(c), d) };
    if (c.actor_weapons !== undefined) got.actor_weapons = weaponQueries(board, c.weapon_actor, d);
    got.validate = (c.actions as Obj[]).map((a) => validateRecord(a, board, d));
    const charge: Obj = {};
    for (const sid of Object.keys(c.charge)) {
      const ct: Obj = {};
      for (const tid of Object.keys(board.units)) if (tid !== sid) ct[tid] = chargeTargetIneligibilityReason(sid, tid, board);
      charge[sid] = { within_12: Object.keys(chargeTargetsWithin12(sid, board)), reasons: ct };
    }
    got.charge = charge;
    compareCase(c.id, got, c);
  });
}

// ── replay ──────────────────────────────────────────────────────────────

const BUNDLE_DIR = new URL('./fixtures/replay/', import.meta.url);
const bundleFiles = new Set(readdirSync(BUNDLE_DIR).filter((f) => f.endsWith('.json.gz')));

for (const [bundleId, cases] of Object.entries(G.replay as Obj)) {
  test(`replay ${bundleId}`, async (t) => {
    assert.ok(bundleFiles.has(`${bundleId}.json.gz`), `bundle ${bundleId} missing`);
    const B = parseGodotJson(gunzipSync(readFileSync(new URL(`${bundleId}.json.gz`, BUNDLE_DIR))).toString('utf8')) as Obj;
    const byIndex = new Map<number, Obj>();
    for (const c of cases as Obj[]) byIndex.set(c.index, c);
    const after = new Map<number, Obj[]>();
    for (const ev of B.phase_events as Obj[]) after.set(ev.after_action_index, [...(after.get(ev.after_action_index) ?? []), ev]);
    const s = structuredClone(B.initial_snapshot) as Obj;
    for (const ev of after.get(-1) ?? []) applyStateChanges(s, ev.state_diffs ?? []);
    const actions = B.actions as Obj[];
    for (let i = 0; i < actions.length; i++) {
      const c = byIndex.get(i);
      if (c !== undefined) {
        await t.test(`action ${i}`, () => {
          const board = structuredClone(s);
          const d = targetingDeps({ env: codexEnv(c.codex, board) });
          const got: Obj = { units: unitQueries(board, shootersOf(c), d) };
          if (c.actor_weapons !== undefined) got.actor_weapons = weaponQueries(board, c.actor, d);
          const act = actions[i].action;
          got.validate = validateRecord({ actor_unit_id: act.actor_unit_id ?? '', payload: { assignments: act.payload?.assignments ?? [] } }, board, d);
          compareCase(`${bundleId}@${i}`, got, c);
        });
      }
      applyStateChanges(s, actions[i].action._replay_diffs ?? []);
      applyStateChanges(s, actions[i].unrecorded_diffs ?? []);
      for (const ev of after.get(i) ?? []) applyStateChanges(s, ev.state_diffs ?? []);
    }
  });
}

test('the golden has both sections', () => {
  assert.ok((G.generated as Obj[]).length > 100, 'generated cases');
  assert.ok(Object.keys(G.replay as Obj).length >= 1, 'replay bundles');
  assert.equal(G.edition, 11);
  assert.match(String(G.git_commit), /^[0-9a-f]{40}$/, 'exported from a clean Godot tree');
});
