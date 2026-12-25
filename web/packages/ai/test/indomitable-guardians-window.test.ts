// INDOMITABLE GUARDIANS (Shadowkeepers) vs the AI (session AI1): the one Orks / Custodes detachment
// stratagem that is only offered inside a running Fight phase ("eligible to fight" comes from the
// live FightPhase sequencer), so the static stratagem-coverage goldens cannot reach it. Session Y6's
// live G-FIGHT-CUS oracle (40k/tools/parity/export_fight_custodes_goldens.gd, fixture
// engine/test/fixtures/godot-fight-custodes-goldens.json.gz) records, at P1's pending
// enemy_has_fought window of its indomitable_guardians cases, the phase's offers and ctx, Godot's
// AIDecisionMaker.decide_window_stratagem answer (AI statics reset first) and GS.state; Y6's engine
// test proves the engine reaches the same window with the same offers and ctx. Here the TS AI is
// asked on that state with those offers and must answer as Godot did.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { cloneValue, type State } from '@w40k/engine/core';
import { engineContextFor, nodeLoadoutContext, type ReplaySource } from '@w40k/engine/replay';
import { createAiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { enginePorts } from '../src/ports/engine.ts';
import { decideWindowStratagem } from '../src/reactive/window.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';
import { engineDataTables } from './support/engine-data.ts';
import { diffDecision } from './support/window-oracle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'engine', 'test', 'fixtures', 'godot-fight-custodes-goldens.json.gz');
const golden = JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(FIXTURE)))) as Obj;
const probes = (golden.cases as Obj[]).filter((c) => c.ai_probe !== undefined);

test('the G-FIGHT-CUS golden carries the INDOMITABLE GUARDIANS AI probes', () => {
  assert.deepEqual(probes.map((c) => c.name).sort(), ['indomitable_guardians', 'indomitable_guardians_declined']);
  for (const c of probes) {
    assert.equal(c.ai_probe.window_id, 'enemy_has_fought');
    assert.deepEqual((c.ai_probe.offers as Obj[]).map((o) => o.stratagem_id), ['faction_ac_shadowkeepers_indomitable_guardians']);
    // Godot's AI uses it there: the case pins a use, not a decline.
    assert.equal(c.ai_probe.ai_decision.use, true);
  }
});

for (const c of probes) {
  test(`INDOMITABLE GUARDIANS at the live enemy_has_fought window == Godot's AI: ${c.name}`, () => {
    const p = c.ai_probe as Obj;
    const state = cloneValue(p.game_state) as State;
    const engine = engineContextFor({ initialState: state } as unknown as ReplaySource, { data: engineDataTables() as never });
    const data = loadAiData();
    const mem = createAiMemory();
    loadConfigOverrides(mem, configLayers(data));
    const ai = createAiContext({ mem, data, abilityEffects: ABILITY_EFFECTS, engine, state, log: () => {}, ports: enginePorts(engine, state, nodeLoadoutContext()) });
    const mine = decideWindowStratagem(ai, Number(p.player), String(p.window_id), cloneValue(p.offers) as Obj[], cloneValue(p.ctx) as Obj);
    assert.equal(diffDecision(mine, p.ai_decision), '');
  });
}
