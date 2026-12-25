// GODOT DEFECT AI4-RI-PLACE (.llm/godot-defects-copied.md), Y1's human-game (cf_g01, human P2, seq 253): the AI uses
// RAPID INGRESS for Warbikers C (six 75x42 mm ovals) when its planned set-up is illegal (6.1" from the edge, 11.6"
// coherency; Y1's offline probe found no legal set-up at all). USE spends the CP and selects the unit, the phase then
// refuses the PLACE and offers no DECLINE after USE: the game deadlocks. Fixture: the room just after that USE; the
// test rewinds the movement members and the USE's records to the open prompt.
//   - faithful (Godot): USE, then the refused PLACE (the deadlock);
//   - fixed (AI4-RI-PLACE): the planned set-up is checked against the phase's own validation BEFORE USE; refused, so
//     the AI declines and nothing is spent. No null position is ever sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { cloneValue, dispatch, type DispatchResult, type State } from '@w40k/engine/core';
import { createEngineContext } from '@w40k/engine/engine-context';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { SeedSource } from '@w40k/engine/rng';
import { godotDefectsWithout } from '@w40k/engine/engine';
import { nodeLoadoutContext } from '@w40k/engine/replay';
import { AiDriver } from '../src/driver/loop.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts

const FIX = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/y1-ri-no-legal-setup-cf_g01-seq253.json.gz', import.meta.url))).toString()) as Dict;
const data = loadAiData();

function answer(fixed: boolean): { sent: Dict[]; logs: string[]; cp: [number, number] } {
  const s = cloneValue(FIX.state) as State & Dict;
  // rewind to the open prompt (before P2's USE): the members, the usage record, the ingress effect, the CP
  const cp0 = Number(s.players['2'].cp);
  Object.assign(s.phase_state.movement, { _awaiting_rapid_ingress: true, _rapid_ingress_unit_id: '', _rapid_ingress_eligible_units: FIX.openDecisions[0].data.eligible_units });
  const sm = s.stratagem_manager as Dict;
  const before = (sm.usage_history['2'] as Dict[]).length;
  sm.usage_history['2'] = (sm.usage_history['2'] as Dict[]).filter((u) => !(String(u.stratagem_id).startsWith('rapid_ingress') && Number(u.phase) === 7 && Number(u.turn) === Number(s.meta.battle_round)));
  const refund = before - (sm.usage_history['2'] as Dict[]).length;
  sm.active_effects = (sm.active_effects as Dict[]).filter((e) => !String(e.stratagem_id).startsWith('rapid_ingress'));
  s.players['2'].cp = cp0 + refund; // RAPID INGRESS: 1 CP
  const ctx = createEngineContext(nodeEngineData(), { initialState: s }, {
    seeds: new SeedSource({ testModeSeed: BigInt(FIX.rng0.testModeSeed), counter: FIX.rng0.counter }),
    seats: { isAi: (p: number) => p !== 2, networked: false },
    ...(fixed ? { settings: { godotDefects: godotDefectsWithout('AI4-RI-PLACE') } } : {}),
  });
  const sent: Dict[] = [];
  const logs: string[] = [];
  const drv = new AiDriver({
    engine: ctx, state: s, mem: seededAiMemory(data, 1), data, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext(), isAi: (p) => p === 2, installDecider: false,
    log: (l: string) => void logs.push(l),
    dispatch: (a) => {
      const r = dispatch(ctx, s, a as never) as DispatchResult & Dict;
      sent.push({ type: (a as Dict).type, unit: (a as Dict).unit_id, positions: (a as Dict).model_positions, ok: !!r.success, error: String(r.error ?? (r.errors ?? []).join('; ')) });
      return r;
    },
  });
  const dec = FIX.openDecisions[0] as Dict;
  drv.observe({ success: true, events: [{ type: 'decision_required', kind: dec.kind, player: dec.player, data: dec.data }], changes: [] } as unknown as DispatchResult);
  drv.drainDeferred();
  return { sent, logs, cp: [cp0 + refund, Number(s.players['2'].cp)] };
}

test('faithful (Godot): USE_RAPID_INGRESS for Warbikers C, then its PLACE is refused (the deadlock)', () => {
  const { sent } = answer(false);
  assert.deepEqual(sent.map((a) => [a.type, a.unit, a.ok]), [['USE_RAPID_INGRESS', 'U_WARBIKERS_C', true], ['PLACE_RAPID_INGRESS_REINFORCEMENT', 'U_WARBIKERS_C', false]], JSON.stringify(sent.map((a) => [a.type, a.error])));
});

test('fixed: the planned set-up is refused before USE, so the AI declines and spends nothing; no null position anywhere', () => {
  const { sent, logs, cp } = answer(true);
  assert.deepEqual(sent.map((a) => [a.type, a.ok]), [['DECLINE_RAPID_INGRESS', true]], JSON.stringify(sent.map((a) => [a.type, a.error])));
  assert.equal(cp[1], cp[0], 'no CP spent');
  assert.ok(logs.some((l) => l.includes('Rapid Ingress placement for U_WARBIKERS_C would be refused') && l.includes('AI4-RI-PLACE fixed')), logs.filter((l) => /Rapid Ingress/.test(l)).join('\n'));
  for (const a of sent) assert.ok(!Array.isArray(a.positions) || a.positions.every((p: unknown) => p !== null));
});
