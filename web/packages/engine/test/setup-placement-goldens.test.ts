// Orks / Adeptus Custodes setup PLACEMENT rules against Godot (session AI2): golden
// fixtures/godot-setup-placement-goldens.json.gz from 40k/tools/parity/export_setup_placement_goldens.gd
// (see its header). Same 15 detachment pairings and builder-pool armies as setup-rules-goldens; one
// anchor unit per player deployed; then, replaying the exporter's exact model positions:
//   - Deployment DEPLOY_UNIT verdicts (own zone, mid-board, next to the enemy, enemy zone) for every
//     undeployed unit: deployment zone, Infiltrators (8" from the enemy zone / models), AIRCRAFT,
//     coherency, off-board;
//   - Movement PLACE_REINFORCEMENT verdicts for every reserve unit (deep_strike / strategic_reserves,
//     battle rounds 1 and 2; mid-board, next to the enemy, own flank edge): the round-1 ban and its
//     codex exceptions, Deep Strike, the 8" rule, the 6" edge rule, codex arrival restrictions.
//     Each Movement entry's start-of-phase stratagem window is compared with Godot's, then declined
//     (Godot's validate_action does not wait on it; the engine's validate is execute_action's gate).
// Each verdict {valid, errors} must equal Godot's validate_action exactly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { cloneValue } from '../src/core/diff.ts';
import { dispatch, startPhase } from '../src/core/index.ts';
import { getPendingStratagemWindow, hasPendingStratagemWindow } from '../src/engine/windows/state.ts';
import type { State } from '../src/core/index.ts';
import { GENERATED_DIR } from '../src/data/build.ts';
import { loadArmyListDetailed } from '../src/data/army/index.ts';
import type { ArmyDataTables } from '../src/data/army/index.ts';
import { applyArmyToGameState } from '../src/data/army/apply.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { parseGodotJson } from '../src/state/canonical.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { Phase } from '../src/state/schema.ts';

type Dict = { [k: string]: any };

const golden = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(new URL('./fixtures/godot-setup-placement-goldens.json.gz', import.meta.url))))) as Dict;
const tables = JSON.parse(readFileSync(join(GENERATED_DIR, 'army-40kdc.json'), 'utf8')) as ArmyDataTables;
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Dict)[k]])) : x));
const PLAYER: Dict = { 'adeptus-custodes': 1, orks: 2 };
const ANCHORS: Dict = { 1: 'U_CUSTODIAN_GUARD_SODALITY_A', 2: 'U_BOYZ_A' };
const DEPLOY_PROBES = ['own', 'mid', 'near_enemy', 'enemy_zone'];
const ARRIVE_PROBES = ['mid', 'near_enemy', 'edge'];

function armyText(fid: string, pick: Dict): string {
  const army = cloneValue(golden.pool[fid]) as Dict;
  army.faction.detachment = pick.detachment;
  delete army.faction.detachments;
  for (const e of pick.enhanced as Dict[]) {
    const c = cloneValue(golden.pool[fid].units[e.from]) as Dict;
    c.id = e.unit_id;
    c.meta.enhancements = [e.enhancement];
    army.units[e.unit_id] = c;
  }
  return canon(army); // Godot's JSON.stringify sorts keys
}

test('Orks / Custodes setup placement (deployment, Infiltrators, reinforcement arrival) matches Godot', () => {
  const fails: string[] = [];
  let checks = 0;
  const eq = (what: string, mine: unknown, godot: unknown): void => {
    checks++;
    if (canon(mine) !== canon(godot)) fails.push(`${what}: ts ${canon(mine).slice(0, 300)} vs godot ${canon(godot).slice(0, 300)}`);
  };
  const verdict = (v: Dict): Dict => ({ valid: v.valid === true, errors: v.errors ?? [] });
  for (const pr of golden.pairings as Dict[]) {
    const w = `[${pr.pick['adeptus-custodes'].detachment} / ${pr.pick.orks.detachment}]`;
    const s = cloneValue(golden.base) as Dict;
    for (const fid of ['adeptus-custodes', 'orks']) {
      const r = loadArmyListDetailed(armyText(fid, pr.pick[fid]), PLAYER[fid], { tables }, '_setup_probe');
      eq(`${w} ${fid} load`, r.error, '');
      applyArmyToGameState(s as never, r.army, PLAYER[fid]);
    }
    for (const p of [1, 2]) {
      const aid = ANCHORS[p];
      const pos = golden.positions[`${aid}|anchor`];
      s.units[aid].status = 2;
      s.units[aid].models.forEach((m: Dict, k: number) => { m.position = { x: pos[k].x, y: pos[k].y }; });
    }
    const ctx = engineContextFor({ initialState: s } as never, { seeds: new SeedSource({ testModeSeed: 4242, counter: 0 }) });
    // --- Deployment ---
    s.meta.phase = Phase.DEPLOYMENT;
    startPhase(ctx, s as State);
    const dep = ctx.registry.get(Phase.DEPLOYMENT)!;
    eq(`${w} deploy units`, Object.keys(pr.deploy).sort(), Object.keys(s.units).filter((u) => Number(s.units[u].status ?? 0) === 0).sort());
    for (const uid of Object.keys(pr.deploy)) {
      const p = s.units[uid].owner;
      s.meta.active_player = p;
      for (const probe of DEPLOY_PROBES) {
        const mp = golden.positions[`${uid}|${probe}`];
        eq(`${w} deploy ${uid} @${probe}`, verdict(dep.validate(ctx, s as State, { type: 'DEPLOY_UNIT', unit_id: uid, model_positions: mp, model_rotations: mp.map(() => 0), player: p })), pr.deploy[uid][probe]);
      }
    }
    // --- Reinforcements ---
    for (const uid of Object.keys(s.units)) if (Number(s.units[uid].status ?? 0) === 0) s.units[uid].status = 7;
    s.meta.phase = Phase.MOVEMENT;
    for (const rnd of [1, 2]) {
      s.meta.battle_round = rnd;
      for (const rt of ['deep_strike', 'strategic_reserves']) {
        for (const uid of Object.keys(s.units)) if (Number(s.units[uid].status) === 7) s.units[uid].reserve_type = rt;
        for (const p of [1, 2]) {
          s.meta.active_player = p;
          s.meta.phase = Phase.MOVEMENT;
          startPhase(ctx, s as State);
          s.meta.active_player = p;
          // the start-of-phase stratagem window entry opened (Godot's validate_action does not wait on it,
          // the engine's validate is execute_action's gate): compared, then declined
          const wp = hasPendingStratagemWindow(s as State) ? getPendingStratagemWindow(s as State) : {};
          eq(`${w} window ${rnd}|${rt}|${p}`, Object.keys(wp).length === 0 ? {} : {
            player: Math.trunc(Number(wp.player ?? 0)), window_id: String(wp.window_id ?? ''),
            offers: (wp.offers ?? []).map((o: Dict) => String(o?.stratagem_id ?? o?.id ?? o)),
          }, pr.windows[`${rnd}|${rt}|${p}`]);
          for (let guard = 0; guard < 8 && hasPendingStratagemWindow(s as State); guard++) {
            const pend = getPendingStratagemWindow(s as State);
            const r = dispatch(ctx, s as State, { type: 'DECLINE_WINDOW_STRATAGEM', player: pend.player, window_id: pend.window_id }) as Dict;
            if (r.success !== true) { fails.push(`${w} decline window: ${String(r.error ?? '')}`); break; }
          }
          s.meta.active_player = p;
          const mv = ctx.registry.get(Phase.MOVEMENT)!;
          for (const uid of Object.keys(s.units)) {
            if (Number(s.units[uid].status) !== 7 || s.units[uid].owner !== p) continue;
            const key = `${rnd}|${rt}|${uid}`;
            const g = pr.arrive[key];
            if (g === undefined) { fails.push(`${w} ${key}: no Godot verdict`); continue; }
            for (const probe of ARRIVE_PROBES) {
              const mp = golden.positions[`${uid}|a_${probe}`];
              eq(`${w} arrive ${key} @${probe}`, verdict(mv.validate(ctx, s as State, { type: 'PLACE_REINFORCEMENT', unit_id: uid, model_positions: mp, model_rotations: mp.map(() => 0), player: p })), g[probe]);
            }
          }
        }
      }
    }
  }
  assert.ok(golden.pairings.length === 15 && checks > 50000, `scope: ${checks} checks`);
  assert.deepEqual(fails, [], `${fails.length} mismatches of ${checks}:\n${fails.slice(0, 40).join('\n')}`);
});
