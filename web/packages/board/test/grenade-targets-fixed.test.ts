// The GrenadeTargetDialog's Step 2 list (flows.ts grenadeTargets) in the fixed profile: GODOT DEFECT AI1-1. Godot lists
// enemies by model CENTRES within 8" (RulesEngine.get_grenade_eligible_targets); the AI's fixed pick takes the EXPLOSIVES
// stratagem's own list (15.05: unengaged, within 8" of and visible to a thrower model, base to base). The board must
// offer the human the same targets, or a legal throw the AI makes has no button (Y1's wave-13 slice on train head 2
// b8bfff999: cf_g01 #319 Stormboyz Gamma -> Prosecutors, g70 #226 Deffkoptas Beta -> Custodian Guard C).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { FIXED_DEFECT_IDS, withGodotDefectsFixed } from '@w40k/engine/engine';
import { createEngineContext } from '@w40k/engine/replay';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { stratagemEnemyTargets } from '@w40k/engine/stratagems';
import { dispatch } from '@w40k/engine/core';
import * as F from '../src/flows.ts';
import type { Dict } from '../src/flows.ts';

const dump = (f: string): Dict => JSON.parse(gunzipSync(readFileSync(new URL(`fixtures/grenade/${f}`, import.meta.url))).toString()) as Dict;
// The dumps come from fixed-profile games (meta.rules_profile, which the context follows): the faithful case drops it.
// (the dump's room seed, rng0: the defender's DECLINE below resolves the held shot, which rolls dice)
const ctxFor = (state: Dict, fixed: boolean, rng?: { testModeSeed: unknown; counter?: unknown }) => {
  if (!fixed) delete (state.meta as Dict).rules_profile;
  const ctx = createEngineContext(nodeEngineData() as never, { initialState: state as never, ...(rng ? { rng: { testModeSeed: Number(rng.testModeSeed), counter: Number(rng.counter ?? 0) } } : {}) } as never);
  if (fixed) withGodotDefectsFixed(ctx as never, ...FIXED_DEFECT_IDS);
  return ctx;
};

for (const f of ['gap-cf_g01-grenade-seq319.json.gz', 'gap-g70-grenade-seq226.json.gz']) {
  const d = dump(f);
  const a = d.aiAction as Dict;
  const gu = String(a.grenade_unit_id);
  const gt = String(a.target_unit_id);
  test(`${f}: fixed — the AI's GRENADE target (${gu} -> ${gt}) is a GrenadeTargetDialog button, and the list is the EXPLOSIVES one`, () => {
    const state = structuredClone(d.before.state) as Dict;
    const ctx = ctxFor(state, true, d.rng0 as never);
    assert.ok(F.grenadeOffer(ctx, state)?.units.some((u) => u.id === gu), 'the thrower is offered in Step 1');
    const targets = F.grenadeTargets(ctx, state, gu);
    assert.ok(targets.some((t) => t.id === gt), `${gt} offered: ${JSON.stringify(targets.map((t) => t.id))}`);
    assert.deepEqual(targets.map((t) => t.id), stratagemEnemyTargets(ctx, state as never, 'explosives', gu));
    const btn = targets.find((t) => t.id === gt)!;
    assert.deepEqual(btn.action, { type: 'USE_GRENADE_STRATAGEM', grenade_unit_id: gu, target_unit_id: gt });
    const phase = ctx.registry.get(Number(state.meta.phase)) as unknown as { validate(c: unknown, s: unknown, x: unknown): { valid: boolean; errors?: string[] } };
    // g70 #226 was captured with the defender's reactive-stratagem window still open (seq 223 VIGIL UNENDING, the race
    // Y4-20 fixes: shooting awaiting_reactive_stratagem). In the fixed profile every other action waits for that
    // answer, the grenade included; the defender declines through the phase, then the throw validates.
    if ((state.phase_state?.shooting as Dict | undefined)?.awaiting_reactive_stratagem === true) {
      const locked = phase.validate(ctx, state, { ...btn.action, player: a.player });
      assert.equal(locked.valid, false, 'locked while the defender decides');
      assert.match(String(locked.errors?.[0] ?? ''), /Waiting for the defender's stratagem decision/);
      const defender = Number(((d.openDecisions ?? []) as Dict[]).find((x) => x.kind === 'reactive_stratagem')?.player ?? 3 - Number(a.player));
      const r = dispatch(ctx, state as never, { type: 'DECLINE_REACTIVE_STRATAGEM', player: defender } as never) as { success?: boolean; error?: string };
      assert.equal(r.success, true, r.error);
      assert.ok(F.grenadeTargets(ctx, state, gu).some((t) => t.id === gt), 'still offered after the answer');
    }
    const v = phase.validate(ctx, state, { ...btn.action, player: a.player });
    assert.equal(v.valid, true, JSON.stringify(v.errors));
  });
  test(`${f}: faithful — Godot's centre-distance list (the target is not in it)`, () => {
    const state = structuredClone(d.before.state) as Dict;
    const targets = F.grenadeTargets(ctxFor(state, false), state, gu);
    assert.ok(!targets.some((t) => t.id === gt), JSON.stringify(targets.map((t) => t.id)));
  });
}
