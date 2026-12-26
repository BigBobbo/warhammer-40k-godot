// GODOT DEFECT Z1-D3 (.llm/defect-fix-plan.md): OrkDetachments11e.mortal_wounds_to_unit hands the rng to the
// first component of an Attached unit only, so a spilled-over CHARACTER never rolls its Feel No Pain (24.12:
// "Each time a model with this ability would lose a wound, roll one D6"; 06.02 spill order). Callers: Try Dat
// Button! and Hop Splat. Fixed (godotDefect off): every component rolls its FNP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { applyChanges } from '../src/core/diff.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { registerCodexModules } from '../src/codex/index.ts';
import { mortalWoundsToUnit } from '../src/codex/orks/detachments.ts';
import { withGodotDefectsFixed } from '../src/engine/defects.ts';
import { GodotRng } from '../src/rng/index.ts';

type Dict = { [k: string]: any };
const mk = () => createContext({ registry: new PhaseRegistry([]), codex: registerCodexModules() });

function board(): Dict {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/ork11e_o34_active.w40ksave', import.meta.url)), { codec: nodeGzipCodec });
  if (!r.ok) throw new Error('fixture');
  const s = r.state as unknown as Dict;
  assert.deepEqual(s.units.U_BOYZ_B.attachment_data.attached_characters, ['U_WARBOSS_A'], 'fixture: the Warboss leads the Boyz');
  s.units.U_WARBOSS_A.meta.stats.fnp = 2; // the leader has Feel No Pain 2+; the Boyz have none
  return s;
}

const boyzPool = (s: Dict): number => s.units.U_BOYZ_B.models.filter((m: Dict) => m.alive !== false).reduce((t: number, m: Dict) => t + Number(m.current_wounds ?? m.wounds ?? 1), 0);
const bossLost = (s: Dict): number => s.units.U_WARBOSS_A.models.reduce((t: number, m: Dict) => t + (Number(m.wounds ?? 1) - (m.alive === false ? 0 : Number(m.current_wounds ?? m.wounds ?? 1))), 0);

function run(fixed: boolean, seed: number): { s: Dict; spill: number; applied: number } {
  const ctx = fixed ? withGodotDefectsFixed(mk(), 'Z1-D3') : mk();
  const s = board();
  const spill = 6;
  const mw = boyzPool(s) + spill;
  const res = mortalWoundsToUnit({ ctx, state: s }, 'U_BOYZ_B', mw, new GodotRng(BigInt(seed)));
  applyChanges(s, res.diffs);
  return { s, spill, applied: res.wounds_applied };
}

test('Z1-D3 Godot-faithful: the wounds spilled onto the Warboss are all lost (its FNP 2+ is never rolled)', () => {
  for (const seed of [1, 2, 3]) {
    const { s, spill } = run(false, seed);
    assert.equal(s.units.U_BOYZ_B.models.every((m: Dict) => m.alive === false), true, 'the Boyz are destroyed');
    assert.equal(bossLost(s), Math.min(spill, Number(s.units.U_WARBOSS_A.models[0].wounds)), `seed ${seed}: every spilled wound is lost`);
  }
});

test('Z1-D3 fixed: the spilled-over Warboss rolls its FNP 2+ against each wound', () => {
  let saved = 0;
  for (const seed of [1, 2, 3]) {
    const f = run(true, seed);
    const g = run(false, seed);
    assert.equal(f.s.units.U_BOYZ_B.models.every((m: Dict) => m.alive === false), true, 'the Boyz are destroyed');
    assert.ok(bossLost(f.s) <= bossLost(g.s), `seed ${seed}: never more wounds than without FNP`);
    saved += bossLost(g.s) - bossLost(f.s);
  }
  assert.ok(saved > 0, `the FNP 2+ saved some of the spilled wounds over three seeds (${saved})`);
});
