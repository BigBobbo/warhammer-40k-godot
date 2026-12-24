// Castellan's Mark's REDEPLOY effect (Codex: Adeptus Custodes 11e, Guardians of the Throne) against
// Godot: golden fixtures/godot-castellans-mark-goldens.json.gz from
// 40k/tools/parity/export_castellans_mark_goldens.gd (see its header: board, cases, steps). Each case
// enters the REDEPLOYMENT phase on the exported state (FactionAbilityManager.REDEPLOY_ENHANCEMENTS ->
// phases/services.ts), then replays the recorded actions through the engine pipeline. After entry and
// after every action: the result (success, errors, error), the available actions, the FAM answers
// (entry, eligible units, remaining slots, available), the phase members (pending / completed /
// current), the active player and every unit's status / reserve_type / model positions, and how
// often the phase completed. Godot's exporter drives a lone RedeploymentPhase (no PhaseManager
// transition), while the engine pipeline enters the next phase on completion: a step that completes
// the phase is compared on the view taken when REDEPLOYMENT completes (CoreHooks.onPhaseCompleted,
// before the advance), the auto-skip at entry likewise. Exact.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { cloneValue } from '../src/core/diff.ts';
import { dispatch, startPhase } from '../src/core/index.ts';
import type { EngineContext, State } from '../src/core/index.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { parseGodotJson } from '../src/state/canonical.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { Phase } from '../src/state/schema.ts';
import { getRedeployEnhancement, servicesOf } from '../src/phases/services.ts';
import { redeploymentAvailableActions } from '../src/phases/setup/redeployment.ts';

type Dict = { [k: string]: any };

const golden = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(new URL('./fixtures/godot-castellans-mark-goldens.json.gz', import.meta.url))))) as Dict;
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Dict)[k]])) : x));

function view(ctx: EngineContext, state: State): Dict {
  const units: Dict = {};
  for (const uid of Object.keys(state.units)) {
    const u = state.units[uid] as Dict;
    units[uid] = { status: Math.trunc(Number(u.status ?? 0)), reserve_type: u.reserve_type ?? null, pos: (u.models ?? []).map((m: Dict) => m.position ?? null) };
  }
  const fam = servicesOf(ctx).FactionAbilityManager;
  const famView: Dict = {};
  for (const p of [1, 2]) {
    famView[String(p)] = { entry: getRedeployEnhancement(ctx, state, p), eligible: fam.get_razgit_eligible_units(ctx, state, p), remaining: fam.get_razgit_redeploys_remaining(ctx, state, p), available: fam.is_razgit_redeploy_available(ctx, state, p) };
  }
  const l = ((state as Dict).phase_state?.redeploy ?? {}) as Dict;
  const pending = (l.redeploy_units_pending ?? {}) as Dict;
  return {
    units, fam: famView, active: Math.trunc(Number(state.meta.active_player ?? 0)), available: redeploymentAvailableActions(ctx, state),
    pending: { '1': pending['1'] ?? [], '2': pending['2'] ?? [] }, completed: l.redeploy_units_completed ?? [], current: Math.trunc(Number(l.current_redeploy_player ?? 0)),
  };
}

test("Castellan's Mark redeploy matches Godot through the REDEPLOYMENT phase (5 cases)", () => {
  const fails: string[] = [];
  let checks = 0;
  const eq = (what: string, mine: unknown, godot: unknown): void => {
    checks++;
    if (canon(mine) !== canon(godot)) fails.push(`${what}: ts ${canon(mine).slice(0, 300)} vs godot ${canon(godot).slice(0, 300)}`);
  };
  const eqView = (what: string, mine: Dict, godot: Dict): void => {
    for (const k of Object.keys(godot)) {
      if (k === 'units') for (const uid of Object.keys(godot.units)) eq(`${what} units.${uid}`, mine.units[uid], godot.units[uid]);
      else eq(`${what} ${k}`, mine[k], godot[k]);
    }
    eq(`${what} unit ids`, Object.keys(mine.units).sort(), Object.keys(godot.units).sort());
  };
  for (const c of golden.cases as Dict[]) {
    const state = cloneValue(c.state) as State;
    const ctx = engineContextFor({ initialState: state } as never, { seeds: new SeedSource({ testModeSeed: 4242, counter: 0 }) });
    // the view as REDEPLOYMENT completes (before the pipeline enters the next phase)
    let atCompletion: Dict[] = [];
    const inner = ctx.hooks.onPhaseCompleted;
    (ctx as Dict).hooks = {
      ...ctx.hooks,
      onPhaseCompleted: (hc: EngineContext, hs: State, phase: number, tx: never) => {
        if (phase === Phase.REDEPLOYMENT) atCompletion.push(view(hc, hs));
        return inner?.(hc, hs, phase, tx);
      },
    };
    const seen = (): Dict => (atCompletion.length > 0 ? { ...atCompletion[0], phase_completed: atCompletion.length } : { ...view(ctx, state), phase_completed: 0 });
    startPhase(ctx, state);
    eqView(`${c.name} entered`, seen(), c.entered);
    (c.steps as Dict[]).forEach((st, i) => {
      atCompletion = [];
      const r = dispatch(ctx, state, cloneValue(st.action) as never) as Dict;
      const w = `${c.name} #${i} ${st.action.type} ${st.action.unit_id ?? ''}`;
      eq(`${w} success`, r.success === true, st.success);
      eq(`${w} errors`, r.success === true ? [] : (r.errors ?? []), st.errors);
      eq(`${w} error`, r.success === true ? '' : String(r.error ?? ''), st.error);
      eqView(w, seen(), st.after);
    });
    eq(`${c.name} left REDEPLOYMENT iff Godot completed`, Number(state.meta.phase) !== Phase.REDEPLOYMENT, [c.entered, ...(c.steps as Dict[]).map((st) => st.after)].some((v) => v.phase_completed > 0));
  }
  assert.ok(checks > 500, `only ${checks} checks`);
  assert.deepEqual(fails, [], `${fails.length} mismatches of ${checks}:\n${fails.slice(0, 40).join('\n')}`);
});
