// Godot's DiceLogFormatter (40k/scripts/DiceLogFormatter.gd) ported as ui-kit dice-format.ts: the Godot scenario
// 40k/tests/scenarios/sp/dice_log_structured_steps.json drives ShootingController._on_dice_rolled with a full weapon
// sequence and asserts the parsed text holds every structural element; the same blocks through diceRows / the Dice
// tab must hold the same strings (its "wanted" list), group equal dice (append_dice) and never print a raw [n, ...] array.
// Also: the passive-ability Game Log lines (C1's game_log entry_type 'ability') are their own 'ability' entries, not
// part of a step's text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { diceRows, groupDice } from '../src/dice-format.ts';
import { abilityLogEntries, diceLogHtml, diceLogView, gameLogLines, gameLogView, logEntryFromDispatch } from '../src/log.ts';
import type { Dict, UiModel } from '../src/model.ts';

const SCENARIO = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/dice_log_structured_steps.json', import.meta.url)), 'utf8')) as { steps: Array<{ script?: string }> };

/** The scenario's _on_dice_rolled({...}) blocks (GDScript dict literals: JSON once the quotes / booleans are converted). */
function scenarioBlocks(): Dict[] {
  const out: Dict[] = [];
  for (const s of SCENARIO.steps) {
    const m = /_on_dice_rolled\((\{.*\})\)$/.exec(s.script ?? '');
    if (m) out.push(JSON.parse(m[1].replace(/'/g, '"')) as Dict);
  }
  return out;
}

const text = (html: string): string => {
  const w = new Window();
  w.document.body.innerHTML = html;
  return w.document.body.textContent ?? '';
};

test('dice_log_structured_steps: the shooting blocks render every structural element Godot asserts', () => {
  const blocks = scenarioBlocks();
  assert.equal(blocks.length, 7, 'resolution_start, weapon_progress, to_hit, to_wound, save_roll, variable_damage, feel_no_pain');
  const model = { state: { meta: {} }, viewer: 1, log: [{ seq: 1, round: 1, phase: 8, player: 1, type: 'SHOOT', text: 'x', dice: blocks }] } as unknown as UiModel;
  const t = text(diceLogHtml(diceLogView(model)));
  // the scenario's wanted list, minus the lines DiceLogFormatter.outcome / charge_roll write (called directly there, not blocks)
  for (const w of ['⚔ Bolt rifle → Termagants', '▸ Weapon 1 of 2', '1· HIT 3+', '2· WOUND 4+', '3· SAVE 5+', '4· DAMAGE D6', '5· FNP 5+', '7/9 hit', '(3 crit)', '+1 to hit', '5/7 wound', 'Wound modifier: +1', '2 saved', '3 failed', '4+ base save, AP-1', '= 6 damage', '2/4 prevented']) {
    assert.ok(t.includes(w), `missing: ${w}\n${t}`);
  }
  assert.ok(!t.includes('[1, 2, 3, 3, 4, 5, 6, 6, 6]'), 'no raw number array (resolution_log_dice_icons)');
});

test('charge_roll / outcome: the charge block as Godot charge_roll writes it', () => {
  const t = text(diceLogHtml(diceLogView({ state: { meta: {} }, viewer: 1, log: [{ seq: 1, round: 1, phase: 9, player: 1, type: 'CHARGE_ROLL', text: 'x', dice: [{ context: 'charge_roll', unit_name: 'Boyz', rolls: [5, 4], total: 9 }] }] } as unknown as UiModel)));
  assert.ok(t.includes('Charge — Boyz') && t.includes('CHARGE 2D6') && t.includes('= 9"'), t);
});

test('append_dice: one die per distinct value, ascending, with its count; colours as _die_color', () => {
  assert.deepEqual(groupDice([1, 2, 3, 3, 4, 5, 6, 6, 6], 3, 6), [
    { value: 1, count: 1, tone: 'fail' },
    { value: 2, count: 1, tone: 'fail' },
    { value: 3, count: 2, tone: 'pass' },
    { value: 4, count: 1, tone: 'pass' },
    { value: 5, count: 1, tone: 'pass' },
    { value: 6, count: 3, tone: 'crit' },
  ]);
  const html = diceLogHtml(diceLogView({ state: { meta: {} }, viewer: 1, log: [{ seq: 1, round: 1, phase: 8, player: 1, type: 'SHOOT', text: 'x', dice: [{ context: 'to_hit', rolls_raw: [6, 6, 6, 1], threshold: '3+', successes: 3 }] }] } as unknown as UiModel));
  assert.ok(text(html).includes('x3'), 'equal dice grouped with an xN count (dice_grouped_log_render)');
});

test('step numbering resets at each attack / weapon header (DiceLogFormatter._reset_steps)', () => {
  const rows = diceRows([
    { context: 'weapon_progress', message: 'Weapon 1 of 2' },
    { context: 'to_hit', rolls_raw: [4], threshold: '3+', successes: 1 },
    { context: 'to_wound', rolls_raw: [4], threshold: '4+', successes: 1 },
    { context: 'weapon_progress', message: 'Weapon 2 of 2' },
    { context: 'to_hit', rolls_raw: [2], threshold: '3+', successes: 0 },
  ]);
  assert.deepEqual(rows.filter((r) => r.kind === 'step').map((r) => (r as { chip: string }).chip), ['1· HIT 3+', '2· WOUND 4+', '1· HIT 3+']);
});

test("game_log_ability_filter: ability lines are their own 'ability' entries (hidden by default), not the step's text", () => {
  const events = [
    { type: 'game_log', player: 1, text: "Mad Dok ability 'Mad Dok' active on Boyz (desc)", entry_type: 'ability' },
    { type: 'game_log', player: 1, text: 'Boyz advanced' },
  ];
  assert.deepEqual(gameLogLines(events), ['Boyz advanced']);
  const state = { meta: { battle_round: 2, phase: 8, active_player: 1 }, players: {}, units: {} } as never;
  const step = logEntryFromDispatch(5, state, { success: true, phase: 7, action: { type: 'END_MOVEMENT', player: 1 } as never, events });
  assert.equal(step?.text, 'Boyz advanced', 'END_MOVEMENT keeps its own line, the ability line is not joined in');
  const ab = abilityLogEntries(5, state, events);
  assert.deepEqual(ab.map((e) => [e.category, e.text, e.phase]), [['ability', "P1: Mad Dok ability 'Mad Dok' active on Boyz (desc)", 8]]);
  const model = { state, viewer: 1, log: [step!, ...ab] } as unknown as UiModel;
  assert.equal(gameLogView(model).hiddenCount, 1, 'the Abilities filter is off by default');
  assert.equal(gameLogView(model, { hidden: new Set() }).groups.flatMap((g) => g.entries).filter((e) => e.cat === 'ability').length, 1, 'shown once the chip is on');
});
