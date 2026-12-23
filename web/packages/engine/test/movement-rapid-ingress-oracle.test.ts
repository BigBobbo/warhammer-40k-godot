// Oracle: the Rapid Ingress set-up Godot never records. After a recorded
// USE_RAPID_INGRESS, the AI's PLACE_RAPID_INGRESS_REINFORCEMENT completes the
// Movement phase inside process_action, so its writes land in the next (phase)
// step. From Godot's state before that step, with FRESH MovementPhase members
// (a segment entry whose Movement stretch could not be replayed), the handler's
// unrecordedCompletion must infer the placement (the unit from Godot's usage
// history + the recorded DEPLOYED write; the positions from the recorded writes,
// whole or per coordinate) and the placement must reproduce Godot's arrival:
// status, every model position, the arrival flags.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { applyStateChanges, applyStrictOps, cloneValue, dispatch } from '../src/core/index.ts';
import type { State } from '../src/core/index.ts';
import { fromBundle } from '../src/replay/index.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { movementPhase } from '../src/phases/movement/index.ts';
import { Phase } from '../src/state/schema.ts';

type Dict = { [k: string]: any };
// Both exporters: the 2.1.0 corpora (replay/, replay-astartes/) and the 2.0.0 copies in
// replay-legacy-2.0/ (every committed replay/ bundle and the SM/SW milestone-1 games, where the
// set-up is not recorded at all). A 2.0.0 game is keyed 'v2.0:<gNN>@<step>'.
const DIRS = ['./fixtures/replay/', './fixtures/replay-astartes/', './fixtures/replay-legacy-2.0/'].map((d) => new URL(d, import.meta.url));
const LEGACY = new URL('./fixtures/replay-legacy-2.0/', import.meta.url).href;
const files = DIRS.flatMap((d) => readdirSync(fileURLToPath(d)).filter((f) => f.endsWith('.json.gz')).map((f) => new URL(f, d)));

const near = (a: unknown, b: unknown): boolean => {
  if (a === null || b === null || a === undefined || b === undefined) return a === b || (a == null && b == null);
  const p = a as Dict, q = b as Dict;
  return Math.abs(Number(p.x) - Number(q.x)) < 1e-3 && Math.abs(Number(p.y) - Number(q.y)) < 1e-3;
};

test('every unrecorded Rapid Ingress set-up of the recorded games is inferred and reproduced from fresh Movement members', () => {
  let cases = 0;
  const seen = new Set<string>();
  for (const url of files) {
    const name = fileURLToPath(url).split('/').pop()!;
    const source = fromBundle(readReplayFile(fileURLToPath(url)) as Dict, name);
    const st = cloneValue(source.initialState) as State;
    for (let i = 0; i < source.steps.length; i++) {
      const step = source.steps[i];
      const next = source.steps[i + 1];
      const apply = (s: State, t: typeof step): void => {
        for (const b of t.batches ?? []) applyStateChanges(s, b.changes);
        if (t.residual && t.residual.length > 0) applyStrictOps(s, t.residual);
      };
      apply(st, step);
      if (step.action?.type !== 'USE_RAPID_INGRESS' || next === undefined || next.kind !== 'phase') continue;
      const ri = String(step.action.unit_id ?? step.action.actor_unit_id ?? '');
      const changes = (next.batches ?? []).flatMap((b) => b.changes);
      if (!changes.some((c) => c.path === `units.${ri}.status`)) continue; // declined / no set-up recorded
      cases++;
      seen.add(`${url.href.startsWith(LEGACY) ? 'v2.0:' : ''}${name.slice(0, 3)}@${next.step}`);
      const where = `${name} step ${next.step} (${ri})`;
      const mine = cloneValue(st) as Dict;
      delete mine.phase_state; // fresh members, as at a segment entry with leavingLocal 'unavailable'
      const ctx = engineContextFor(source, {}, { windowDecisionCursor: step.aiWindowDecisionsAt ?? 0 });
      const action = movementPhase.unrecordedCompletion!(ctx, mine as State, { phase: next.phase, changes }) as Dict;
      assert.equal(action?.type, 'PLACE_RAPID_INGRESS_REINFORCEMENT', `${where}: inferred ${action?.type}`);
      assert.equal(action.unit_id, ri, where);
      const r = dispatch(ctx, mine as State, action as never);
      assert.ok(r.success, `${where}: ${r.error}`);
      const godot = cloneValue(st) as Dict;
      apply(godot as State, next);
      const gu = godot.units[ri];
      const eu = mine.units[ri];
      assert.equal(eu.status, gu.status, `${where}: status`);
      gu.models.forEach((m: Dict, k: number) => assert.ok(near(eu.models[k].position, m.position), `${where}: model ${k} at ${JSON.stringify(eu.models[k].position)}, Godot ${JSON.stringify(m.position)}`));
      for (const f of ['moved', 'arrived_from_reserves']) assert.equal(eu.flags?.[f], gu.flags?.[f], `${where}: flags.${f}`);
    }
  }
  assert.ok(cases >= 4, `${cases} unrecorded Rapid Ingress set-ups`);
  // The SHOOTING entries Y4 / Z3b saw stop (Space Wolves games; g30's placement recorded per coordinate).
  // Exporter 2.1.0 indices (R1 4ec8e8ee: the SM/SW games re-recorded; 2.0.0: g25@345, g26@585, g28@240, g30@628).
  // g30 is manifest-only in the 2.1.0 corpus (not committed): checked when its bundle is present.
  const present = new Set(files.filter((u) => !u.href.startsWith(LEGACY)).map((u) => fileURLToPath(u).split('/').pop()!.split('_')[0]));
  for (const k of ['g25@356', 'g26@606', 'g28@251', 'g30@']) {
    if (k === 'g30@') {
      if (present.has('g30')) assert.ok([...seen].some((x) => x.startsWith('g30@')), `g30 covered (${[...seen].join(', ')})`);
      continue;
    }
    assert.ok(seen.has(k), `${k} covered (${[...seen].join(', ')})`);
  }
  // The same set-ups in the 2.0.0 recordings (exporter 2.0.0 indices).
  for (const k of ['v2.0:g25@345', 'v2.0:g26@585', 'v2.0:g28@240', 'v2.0:g30@628']) assert.ok(seen.has(k), `${k} covered (${[...seen].join(', ')})`);
  console.log(`# rapid-ingress oracle: ${cases} set-ups reproduced: ${[...seen].join(', ')}`);
});
