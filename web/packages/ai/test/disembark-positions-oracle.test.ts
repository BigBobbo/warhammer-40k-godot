// AIDecisionMaker._compute_disembark_positions (src/phases/disembark.ts) against Godot, through the
// service installAi injects (ctx.services.AIDecisionMaker.computeDisembarkPositions: READIED
// BRAWLERS' AI set-up, engine phases/movement/assault-disembark.ts, Z1). The golden is Z1's
// export (engine test/fixtures/godot-readied-brawlers.json.gz, tools/parity/
// export_readied_brawlers_goldens.gd on tests/saves/ork11e_orks_active): every case carries the
// board before the follow-up and, per embarked unit, the positions Godot's
// AIDecisionMaker computed for it (adm_positions). Copied byte-identical (sha256 below).
// Also: the driver's decider-owner gate sees the READIED BRAWLERS follow-up owner
// (MovementPhase.get_pending_stratagem_window_decider).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { cloneValue } from '@w40k/engine/core';
import type { State } from '@w40k/engine/core';
import { engineContextFor, nodeLoadoutContext } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { installAi, installAiServices } from '../src/driver/install.ts';
import { decisionOwner, pendingWindowDecider } from '../src/driver/gates.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- golden JSON

const FILE = new URL('./fixtures/godot-readied-brawlers.json.gz', import.meta.url);
const SHA256 = '2ff292558f3a3260056e47a1b299a0919df725faccf5c2349858c0d96ca988e2';
const raw = readFileSync(fileURLToPath(FILE));
const golden = JSON.parse(new TextDecoder().decode(gunzipSync(raw))) as Obj;
const xy = (v: Obj): [number, number] => [Math.fround(Number(v.x)), Math.fround(Number(v.y))];

test("READIED BRAWLERS: the AI's disembark set-up equals Godot's AIDecisionMaker._compute_disembark_positions", () => {
  assert.equal(createHash('sha256').update(raw).digest('hex'), SHA256, "golden is Z1's export, byte-identical");
  const data = loadAiData();
  let units = 0;
  let positions = 0;
  for (const c of golden.cases as Obj[]) {
    const adm = (c.adm_positions ?? {}) as Obj;
    for (const uid of Object.keys(adm)) {
      const state = cloneValue(c.state) as Obj;
      state.meta.phase = Phase.MOVEMENT;
      const engine = engineContextFor({ initialState: state as State });
      const mem = createAiMemory();
      loadConfigOverrides(mem, configLayers(data));
      installAi(engine, { mem, data, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext(), windowDecider: false });
      const svc = (engine.services as Obj).AIDecisionMaker;
      assert.equal(typeof svc?.computeDisembarkPositions, 'function', 'installAi injects AIDecisionMaker.computeDisembarkPositions');
      const got = (svc.computeDisembarkPositions(state.units[uid], state.units[golden.transport_id], state.units, c.player, state) as Obj[]).map(xy);
      const want = (adm[uid] as Obj[]).map(xy);
      assert.deepEqual(got, want, `${c.kind} ${JSON.stringify(c.place)} ${uid}`);
      // a host context with only the services (installAiServices: a room's engine, the AI elsewhere)
      const host = installAiServices(engineContextFor({ initialState: state as State }), { data, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext() });
      assert.equal(host.decider ?? null, null, 'installAiServices installs no decider');
      const hostSvc = (host.services as Obj).AIDecisionMaker;
      assert.deepEqual((hostSvc.computeDisembarkPositions(state.units[uid], state.units[golden.transport_id], state.units, c.player, state) as Obj[]).map(xy), want, `host ${uid}`);
      units += 1;
      positions += want.length;
    }
  }
  console.log(`disembark positions oracle: ${units} unit set-ups, ${positions} model positions equal Godot`);
  assert.ok(units >= 6 && positions >= 30);
});

test('driver gate: a READIED BRAWLERS follow-up (and the other Movement / Shooting follow-ups) is owned by its player', () => {
  const st = (phase: number, section: string, key: string, v: Obj): State => ({ meta: { phase, active_player: 2 }, phase_state: { [section]: { [key]: v } }, units: {} }) as unknown as State;
  assert.equal(pendingWindowDecider(st(Phase.MOVEMENT, 'movement', '_ork11e_assault_disembark', { player: 1, transport_id: 'T' })), 1);
  assert.equal(pendingWindowDecider(st(Phase.MOVEMENT, 'movement', '_ork11e_reactive_move', { player: 1, unit_id: 'U' })), 1);
  assert.equal(pendingWindowDecider(st(Phase.MOVEMENT, 'movement', '_snap_saves', { defender: 1 })), 1);
  assert.equal(pendingWindowDecider(st(Phase.SHOOTING, 'shooting', '_ork11e_followup', { player: 1 })), 1);
  assert.equal(pendingWindowDecider(st(Phase.MOVEMENT, 'movement', '_ork11e_assault_disembark', {})), 0);
  assert.equal(pendingWindowDecider(st(Phase.SHOOTING, 'movement', '_ork11e_assault_disembark', { player: 1 })), 0, 'only in its own phase');
  const engine = engineContextFor({ initialState: st(Phase.MOVEMENT, 'movement', '_ork11e_assault_disembark', { player: 1 }) });
  const s = st(Phase.MOVEMENT, 'movement', '_ork11e_assault_disembark', { player: 1 });
  assert.equal(decisionOwner(engine, s, (p) => p === 2), 1, 'the human owner of the follow-up, not the active AI player');
});
