// Shooting-phase stratagem / ability answers of the AI for every Codex: Orks and
// Codex: Adeptus Custodes detachment (session AI1), against
// 40k/tools/parity/export_ai_shooting_window_goldens.gd:
//   window    decideWindowStratagem(active, unit_selected_to_shoot | unit_has_shot, offers, ctx)
//   reactive  evaluateReactiveStratagem(defender, available, [unit], snapshot)
//   proactive evaluateProactiveFactionStratagems(snapshot, active, 'shooting')
// on Godot's own offers, at every Shooting-phase entry of the given replay bundles,
// with the exporter's recorded pokes (detachment swaps, CP 6, keyword grants)
// applied to the bundle state. A fresh AI memory per call (the exporter resets
// the AIDecisionMaker statics before each one).

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { applyStateChanges, cloneValue, type EngineContext, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { createAiContext } from '../../src/context.ts';
import { configLayers, type AiData } from '../../src/data.ts';
import { createAiMemory } from '../../src/memory.ts';
import { loadConfigOverrides } from '../../src/params.ts';
import { enginePorts } from '../../src/ports/engine.ts';
import { decideWindowStratagem } from '../../src/reactive/window.ts';
import { evaluateReactiveStratagem } from '../../src/reactive/evaluators.ts';
import { evaluateProactiveFactionStratagems } from '../../src/eval/stratagems.ts';
import { ABILITY_EFFECTS, loadAiData } from './setup-oracle.ts';
import { engineDataTables } from './engine-data.ts';
import { diffDecision } from './window-oracle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };

const here = dirname(fileURLToPath(import.meta.url));
export const SHOOTING_WINDOW_GOLDENS = join(here, '..', 'fixtures', 'godot-ai-shooting-windows.json.gz');
/** The exporter's bundles: always test/fixtures/replay/ (not readBundle's replay-legacy-2.0 preference). */
const REPLAY_DIR = join(here, '..', '..', '..', 'engine', 'test', 'fixtures', 'replay');

export function loadShootingWindowGoldens(file: string = SHOOTING_WINDOW_GOLDENS): Obj | null {
  if (!existsSync(file)) return null;
  const raw = readFileSync(file);
  return JSON.parse(new TextDecoder().decode(file.endsWith('.gz') ? gunzipSync(raw) : raw));
}

export interface ShootingWindowCheck {
  file: string;
  sample: number;
  call: number;
  kind: string;
  window: string;
  player: number;
  /** The stratagem ids offered (one alone: a per-offer check). */
  offered: string[];
  ok: boolean;
  detail: string;
}

/** The bundle state at each (actions, events) position the samples name (deep copies). */
function statesAt(b: Obj, wanted: Set<string>): Map<string, Obj> {
  const out = new Map<string, Obj>();
  const state: Obj = cloneValue(b.initial_snapshot);
  const actions: Obj[] = b.actions;
  const events: Obj[] = b.phase_events;
  let ai = 0;
  let ei = 0;
  for (;;) {
    const k = `${ai}:${ei}`;
    if (wanted.has(k) && !out.has(k)) out.set(k, cloneValue(state));
    if (ei < events.length && Number(events[ei].after_action_index) === ai - 1) {
      applyStateChanges(state as State, (events[ei].state_diffs ?? []) as never);
      ei += 1;
      continue;
    }
    if (ai >= actions.length) break;
    const a = actions[ai];
    applyStateChanges(state as State, (a.action?._replay_diffs ?? []) as never);
    applyStateChanges(state as State, (a.unrecorded_diffs ?? []) as never);
    ai += 1;
  }
  return out;
}

/** Godot's reactive decision vs ours: {} (decline) or the USE action's stratagem / target / context. */
function diffReactive(mine: Obj, rec: Obj): string {
  const pick = (d: Obj) => (d === null || d === undefined || Object.keys(d).length === 0 || !d.stratagem_id
    ? { use: false }
    : { use: true, type: d.type, stratagem_id: d.stratagem_id, target_unit_id: d.target_unit_id, context: d.context ?? {} });
  const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
  const a = canon(pick(mine));
  const b = canon(pick(rec));
  return a === b ? '' : `ts ${a} vs godot ${b}`;
}

/** Every recorded call of every sample of `file`, re-asked of the TS AI. */
export function runShootingWindowGoldens(golden: Obj, file: string, data: AiData = loadAiData()): ShootingWindowCheck[] {
  const samples = (golden.samples as Obj[]).map((s, i) => ({ s, i })).filter(({ s }) => s.at.file === file);
  const b = loadShootingWindowGoldens(join(REPLAY_DIR, file))!;
  const source = fromBundle(b, file);
  const engCtx: EngineContext = engineContextFor(source, { data: engineDataTables() as never });
  const loadout = nodeLoadoutContext();
  const states = statesAt(b, new Set(samples.map(({ s }) => `${s.at.actions}:${s.at.events}`)));
  const out: ShootingWindowCheck[] = [];
  for (const { s, i } of samples) {
    const base = states.get(`${s.at.actions}:${s.at.events}`);
    if (base === undefined) throw new Error(`${file}: no state at ${s.at.actions}:${s.at.events}`);
    const state = cloneValue(base) as State;
    applyStateChanges(state, cloneValue(s.pokes ?? []) as never);
    (s.calls as Obj[]).forEach((call, ci) => {
      const mem = createAiMemory();
      loadConfigOverrides(mem, configLayers(data));
      const c = createAiContext({ mem, data, abilityEffects: ABILITY_EFFECTS, engine: engCtx, state, log: () => {}, ports: enginePorts(engCtx, state, loadout) });
      const offered = call.kind === 'window' ? (call.offers as Obj[]).map((o) => String(o.stratagem_id))
        : call.kind === 'reactive' ? (call.available as Obj[]).map((e) => String(e.stratagem?.id ?? '')) : [];
      const window = call.kind === 'window' ? String(call.window_id) : call.kind === 'reactive' ? 'enemy_targets_unit_shooting' : 'proactive';
      const base: Omit<ShootingWindowCheck, 'ok' | 'detail'> = { file, sample: i, call: ci, kind: call.kind, window, player: Number(call.player), offered };
      try {
        let detail: string;
        if (call.kind === 'window') {
          const mine = decideWindowStratagem(c, Number(call.player), String(call.window_id), cloneValue(call.offers) as Obj[], cloneValue(call.ctx ?? {}) as Obj);
          detail = diffDecision(mine, call.decision ?? {});
        } else if (call.kind === 'proactive') {
          const mine = evaluateProactiveFactionStratagems(c, cloneValue(state) as Obj, Number(call.player), String(call.phase_name));
          detail = diffReactive(mine, call.decision ?? {});
        } else {
          const mine = evaluateReactiveStratagem(c, Number(call.player), cloneValue(call.available) as Obj[], cloneValue(call.target_unit_ids) as unknown[], cloneValue(state) as Obj);
          detail = diffReactive(mine, call.decision ?? {});
        }
        out.push({ ...base, ok: detail === '', detail });
      } catch (e) {
        out.push({ ...base, ok: false, detail: `threw ${(e as Error).name}: ${(e as Error).message}` });
      }
    });
  }
  return out;
}
