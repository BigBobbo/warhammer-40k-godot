// The AI's stratagem / rule-card / ability answers for every Codex: Orks and Codex: Adeptus
// Custodes detachment (session AI1), against 40k/tools/parity/export_ai_stratagem_coverage_goldens.gd:
//   window    decideWindowStratagem(decider, window_id, offers, ctx) at the recorded AI window
//             decisions of the replay bundles (recorded ctx, Godot's offers on the swapped state)
//   proactive evaluateProactiveFactionStratagems(snapshot, p, command | movement | fight) at the
//             Command / Movement / Fight phase entries, both players
// with the exporter's recorded pokes (detachment swap; 6 CP + gating keywords, the keyword grants
// stored once per position in golden.kw_pokes) applied to the bundle state. A fresh AI memory per call (the exporter resets the AIDecisionMaker statics
// before each one). The poked state's faction stratagems are reloaded (loadAllFactionStratagemsDiffs,
// = the exporter's load_all_faction_stratagems). For each full-offer window call the TS engine's own
// offers (getAllWindowOffers) are compared too.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { applyStateChanges, cloneValue, type EngineContext, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, nodeLoadoutContext, type ReplaySource } from '@w40k/engine/replay';
import { getAllWindowOffers, getStratagem, loadAllFactionStratagemsDiffs } from '@w40k/engine/stratagems';
import { createAiContext } from '../../src/context.ts';
import { configLayers, type AiData } from '../../src/data.ts';
import { createAiMemory } from '../../src/memory.ts';
import { loadConfigOverrides } from '../../src/params.ts';
import { enginePorts } from '../../src/ports/engine.ts';
import { decideWindowStratagem } from '../../src/reactive/window.ts';
import { codexForStrat, evaluateProactiveFactionStratagems } from '../../src/eval/stratagems.ts';
import { ABILITY_EFFECTS, loadAiData } from './setup-oracle.ts';
import { engineDataTables } from './engine-data.ts';
import { diffDecision } from './window-oracle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };

const here = dirname(fileURLToPath(import.meta.url));
export const STRATAGEM_COVERAGE_GOLDENS = join(here, '..', 'fixtures', 'godot-ai-stratagem-coverage.json.gz');
/** --mode=synth: the windows the recorded games never opened with an offer, ctx built per unit (see the exporter). */
export const STRATAGEM_COVERAGE_SYNTH_GOLDENS = join(here, '..', 'fixtures', 'godot-ai-stratagem-coverage-synth.json.gz');
/** --windows=fight_phase_start,phase_start: the windows decided while their phase is entered (meta.phase poked to it). */
export const STRATAGEM_COVERAGE_PHASE_ENTRY_GOLDENS = join(here, '..', 'fixtures', 'godot-ai-stratagem-coverage-phase-entry.json.gz');

/** Every stratagem-coverage fixture (export_ai_stratagem_coverage_goldens.gd runs), with the fewest calls a bundle must have. */
export const STRATAGEM_COVERAGE_FIXTURES: ReadonlyArray<{ name: string; file: string; min: number }> = [
  { name: 'recorded windows + proactive', file: STRATAGEM_COVERAGE_GOLDENS, min: 100 },
  // movement_phase_start, enemy_ended_move, enemy_selected_to_fall_back, unit_ended_*_move, ingress, charge
  // windows, fight pile-in / consolidate / enemy_targets_unit_fight / enemy_has_fought,
  // battle_shock_step_start and the event windows (ctx only).
  { name: 'synthesized windows', file: STRATAGEM_COVERAGE_SYNTH_GOLDENS, min: 100 },
  // fight_phase_start / phase_start: decided while the phase is entered, meta.phase poked to it.
  { name: 'phase-entry windows', file: STRATAGEM_COVERAGE_PHASE_ENTRY_GOLDENS, min: 1 },
  // R1's rule-coverage games (replay-coverage/: every never-played detachment played), base / kw / kw2.
  { name: 'coverage games, recorded windows + proactive', file: join(here, '..', 'fixtures', 'godot-ai-stratagem-coverage-r1.json.gz'), min: 100 },
  { name: 'coverage games, synthesized windows', file: join(here, '..', 'fixtures', 'godot-ai-stratagem-coverage-r1-synth.json.gz'), min: 100 },
  // --mode=events: a really destroyed / battle-shocked unit (FLYIN' HEADBUTT, INFESTED WAR ZONE, BREAKIN' HEADS,
  // VICTORY BEFORE DEATH), every bundle.
  { name: 'event windows', file: join(here, '..', 'fixtures', 'godot-ai-stratagem-coverage-events.json.gz'), min: 1 },
  // --mode=cases: hand-built states on the fixture saves session Z3's effect goldens use (MOB MENTALITY,
  // KEEP IT RUNNIN', MOW 'EM DOWN, WHILE THEIR BACKS ARE TURNED, NO ESCAPE), the state recorded (case_states).
  { name: 'hand-built cases', file: join(here, '..', 'fixtures', 'godot-ai-stratagem-coverage-cases.json.gz'), min: 1 },
];
const FIXTURES = join(here, '..', '..', '..', 'engine', 'test', 'fixtures');

export function loadGz(file: string): Obj | null {
  if (!existsSync(file)) return null;
  const raw = readFileSync(file);
  return JSON.parse(new TextDecoder().decode(file.endsWith('.gz') ? gunzipSync(raw) : raw));
}

export interface CoverageCheck {
  bundle: string;
  sample: number;
  call: number;
  kind: string;
  window: string;
  player: number;
  detachment: string;
  variant: string;
  /** The ids Godot offered (one alone: a per-offer call). */
  offered: string[];
  /** Godot's answer: the stratagem it used, or '' (declined / held). */
  godotUsed: string;
  ok: boolean;
  detail: string;
  /** Full-offer window calls: '' when the TS engine offers the same ids, else the difference. */
  offersDetail: string;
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

const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));

/** Godot's proactive decision vs ours: {} (hold) or the USE action's stratagem / target / context. */
function diffProactive(mine: Obj, rec: Obj): string {
  const pick = (d: Obj) => (d === null || d === undefined || Object.keys(d).length === 0 || !d.stratagem_id
    ? { use: false }
    : { use: true, type: d.type, stratagem_id: d.stratagem_id, target_unit_id: d.target_unit_id, context: d.context ?? {} });
  const a = canon(pick(mine));
  const b = canon(pick(rec));
  return a === b ? '' : `ts ${a} vs godot ${b}`;
}

/** The bundles the goldens name, as "dir/file". */
export function coverageBundles(golden: Obj): string[] {
  return [...new Set((golden.samples as Obj[]).map((s) => `${s.at.dir}/${s.at.file}`))].sort();
}

/** Every recorded call of every sample of `bundle` ("dir/file"), re-asked of the TS AI. */
export function runCoverageGoldens(golden: Obj, bundle: string, data: AiData = loadAiData()): CoverageCheck[] {
  const samples = (golden.samples as Obj[]).map((s, i) => ({ s, i })).filter(({ s }) => `${s.at.dir}/${s.at.file}` === bundle);
  const file = bundle.split('/').pop()!;
  let engCtx: EngineContext;
  let states: Map<string, Obj>;
  if (bundle.startsWith('case/')) {
    // --mode=cases: the exporter's prepared state (fixture save + prep), recorded in golden.case_states.
    const st = golden.case_states[file] as Obj;
    engCtx = engineContextFor({ initialState: st } as unknown as ReplaySource, { data: engineDataTables() as never });
    states = new Map([['0:0', st]]);
  } else {
    const b = loadGz(join(FIXTURES, bundle))!;
    engCtx = engineContextFor(fromBundle(b, file), { data: engineDataTables() as never });
    states = statesAt(b, new Set(samples.map(({ s }) => `${s.at.actions}:${s.at.events}`)));
  }
  const loadout = nodeLoadoutContext();
  const out: CoverageCheck[] = [];
  for (const { s, i } of samples) {
    const base = states.get(`${s.at.actions}:${s.at.events}`);
    if (base === undefined) throw new Error(`${bundle}: no state at ${s.at.actions}:${s.at.events}`);
    const state = cloneValue(base) as State;
    applyStateChanges(state, cloneValue(s.pokes ?? []) as never);
    // The "kw" variant's keyword grants, stored once per position (golden.kw_pokes, by "dir/file:actions:events").
    if (s.kw !== undefined) applyStateChanges(state, cloneValue(golden.kw_pokes[s.kw]) as never);
    // = the exporter's StratagemManager.load_all_faction_stratagems() after the pokes (the swapped detachment's stratagems).
    applyStateChanges(state, loadAllFactionStratagemsDiffs(engCtx, state) as never);
    (s.calls as Obj[]).forEach((call, ci) => {
      const mem = createAiMemory();
      loadConfigOverrides(mem, configLayers(data));
      const c = createAiContext({ mem, data, abilityEffects: ABILITY_EFFECTS, engine: engCtx, state, log: () => {}, ports: enginePorts(engCtx, state, loadout) });
      const offered = call.kind === 'window' ? (call.offers as Obj[]).map((o) => String(o.stratagem_id)) : [];
      const window = call.kind === 'window' ? String(call.window_id) : `proactive:${String(call.phase_name)}`;
      const godotUsed = call.kind === 'window' ? (call.decision?.use ? String(call.decision.stratagem_id ?? '') : '') : String(call.decision?.stratagem_id ?? '');
      const head = { bundle, sample: i, call: ci, kind: String(call.kind), window, player: Number(call.player), detachment: String(s.detachment), variant: String(s.variant), offered, godotUsed };
      let offersDetail = '';
      try {
        let detail: string;
        if (call.kind === 'window') {
          const mine = decideWindowStratagem(c, Number(call.player), String(call.window_id), cloneValue(call.offers) as Obj[], cloneValue(call.ctx ?? {}) as Obj);
          detail = diffDecision(mine, call.decision ?? {});
          // A sample asks one window: its first call has the full offer list, the rest one offer each.
          if (ci === 0) {
            const offState = cloneValue(state) as State;
            // Godot's war_cry_available refreshes the FactionAbilityManager ability cache in place
            // (detect_faction_abilities) before the War Cry offers; the engine makes that write through
            // env.tx (codex/orks/army-rules.ts midAction), so it is made here first, as the pipeline does.
            const tx = { apply: (_src: string, changes: unknown[]) => applyStateChanges(offState, changes as never) };
            for (const active of [1, 2]) engCtx.codex.concatOf('war_cry_window_entries', ['OrkArmyRules11e'], { ctx: engCtx, state: offState, tx } as never, active);
            const ts = getAllWindowOffers(engCtx, offState, Number(call.player), String(call.window_id), cloneValue(call.ctx ?? {}) as Obj).map((o) => String((o as Obj).stratagem_id));
            if (canon(ts) !== canon(offered)) offersDetail = `ts offers [${ts.join(', ')}] vs godot [${offered.join(', ')}]`;
          }
        } else {
          const mine = evaluateProactiveFactionStratagems(c, cloneValue(state) as Obj, Number(call.player), String(call.phase_name));
          detail = diffProactive(mine, call.decision ?? {});
          // --mode=cases proactive cases: the codex ai_score of call.stratagem_id for every own unit too.
          if (detail === '' && call.codex_scores !== undefined) {
            const strat = getStratagem(engCtx, state, String(call.stratagem_id)) as Obj;
            const panel = codexForStrat(c, strat);
            const env = { ctx: engCtx, state: c.gameState.state };
            const mineScores: Obj = {};
            for (const uid of Object.keys(call.codex_scores as Obj)) mineScores[uid] = panel === null ? -1 : panel.aiScore(env, strat, Number(call.player), uid, '', { phase: String(call.phase_name) });
            if (canon(mineScores) !== canon(call.codex_scores)) detail = `codex scores: ts ${canon(mineScores)} vs godot ${canon(call.codex_scores)}`;
          }
        }
        out.push({ ...head, ok: detail === '', detail, offersDetail });
      } catch (e) {
        out.push({ ...head, ok: false, detail: `threw ${(e as Error).name}: ${(e as Error).message}`, offersDetail });
      }
    });
  }
  return out;
}
