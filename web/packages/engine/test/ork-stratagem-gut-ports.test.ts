// Checklist 3.2: the stratagem-layer asserts of the Ork codex GUT tests
// (40k/tests/test_ork_codex_*.gd), ported against the same fixture save
// (tests/saves/ork11e_orks_active.w40ksave, loaded with the TS load path)
// through the TS stratagem framework (get_window_offers, can_use_stratagem,
// use_stratagem, on_phase_end) with the Ork stratagem hooks registered.
//
// Ported: the offer / gate / CP / flag / expiry asserts. Not ported here
// (owned by the phase sessions, they drive PhaseManager / execute_action /
// the attack resolvers): the phase hooks that open the windows (SELECT_FIGHTER,
// SELECT_SHOOTER, CONFIRM_UNIT_MOVE …), "activation resumed", the melee / ranged
// A/B dice through RulesEngine, the follow-up executors and the AI deciders.
// GUT `_fresh_fight()` (Command -> Fight transition) is replaced by setting
// meta.phase and resetting usage / CP as its `_reset_usage` does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { applyStateChanges } from '../src/core/index.ts';
import { Tx } from '../src/core/tx.ts';
import { canUseStratagem, getFactionStratagemsForPlayer, getReactiveStratagemsForShooting, getWindowOffers, loadAllFactionStratagemsDiffs, onPhaseEnd, onTurnStart, useStratagem } from '../src/stratagems/index.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { DATA, makeCtx } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { loadoutCtx } from './support/targeting-deps.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { SHOOTING_REACTIVE_GROUP } from '../src/codex/orks/stratagems/index.ts';

const PHASE_FIGHT = 10;
const SAVES = new URL('../../../../40k/tests/saves/', import.meta.url);

function fixture(name: string): Obj {
  const r = loadSave(readFileSync(new URL(`${name}.w40ksave`, SAVES)), { codec: nodeGzipCodec });
  assert.ok(r.ok, `load ${name}`);
  return r.state as unknown as Obj;
}

function setup(name = 'ork11e_orks_active'): { ctx: ReturnType<typeof makeCtx>; state: Obj } {
  const state = fixture(name);
  const ctx = makeCtx({ codex: registerCodexModules(), data: { ...DATA, loadout: loadoutCtx() }, seeds: new SeedSource({ testModeSeed: 7, counter: 0 }) });
  return { ctx, state };
}

/** GUT _set_detachment: factions[p].detachment + load_faction_stratagems_for_player. */
function setDetachment(ctx: ReturnType<typeof makeCtx>, state: Obj, player: number, det: string): void {
  state.factions[String(player)].detachment = det;
  applyStateChanges(state, loadAllFactionStratagemsDiffs(ctx, state));
}

function sid(ctx: ReturnType<typeof makeCtx>, state: Obj, player: number, csv: string): string {
  for (const s of getFactionStratagemsForPlayer(ctx, state, player)) if (String(s.csv_id ?? '') === csv) return String(s.id);
  return '';
}

/** GUT _fresh_fight / _reset_usage: Fight phase, no usage, 6 CP each. */
function freshFight(state: Obj, cp = 6): void {
  state.meta.phase = PHASE_FIGHT;
  state.stratagem_manager = { ...(state.stratagem_manager ?? {}), usage_history: { '1': [], '2': [] }, active_effects: [] };
  state.players['1'].cp = cp;
  state.players['2'].cp = cp;
}

const offerIds = (offers: Obj[]): string[] => offers.map((o) => String(o.stratagem_id ?? ''));
const offerTargets = (offers: Obj[], id: string): string[] => {
  for (const o of offers) if (String(o.stratagem_id ?? '') === id) return (o.targets ?? []).map((t: Obj) => String(t.unit_id ?? ''));
  return [];
};
const flags = (state: Obj, uid: string): Obj => {
  const u = state.units[uid];
  if (u.flags === undefined) u.flags = {};
  return u.flags;
};
const cp = (state: Obj, p: number): number => Number(state.players[String(p)].cp);

function use(ctx: ReturnType<typeof makeCtx>, state: Obj, player: number, id: string, target: string, context: Obj): Obj {
  const tx = new Tx(state);
  const r = useStratagem(ctx, state, tx, player, id, target, context) as unknown as Obj;
  return r;
}

function phaseEnd(ctx: ReturnType<typeof makeCtx>, state: Obj): void {
  onPhaseEnd(ctx, state, new Tx(state), PHASE_FIGHT);
}

test("GUT test_ork_codex_fight B: MOW 'EM DOWN gates, use, expiry", () => {
  const { ctx, state } = setup();
  setDetachment(ctx, state, 1, 'War Horde');
  const id = sid(ctx, state, 1, 'mow-em-down-war-horde');
  assert.ok(id !== '', "MOW 'EM DOWN loaded (War Horde)");
  freshFight(state);
  const bw = 'U_BATTLEWAGON_A';
  const wctx = { phase: 'fight', unit_id: bw };
  let offers = getWindowOffers(ctx, state, 1, 'unit_selected_to_fight', wctx) as Obj[];
  assert.ok(!offerIds(offers).includes(id), 'not offered: Battlewagon has not made a charge move');
  flags(state, bw).charged_this_turn = true;
  offers = getWindowOffers(ctx, state, 1, 'unit_selected_to_fight', wctx) as Obj[];
  assert.deepEqual(offerTargets(offers, id), [bw], 'offered: charged ORKS VEHICLE selected to fight');
  flags(state, 'U_DEFF_DREAD_A').charged_this_turn = true;
  assert.ok(!offerIds(getWindowOffers(ctx, state, 1, 'unit_selected_to_fight', { unit_id: 'U_DEFF_DREAD_A' }) as Obj[]).includes(id), 'not offered: WALKER (Deff Dread) even if charged');
  flags(state, 'U_BOYZ_B').charged_this_turn = true;
  assert.ok(!offerIds(getWindowOffers(ctx, state, 1, 'unit_selected_to_fight', { unit_id: 'U_BOYZ_B' }) as Obj[]).includes(id), 'not offered: non-VEHICLE (Boyz)');
  assert.ok(!offerIds(getWindowOffers(ctx, state, 1, 'unit_selected_to_shoot', wctx) as Obj[]).includes(id), 'not offered: in another window');
  assert.deepEqual(getWindowOffers(ctx, state, 2, 'unit_selected_to_fight', wctx), [], 'not offered to P2');
  let r = canUseStratagem(ctx, state, 1, id, bw);
  assert.ok(!r.can_use && String(r.reason).includes('Offered automatically'), `S panel refused: ${r.reason}`);
  r = canUseStratagem(ctx, state, 1, id, 'U_TRUKK_A', { window_id: 'unit_selected_to_fight', unit_id: bw });
  assert.ok(!r.can_use, 'must target the unit selected to fight');
  const cp0 = cp(state, 1);
  const res = use(ctx, state, 1, id, bw, { window_id: 'unit_selected_to_fight', unit_id: bw, phase: 'fight' });
  assert.ok(res.success, `USE succeeds: ${res.error}`);
  assert.equal(cp(state, 1), cp0 - 1, 'CP -1');
  assert.equal(flags(state, bw).ork11e_mow_em_down, true, 'flag ork11e_mow_em_down on the Battlewagon');
  phaseEnd(ctx, state);
  assert.ok(!Object.hasOwn(flags(state, bw), 'ork11e_mow_em_down'), 'expiry: cleared at end of phase');
});

test('GUT test_ork_codex_fight C: UNBRIDLED CARNAGE gates, use on the Attached unit, expiry', () => {
  const { ctx, state } = setup();
  setDetachment(ctx, state, 1, 'Green Tide');
  const id = sid(ctx, state, 1, 'unbridled-carnage-green-tide');
  assert.ok(id !== '', 'UNBRIDLED CARNAGE loaded (Green Tide)');
  freshFight(state);
  const wctx = { phase: 'fight', unit_id: 'U_BOYZ_B' };
  assert.ok(!offerIds(getWindowOffers(ctx, state, 1, 'unit_selected_to_fight', wctx) as Obj[]).includes(id), 'not offered: Boyz did not charge');
  flags(state, 'U_BOYZ_B').charged_this_turn = true;
  assert.deepEqual(offerTargets(getWindowOffers(ctx, state, 1, 'unit_selected_to_fight', wctx) as Obj[], id), ['U_BOYZ_B'], 'offered: BOYZ unit that charged');
  flags(state, 'U_NOBZ_A').charged_this_turn = true;
  assert.ok(!offerIds(getWindowOffers(ctx, state, 1, 'unit_selected_to_fight', { unit_id: 'U_NOBZ_A' }) as Obj[]).includes(id), 'not offered: NOBZ (no BOYZ keyword)');
  flags(state, 'U_BEAST_SNAGGA_BOYZ_A').charged_this_turn = true;
  assert.ok(!offerIds(getWindowOffers(ctx, state, 1, 'unit_selected_to_fight', { unit_id: 'U_BEAST_SNAGGA_BOYZ_A' }) as Obj[]).includes(id), 'not offered: BEAST SNAGGA BOYZ (keyword is not BOYZ)');
  const cp0 = cp(state, 1);
  const res = use(ctx, state, 1, id, 'U_BOYZ_B', { window_id: 'unit_selected_to_fight', unit_id: 'U_BOYZ_B', phase: 'fight' });
  assert.ok(res.success, `USE succeeds: ${res.error}`);
  assert.equal(cp(state, 1), cp0 - 1, 'CP -1');
  assert.equal(flags(state, 'U_BOYZ_B').ork11e_plus_attacks_melee, 1, '+1 A flag on the Boyz');
  assert.equal(flags(state, 'U_WARBOSS_A').ork11e_plus_attacks_melee, 1, '+1 A flag on the attached Warboss (one unit)');
  phaseEnd(ctx, state);
  assert.ok(!Object.hasOwn(flags(state, 'U_BOYZ_B'), 'ork11e_plus_attacks_melee') && !Object.hasOwn(flags(state, 'U_WARBOSS_A'), 'ork11e_plus_attacks_melee'), 'expiry: +1 A cleared (Boyz + Warboss)');
});

test('GUT test_ork_codex_fight D: ARMED TO DA TEEF offers, re-roll scope, no downgrade, clear', () => {
  const { ctx, state } = setup();
  setDetachment(ctx, state, 1, 'Bully Boyz');
  const id = sid(ctx, state, 1, 'armed-to-da-teef-bully-boyz');
  assert.ok(id !== '', 'ARMED TO DA TEEF loaded (Bully Boyz)');
  freshFight(state);
  assert.deepEqual(offerTargets(getWindowOffers(ctx, state, 1, 'unit_selected_to_fight', { unit_id: 'U_NOBZ_A' }) as Obj[], id), ['U_NOBZ_A'], 'fight window: offered on Nobz');
  assert.deepEqual(offerTargets(getWindowOffers(ctx, state, 1, 'unit_selected_to_fight', { unit_id: 'U_MEGANOBZ_A' }) as Obj[], id), ['U_MEGANOBZ_A'], 'fight window: offered on Meganobz');
  assert.ok(!offerIds(getWindowOffers(ctx, state, 1, 'unit_selected_to_fight', { unit_id: 'U_BOYZ_B' }) as Obj[]).includes(id), 'fight window: not offered on Boyz');
  assert.ok(!offerIds(getWindowOffers(ctx, state, 1, 'enemy_targets_unit_fight', { attacker_unit_id: 'U_CUSTODIAN_GUARD_B', target_unit_ids: ['U_NOBZ_A'] }) as Obj[]).includes(id), 'not offered in enemy_targets_unit_fight');
  state.meta.active_player = 2;
  assert.deepEqual(offerTargets(getWindowOffers(ctx, state, 1, 'unit_selected_to_fight', { unit_id: 'U_NOBZ_A' }) as Obj[], id), ['U_NOBZ_A'], "fight window in the opponent's turn: offered");
  state.meta.active_player = 1;

  const cp0 = cp(state, 1);
  let res = use(ctx, state, 1, id, 'U_NOBZ_A', { window_id: 'unit_selected_to_fight', unit_id: 'U_NOBZ_A', phase: 'fight' });
  assert.ok(res.success, `USE (fight) succeeds: ${res.error}`);
  assert.equal(cp(state, 1), cp0 - 1, 'CP -1');
  assert.equal(flags(state, 'U_NOBZ_A').effect_reroll_hits, 'ones', 'not riled up: re-roll hit rolls of 1');
  phaseEnd(ctx, state);
  assert.ok(!Object.hasOwn(flags(state, 'U_NOBZ_A'), 'effect_reroll_hits') && !Object.hasOwn(flags(state, 'U_NOBZ_A'), 'ork11e_armed_to_da_teef'), 'expiry: re-roll + marker cleared');

  freshFight(state);
  flags(state, 'U_MEGANOBZ_A').waaagh_active = true;
  res = use(ctx, state, 1, id, 'U_MEGANOBZ_A', { window_id: 'unit_selected_to_fight', unit_id: 'U_MEGANOBZ_A', phase: 'fight' });
  assert.ok(res.success);
  assert.equal(flags(state, 'U_MEGANOBZ_A').effect_reroll_hits, 'all', 'riled up: re-roll ALL hit rolls');
  phaseEnd(ctx, state);

  freshFight(state);
  flags(state, 'U_NOBZ_A').effect_reroll_hits = 'failed';
  res = use(ctx, state, 1, id, 'U_NOBZ_A', { window_id: 'unit_selected_to_fight', unit_id: 'U_NOBZ_A', phase: 'fight' });
  assert.ok(res.success);
  assert.equal(flags(state, 'U_NOBZ_A').effect_reroll_hits, 'failed', "existing 'failed' re-roll kept (not downgraded to 'ones')");
  phaseEnd(ctx, state);
  assert.equal(flags(state, 'U_NOBZ_A').effect_reroll_hits, 'failed', "clear() leaves the other source's re-roll alone");
});

test('GUT test_ork_codex_fight G: Fight On Death target gates (TATD / CRAZED RAMPAGE / OINB), no CP', () => {
  const { ctx, state } = setup();
  setDetachment(ctx, state, 1, 'Bully Boyz');
  const tatd = sid(ctx, state, 1, 'too-arrogant-to-die-bully-boyz');
  assert.ok(tatd !== '', 'TOO ARROGANT TO DIE loaded (Bully Boyz)');
  freshFight(state);
  const wctx = { attacker_unit_id: 'U_CUSTODIAN_GUARD_B', target_unit_ids: ['U_NOBZ_A', 'U_BOYZ_B', 'U_MEGANOBZ_A'] };
  let t = offerTargets(getWindowOffers(ctx, state, 1, 'enemy_targets_unit_fight', wctx) as Obj[], tatd);
  assert.ok(t.includes('U_NOBZ_A') && t.includes('U_MEGANOBZ_A') && !t.includes('U_BOYZ_B'), `TATD: Nobz + Meganobz offered, Boyz not: ${t}`);
  assert.ok(!offerIds(getWindowOffers(ctx, state, 1, 'unit_selected_to_fight', { unit_id: 'U_NOBZ_A' }) as Obj[]).includes(tatd), 'TATD: not offered outside enemy_targets_unit_fight');
  assert.deepEqual(getWindowOffers(ctx, state, 2, 'enemy_targets_unit_fight', wctx), [], "TATD: not offered to the attacker's player");
  setDetachment(ctx, state, 1, 'Dread Mob');
  const cr = sid(ctx, state, 1, 'crazed-rampage-dread-mob');
  const crCtx = (ids: string[]): Obj => ({ attacker_unit_id: 'U_PROSECUTORS_A', target_unit_ids: ids });
  t = offerTargets(getWindowOffers(ctx, state, 1, 'enemy_targets_unit_fight', crCtx(['U_DEFF_DREAD_A', 'U_KILLA_KANS_A', 'U_BATTLEWAGON_A'])) as Obj[], cr);
  assert.ok(t.includes('U_DEFF_DREAD_A') && t.includes('U_KILLA_KANS_A') && !t.includes('U_BATTLEWAGON_A'), `CRAZED RAMPAGE: ORKS WALKERs offered, Battlewagon not: ${t}`);
  const kw: string[] = state.units.U_DEFF_DREAD_A.meta.keywords;
  kw.push('TITANIC');
  assert.ok(!offerTargets(getWindowOffers(ctx, state, 1, 'enemy_targets_unit_fight', crCtx(['U_DEFF_DREAD_A'])) as Obj[], cr).includes('U_DEFF_DREAD_A'), 'CRAZED RAMPAGE: TITANIC excluded');
  setDetachment(ctx, state, 1, 'War Horde');
  const oinb = sid(ctx, state, 1, 'orks-is-never-beaten-war-horde');
  assert.ok(!offerTargets(getWindowOffers(ctx, state, 1, 'enemy_targets_unit_fight', crCtx(['U_DEFF_DREAD_A'])) as Obj[], oinb).includes('U_DEFF_DREAD_A'), 'ORKS IS NEVER BEATEN: TITANIC excluded');
  kw.splice(kw.indexOf('TITANIC'), 1);
  assert.ok(offerTargets(getWindowOffers(ctx, state, 1, 'enemy_targets_unit_fight', crCtx(['U_DEFF_DREAD_A'])) as Obj[], oinb).includes('U_DEFF_DREAD_A'), 'ORKS IS NEVER BEATEN: any ORKS unit (Deff Dread)');
  state.players['1'].cp = 0;
  assert.deepEqual(getWindowOffers(ctx, state, 1, 'enemy_targets_unit_fight', wctx), [], 'no offers with 0 CP');
});

test('GUT test_ork_codex_shooting_reactive B: enemy_targets_unit_shooting offers + gates (HULKING BRUTES, SPEEDIEST FREEKS, GROT SHIELDS)', () => {
  const { ctx, state } = setup('ork11e_orks_reactive');
  assert.equal(Number(state.meta.active_player), 1, 'P1 Custodes active');
  state.meta.phase = 8;
  state.stratagem_manager = { ...(state.stratagem_manager ?? {}), usage_history: { '1': [], '2': [] }, active_effects: [] };
  const offerFor = (rows: Obj[], id: string): Obj | null => rows.find((r) => String(r.stratagem?.id ?? '') === id) ?? null;
  const att = { attacker_unit_id: 'U_CUSTODIAN_GUARD_C' };
  const reactive = (ids: string[]): Obj[] => getReactiveStratagemsForShooting(ctx, state, 2, ids, att) as unknown as Obj[];

  setDetachment(ctx, state, 2, 'Bully Boyz');
  const hb = sid(ctx, state, 2, 'hulking-brutes-bully-boyz');
  assert.ok(hb !== '', 'HULKING BRUTES loaded for P2');
  const e = offerFor(reactive(['U_NOBZ_A']), hb);
  assert.ok(e !== null && JSON.stringify(e.eligible_units) === JSON.stringify(['U_NOBZ_A']), 'HB offered when the enemy targets the Nobz');
  const t0 = e!.offer.targets[0];
  assert.ok((t0.variants ?? []).length === 1 && Number(t0.variants[0].cp_cost) === 2, `HB offer carries the +1CP upgrade variant (2 CP): ${JSON.stringify(t0)}`);
  assert.ok(offerFor(reactive(['U_MEGANOBZ_A']), hb) !== null, 'HB offered on MEGANOBZ too');
  assert.ok(offerFor(reactive(['U_BOYZ_B']), hb) === null, 'HB not offered on BOYZ (not MEGANOBZ/NOBZ)');
  let r = canUseStratagem(ctx, state, 2, hb, 'U_NOBZ_A');
  assert.ok(!r.can_use && String(r.reason).includes('Offered automatically'), `HB outside its window: ${r.reason}`);
  r = canUseStratagem(ctx, state, 2, hb, 'U_NOBZ_A', { window_id: 'enemy_has_shot', attacker_unit_id: 'U_CUSTODIAN_GUARD_C' });
  assert.ok(!r.can_use, 'HB in the wrong window -> refused');
  r = canUseStratagem(ctx, state, 2, hb, 'U_MEGANOBZ_A', { window_id: 'enemy_targets_unit_shooting', target_unit_ids: ['U_NOBZ_A'], attacker_unit_id: 'U_CUSTODIAN_GUARD_C' });
  assert.ok(!r.can_use, 'HB must target the targeted unit');
  state.players['2'].cp = 1;
  const cheap = offerFor(reactive(['U_NOBZ_A']), hb);
  assert.ok(cheap !== null && (cheap.offer.targets[0].variants ?? []).length === 0, '1 CP: base offered, unaffordable upgrade dropped');
  state.players['2'].cp = 6;

  setDetachment(ctx, state, 2, 'Kult of Speed');
  const sf = sid(ctx, state, 2, 'speediest-freeks-kult-of-speed');
  assert.ok(sf !== '', 'SPEEDIEST FREEKS loaded');
  assert.ok(offerFor(reactive(['U_WARBIKERS_A']), sf) !== null, 'SF offered on Warbikers (SPEED FREEKS)');
  assert.ok(offerFor(reactive(['U_BOYZ_B']), sf) === null, 'SF not offered on Boyz');
  assert.ok(offerFor(reactive(['U_TRUKK_A']), sf) !== null, 'SF offered on the Trukk (SPEED FREEKS per the codex)');

  setDetachment(ctx, state, 2, 'Runt Swarm');
  const gsid = sid(ctx, state, 2, 'grot-shields-runt-swarm');
  assert.ok(gsid !== '', 'GROT SHIELDS loaded');
  const g1 = offerFor(reactive(['U_FLASH_GITZ_A']), gsid);
  assert.ok(g1 !== null && g1.eligible_units.includes('U_GRETCHIN_C'), 'GS: Gretchin within 3" of the targeted Flash Gitz offered');
  assert.ok(!(g1!.offer.targets as Obj[]).some((t) => Object.hasOwn(t, 'secondary')), 'GS: one shieldable unit -> no secondary pick');
  const g2 = offerFor(reactive(['U_FLASH_GITZ_A', 'U_TANKBUSTAS_A']), gsid);
  const secOpts = ((g2?.offer.targets as Obj[]) ?? []).filter((t) => t.unit_id === 'U_GRETCHIN_C' && t.secondary).flatMap((t) => t.secondary.options.map((o: Obj) => String(o.id)));
  assert.ok(secOpts.includes('U_FLASH_GITZ_A') && secOpts.includes('U_TANKBUSTAS_A'), `GS: two targeted Ork units within 3" -> secondary unit pick: ${secOpts}`);
  assert.ok(offerFor(reactive(['U_GRETCHIN_C']), gsid) === null, 'GS: not offered when only GRETCHIN are targeted');
  assert.ok(offerFor(reactive(['U_DEFF_DREAD_A']), gsid) === null, 'GS: not offered for a non-INFANTRY Ork unit');
  const two = { window_id: 'enemy_targets_unit_shooting', target_unit_ids: ['U_FLASH_GITZ_A', 'U_TANKBUSTAS_A'], attacker_unit_id: 'U_CUSTODIAN_GUARD_C' };
  assert.ok(canUseStratagem(ctx, state, 2, gsid, 'U_GRETCHIN_C', { ...two, secondary_id: 'U_TANKBUSTAS_A' }).can_use, 'GS: with a secondary pick allowed');
  assert.ok(!canUseStratagem(ctx, state, 2, gsid, 'U_GRETCHIN_C', { ...two, secondary_id: 'U_BOYZ_B' }).can_use, 'GS: a pick that is not a targeted unit within 3" refused');
  const strat = getFactionStratagemsForPlayer(ctx, state, 2).find((s) => s.id === gsid)!;
  const noPick = SHOOTING_REACTIVE_GROUP.apply!({ ctx, state }, strat, 'U_GRETCHIN_C', { target_unit_ids: ['U_FLASH_GITZ_A', 'U_TANKBUSTAS_A'], attacker_unit_id: 'U_CUSTODIAN_GUARD_C' }) as Obj[];
  const shielded = noPick.filter((d) => String(d.path).endsWith('.flags.ork11e_grot_shields')).map((d) => String(d.path).split('.')[1]);
  assert.deepEqual([...new Set(shielded)].slice(0, 1), ['U_TANKBUSTAS_A'], 'GS: no pick (reactive AI) -> the most valuable candidate is shielded');
  r = canUseStratagem(ctx, state, 1, gsid, 'U_GRETCHIN_C', { window_id: 'enemy_targets_unit_shooting', target_unit_ids: ['U_FLASH_GITZ_A'], attacker_unit_id: 'U_CUSTODIAN_GUARD_C' });
  assert.ok(!r.can_use, 'GS: not usable by the active player');
});

test('GUT test_ork_codex_movement L: DREAD POWER (S panel): phase gate, targets, riled-up grants, expiry at your next turn', () => {
  const { ctx, state } = setup('ork11e_orks_active');
  setDetachment(ctx, state, 1, 'Dread Mob');
  const id = sid(ctx, state, 1, 'dread-power-dread-mob');
  assert.ok(id !== '', 'DREAD POWER loaded (Dread Mob)');
  state.stratagem_manager = { ...(state.stratagem_manager ?? {}), usage_history: { '1': [], '2': [] }, active_effects: [] };
  state.meta.active_player = 1;
  state.meta.phase = 6;
  let r = canUseStratagem(ctx, state, 1, id);
  assert.ok(!r.can_use, `not usable in the Command phase: ${r.reason}`);
  state.meta.phase = 7;
  r = canUseStratagem(ctx, state, 1, id);
  assert.ok(r.can_use, `S panel probe (no target) ok in your Movement phase: ${r.reason}`);
  assert.ok(canUseStratagem(ctx, state, 1, id, 'U_DEFF_DREAD_A').can_use, 'target: Deff Dread ok');
  assert.ok(!canUseStratagem(ctx, state, 1, id, 'U_BATTLEWAGON_A').can_use, 'target: Battlewagon refused (not WALKER)');
  assert.ok(!canUseStratagem(ctx, state, 2, id, 'U_DEFF_DREAD_A').can_use, 'not usable by the opponent');
  const cp0 = cp(state, 1);
  const res = use(ctx, state, 1, id, 'U_DEFF_DREAD_A', {});
  assert.ok(res.success && cp(state, 1) === cp0 - 1, `USE_STRATAGEM succeeds, CP -1: ${res.error}`);
  const f = flags(state, 'U_DEFF_DREAD_A');
  assert.ok(f.waaagh_active === true || f.ork11e_riled_up === true, 'riled up (Common.is_riled_up)');
  assert.ok(f.effect_invuln === 5 && f.effect_invuln_source === 'Dread Power', '5+ invulnerable save');
  assert.ok(f.effect_advance_and_charge === true && f.effect_advance_and_shoot === true, 'advance and charge + ranged [ASSAULT]');
  assert.equal(f.waaagh_active, true, "Waaagh! state flag for the engine's Waaagh! consumers");
  const eff = (state.stratagem_manager.active_effects as Obj[]).filter((e) => String(e.stratagem_id) === id);
  assert.ok(eff.length === 1 && String(eff[0].expires) === 'next_own_command_phase', `lasts until the start of your next Command phase: ${JSON.stringify(eff)}`);
  onPhaseEnd(ctx, state, new Tx(state), 7);
  onTurnStart(ctx, state, new Tx(state), 2);
  assert.ok(flags(state, 'U_DEFF_DREAD_A').ork11e_riled_up === true && flags(state, 'U_DEFF_DREAD_A').effect_invuln === 5, "still riled up in the opponent's turn");
  onTurnStart(ctx, state, new Tx(state), 1);
  const g = flags(state, 'U_DEFF_DREAD_A');
  assert.ok(!g.ork11e_riled_up && !Object.hasOwn(g, 'effect_invuln') && !g.waaagh_active, `cleared at the start of your next turn: ${JSON.stringify(g)}`);
});
