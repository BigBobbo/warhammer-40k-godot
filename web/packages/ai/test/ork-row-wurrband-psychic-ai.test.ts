// Orks parity audit row "AI for the Wurrband psychic offers" (W12-3): the AI's
// Roar of Mork target pick (OrkDetachments11e.gd:1273 _ai_roar_pick: the
// highest-points enemy whose attached group is not battle-shocked) and Visions
// of Violence (:1287 _ai_visions_worth_it: only when the psyker's attached
// group is engaged). Driven through the AI's window path (reactive/window.ts
// decideWindowStratagem -> RULE_AI 'OrkDetachments11e' -> the engine's
// OrkDetachments11e.ai_decide port, engine codex/orks/detachments.ts) with the
// offers the engine's own window framework builds on fixture
// ork11e_o34_active (detachment switched to Wurrband).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadSave, sanitizeForJson } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { orks } from '@w40k/engine/codex';
import type { State } from '@w40k/engine/core';
import { engineContextFor, nodeLoadoutContext, type ReplaySource } from '@w40k/engine/replay';
import { createAiContext, type AiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { enginePorts } from '../src/ports/engine.ts';
import { decideWindowStratagem } from '../src/reactive/window.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';
import { engineDataTables } from './support/engine-data.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };
const Det = orks.orkDetachments;
const PX = 40.0;
const PHASE_MOVEMENT = 7;
const PHASE_FIGHT = 10;

function reload(): Obj {
  const r = loadSave(readFileSync(fileURLToPath(new URL('../../../../40k/tests/saves/ork11e_o34_active.w40ksave', import.meta.url))), { codec: nodeGzipCodec });
  if (!r.ok) throw new Error('fixture does not load');
  const s = sanitizeForJson(r.state) as Obj;
  s.factions['1'].detachment = 'Wurrband';
  return s;
}

function setTurn(s: Obj, round: number, active: number, phase: number): void {
  s.meta.battle_round = round;
  s.meta.active_player = active;
  s.meta.phase = phase;
}

function placeUnit(s: Obj, uid: string, x: number, y: number, spacing = 1.6): void {
  const models: Obj[] = s.units[uid].models;
  const n = models.length;
  for (let i = 0; i < n; i++) models[i].position = { x: Math.fround((x + (i - (n - 1) / 2) * spacing) * PX), y: Math.fround(y * PX) };
}

function aiFor(s: Obj): AiContext {
  const state = s as State;
  const engine = engineContextFor({ initialState: state } as unknown as ReplaySource, { data: engineDataTables() as never });
  const data = loadAiData();
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  return createAiContext({ mem, data, abilityEffects: ABILITY_EFFECTS, engine, state, log: () => {}, ports: enginePorts(engine, state, nodeLoadoutContext()) });
}

/** The engine's window offers for `windowId`, then the AI's answer on them. */
function ask(s: Obj, windowId: string): { offers: Obj[]; pick: Obj } {
  const ai = aiFor(s);
  const offers = Det.windowOffers({ ctx: ai.engine, state: s }, 1, windowId, {}) as Obj[];
  return { offers, pick: decideWindowStratagem(ai, 1, windowId, offers, {}) as Obj };
}

const pts = (s: Obj, uid: string): number => Number(s.units[uid]?.meta?.points ?? 0);

/** Roar of Mork board: the Weirdboy 12" from four Custodian units of different points. */
function roarBoard(): Obj {
  const s = reload();
  setTurn(s, 2, 1, PHASE_MOVEMENT);
  placeUnit(s, 'U_WEIRDBOY_A', 20.0, 33.0);
  return s;
}

test('Roar of Mork: the AI picks the highest-points enemy option (OrkDetachments11e._ai_roar_pick)', () => {
  const s = roarBoard();
  const { offers, pick } = ask(s, 'movement_phase_end');
  assert.ok(offers.length === 1 && offers[0].stratagem_id === Det.RULE_ROAR_OF_MORK, `the engine offers ROAR OF MORK ${JSON.stringify(offers.map((o) => o.stratagem_id))}`);
  const opts = (offers[0].targets[0].secondary.options as Obj[]).map((o) => String(o.id));
  assert.ok(opts.length >= 2, `at least two enemy options ${JSON.stringify(opts)}`);
  const top = Math.max(...opts.map((id) => pts(s, id)));
  assert.ok(opts.some((id) => pts(s, id) < top), `the options differ in points ${JSON.stringify(opts.map((id) => [id, pts(s, id)]))}`);
  assert.equal(pick.use, true, `the AI uses the free rule ${JSON.stringify(pick)}`);
  assert.equal(pick.stratagem_id, Det.RULE_ROAR_OF_MORK);
  assert.equal(pick.target_unit_id, 'U_WEIRDBOY_A', 'the psyker is the rule target');
  const chosen = String(pick.context?.secondary_id ?? '');
  assert.ok(opts.includes(chosen), `the pick is one of the options ${chosen}`);
  assert.equal(pts(s, chosen), top, `the highest-points option: ${chosen} (${pts(s, chosen)} pts, top ${top})`);
  // Godot keeps the FIRST option on a points tie (strict >).
  assert.equal(chosen, opts.find((id) => pts(s, id) === top), 'ties keep the first option in offer order');
  // The LAST option made the most expensive: the pick follows the points, not the offer order.
  const last = opts[opts.length - 1];
  s.units[last].meta.points = top + 50;
  const again = ask(s, 'movement_phase_end');
  assert.equal(String(again.pick.context?.secondary_id ?? ''), last, `the now-highest-points last option is picked ${JSON.stringify(again.pick)}`);
});

test('Roar of Mork: battle-shocked enemies (or their attached group) are skipped; none left = declined', () => {
  const s = roarBoard();
  const first = ask(s, 'movement_phase_end');
  const opts = (first.offers[0].targets[0].secondary.options as Obj[]).map((o) => String(o.id));
  const top = String(first.pick.context.secondary_id);
  // Only a character attached to the top pick is battle-shocked: the group counts (group_battle_shocked).
  const bc = 'U_BLADE_CHAMPION_C';
  s.units[bc].attached_to = top;
  s.units[top].attachment_data = { attached_characters: [bc] };
  s.units[bc].flags = { ...(s.units[bc].flags ?? {}), battle_shocked: true };
  const grp = ask(s, 'movement_phase_end');
  const g = String(grp.pick.context?.secondary_id ?? '');
  assert.ok(grp.pick.use === true && g !== top && g !== bc, `the top pick's attached character is battle-shocked: skipped (${top} -> ${g})`);
  delete s.units[bc].attached_to;
  s.units[top].attachment_data = { attached_characters: [] };
  s.units[bc].flags.battle_shocked = false;
  s.units[top].flags = { ...(s.units[top].flags ?? {}), battle_shocked: true };
  const second = ask(s, 'movement_phase_end');
  const next = String(second.pick.context?.secondary_id ?? '');
  assert.ok(second.pick.use === true && next !== '' && next !== top, `a battle-shocked top pick is skipped: ${top} -> ${next}`);
  const rest = opts.filter((id) => id !== top);
  assert.equal(pts(s, next), Math.max(...rest.map((id) => pts(s, id))), 'the next-highest non-shocked option');
  // Every option shocked: no pick; the rule offer is not a paid stratagem, so the window is declined.
  for (const id of opts) {
    s.units[id].flags = { ...(s.units[id].flags ?? {}), battle_shocked: true };
  }
  const none = ask(s, 'movement_phase_end');
  assert.ok(none.offers.length === 1, 'still offered (the engine offers any target within 12")');
  assert.equal(none.pick.use, false, `all options battle-shocked: declined ${JSON.stringify(none.pick)}`);
});

test('Visions of Violence: the AI uses it only when the psyker (or its attached group) is engaged', () => {
  const s = reload();
  setTurn(s, 2, 1, PHASE_FIGHT);
  placeUnit(s, 'U_WEIRDBOY_A', 40.0, 30.0);
  const far = ask(s, Det.WINDOW_FIGHT_START);
  assert.ok(far.offers.length === 1 && far.offers[0].stratagem_id === Det.RULE_VISIONS, `the engine offers VISIONS OF VIOLENCE ${JSON.stringify(far.offers.map((o) => o.stratagem_id))}`);
  assert.equal(far.pick.use, false, `not engaged: declined ${JSON.stringify(far.pick)}`);
  // Engaged: an enemy model in base contact.
  const w = s.units.U_WEIRDBOY_A.models[0].position;
  const cg = s.units.U_CUSTODIAN_GUARD_D.models;
  for (let i = 0; i < cg.length; i++) cg[i].position = { x: w.x + (i === 0 ? 1.2 * PX : 30 * PX + i * 2 * PX), y: w.y };
  const near = ask(s, Det.WINDOW_FIGHT_START);
  assert.equal(near.pick.use, true, `engaged: used ${JSON.stringify(near.pick)}`);
  assert.equal(near.pick.stratagem_id, Det.RULE_VISIONS);
  assert.equal(near.pick.target_unit_id, 'U_WEIRDBOY_A');
});

test('Visions of Violence: an engaged bodyguard counts for its attached Weirdboy (attached_group_ids)', () => {
  const s = reload();
  setTurn(s, 2, 1, PHASE_FIGHT);
  placeUnit(s, 'U_WEIRDBOY_A', 40.0, 30.0);
  placeUnit(s, 'U_KOMMANDOS_A', 50.0, 4.0);
  s.units.U_WEIRDBOY_A.attached_to = 'U_KOMMANDOS_A';
  s.units.U_KOMMANDOS_A.attachment_data = { attached_characters: ['U_WEIRDBOY_A'] };
  const before = ask(s, Det.WINDOW_FIGHT_START);
  assert.equal(before.pick.use ?? false, false, `group not engaged: declined ${JSON.stringify(before.pick)}`);
  const k = s.units.U_KOMMANDOS_A.models[0].position;
  const cg = s.units.U_CUSTODIAN_GUARD_D.models;
  for (let i = 0; i < cg.length; i++) cg[i].position = { x: k.x, y: k.y + (i === 0 ? 1.2 * PX : 20 * PX + i * 2 * PX) };
  const after = ask(s, Det.WINDOW_FIGHT_START);
  assert.ok(after.offers.length === 1, `offered ${JSON.stringify(after.offers.map((o) => o.stratagem_id))}`);
  assert.equal(after.pick.use, true, `the Kommandos are engaged: used on the Weirdboy ${JSON.stringify(after.pick)}`);
  assert.equal(after.pick.target_unit_id, 'U_WEIRDBOY_A');
});
