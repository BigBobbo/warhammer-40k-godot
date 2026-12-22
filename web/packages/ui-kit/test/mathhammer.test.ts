// Mathhammer adapter (src/mathhammer.ts) on recorded g28 states (Space Wolves vs
// Custodes), run through the REAL web Combat Calc (server/public/calc/engine.mjs,
// imported read-only), and the toggle table against MathhammerUI.gd.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { cloneValue } from '@w40k/engine/core';
import { MATHHAMMER_GAPS, MATHHAMMER_TOGGLES, calcKeywords, distributionLabel, mathhammerScenario, mountMathhammer } from '../src/mathhammer.ts';
import type { Simulate } from '../src/mathhammer.ts';
import type { Dict, State, UiModel } from '../src/model.ts';
import { G28, humanContext, recordedStates } from './codex-scenarios.ts';

const CALC = fileURLToPath(new URL('../../../../server/public/calc/engine.mjs', import.meta.url));
const calc = (await import(CALC)) as { simulate: Simulate };
const UI = readFileSync(fileURLToPath(new URL('../../../../40k/scripts/MathhammerUI.gd', import.meta.url)), 'utf8');

/** The recorded state before the first recorded action matching `pred`, and that action. */
function before(pred: (a: Dict, st: State) => boolean): { st: State; a: Dict; model: UiModel } {
  const { source, states } = recordedStates(G28);
  for (let i = 1; i < source.steps.length; i++) {
    const a = source.steps[i].action as Dict | undefined;
    if (source.steps[i].kind === 'action' && a && pred(a, states[i - 1])) {
      const st = cloneValue(states[i - 1]) as State;
      return { st, a, model: { ctx: humanContext(source), state: st, viewer: Number(a.player ?? 1), log: [], selectedUnitId: null } };
    }
  }
  throw new Error('no such recorded action');
}
const shoot = (): ReturnType<typeof before> & { attacker: string; target: string } => {
  const r = before((a) => a.type === 'SHOOT' && Array.isArray(a.payload?.assignments) && a.payload.assignments.length > 0);
  return { ...r, attacker: String(r.a.actor_unit_id), target: String((r.a.payload.assignments as Dict[])[0].target_unit_id) };
};

test("MATHHAMMER_TOGGLES is MathhammerUI._populate_rule_toggles (ids, names, descriptions, phase)", () => {
  const block = UI.slice(UI.indexOf('var common_rules = ['), UI.indexOf(']', UI.indexOf('{"id": "feel_no_pain_4"')));
  const gd = [...block.matchAll(/\{"id": "([^"]+)", "name": "([^"]+)", "description": "((?:[^"\\]|\\.)*)", "phase": "([^"]+)"\}/g)].map((m) => ({ id: m[1], name: m[2], description: m[3].replace(/\\"/g, '"'), phase: m[4] }));
  assert.equal(gd.length, 29);
  assert.deepEqual(MATHHAMMER_TOGGLES, gd);
});

test('calcKeywords: AbilityRegistry entries -> the calc kw', () => {
  assert.deepEqual(calcKeywords({ special_rules: 'Lethal Hits, Sustained Hits 2, Anti-infantry 4+, Rapid Fire 1, Twin-linked' }), { lethal: true, sustained: 2, anti: [{ keyword: 'INFANTRY', threshold: 4 }], rapidFire: 1, twin: true });
  assert.deepEqual(calcKeywords({ special_rules: 'Torrent, Ignores Cover, Devastating Wounds, Melta 2, Blast, Heavy, Pistol' }), { torrent: true, ignoresCover: true, dev: true, melta: 2, blast: 1, heavy: true, pistol: true });
});

test('mathhammerScenario on a recorded SHOOT: the attacker\'s ranged weapons with their carriers, the target\'s alive models as groups', () => {
  const { model, attacker, target, st } = shoot();
  const b = mathhammerScenario(model, { attackerId: attacker, defenderId: target, phase: 'shooting', trials: 2000, seed: 7 });
  assert.ok(b.weapons.length >= 1 && b.weapons.every((w) => w.carriers >= 1 && w.count === w.carriers));
  const s = b.scenario;
  assert.equal(s.attackers[0].weapons.length, b.weapons.filter((w) => w.count > 0).length);
  assert.ok(s.attackers[0].weapons.every((w) => !w.melee && (w.skill === null || (w.skill >= 2 && w.skill <= 6))));
  const alive = (st.units[target].models as Dict[]).filter((m) => m.alive !== false).length;
  assert.equal(s.defender.groups[0].count, alive, 'the target\'s alive models');
  assert.equal(s.defender.groups[0].T, Number(st.units[target].meta.stats.toughness));
  assert.ok(s.defender.keywords.length > 0);
  // the real calc runs it
  const r = calc.simulate(s);
  assert.equal(r.trials, 2000);
  assert.ok(r.meanWounds >= 0 && r.meanWounds <= r.totalWounds);
  assert.ok(Math.abs(r.wounds.reduce((x, y) => x + y, 0) - 1) < 1e-9);
});

test('toggles map onto calc modifiers (phase-filtered); live state is read from the engine state', () => {
  const { model, attacker, target } = shoot();
  const t = { cover: true, invuln_4: true, feel_no_pain_5: true, hit_plus_1: true, reroll_wounds_ones: true, anti_infantry_4: true, conversion_5: true, save_minus_1: true };
  const sh = mathhammerScenario(model, { attackerId: attacker, defenderId: target, phase: 'shooting', toggles: t }).scenario;
  assert.equal(sh.defender.mods.cover, true);
  assert.equal(sh.defender.mods.invuln, 4);
  assert.equal(sh.defender.mods.fnp, 5);
  assert.equal(sh.defender.mods.saveMod, -1);
  assert.equal(sh.attackers[0].mods.hitMod, 1);
  assert.equal(sh.attackers[0].mods.rerollWounds, 'ones');
  assert.equal(sh.attackers[0].mods.critHit, 5);
  assert.ok(sh.attackers[0].weapons.every((w) => (w.kw.anti as Dict[]).some((a) => a.keyword === 'INFANTRY' && a.threshold === 4)));
  const ml = mathhammerScenario(model, { attackerId: attacker, defenderId: target, phase: 'melee', toggles: t }).scenario;
  assert.equal(ml.defender.mods.cover, undefined, 'cover is a shooting toggle');
  assert.equal(ml.attackers[0].mods.critHit, undefined, 'conversion is a shooting toggle');
  assert.ok(ml.attackers[0].weapons.every((w) => w.melee));
});

test('effect flags (EffectPrimitives vocabulary) become calc modifiers — flags set on a COPY of a recorded state (mapping unit test)', () => {
  const { model, attacker, target, st } = shoot();
  st.units[attacker].flags = { ...(st.units[attacker].flags ?? {}), effect_lethal_hits: true, effect_plus_one_wound: true, effect_improve_ap: 1 };
  st.units[target].flags = { ...(st.units[target].flags ?? {}), effect_cover: true, effect_fnp: 6, effect_stealth: true };
  const b = mathhammerScenario(model, { attackerId: attacker, defenderId: target, phase: 'shooting' });
  const m = b.scenario.attackers[0].mods;
  assert.equal(m.lethal, true);
  assert.equal(m.woundMod, 1);
  assert.equal(m.apMod, 1);
  assert.equal(b.scenario.defender.mods.cover, true);
  assert.equal(b.scenario.defender.mods.hitMod, -1);
  assert.ok(b.scenario.defender.groups.every((g) => g.fnp === 6));
  for (const s of ['effect: Lethal Hits', 'effect: +1 to wound', 'effect: AP improved by 1', 'defender: in cover (effect)', 'defender: Stealth (-1 to hit)']) assert.ok(b.live.includes(s), s);
});

test("distribution labels follow MathhammerUI.gd:1617-1625 / :1678", () => {
  assert.equal(distributionLabel(0.256, 10), '26%');
  assert.equal(distributionLabel(0.004, 10), '0.4%');
  assert.equal(distributionLabel(0.004, 18), '');
  assert.equal(distributionLabel(0.0004, 10), '');
  assert.equal(distributionLabel(0.256, 25), '25.6%');
  assert.deepEqual(MATHHAMMER_GAPS.map((g) => g.id), ['waaagh_active', 'compare_weapons', 'compare_targets', 'custom_defender', 'multi_attackers', 'codex_attack_modifiers']);
});

test('mountMathhammer: Run Simulation with the real calc shows the summary and the Damage Distribution; a toggle clears the results', () => {
  const { model, attacker, target } = shoot();
  const win = new Window({ width: 1440, height: 900 });
  const host = win.document.createElement('div') as unknown as HTMLElement;
  win.document.body.appendChild(host as never);
  const mh = mountMathhammer(host, model, { attackerId: attacker, defenderId: target, phase: 'shooting', trials: 2000, seed: 3 }, { simulate: calc.simulate });
  const q = (s: string) => mh.el.querySelector(s) as unknown as HTMLElement;
  assert.match(mh.el.textContent ?? '', /Run a simulation to see results\.\.\./);
  assert.equal(mh.el.querySelectorAll('[data-uk-mh-toggle]').length, MATHHAMMER_TOGGLES.filter((x) => x.phase !== 'melee').length);
  q('[data-uk-mh-run]').click();
  assert.match(q('[data-uk-mh-subtitle]').textContent ?? '', /^Mean: \d+\.\d wounds {2}\| {2}\d+ unique outcomes$/);
  assert.ok(mh.el.querySelectorAll('[data-uk-mh-bar]').length >= 1);
  assert.match(q('[data-uk-mh-results]').textContent ?? '', /2000 trials/);
  const cover = q('[data-uk-mh-toggle="cover"]') as unknown as HTMLInputElement;
  cover.checked = true;
  cover.dispatchEvent(new win.Event('change', { bubbles: true }) as never);
  assert.match(mh.el.textContent ?? '', /Run a simulation to see results\.\.\./);
  assert.equal(mh.build().scenario.defender.mods.cover, true);
  const phase = q('[data-uk-mh-phase]') as unknown as HTMLSelectElement;
  phase.value = 'melee';
  phase.dispatchEvent(new win.Event('change', { bubbles: true }) as never);
  assert.equal(mh.el.querySelector('[data-uk-mh-toggle="cover"]'), null, 'melee: no cover toggle');
  mh.destroy();
});
