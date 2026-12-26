// GODOT DEFECT Z1-GEL-1 (.llm/defect-fix-plan.md): FightPhase's monolith melee paths (_process_roll_dice_auto
// FightPhase.gd:1565-1584, _process_roll_dice_interactive :1490-1498) write _emit_verbose_melee_combat_log once per
// confirmed assignment, each time over ALL the result's dice, and its context names never match the melee dice
// (hit_roll_melee / wound_roll_melee): an activation with two weapons writes "Result: …" twice and no hit or wound
// line at all. Fixed: one block per weapon over its own dice (named), then one Result line; the interactive path
// writes no Result before the saves (the saves path writes it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { godotDefectsWithout } from '../src/engine/defects.ts';
import { selectToFight } from '../src/rules/fight-sequencer.ts';
import { processConfirmAndResolveAttacks } from '../src/phases/fight/flow.ts';
import { fightGame } from './support/fight-harness.ts';

type O = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- state JSON

const units = (): O => ({
  U_FIGHTER: {
    id: 'U_FIGHTER', owner: 1, flags: { charged_this_turn: true },
    meta: {
      name: 'Nobz', keywords: ['INFANTRY', 'ORKS'], stats: { toughness: 5, save: 4, wounds: 2 },
      weapons: [
        { name: 'Test Choppa', type: 'Melee', range: 'Melee', attacks: '6', weapon_skill: '3', strength: '5', ap: '-1', damage: '1', special_rules: '' },
        { name: 'Test Klaw', type: 'Melee', range: 'Melee', attacks: '4', weapon_skill: '4', strength: '10', ap: '-2', damage: '2', special_rules: '' },
      ],
    },
    models: [0, 1].map((i) => ({ id: `mf${i}`, position: { x: 0, y: i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 2, current_wounds: 2 })),
  },
  U_TARGET: {
    id: 'U_TARGET', owner: 2, flags: {},
    meta: { name: 'Guard', keywords: ['INFANTRY'], stats: { toughness: 4, save: 5, wounds: 1 } },
    models: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => ({ id: `mt${i}`, position: { x: 40, y: i * 33 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 1, current_wounds: 1 })),
  },
});

function fight(fixed: boolean, interactive: boolean): string[] {
  const g = fightGame(units(), { activePlayer: 1, battleRound: 2, cp: [0, 0], autoAllocateWounds: !interactive, ai: interactive ? [1] : [1, 2] });
  if (fixed) (g.ctx.settings as O).godotDefects = godotDefectsWithout('Z1-GEL-1');
  g.live((rt) => {
    rt.L.active_fighter_id = 'U_FIGHTER';
    if (rt.L.sequencer_11e !== null) rt.L.sequencer_11e = selectToFight(rt.moveEnv, rt.L.sequencer_11e, 'U_FIGHTER', rt.state).state;
    rt.L.pending_attacks = [
      { attacker: 'U_FIGHTER', target: 'U_TARGET', weapon: 'test_choppa_melee', models: ['0'] },
      { attacker: 'U_FIGHTER', target: 'U_TARGET', weapon: 'test_klaw_melee', models: ['1'] },
    ];
  });
  assert.ok(g.live((rt) => processConfirmAndResolveAttacks(rt)).success);
  // fast_roll: the monolith paths (FightPhase._process_roll_dice: no staging); the interactive one also runs online
  const r = g.exec({ type: 'ROLL_DICE', player: 1, payload: { fast_roll: true } });
  assert.ok(r.success, JSON.stringify(r).slice(0, 300));
  return ((g.last?.events ?? []) as O[]).filter((e) => e.type === 'game_log_entry' && String(e.entry).startsWith('combat_')).map((e) => `${e.entry}|${e.text}`);
}

const results = (lines: string[]): number => lines.filter((l) => l.startsWith('combat_result|')).length;

test('Z1-GEL-1 Godot-faithful (auto): two weapons write the Result twice and no hit / wound line', () => {
  const lines = fight(false, false);
  assert.equal(results(lines), 2, JSON.stringify(lines));
  assert.ok(!lines.some((l) => /To Hit:|To Wound:/.test(l)), JSON.stringify(lines));
});

test('Z1-GEL-1 fixed (auto): one block per weapon (named, its own dice), then one Result line', () => {
  const lines = fight(true, false);
  assert.equal(results(lines), 1, JSON.stringify(lines));
  assert.ok(lines.at(-1)!.startsWith('combat_result|  Result: '), 'the Result line comes last');
  const weapons = lines.filter((l) => /\|  Weapon: /.test(l));
  assert.deepEqual(weapons.map((l) => l.replace(/ — .*$/, '')), ['combat_detail|  Weapon: Test Choppa', 'combat_detail|  Weapon: Test Klaw'], JSON.stringify(lines));
  assert.match(weapons[0], / — 6 attacks$/);
  assert.match(weapons[1], / — 4 attacks$/);
  assert.equal(lines.filter((l) => /\|  To Hit: needed 3\+/.test(l)).length, 1, 'the Choppa hits on 3+ once');
  assert.equal(lines.filter((l) => /\|  To Hit: needed 4\+/.test(l)).length, 1, 'the Klaw hits on 4+ once');
  const iChoppa = lines.findIndex((l) => /Weapon: Test Choppa/.test(l));
  const iKlaw = lines.findIndex((l) => /Weapon: Test Klaw/.test(l));
  assert.ok(lines.slice(iChoppa, iKlaw).some((l) => /To Hit: needed 3\+/.test(l)) && lines.slice(iKlaw).some((l) => /To Hit: needed 4\+/.test(l)), 'each weapon block holds its own dice');
  const saves = lines.filter((l) => / Saves vs /.test(l));
  assert.ok(saves.length > 0 && saves.every((l) => /\|  Guard Saves vs Test (Choppa|Klaw): /.test(l)), `the save lines name the target and the weapon: ${JSON.stringify(saves)}`);
});

test('Z1-GEL-1 interactive path: faithful writes "Result: No models destroyed" per weapon before the saves; fixed writes the weapon blocks and no Result', () => {
  const f = fight(false, true);
  const x = fight(true, true);
  assert.equal(results(f), 2, JSON.stringify(f));
  assert.equal(results(x), 0, JSON.stringify(x));
  assert.equal(x.filter((l) => /\|  Weapon: Test (Choppa|Klaw)/.test(l)).length, 2, JSON.stringify(x));
});
