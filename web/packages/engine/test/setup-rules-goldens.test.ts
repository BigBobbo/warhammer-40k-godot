// Orks / Adeptus Custodes SETUP-phase rules against Godot (session AI2): golden
// fixtures/godot-setup-rules-goldens.json.gz from 40k/tools/parity/export_setup_rules_goldens.gd
// (see its header). Per detachment pairing (15: every Orks detachment, Custodes cycling), both
// builder-pool armies (every datasheet variant + each detachment enhancement on a legal bearer) are
// loaded (loadArmyListDetailed) and applied (applyArmyToGameState) on the exporter's board, and
// must match Godot exactly on:
//   - the applied units (owner, status, re-keyed id, keywords incl. detachment grants, enhancements)
//     and faction blocks;
//   - every GameState setup query (Deep Strike, Infiltrators, fortification, AIRCRAFT, must start in
//     reserves, Scouts + distance, redeploy, placeholder, reserves_points_value; per player:
//     characters + eligible bodyguards, transports, army points, unit count, scout-reserve units,
//     redeploy units);
//   - the Formations phase's DECLARE_RESERVES verdicts (strategic reserves and Deep Strike, every
//     unit, fresh phase), then every unit declared in turn (success / errors, the reserves points and
//     unit count after each, the declared reserves at the end: the 50% points cap).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { cloneValue } from '../src/core/diff.ts';
import { dispatch, startPhase } from '../src/core/index.ts';
import { GENERATED_DIR } from '../src/data/build.ts';
import { loadArmyListDetailed } from '../src/data/army/index.ts';
import type { ArmyDataTables } from '../src/data/army/index.ts';
import { applyArmyToGameState } from '../src/data/army/apply.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { parseGodotJson } from '../src/state/canonical.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { Phase } from '../src/state/schema.ts';
import { setupQueries as Q } from '../src/phases/setup/index.ts';

type Dict = { [k: string]: any };

const golden = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(new URL('./fixtures/godot-setup-rules-goldens.json.gz', import.meta.url))))) as Dict;
const tables = JSON.parse(readFileSync(join(GENERATED_DIR, 'army-40kdc.json'), 'utf8')) as ArmyDataTables;
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Dict)[k]])) : x));
const PLAYER: Dict = { 'adeptus-custodes': 1, orks: 2 };

/** The exporter's army: the faction's pool in `pick.detachment`, the enhanced bearer copies appended. */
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
  // Godot's JSON.stringify sorts keys (sort_keys defaults to true): the army file loads in key order.
  return canon(army);
}

test('Orks / Custodes setup rules match Godot (15 detachment pairings, every builder datasheet variant)', () => {
  const fails: string[] = [];
  let checks = 0;
  const eq = (what: string, mine: unknown, godot: unknown): void => {
    checks++;
    if (canon(mine) !== canon(godot)) fails.push(`${what}: ts ${canon(mine).slice(0, 300)} vs godot ${canon(godot).slice(0, 300)}`);
  };
  for (const pr of golden.pairings as Dict[]) {
    const w = `[${pr.pick['adeptus-custodes'].detachment} / ${pr.pick.orks.detachment}]`;
    const state = cloneValue(golden.base) as Dict;
    for (const fid of ['adeptus-custodes', 'orks']) {
      const r = loadArmyListDetailed(armyText(fid, pr.pick[fid]), PLAYER[fid], { tables }, '_setup_probe');
      eq(`${w} ${fid} load`, r.error, '');
      applyArmyToGameState(state as never, r.army, PLAYER[fid]);
    }
    const ctx = engineContextFor({ initialState: state } as never, { seeds: new SeedSource({ testModeSeed: 4242, counter: 0 }) });
    eq(`${w} factions`, state.factions, pr.factions);
    eq(`${w} unit ids`, Object.keys(state.units), Object.keys(pr.units));
    for (const uid of Object.keys(pr.units)) {
      const u = state.units[uid] ?? {};
      eq(`${w} ${uid}`, {
        owner: u.owner, status: u.status, id: u.id ?? null, keywords: u.meta?.keywords ?? [], enhancements: u.meta?.enhancements ?? [],
        deep_strike: Q.unitHasDeepStrike(ctx, state, uid), infiltrators: Q.unitHasInfiltrators(ctx, state, uid),
        fortification: Q.unitIsFortification(state, uid), aircraft: Q.unitIsAircraft(state, uid), must_reserve: Q.unitMustStartInReserves(state, uid),
        scout: Q.unitHasScout(ctx, state, uid), scout_distance: Q.scoutDistance(ctx, state, uid), redeploy: Q.unitHasRedeploy(state, uid),
        placeholder: Q.isPlaceholderUnit(u), reserves_value: Q.reservesPointsValue(ctx, state, u),
      }, pr.units[uid]);
    }
    for (const p of [1, 2]) {
      const chars = Q.charactersForPlayer(ctx, state, p);
      const bodyguards: Dict = {};
      for (const c of chars) bodyguards[c] = Q.eligibleBodyguardsForCharacter(ctx, state, c);
      eq(`${w} P${p}`, {
        characters: chars, bodyguards, transports: Q.transportsForPlayer(state, p), army_points: Q.totalArmyPoints(state, p),
        unit_count: Q.totalUnitCount(state, p), scout_reserve_units: Q.scoutReserveUnitsForPlayer(ctx, state, p), redeploy_units: Q.redeployUnitsForPlayer(ctx, state, p),
      }, pr.players[String(p)]);
    }
    // --- Formations ---
    state.meta.phase = Phase.FORMATIONS;
    startPhase(ctx, state as never);
    const handler = ctx.registry.get(Phase.FORMATIONS)!;
    for (const uid of Object.keys(pr.declare_fresh)) {
      const p = state.units[uid].owner;
      for (const rt of ['strategic_reserves', 'deep_strike']) {
        const v = handler.validate(ctx, state as never, { type: 'DECLARE_RESERVES', unit_id: uid, reserve_type: rt, player: p });
        eq(`${w} fresh ${uid} ${rt}`, { valid: v.valid, errors: v.errors ?? [] }, pr.declare_fresh[uid][rt]);
      }
    }
    for (const st of pr.declare_sequence as Dict[]) {
      const p = state.units[st.unit_id].owner;
      const r = dispatch(ctx, state as never, { type: 'DECLARE_RESERVES', unit_id: st.unit_id, reserve_type: 'strategic_reserves', player: p }) as Dict;
      eq(`${w} declare ${st.unit_id}`, { success: r.success === true, errors: r.success === true ? [] : r.errors ?? [], reserves_points: Q.reservesPoints(ctx, state, p), reserves_units: Q.reservesUnitCount(state, p) },
        { success: st.success, errors: st.errors, reserves_points: st.reserves_points, reserves_units: st.reserves_units });
    }
    const pf = state.phase_state?.formations?.player_formations ?? {};
    eq(`${w} reserves declared`, { '1': pf['1']?.reserves ?? [], '2': pf['2']?.reserves ?? [] }, pr.reserves_after);
  }
  assert.ok(golden.pairings.length === 15 && checks > 10000, `scope: ${checks} checks`);
  assert.deepEqual(fails, [], `${fails.length} mismatches of ${checks}:\n${fails.slice(0, 40).join('\n')}`);
});
