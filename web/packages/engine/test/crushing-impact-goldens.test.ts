// GODOT DEFECT D-STRAT-3 (copied): the core 11e CRUSHING IMPACT (15.06) whose T dice did
// no damage falls through StratagemManager._apply_stratagem_effects' 11e branch into the
// 10e Bully Boyz sweep case "CRUSHING IMPACT" and rolls again (RulesEngine.resolve_krunchin_descent:
// D6 per model in Engagement Range, 5+ = 1 MW, 4+ while a Waaagh! is active). Until this
// port the TS engine threw UnportedRuleError there, where Godot plays on.
//
// Oracle: 40k/tools/parity/export_crushing_impact_goldens.gd (Godot's own apply over 40
// consecutive RNG counters per variant, attacker at Toughness 2 so a quarter of the first
// rolls do nothing; variants without / with flags.waaagh_active). Per case: the diffs and the
// RNG test counter after must match exactly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { liveStratagemRules } from '../src/stratagems/live-rules.ts';
import { applyStratagemEffects } from '../src/stratagems/apply.ts';
import { registry } from '../src/stratagems/index.ts';
import { DATA, makeCtx, readFixture } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { REPO_40K } from './support/save-roundtrip.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

const g = readFixture(new URL('./fixtures/godot-crushing-impact-goldens.json.gz', import.meta.url));

test('CRUSHING IMPACT (11e) matches Godot, including the Bully Boyz second roll after a roll that did nothing (D-STRAT-3)', () => {
  const r = loadSave(readFileSync(new URL(`tests/saves/${g.save}`, REPO_40K)), { codec: nodeGzipCodec }) as Obj;
  assert.ok(r.ok, g.save);
  const codex = registerCodexModules();
  const loadout = loadoutCtx();
  const second: Record<string, Obj[]> = {};
  for (const v of g.variants as Obj[]) {
    second[v.variant] = [];
    for (const c of v.cases as Obj[]) {
      const label = `${v.variant} counter ${c.counter}`;
      const s: Obj = cloneValue(r.state);
      applyChanges(s, cloneValue(v.pokes));
      const ctx = makeCtx({ codex, seeds: new SeedSource({ testModeSeed: Number(g.test_seed), counter: Number(c.counter) }), data: { ...DATA, loadout } });
      ctx.stratagemRules = liveStratagemRules(ctx);
      const strat = registry(ctx, s).stratagems[g.stratagem_id] as Obj;
      assert.ok(strat !== undefined, `${label}: ${g.stratagem_id} in the registry`);
      const before = JSON.stringify(s);
      const res = applyStratagemEffects(ctx, s, g.stratagem_id, g.attacker, strat, { enemy_unit_id: g.enemy });
      assert.deepEqual(res.diffs, c.diffs, `${label}: diffs`);
      assert.equal(ctx.seeds.counter, Number(c.counter_after), `${label}: RNG test counter after`);
      assert.equal(JSON.stringify(s), before, `${label}: the state is not written (Godot rolls on snapshots)`);
      if (Number(c.first_roll_diffs) === 0) second[v.variant].push(c);
    }
  }
  // The oracle exercises the fall-through: cases whose first roll did nothing, two RNG draws each,
  // some with mortal wounds from the second roll, and the Waaagh! threshold changing at least one.
  for (const [variant, cs] of Object.entries(second)) {
    assert.ok(cs.length > 0, `${variant}: some first rolls did nothing`);
    for (const c of cs) assert.equal(Number(c.counter_after) - Number(c.counter), 2, `${variant} counter ${c.counter}: two rolls`);
    assert.ok(cs.some((c) => c.diffs.length > 0), `${variant}: the second roll did damage at least once`);
  }
  const byCounter = (variant: string) => new Map(second[variant].map((c) => [c.counter, JSON.stringify(c.diffs)]));
  const base = byCounter('base');
  assert.ok([...byCounter('waaagh')].some(([k, d]) => base.get(k) !== d), 'the Waaagh! (4+) threshold changes a second roll');
});
