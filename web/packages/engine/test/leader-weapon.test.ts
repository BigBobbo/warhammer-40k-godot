// LEADER-WEAPON (.llm/defect-fix-plan.md): an attached character's weapon that shares its name with one of the unit's is
// rolled with the character's own characteristics. 02.04 WEAPONS and 04.01: "For each model in the attacking unit, select
// which weapons that model will make attacks with." Every test also plays the copied behaviour (the profile without the id).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { engineContextFor } from '../src/replay/index.ts';
import { dispatch } from '../src/core/pipeline.ts';
import { cloneValue } from '../src/core/diff.ts';
import { SeedSource } from '../src/rng/index.ts';
import { FIXED_DEFECT_IDS, godotDefectsWithout } from '../src/engine/defects.ts';
import { planBulkAssign, previewEnv } from '../src/preview/shooting.ts';
import { getUnitWeapons } from '../src/data/loadout/index.ts';
import { getWeaponProfile } from '../src/weapons/catalog.ts';
import { buildSnapAssignments11e } from '../src/attack/overwatch.ts';
import { createAttackEnv } from '../src/attack/env.ts';
import { fightGame } from './support/fight-harness.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- state JSON
type Obj = { [k: string]: any };
const rules = (fixed: boolean): Obj => ({ fixed: FIXED_DEFECT_IDS.filter((id) => fixed || id !== 'LEADER-WEAPON') });
const rolls = (dice: Obj[] | undefined, context: string): string[] => (dice ?? []).filter((d) => String(d.context).startsWith(context)).map((d) => `${(d.rolls_raw as unknown[]).length} at ${d.threshold}`);

// ── melee ──
const W = { name: 'Kustom Choppa', type: 'Melee', range: 'Melee', attacks: '3', weapon_skill: '3', strength: '4', ap: '0', damage: '1', special_rules: '' };
const BOSS = { ...W, attacks: '6', weapon_skill: '2', strength: '9', ap: '-3', damage: '3' };
const unit = (id: string, owner: number, at: [number, number], weapons: Obj[], more: Obj = {}): Obj => ({ id, owner, status: 2, flags: {}, attached_to: null, attachment_data: { attached_characters: [] }, meta: { name: id, keywords: ['INFANTRY'], stats: { move: 6, toughness: 5, save: 5, wounds: 4 }, weapons },
  models: [{ id: 'm1', alive: true, wounds: 4, current_wounds: 4, base_mm: 32, base_type: 'circular', position: { x: at[0], y: at[1] } }], ...more });

for (const fixed of [false, true]) {
  test(`melee, ${fixed ? 'fixed (new games)' : 'copied'}: the leader's Kustom Choppa rolls ${fixed ? "its own" : "the unit's"} attacks, WS and Strength`, () => {
    const g = fightGame({ BOYZ: unit('BOYZ', 1, [400, 400], [W], { attachment_data: { attached_characters: ['WB'] } }), WB: unit('WB', 1, [400, 470], [BOSS], { attached_to: 'BOYZ' }), X: unit('X', 2, [462, 435], [W]) }, { activePlayer: 1, battleRound: 2 });
    (g.state.meta as Obj).rules_profile = rules(fixed);
    (g.ctx.settings as Obj).godotDefects = godotDefectsWithout(...(rules(fixed).fixed as never[]));
    g.live((rt) => { rt.L.active_fighter_id = 'BOYZ'; });
    const exec = (a: Obj): Obj => g.exec(a as never);
    assert.ok(exec({ type: 'ASSIGN_ATTACKS', unit_id: 'WB', target_id: 'X', weapon_id: 'kustom_choppa_melee', attacking_models: ['0'], player: 1 }).success);
    assert.ok(exec({ type: 'CONFIRM_AND_RESOLVE_ATTACKS', player: 1 }).success);
    const hit = exec({ type: 'ROLL_DICE', player: 1 });
    assert.deepEqual(rolls(hit.dice, 'hit_roll'), [fixed ? '6 at 2+' : '3 at 3+']);
    const wound: Obj = exec({ type: 'CONTINUE_TO_WOUNDS', player: 1 });
    assert.ok(wound.success, wound.error);
    const wounds = (g.fp().dice_log as unknown as Obj[]).filter((d) => d.context === 'wound_roll_melee').map((d) => d.threshold);
    assert.deepEqual(wounds, [fixed ? '3+' : '5+']); // S9 or S4 against T5
  });
}

// ── shooting: the recorded Shooting phase of g70, its Warbikers led by a boss with a better Dual Dakkagun ──
const D = JSON.parse(gunzipSync(readFileSync(new URL('fixtures/g70-busta-out-of-reach-seq145.json.gz', import.meta.url))).toString()) as Obj;
const BIKERS = 'U_WARBIKERS_B';
const X = 'U_ALLARUS_CUSTODIANS_A';
const DAKKA = 'dual_dakkagun_ranged';
const OWN = `BOSS~${DAKKA}`;

function game(fixed: boolean): { ctx: ReturnType<typeof engineContextFor>; state: Obj; send: (type: string, payload?: Obj) => Obj } {
  const state = cloneValue(D.before.state) as Obj;
  state.meta.rules_profile = rules(fixed);
  state.board.terrain_features = [];
  state.players['2'].cp = 0;
  const gun = (state.units[BIKERS].meta.weapons as Obj[]).find((w) => w.name === 'Dual Dakkagun')!;
  const boss = cloneValue(state.units[BIKERS]) as Obj;
  Object.assign(boss, { id: 'BOSS', attached_to: BIKERS });
  boss.meta.weapons = [{ ...gun, attacks: '9', ballistic_skill: '2', strength: '10' }];
  boss.models = [{ ...boss.models.find((m: Obj) => m.id === 'm2'), id: 'm1' }];
  state.units.BOSS = boss;
  state.units[BIKERS].attachment_data = { attached_characters: ['BOSS'] };
  const places: { [id: string]: [number, number][] } = { [BIKERS]: [[20, 20], [23, 20], [26, 20]], BOSS: [[29, 20]], [X]: [[18, 10], [21, 10]] };
  for (const u of Object.values(state.units) as Obj[]) {
    const p = places[u.id];
    if (!p) u.status = 0;
    u.models.forEach((m: Obj, i: number) => { m.alive = Boolean(p?.[i]); m.position = p?.[i] ? { x: p[i]![0] * 40, y: p[i]![1] * 40 } : null; });
  }
  const ctx = engineContextFor({ initialState: cloneValue(state) } as never, { seeds: new SeedSource({ testModeSeed: 4070, counter: 0 }) } as never);
  ctx.windowDecider = { decide: () => ({ use: false }) } as never;
  return { ctx, state, send: (type, payload) => dispatch(ctx, state as never, { type, actor_unit_id: BIKERS, ...(payload ? { payload } : {}) } as never) as Obj };
}
const carried = (g: ReturnType<typeof game>): { [m: string]: string[] } => getUnitWeapons(BIKERS, g.state, previewEnv(g.ctx, g.state).loadout);
const at = (weapon_id: string, ...model_ids: string[]): Obj => ({ weapon_id, target_unit_id: X, model_ids });

test("shooting, copied: the boss's gun is the unit's id and rolls the unit's profile", () => {
  const g = game(false);
  assert.ok(carried(g)['BOSS:m1']!.includes(DAKKA));
  assert.equal(getWeaponProfile(DAKKA, g.state, {}, BIKERS).strength, Number(g.state.units[BIKERS].meta.weapons.find((w: Obj) => w.name === 'Dual Dakkagun').strength), "the unit's Strength, not the boss's 10");
});

test('shooting, fixed: an id and a profile of its own, in SHOOT, one click at a time, the previews, "All → target" and Overwatch', () => {
  const g = game(true);
  assert.ok(carried(g)['BOSS:m1']!.includes(OWN) && !carried(g)['BOSS:m1']!.includes(DAKKA));
  assert.ok(carried(g).m2!.includes(DAKKA));
  assert.equal(getWeaponProfile(OWN, g.state).strength, 10);
  const alone = rolls(game(true).send('SHOOT', { assignments: [at(DAKKA, 'm2')] }).result?.dice, 'to_hit');
  const both = g.send('SHOOT', { assignments: [at(DAKKA, 'm2'), at(OWN, 'BOSS:m1')] });
  assert.ok(both.success, both.error);
  const hit = rolls(both.result.dice, 'to_hit');
  assert.equal(hit.length, 2, JSON.stringify(hit));
  assert.ok(hit.includes(alone[0]!) && hit.some((h) => h.endsWith(' at 2+')), JSON.stringify({ hit, alone }));

  const staged = game(true);
  assert.ok(staged.send('SELECT_SHOOTER').success);
  const a = staged.send('ASSIGN_TARGET', at(OWN, 'BOSS:m1'));
  assert.ok(a.success, a.error);
  const confirmed = staged.send('CONFIRM_TARGETS');
  assert.ok(confirmed.success, confirmed.error);
  const ran = staged.send('RESOLVE_WEAPON_SEQUENCE', { weapon_order: confirmed.result.confirmed_assignments, fast_roll: false });
  assert.ok(ran.success, ran.error);
  const rolled = rolls(ran.result.dice, 'to_hit');
  assert.ok(rolled.length === 1 && rolled[0]!.endsWith(' at 2+'), JSON.stringify(ran.result).slice(0, 600));

  const p = planBulkAssign(game(true).ctx, game(true).state, BIKERS, X, { mode: 'quick_assign', validate: () => true })!.payloads;
  assert.ok(p.some((x) => x.weapon_id === OWN && x.model_ids.join() === 'BOSS:m1'), JSON.stringify(p));

  const o = game(true);
  const env = createAttackEnv(o.ctx, o.state, previewEnv(o.ctx, o.state).loadout);
  assert.ok(buildSnapAssignments11e(env, BIKERS, X, o.state).some((x) => x.weapon_id === OWN));
});

test('shooting, fixed: the same gun with the same characteristics keeps one id', () => {
  const g = game(true);
  g.state.units.BOSS.meta.weapons = cloneValue(g.state.units[BIKERS].meta.weapons.filter((w: Obj) => w.name === 'Dual Dakkagun'));
  assert.ok(carried(g)['BOSS:m1']!.includes(DAKKA));
});

test("shooting, fixed: a leader's own gun in two copies fires both (with GUN-COPIES), the unit's stay one a model", () => {
  const shots = (wargear: string[]): number => {
    const g = game(true);
    g.state.units.BOSS.meta.wargear = wargear;
    const r = g.send('SHOOT', { assignments: [at(OWN, 'BOSS:m1'), at(DAKKA, 'm2')] });
    assert.ok(r.success, r.error);
    return rolls(r.result.dice, 'to_hit').find((h) => h.endsWith(' at 2+'))!.split(' ').map(Number)[0]!;
  };
  assert.equal(shots(['2x Dual Dakkagun']), 2 * shots(['1x Dual Dakkagun']));
});
