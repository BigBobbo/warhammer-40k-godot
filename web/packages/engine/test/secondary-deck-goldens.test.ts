// Secondary deck goldens (item 2.10) against Godot's real SecondaryMissionManager:
// 40k/tools/parity/export_secondary_deck_goldens.gd -> test/fixtures/godot-secondary-deck-goldens.json.gz.
// Every op (set-up, turn start, draw with when-drawn effects, interaction
// resolution, 1CP replace, New Orders, voluntary discard) over five rounds, both
// seeding modes, three boards: after each op both players' player_state, the
// destroyed-unit records, the deck RNG state, the unit marker flags and CP must
// equal Godot's.
import { MISSION_CARDS } from './support/mission-cards.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createContext, PhaseRegistry } from '../src/core/registry.ts';
import { Tx } from '../src/core/tx.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { loadRng } from '../src/phases/base.ts';
import {
  SmmWork,
  drawMissionsToHand,
  onTurnStart,
  replaceDrawnMission,
  resolveBeaconUnit,
  resolveMarkedForDeath,
  resolveTemptingTarget,
  setupTacticalDeck,
  useNewOrders,
  voluntaryDiscard,
} from '../src/missions/secondary/index.ts';
import { oracleBundleUrl } from './support/bundle-path.ts';

const FIX = new URL('./fixtures/', import.meta.url);
const goldens = JSON.parse(gunzipSync(readFileSync(new URL('godot-secondary-deck-goldens.json.gz', FIX))).toString());

function bundleSnapshot(label: string, key: string): any {
  const u = label === 'replay-bundle-asym-1001' ? new URL('replay-bundle-asym-1001.json.gz', FIX) : oracleBundleUrl(label);
  assert.ok(u, label);
  return JSON.parse(gunzipSync(readFileSync(u!)).toString()).snapshots[key];
}

const snaps = new Map<string, any>();

test('golden file shape', () => {
  assert.equal(goldens.format, 'w40k-secondary-deck-goldens');
  assert.equal(goldens.cases.length, 48);
});

for (const c of goldens.cases) {
  test(`${c.bundle} seed ${c.seed} ${c.mode}`, () => {
    const key = `${c.bundle}@${c.snapshot}`;
    if (!snaps.has(key)) snaps.set(key, bundleSnapshot(c.bundle, c.snapshot));
    const state: any = structuredClone(snaps.get(key));
    delete state.secondary_missions;
    if (c.mode === 'game_seed') state.meta.game_seed = c.seed;
    else delete state.meta.game_seed;
    const ctx = createContext({ data: { missionCards: MISSION_CARDS }, registry: new PhaseRegistry(), seeds: new SeedSource({ testModeSeed: c.seed }) });
    for (const [i, rec] of c.ops.entries()) {
      const [op, p, a, b] = rec.op;
      const tx = new Tx(state);
      const w = new SmmWork(ctx, state, tx);
      switch (op) {
        case 'setup': setupTacticalDeck(w, p); break;
        case 'turn_start': state.meta.battle_round = a; state.meta.active_player = p; onTurnStart(w, p); break;
        case 'draw': assert.deepEqual(drawMissionsToHand(w, p).map((m) => m.id), rec.result, `op ${i} drawn`); break;
        case 'resolve_mfd': resolveMarkedForDeath(w, p, a, b); break;
        case 'resolve_tt': resolveTemptingTarget(w, p, a); break;
        case 'resolve_beacon': resolveBeaconUnit(w, p, a); break;
        case 'replace': { const r = replaceDrawnMission(w, p, a); assert.deepEqual({ success: r.success, drawn: r.drawn }, rec.result, `op ${i}`); break; }
        case 'new_orders': { const r = useNewOrders(w, p, a); assert.deepEqual({ success: r.success, drawn: r.drawn }, rec.result, `op ${i}`); break; }
        case 'discard': { const r = voluntaryDiscard(w, p, a); assert.deepEqual({ success: r.success, cp_gained: r.cp_gained }, rec.result, `op ${i}`); break; }
        default: assert.fail(`unknown op ${op}`);
      }
      w.commit();
      const sm = state.secondary_missions;
      const where = `${key} seed ${c.seed} ${c.mode} op ${i} ${JSON.stringify(rec.op)}`;
      assert.deepEqual(sm.player_state, rec.player_state, `${where}: player_state`);
      assert.deepEqual(sm.units_destroyed_this_turn, rec.units_destroyed_this_turn, `${where}: units_destroyed_this_turn`);
      assert.equal(BigInt.asIntN(64, loadRng(sm.rng).state).toString(), rec.rng_state, `${where}: rng state`);
      const flags: any = {};
      for (const [uid, u] of Object.entries<any>(state.units)) {
        const r: any = {};
        for (const k of ['beacon', 'marked_for_death']) if (u.flags && Object.hasOwn(u.flags, k)) r[k] = u.flags[k];
        if (Object.keys(r).length) flags[uid] = r;
      }
      assert.deepEqual(flags, rec.flags, `${where}: flags`);
      assert.deepEqual([state.players['1'].cp ?? 0, state.players['2'].cp ?? 0], rec.cp, `${where}: cp`);
    }
  });
}
