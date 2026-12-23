// Codex: Adeptus Custodes (11e) Arae-Shrike in the AI's reserves placement
// (AIDecisionMaker._get_omni_scrambler_positions_from_snapshot, :8325-8331):
// an enemy unit whose Attached group carries the enhancement denies ingress
// within 12" like Omni-scramblers. phases/reserves.ts (the placement) and
// reactive/evaluators.ts (Rapid Ingress) each port the scan; both must answer
// the same, with the bearer's models, instead of reserves.ts throwing
// NotPortedError (found by .llm/custodes-parity-audit.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, type EngineContext, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { isUnitEngaged } from '@w40k/engine/targeting';
import { createAiContext, type AiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { enginePorts } from '../src/ports/engine.ts';
import { getOmniScramblerPositionsFromSnapshot as reservesScan } from '../src/phases/reserves.ts';
import { getOmniScramblerPositionsFromSnapshot as evaluatorsScan } from '../src/reactive/evaluators.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';
import { engineDataTables } from './support/engine-data.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };

const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const BUNDLE = readBundle(FILE);
const DATA = loadAiData();

function ctxOver(state: State): AiContext {
  const eng: EngineContext = engineContextFor(fromBundle(BUNDLE, FILE), {
    data: engineDataTables() as never,
    stratagemRules: { is_unit_engaged: (id: string, board: Obj) => isUnitEngaged(id, board) },
  });
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  return createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine: eng, state, log: () => {}, ports: enginePorts(eng, state, nodeLoadoutContext()) });
}

/** A deployed unit of `owner` with alive, placed models (the scan's candidates). */
function deployedUnit(s: Obj, owner: number): string {
  for (const [uid, u] of Object.entries(s.units) as Array<[string, Obj]>) {
    if (Number(u.owner) !== owner || Number(u.status) !== 2) continue;
    if ((u.models ?? []).some((m: Obj) => m.alive !== false && m.position)) return uid;
  }
  throw new Error(`no deployed unit for P${owner}`);
}

test('Arae-Shrike: the reserves placement scan answers like the evaluators scan (the bearer unit denies ingress), no NotPortedError', () => {
  const state: State = cloneValue(BUNDLE.final_snapshot);
  const s = state as Obj;
  const bearer = deployedUnit(s, 1);
  s.units[bearer].meta.enhancements = ['Arae-Shrike'];
  const c = ctxOver(state);
  const snap = cloneValue(state) as Obj;
  const fromReserves = reservesScan(c, snap, 2);
  const fromEvaluators = evaluatorsScan(c, snap, 2);
  assert.deepEqual(fromReserves, fromEvaluators, 'both ports of _get_omni_scrambler_positions_from_snapshot agree');
  const name = String(s.units[bearer].meta?.display_name ?? s.units[bearer].meta?.name ?? bearer);
  const placed = (s.units[bearer].models as Obj[]).filter((m) => m.alive !== false && m.position).length;
  assert.equal(fromReserves.filter((p) => p.unit_name === name).length, placed, `every placed model of the bearer (${bearer}) is a denial centre`);
  // The bearer's own player is not denied by it.
  assert.equal(reservesScan(c, snap, 1).filter((p) => p.unit_name === name).length, 0, "the bearer's own player is not denied");
});

test('Arae-Shrike: without the enhancement no unit denies ingress (control)', () => {
  const state: State = cloneValue(BUNDLE.final_snapshot);
  const c = ctxOver(state);
  const snap = cloneValue(state) as Obj;
  assert.deepEqual(reservesScan(c, snap, 2), evaluatorsScan(c, snap, 2));
});
