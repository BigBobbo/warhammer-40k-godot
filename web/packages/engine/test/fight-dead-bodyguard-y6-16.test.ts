// GODOT DEFECT Y6-16 (FightPhase._fight_is_attached_character has no 19.05 guard): a CHARACTER whose bodyguard has no
// models left is still called "attached" by the fight validators and steps, while RulesEngine.is_attached_character and
// the FightSequencer treat it as its own unit. States: AI2's AI-vs-AI sweep (fixed profile), the refused AI action's
// before-state (test/fixtures/y6-*-dead-bodyguard.json.gz, from .llm/evidence/ai2-sweep on claude/w40k-ai2-charge-fight).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dispatch } from '../src/core/index.ts';
import type { Action, State } from '../src/core/index.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { pileInEligibleUnits } from '../src/phases/fight/flow.ts';
import { FightRt } from '../src/phases/fight/runtime.ts';
import { SPEC } from '../src/phases/fight/index.ts';
import { Tx } from '../src/core/tx.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- dump JSON

function load(name: string, fixed: boolean): { st: State; action: Action; ctx: ReturnType<typeof engineContextFor> } {
  const d = JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}.json.gz`, import.meta.url))).toString('utf8')) as Obj;
  const st = structuredClone(d.before.state) as Obj;
  st.meta.rules_profile = { fixed: fixed ? ['Y6-16'] : [] };
  return { st: st as State, action: d.aiAction as Action, ctx: engineContextFor({ initialState: st as State }) };
}

for (const [name, kind, why] of [['y6-pile-in-dead-bodyguard', 'PILE_IN', /piles in as one unit through its bodyguard \(19\.03\)/], ['y6-co-dead-bodyguard', 'USE_COUNTER_OFFENSIVE', /counter-offensives as one \(19\.01\)/]] as const) {
  test(`Y6-16 ${kind}: the character of a dead bodyguard is refused (Godot-faithful), accepted and processed (fixed)`, () => {
    const f = load(name, false);
    assert.equal(f.action.type, kind);
    const uid = String(f.action.unit_id);
    const bodyguards = Object.entries(f.st.units as Obj).filter(([, u]) => ((u as Obj).attachment_data?.attached_characters ?? []).includes(uid) || (f.st.units as Obj)[uid].attached_to === undefined);
    assert.ok(bodyguards.length > 0);
    const vf = f.ctx.registry.get(Number(f.st.meta.phase))!.validate(f.ctx, f.st, f.action);
    assert.ok(!vf.valid && why.test((vf.errors ?? []).join(' ')), JSON.stringify(vf));
    const x = load(name, true);
    const vx = x.ctx.registry.get(Number(x.st.meta.phase))!.validate(x.ctx, x.st, x.action);
    assert.ok(vx.valid, JSON.stringify(vx));
    const r = dispatch(x.ctx, x.st, structuredClone(x.action));
    assert.ok(r.success, JSON.stringify(r.errors ?? r.error));
  });
}

test('Y6-16: in the 12.02 Pile In step the fixed profile lists the dead bodyguard\'s character as a unit of its own', () => {
  for (const fixed of [false, true]) {
    const { st, action, ctx } = load('y6-pile-in-dead-bodyguard', fixed);
    // the dump is the 12.06 overrun pile-in of the character: reopen the step for its player, nothing piled in yet
    const L = (st as Obj).phase_state.fight as Obj;
    Object.assign(L, { pile_in_step_11e: 1, piling_in_player_11e: Number(action.player), pile_in_done_players_11e: {}, overrun_pile_in_unit_11e: '', active_fighter_id: '', units_that_piled_in: {} });
    const rt = new FightRt(ctx, st, new Tx(st), SPEC);
    rt.dead = true;
    const listed = pileInEligibleUnits(rt, Number(action.player)).includes(String(action.unit_id));
    assert.equal(listed, fixed, `${fixed ? 'fixed' : 'faithful'}: ${String(action.unit_id)} ${listed ? 'listed' : 'not listed'}`);
  }
});
