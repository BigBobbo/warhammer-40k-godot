// Oracle for the AI's when-drawn secondary interactions (AIPlayer.
// _on_secondary_requires_interaction: Beacon / A Tempting Target / Marked for
// Death, answered INSIDE the draw): the engine's per-phase segment replay of a
// recorded game, every segment context with the AI installed (installAi: the
// AiDecider answers ctx.decider's 'secondary_interaction'), and every answer
// compared with Godot's — the card's mission_data in the recorded state once
// the draw has happened.
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { applyStateChanges, applyStrictOps, cloneValue } from '@w40k/engine/core';
import { applyTokenLoadoutStamping, fromBundle, formatSegment, nodeLoadoutContext, replaySegments, segmentContext } from '@w40k/engine/replay';
import type { ReplaySource, SegmentEntry } from '@w40k/engine/replay';
import { installAi } from '../../src/driver/install.ts';
import { configLayers } from '../../src/data.ts';
import { createAiMemory } from '../../src/memory.ts';
import { loadConfigOverrides } from '../../src/params.ts';
import { setAiSeed } from '../../src/rng.ts';
import { ABILITY_EFFECTS, REPLAY_DIR, loadAiData } from './setup-oracle.ts';

/** The recorded SM / SW games (engine test/fixtures/replay-astartes, R1). */
export const ASTARTES_DIR = join(REPLAY_DIR, '..', 'replay-astartes');

function readBundleFile(f: string): Dict {
  return JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(f.includes('/') ? f : join(REPLAY_DIR, f)))));
}

type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface InteractionOracleReport {
  segments: number;
  exact: number;
  stopped: number;
  /** Segments stopped at the engine's "unported rule (4 AI) … _on_secondary_requires_interaction". */
  aiInteractionStops: number;
  answers: number;
  agree: number;
  /** "file step N Pp card: ai X godot Y" */
  disagree: string[];
  /** Lines of the segments that were not exact (diagnostics). */
  notExact: string[];
}

/** Godot's secondary_missions at every step's hash point (the recorded diffs applied to the initial state). */
function recordedSm(source: ReplaySource): Dict[] {
  const godot = cloneValue(source.initialState) as Dict;
  const out: Dict[] = [];
  for (const step of source.steps) {
    for (const b of step.batches ?? []) applyStateChanges(godot as never, b.changes);
    if (step.residual && step.residual.length > 0) applyStrictOps(godot as never, step.residual);
    out.push(cloneValue(godot.secondary_missions ?? {}) as Dict);
  }
  return out;
}

const NOT_ACTIVE = '(card not active)';

function godotAnswer(sm: Dict, drawer: number, id: string): string {
  const m = ((sm.player_state?.[String(drawer)]?.active ?? []) as Dict[]).find((x) => String(x.id) === id);
  if (m === undefined) return NOT_ACTIVE;
  if (m.pending_interaction) return '(left pending)';
  const md = m.mission_data ?? {};
  if (id === 'beacon') return String(md.beacon_unit_id ?? '');
  if (id === 'a_tempting_target') return String(md.tempting_target_id ?? '');
  if (id === 'marked_for_death') return JSON.stringify([md.alpha_targets ?? [], md.gamma_target ?? '']);
  return `(unknown card ${id})`;
}

function aiAnswer(r: Dict): string {
  if (r.kind === 'beacon') return String(r.unit_id ?? '');
  if (r.kind === 'tempting_target') return String(r.objective_id ?? '');
  if (r.kind === 'marked_for_death') return JSON.stringify([r.alpha_targets ?? [], r.gamma_target ?? '']);
  return '(left pending)';
}

/** Run `phases` segments of `files` (paths, or file names under the replay dir); ai=false: no AI on the contexts (the engine's own behaviour). */
export function runInteractionOracle(files: string[], phases: number[], ai = true): InteractionOracleReport {
  const data = loadAiData();
  const loadout = nodeLoadoutContext();
  const rep: InteractionOracleReport = { segments: 0, exact: 0, stopped: 0, aiInteractionStops: 0, answers: 0, agree: 0, disagree: [], notExact: [] };
  for (const f of files) {
    const bundle = readBundleFile(f);
    const source = fromBundle(bundle, basename(f));
    const sm = recordedSm(source);
    const ctxFor = (src: ReplaySource, entry: SegmentEntry) => {
      const ctx = segmentContext(src, entry);
      if (!ai) return ctx;
      const mem = createAiMemory();
      loadConfigOverrides(mem, configLayers(data));
      setAiSeed(mem, Number(bundle.seed?.ai_seed ?? 0));
      installAi(ctx, { mem, data, abilityEffects: ABILITY_EFFECTS, loadout, windowDecider: false });
      const d = ctx.decider!;
      ctx.decider = {
        decide: (s, req) => {
          const r = d.decide(s, req) as Dict;
          if (req.kind !== 'secondary_interaction') return r;
          const q = req.data as Dict;
          const id = String(q.mission_id ?? '');
          const drawer = Number(q.drawer ?? req.player);
          // the draw happens on the way into the phase: Godot's answer is in the recorded state from there on
          let g = NOT_ACTIVE;
          for (let k = Math.max(0, entry.prevStep); k < Math.min(sm.length, entry.enterStep + 40) && g === NOT_ACTIVE; k++) g = godotAnswer(sm[k], drawer, id);
          const a = aiAnswer(r);
          rep.answers += 1;
          if (a === g) rep.agree += 1;
          else rep.disagree.push(`${src.label} step ${entry.enterStep} P${drawer} ${id}: ai ${a} godot ${g}`);
          return r;
        },
      };
      return ctx;
    };
    for (const p of phases) {
      for (const r of replaySegments(source, p, { beforeAction: (s) => void applyTokenLoadoutStamping(s), ctxFor })) {
        rep.segments += 1;
        const line = formatSegment(r);
        if (r.status === 'exact') rep.exact += 1;
        else rep.notExact.push(line);
        if (/STOPPED/.test(line)) rep.stopped += 1;
        if (/_on_secondary_requires_interaction/.test(line)) rep.aiInteractionStops += 1;
      }
    }
  }
  return rep;
}
