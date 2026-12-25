// GODOT DEFECT AI4-CO-ATTACHED (.llm/godot-defects-copied.md): Y1's net human-game (g70, human P2, seq 371) stalled
// on P1's open Counter-Offensive. The offer listed Big Mek Alpha, a character whose bodyguard (Tankbustas) is
// destroyed (19.05: not attached any more), but the Fight phase's validation refuses any unit with attached_to
// ("select its bodyguard"), exactly as Godot's. The AI picked Big Mek, its USE was refused, and the room kept
// waiting on the decision. Fixture: the AI page's replica state at the stall (the offer is still open).
//   - faithful (Godot): the AI answers USE_COUNTER_OFFENSIVE with U_BIG_MEK_A, which the phase refuses;
//   - fixed (AI4-CO-ATTACHED, new games): the AI weighs only the units the phase accepts; its answer is accepted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { cloneValue, dispatch, type DispatchResult, type State } from '@w40k/engine/core';
import { createEngineContext } from '@w40k/engine/engine-context';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { SeedSource } from '@w40k/engine/rng';
import { FIXED_DEFECT_IDS, godotDefectsWithout } from '@w40k/engine/engine';
import { nodeLoadoutContext } from '@w40k/engine/replay';
import { AiDriver } from '../src/driver/loop.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts

const FIX = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/y1-co-attached-g70-seq375.json.gz', import.meta.url))).toString()) as Dict;
const data = loadAiData();
const tables = nodeEngineData();

function answer(fixed: boolean, noFilter = false): { sent: Array<{ type: string; unit: string; ok: boolean; error: string }>; logs: string[] } {
  const s = cloneValue(FIX.replicaState) as State & Dict;
  const ctx = createEngineContext(tables, { initialState: s }, {
    seeds: new SeedSource({ testModeSeed: 4070n, counter: 0 }),
    seats: { isAi: (p: number) => p !== 2, networked: false }, // the room's seats: P2 human
    ...(fixed ? { settings: { godotDefects: godotDefectsWithout('AI4-CO-ATTACHED') } } : {}),
  });
  const sent: Array<{ type: string; unit: string; ok: boolean; error: string }> = [];
  const logs: string[] = [];
  const drv = new AiDriver({
    engine: ctx, state: s, mem: seededAiMemory(data, 1), data, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext(), isAi: (p) => p === 1, installDecider: false,
    log: (l: string) => void logs.push(l),
    dispatch: (a) => {
      const r = dispatch(ctx, s, a as never) as DispatchResult & Dict;
      sent.push({ type: String((a as Dict).type), unit: String((a as Dict).unit_id ?? ''), ok: !!r.success, error: String(r.error ?? (r.errors ?? []).join('; ')) });
      return r;
    },
  });
  // noFilter: the phase check unavailable to the handler (the filter is skipped), so its USE can still be refused
  if (noFilter) (drv as unknown as { validateOnCopy?: unknown }).validateOnCopy = undefined;
  const dec = FIX.decisions[0] as Dict;
  drv.observe({ success: true, events: [{ type: 'decision_required', kind: dec.kind, player: dec.player, data: dec.data }], changes: [] } as unknown as DispatchResult);
  drv.drainDeferred();
  return { sent, logs };
}

test('the fixture: the offer lists Big Mek Alpha, whose bodyguard Tankbustas is destroyed', () => {
  const s = FIX.replicaState as Dict;
  assert.equal(FIX.decisions[0].kind, 'counter_offensive');
  assert.ok((FIX.decisions[0].data.eligible_units as Dict[]).some((e) => e.unit_id === 'U_BIG_MEK_A'));
  assert.equal(s.units.U_BIG_MEK_A.attached_to, 'U_TANKBUSTAS_A');
  assert.equal((s.units.U_TANKBUSTAS_A.models as Dict[]).filter((m) => m.alive !== false).length, 0);
  assert.equal(s.phase_state.fight.awaiting_counter_offensive, true);
});

test('faithful (Godot): the AI uses Counter-Offensive with Big Mek Alpha and the phase refuses it', () => {
  const { sent } = answer(false);
  assert.equal(sent.length, 1, JSON.stringify(sent));
  assert.deepEqual([sent[0].type, sent[0].unit, sent[0].ok], ['USE_COUNTER_OFFENSIVE', 'U_BIG_MEK_A', false]);
  assert.match(sent[0].error, /attached character — select its bodyguard/);
});

test('fixed: the AI weighs only the units the phase accepts, and its answer is accepted (the offer closes)', () => {
  const { sent, logs } = answer(true);
  assert.equal(sent.length, 1, JSON.stringify(sent));
  assert.ok(sent[0].ok, JSON.stringify(sent));
  assert.notEqual(sent[0].unit, 'U_BIG_MEK_A');
  assert.ok(['USE_COUNTER_OFFENSIVE', 'DECLINE_COUNTER_OFFENSIVE'].includes(sent[0].type));
  assert.ok(logs.some((l) => l.includes('the phase refuses U_BIG_MEK_A') && l.includes('AI4-CO-ATTACHED fixed')), logs.filter((l) => /Counter/.test(l)).join('\n'));
});

test('new games play it fixed: FIXED_DEFECT_IDS has AI4-CO-ATTACHED', () => {
  assert.ok(FIXED_DEFECT_IDS.includes('AI4-CO-ATTACHED'));
});

test('fixed: a refused USE (here the filter skipped) is followed by DECLINE_COUNTER_OFFENSIVE, so the offer closes (Y6-18)', () => {
  const { sent, logs } = answer(true, true);
  assert.deepEqual(sent.map((a) => [a.type, a.unit, a.ok]), [['USE_COUNTER_OFFENSIVE', 'U_BIG_MEK_A', false], ['DECLINE_COUNTER_OFFENSIVE', '', true]], JSON.stringify(sent));
  assert.ok(logs.some((l) => l.includes('Counter-Offensive USE refused') && l.includes('declining the offer (AI4-CO-ATTACHED fixed)')));
});
