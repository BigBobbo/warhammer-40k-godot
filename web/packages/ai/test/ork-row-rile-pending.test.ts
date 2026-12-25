// Orks parity audit row "AIDecisionMaker._rile_pending_on_selection" (W12-3):
// the once-per-battle-round rile abilities an Attached unit gets when it is
// selected to move (Keep Huntin'! / BEAST SNAGGA, Intimidating Motivation /
// ORKS, Get Back in da Race! / SPEED FREEKS; AIDecisionMaker.gd:3127), and its
// two readers: the melee chase gate's Advance keep (:3094, WAAAGH-ADV-CHARGE)
// and _adv_engine_predicates (:12703). Fixture ork11e_o34_active.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadSave, sanitizeForJson } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import type { State } from '@w40k/engine/core';
import { engineContextFor, nodeLoadoutContext, type ReplaySource } from '@w40k/engine/replay';
import { createAiContext, type AiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { enginePorts } from '../src/ports/engine.ts';
import { meleeChaseGate, rilePendingOnSelection } from '../src/eval/assignment.ts';
import { advEnginePredicates } from '../src/eval/advance.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';
import { engineDataTables } from './support/engine-data.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };
const PX = 40.0;
const PHASE_MOVEMENT = 7;

function reload(): Obj {
  const r = loadSave(readFileSync(fileURLToPath(new URL('../../../../40k/tests/saves/ork11e_o34_active.w40ksave', import.meta.url))), { codec: nodeGzipCodec });
  if (!r.ok) throw new Error('fixture does not load');
  const s = sanitizeForJson(r.state) as Obj;
  s.meta.battle_round = 3;
  s.meta.active_player = 1;
  s.meta.phase = PHASE_MOVEMENT;
  // The fixture leads the Boyz with the Warboss: start every case unattached.
  detach(s, 'U_WARBOSS_A', 'U_BOYZ_B');
  return s;
}

function detach(s: Obj, charId: string, bodyguardId: string): void {
  delete s.units[charId].attached_to;
  s.units[bodyguardId].attachment_data = { attached_characters: [] };
}

function aiFor(s: Obj, log: string[] = []): AiContext {
  const state = s as State;
  const engine = engineContextFor({ initialState: state } as unknown as ReplaySource, { data: engineDataTables() as never });
  const data = loadAiData();
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  return createAiContext({ mem, data, abilityEffects: ABILITY_EFFECTS, engine, state, log: (m: string) => void log.push(m), ports: enginePorts(engine, state, nodeLoadoutContext()) });
}

function attach(s: Obj, charId: string, bodyguardId: string): void {
  s.units[charId].attached_to = bodyguardId;
  s.units[bodyguardId].attachment_data = { attached_characters: [charId] };
}

function giveAbility(s: Obj, uid: string, name: string): void {
  s.units[uid].meta.abilities = [...(s.units[uid].meta.abilities ?? []), { name, type: 'Datasheet', description: '' }];
}

/** OrkAbilities11e.army_use bookkeeping (players.<p>.ork11e_ab_uses.<slug>.round). */
function markUsedRound(s: Obj, player: number, slug: string, round: number): void {
  const p = s.players[String(player)];
  p.ork11e_ab_uses = { ...(p.ork11e_ab_uses ?? {}), [slug]: { round, battle: 1, phase_key: '' } };
}

function placeUnit(s: Obj, uid: string, x: number, y: number, spacing = 1.6): void {
  const models: Obj[] = s.units[uid].models;
  const n = models.length;
  for (let i = 0; i < n; i++) models[i].position = { x: Math.fround((x + (i - (n - 1) / 2) * spacing) * PX), y: Math.fround(y * PX) };
}

const rile = (s: Obj, uid: string, player = 1): string => rilePendingOnSelection(aiFor(s), uid, player);

test('Intimidating Motivation: pending for the Warboss and its ORKS bodyguard until the army used it this round', () => {
  const s = reload();
  assert.equal(rile(s, 'U_BOYZ_B'), '', 'Boyz alone: nothing pending');
  attach(s, 'U_WARBOSS_A', 'U_BOYZ_B');
  assert.equal(rile(s, 'U_BOYZ_B'), 'intimidating_motivation', 'Boyz led by the Warboss: Intimidating Motivation');
  assert.equal(rile(s, 'U_WARBOSS_A'), 'intimidating_motivation', '... and from the Warboss itself (attached group)');
  markUsedRound(s, 1, 'intimidating_motivation', 3);
  assert.equal(rile(s, 'U_BOYZ_B'), '', 'used by the army this battle round: not pending');
  markUsedRound(s, 1, 'intimidating_motivation', 2);
  assert.equal(rile(s, 'U_BOYZ_B'), 'intimidating_motivation', 'used in an earlier round: pending again (once per battle ROUND)');
  markUsedRound(s, 2, 'intimidating_motivation', 3);
  assert.equal(rile(s, 'U_BOYZ_B'), 'intimidating_motivation', "the opponent's use does not count (per army)");
});

test("Keep Huntin'! needs a BEAST SNAGGA group and wins the Godot order over Intimidating Motivation", () => {
  const s = reload();
  giveAbility(s, 'U_WARBOSS_A', "Keep Huntin'!");
  attach(s, 'U_WARBOSS_A', 'U_BOYZ_B');
  assert.equal(rile(s, 'U_BOYZ_B'), 'intimidating_motivation', "Boyz (not BEAST SNAGGA): Keep Huntin'! does not apply, Intimidating Motivation does");
  detach(s, 'U_WARBOSS_A', 'U_BOYZ_B');
  attach(s, 'U_WARBOSS_A', 'U_BEAST_SNAGGA_BOYZ_A');
  assert.equal(rile(s, 'U_BEAST_SNAGGA_BOYZ_A'), 'keep_huntin', "BEAST SNAGGA group: Keep Huntin'! (checked first)");
  markUsedRound(s, 1, 'keep_huntin', 3);
  assert.equal(rile(s, 'U_BEAST_SNAGGA_BOYZ_A'), 'intimidating_motivation', "Keep Huntin'! used this round: the next one, Intimidating Motivation");
});

test('Get Back in da Race! needs a SPEED FREEKS group', () => {
  const s = reload();
  giveAbility(s, 'U_WARBIKERS_A', 'Get Back in da Race!');
  assert.equal(rile(s, 'U_WARBIKERS_A'), 'get_back_in_da_race', 'SPEED FREEKS holder: Get Back in da Race!');
  markUsedRound(s, 1, 'get_back_in_da_race', 3);
  assert.equal(rile(s, 'U_WARBIKERS_A'), '', 'used this round: none');
  const s2 = reload();
  giveAbility(s2, 'U_BOYZ_B', 'Get Back in da Race!');
  assert.equal(rile(s2, 'U_BOYZ_B'), '', 'no SPEED FREEKS in the group: none');
});

test('_adv_engine_predicates: a pending rile lets the AI count on charging after an Advance', () => {
  const s = reload();
  assert.equal(advEnginePredicates(aiFor(s), s.units.U_BOYZ_B).charge, false, 'Boyz alone, no Waaagh!: an Advance forfeits the charge');
  attach(s, 'U_WARBOSS_A', 'U_BOYZ_B');
  assert.equal(advEnginePredicates(aiFor(s), s.units.U_BOYZ_B).charge, true, 'led by the Warboss: Intimidating Motivation will rile it on selection');
  markUsedRound(s, 1, 'intimidating_motivation', 3);
  assert.equal(advEnginePredicates(aiFor(s), s.units.U_BOYZ_B).charge, false, 'already used this round: no');
});

test('melee chase gate (WAAAGH-ADV-CHARGE): the Advance is kept when a rile is pending, dropped when not', () => {
  const run = (withWarboss: boolean): { out: Obj; log: string[] } => {
    const s = reload();
    // An "advance ... charge" ability text: the gate's text test passes, the engine has no effect set.
    giveAbility(s, 'U_BOYZ_B', 'Test Rush');
    s.units.U_BOYZ_B.meta.abilities[s.units.U_BOYZ_B.meta.abilities.length - 1].description = 'This unit is eligible to declare a charge in a turn in which it made an Advance move.';
    // A melee-seeking mob (_is_melee_seeker): the Boyz with their choppas only.
    s.units.U_BOYZ_B.meta.weapons = (s.units.U_BOYZ_B.meta.weapons as Obj[]).filter((w) => String(w.type) === 'Melee');
    if (withWarboss) attach(s, 'U_WARBOSS_A', 'U_BOYZ_B');
    placeUnit(s, 'U_BOYZ_B', 20.0, 10.0, 1.2);
    placeUnit(s, 'U_CUSTODIAN_GUARD_A', 20.0, 25.0, 1.6);
    const log: string[] = [];
    const ai = aiFor(s, log);
    const out = meleeChaseGate(ai, s.units.U_BOYZ_B, 'U_BOYZ_B', { action: 'move' }, { U_CUSTODIAN_GUARD_A: s.units.U_CUSTODIAN_GUARD_A }, {}, s, 1) as Obj;
    return { out, log };
  };
  const yes = run(true);
  assert.equal(yes.out.target_id, 'U_CUSTODIAN_GUARD_A', `the gate chases ${JSON.stringify(yes.out)}`);
  assert.equal(yes.out.advance, true, `rile pending: the Advance is kept ${JSON.stringify(yes.out)}`);
  assert.ok(yes.log.some((l) => l.includes('keeps the Advance - Intimidating Motivation will rile it when it is selected to move')),
    `Godot's log line, with OrkAbilities11e.display(slug) ${JSON.stringify(yes.log.filter((l) => l.includes('WAAAGH_ADVANCE_CHARGE')))}`);
  const no = run(false);
  assert.equal(no.out.advance, false, `no rile pending: Normal move, the charge is kept ${JSON.stringify(no.out)}`);
  assert.ok(no.log.some((l) => l.includes('Normal-moves toward')), 'the Normal-move log line');
});
