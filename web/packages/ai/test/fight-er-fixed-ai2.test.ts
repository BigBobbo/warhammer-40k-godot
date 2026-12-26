// GODOT DEFECT AI2-FIGHT-ER: AIDecisionMaker._get_engaging_enemy_units (the fight target list of
// _assign_fight_attacks) judges engagement with round bases of base_mm, the fighter's first model standing for all of
// them; FightPhase._validate_assign_attacks asks RulesEngine's shape- and barricade-aware ER of the fighting unit's
// own models against the target's whole Attached unit. The AI then assigns attacks the phase refuses ("… is not
// within Engagement Range of …"). States: Y3's whatif fixed sweep, root ironhands-vs-wolves (AI2's re-run on head 5
// 9f127532b): seed 6 (an Eliminator Squad led by a Librarian, only the Librarian engaged with the Wulfen), swap seed 17
// (Captain on Bike / Caanok Var) and swap seed 6 (Iron Father Feirros). Fixed: the validator's own test picks the targets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { State } from '@w40k/engine/core';
import { withGodotDefectsFixed, type GodotDefectId } from '@w40k/engine/engine';
import { engineContextFor, nodeLoadoutContext } from '@w40k/engine/replay';
import { createAiContext } from '../src/context.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { assignFightAttacks } from '../src/phases/fight.ts';
import type { FightAiContext } from '../src/phases/fight-ports.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts
const DATA = loadAiData();
const ID: GodotDefectId = 'AI2-FIGHT-ER';
const dump = (f: string): Obj => JSON.parse(gunzipSync(readFileSync(new URL(`fixtures/ai-sweep/${f}`, import.meta.url))).toString()) as Obj;

function decide(d: Obj, fixed: boolean): { a: Obj; valid: boolean; errors: string[] } {
  const state = structuredClone(d.before.state) as State;
  const ctx = engineContextFor({ initialState: state });
  const keep = ((state as Obj).meta.rules_profile?.fixed ?? []).filter((x: string) => x !== ID) as GodotDefectId[];
  withGodotDefectsFixed(ctx as never, ...keep, ...(fixed ? [ID] : []));
  const snap = structuredClone(state) as Obj;
  const c = Object.assign(createAiContext({ mem: seededAiMemory(DATA, Number(d.aiSeed)), data: DATA, abilityEffects: ABILITY_EFFECTS, engine: ctx, state: snap as State, loadout: nodeLoadoutContext() }), { fightPorts: {} }) as unknown as FightAiContext;
  const a = assignFightAttacks(c, snap, String(d.aiAction.unit_id), Number(d.aiAction.player)) as Obj;
  const v = ctx.registry.get(Number((state as Obj).meta.phase))!.validate(ctx, state as never, { ...a, player: d.aiAction.player } as never) as Obj;
  return { a, valid: v.valid === true, errors: (v.errors ?? []) as string[] };
}

for (const file of ['ihw-fixed-s6-fight-er-bodyguard.json.gz', 'ihw-fixed-swap-s17-fight-er-captain.json.gz', 'ihw-fixed-swap-s17-fight-er-caanok.json.gz', 'ihw-fixed-swap-s6-fight-er-feirros.json.gz']) {
  const d = dump(file);
  test(`${file}, faithful: the sweep's refused ASSIGN_ATTACKS (${d.aiAction.unit_id} -> ${d.aiAction.target_id})`, () => {
    const r = decide(d, false);
    assert.deepEqual([r.a.type, r.a.unit_id, r.a.target_id, r.a.weapon_id], [d.aiAction.type, d.aiAction.unit_id, d.aiAction.target_id, d.aiAction.weapon_id]);
    assert.equal(r.valid, false);
    assert.ok(r.errors.some((e) => /is not within Engagement Range of/.test(e)), r.errors.join(' | '));
  });
  test(`${file}, fixed: an attack (or SKIP_UNIT) the phase accepts`, () => {
    const r = decide(d, true);
    assert.equal(r.valid, true, `${JSON.stringify(r.a).slice(0, 220)}: ${r.errors.join(' | ')}`);
    if (r.a.type === 'ASSIGN_ATTACKS') assert.notEqual(r.a.target_id, d.aiAction.target_id);
    else assert.equal(r.a.type, 'SKIP_UNIT');
  });
}
