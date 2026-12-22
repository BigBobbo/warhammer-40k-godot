// Charge-move geometry oracle (exporter-independent): every APPLY_CHARGE_MOVE
// Godot's AI submitted in a recorded game is recomputed by computeChargeMove
// on Godot's state before it, with the roll Godot used (the action's
// "(rolled N")" description). The bundle does not record the target list the
// move was computed against (the post-roll re-pick over the phase's selectable
// list, then the unreachable ones dropped), so two candidate inputs are tried
// in order: the unit's own DECLARE_CHARGE targets (the post-roll pick keeps
// every declared target still selectable), then the move's recorded
// payload.target_unit_ids. `input` says which one reproduced Godot. The full
// decision path (re-pick included) is checked by the decision oracle on the
// exporter's available actions.
import { cloneValue, type EngineContext } from '@w40k/engine/core';
import { engineContextFor, fromBundle } from '@w40k/engine/replay';
import { createAiMemory } from '../../src/memory.ts';
import { loadConfigOverrides } from '../../src/params.ts';
import { configLayers, type AiData } from '../../src/data.ts';
import { computeChargeMove } from '../../src/move/charge-move.ts';
import { cfContext, diffDecision, walkBundle, type Obj } from './cf-oracle.ts';
import { loadAiData } from './setup-oracle.ts';

export interface MoveCheck { index: number; unit: string; ok: boolean; input: 'declared' | 'recorded' | 'none'; detail: string }

export function runChargeMoveOracle(file: string, data: AiData = loadAiData(), log?: (m: string) => void): MoveCheck[] {
  const out: MoveCheck[] = [];
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  const declared = new Map<string, unknown[]>();
  let engine: EngineContext | null = null;
  walkBundle(file, (v) => {
    const a = v.action;
    if (a.type === 'DECLARE_CHARGE') declared.set(String(a.actor_unit_id), a.payload.target_unit_ids);
    if (a.type !== 'APPLY_CHARGE_MOVE') return;
    engine ??= engineContextFor(fromBundle(v.bundle, file));
    const m = /rolled (\d+)"\)/.exec(String(a._ai_description ?? ''));
    if (m === null) {
      out.push({ index: v.index, unit: a.actor_unit_id, ok: false, input: 'none', detail: `no roll in description: ${a._ai_description}` });
      return;
    }
    const rolled = Number(m[1]);
    const player = Number(a.player);
    const inputs: ['declared' | 'recorded', unknown[]][] = [];
    const d = declared.get(String(a.actor_unit_id));
    if (d !== undefined) inputs.push(['declared', d]);
    inputs.push(['recorded', a.payload.target_unit_ids]);
    let first = '';
    for (const [kind, tids] of inputs) {
      const c = cfContext(mem, data, engine, v.state, log);
      let mine: Obj;
      try {
        mine = computeChargeMove(c, cloneValue(v.state) as Obj, a.actor_unit_id, rolled, tids, player);
      } catch (e) {
        first ||= `threw: ${(e as Error).message}`;
        continue;
      }
      mine.player = player;
      const diff = diffDecision(mine, a);
      if (diff === '') {
        out.push({ index: v.index, unit: a.actor_unit_id, ok: true, input: kind, detail: '' });
        return;
      }
      first ||= `${kind}: ${diff}`;
    }
    out.push({ index: v.index, unit: a.actor_unit_id, ok: false, input: 'none', detail: first });
  });
  return out;
}
