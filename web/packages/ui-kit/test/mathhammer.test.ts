// Mathhammer adapter (src/mathhammer.ts) on recorded g28 states (Space Wolves vs
// Custodes), run through the REAL web Combat Calc (web/apps/calc/src/engine.mjs,
// imported read-only), and the toggle table against MathhammerUI.gd.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { cloneValue } from '@w40k/engine/core';
import { attackSummaryFor } from '@w40k/engine/attack';
import { generateWeaponId } from '@w40k/engine/data';
import { MATHHAMMER_GAPS, MATHHAMMER_TOGGLES, calcKeywords, compareTargets, compareWeapons, defenderOverrideFrom, distributionLabel, mathhammerAttackers, mathhammerScenario, mathhammerWaaagh, mountMathhammer } from '../src/mathhammer.ts';
import type { Simulate } from '../src/mathhammer.ts';
import type { Dict, State, UiModel } from '../src/model.ts';
import { G28, G68, humanContext, recordedStates } from './codex-scenarios.ts';

const CALC = fileURLToPath(new URL('../../../apps/calc/src/engine.mjs', import.meta.url));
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

/** The same game through a context without the loadout resolver: the engine cannot resolve attacks, the adapter falls back. */
const noEngine = (m: UiModel): UiModel => ({ ...m, ctx: { ...m.ctx, data: { ...(m.ctx.data as Dict), loadout: undefined } } as UiModel['ctx'] });

test('effect flags (EffectPrimitives vocabulary) become calc modifiers in the GENERIC fallback (a context without the loadout resolver) — flags set on a COPY of a recorded state (mapping unit test)', () => {
  const { model, attacker, target, st } = shoot();
  st.units[attacker].flags = { ...(st.units[attacker].flags ?? {}), effect_lethal_hits: true, effect_plus_one_wound: true, effect_improve_ap: 1 };
  st.units[target].flags = { ...(st.units[target].flags ?? {}), effect_cover: true, effect_fnp: 6, effect_stealth: true };
  const b = mathhammerScenario(noEngine(model), { attackerId: attacker, defenderId: target, phase: 'shooting' });
  assert.match(b.live[0], /^modifiers: generic effects/);
  const m = b.scenario.attackers[0].mods;
  assert.equal(m.lethal, true);
  assert.equal(m.woundMod, 1);
  assert.equal(m.apMod, 1);
  assert.equal(b.scenario.defender.mods.cover, true);
  assert.equal(b.scenario.defender.mods.hitMod, -1);
  assert.ok(b.scenario.defender.groups.every((g) => g.fnp === 6));
  for (const s of ['effect: Lethal Hits', 'effect: +1 to wound', 'effect: AP improved by 1', 'defender: in cover (effect)', 'defender: Stealth (-1 to hit)']) assert.ok(b.live.includes(s), s);
});

test('ENGINE mode on a recorded SHOOT: every calc weapon carries the engine attack summary (threshold, modifiers, re-rolls, criticals, S, AP, D)', () => {
  const { model, attacker, target, st } = shoot();
  const b = mathhammerScenario(model, { attackerId: attacker, defenderId: target, phase: 'shooting' });
  assert.equal(b.live[0], 'modifiers: engine attack summary (codex rules and effects included)');
  assert.deepEqual(b.scenario.attackers[0].mods.lethal, undefined, 'no unit-level effect reading in engine mode');
  const raw = (st.units[attacker].meta.weapons as Dict[]).filter((w) => String(w.type).toLowerCase() !== 'melee');
  for (const w of b.scenario.attackers[0].weapons) {
    const rw = raw.find((r) => r.name === w.name)!;
    const s = attackSummaryFor(model.ctx, st, attacker, target, generateWeaponId(String(rw.name), String(rw.type)), {});
    assert.ok(s.ok, w.name);
    assert.equal(w.skill, s.hit.torrent ? null : Number.parseInt(s.hit.threshold, 10), `${w.name}: skill = the engine's hit threshold`);
    assert.equal(w.mods?.hitMod, s.hit.modifier);
    assert.equal(w.mods?.woundMod, s.wound.modifier);
    assert.equal(w.mods?.critHit, s.hit.critical_threshold);
    assert.equal(w.mods?.critWound, s.wound.critical_threshold);
    assert.equal(w.S, s.wound.strength);
    assert.equal(w.AP, Math.abs(s.save.ap));
    assert.equal(w.D, s.save.damage);
    for (const k of ['heavy', 'lance', 'indirect', 'anti', 'ignoresCover']) assert.equal(w.kw[k], undefined, `${w.name}: ${k} is folded into the engine's numbers`);
  }
  assert.ok(Number.isFinite(calc.simulate(b.scenario).meanWounds));
});

test('ENGINE mode carries the same effect flags through the attack pipeline — flags set on a COPY of a recorded state', () => {
  const { model, attacker, target, st } = shoot();
  const base = mathhammerScenario(model, { attackerId: attacker, defenderId: target, phase: 'shooting' }).scenario.attackers[0].weapons;
  st.units[attacker].flags = { ...(st.units[attacker].flags ?? {}), effect_lethal_hits: true, effect_plus_one_wound: true, effect_improve_ap: 1 };
  st.units[target].flags = { ...(st.units[target].flags ?? {}), effect_fnp: 6 };
  const b = mathhammerScenario(model, { attackerId: attacker, defenderId: target, phase: 'shooting' });
  assert.match(b.live[0], /^modifiers: engine/);
  b.scenario.attackers[0].weapons.forEach((w, i) => {
    assert.equal(w.kw.lethal, true, `${w.name}: Lethal Hits (effect, via the pipeline)`);
    assert.equal(w.mods?.woundMod, Math.min(1, Number(base[i].mods?.woundMod ?? 0) + 1), `${w.name}: +1 to wound`);
    assert.equal(w.AP, base[i].AP + 1, `${w.name}: AP improved by 1`);
  });
  assert.equal(b.scenario.defender.groups[0].fnp, 6, 'Feel No Pain 6+ (engine)');
  assert.ok(b.live.some((l) => l.startsWith('engine: ')), 'the engine ledger is listed');
});

test("ENGINE mode carries a CODEX rule the effect vocabulary cannot express: Custodes Dacatarai ka'tah (melee hit re-roll 1s) on recorded g28 states", () => {
  const { source, states } = recordedStates(G28);
  let found = 0;
  for (let i = 0; i < states.length && found === 0; i++) {
    const st = cloneValue(states[i]) as State;
    for (const [uid, u] of Object.entries(st.units as Dict)) {
      if (u.owner !== 2 || u.flags?.cus11e_katah_dacatarai !== true || !(u.models as Dict[]).some((m) => m.alive !== false)) continue;
      for (const [tid, t] of Object.entries(st.units as Dict)) {
        if (t.owner !== 1 || !(t.models as Dict[]).some((m) => m.alive !== false)) continue;
        const model: UiModel = { ctx: humanContext(source), state: st, viewer: 2, log: [], selectedUnitId: null };
        const b = mathhammerScenario(model, { attackerId: uid, defenderId: tid, phase: 'melee' });
        if (!b.live[0]?.startsWith('modifiers: engine')) continue;
        found++;
        assert.ok(b.scenario.attackers[0].weapons.every((w) => w.mods?.rerollHits === 'ones'), `${uid} vs ${tid}: re-roll hit 1s on every melee weapon`);
        assert.ok(b.live.some((l) => /^engine: Dacatarai \(Ka'tah\)/.test(l)), 'the ka\'tah ledger line');
        assert.equal(b.scenario.attackers[0].mods.rerollHits, undefined, 'not a unit-level effect flag');
        // the same pair through the generic reading has no re-roll: the codex rule only reaches the calc via the engine
        const g = mathhammerScenario(noEngine(model), { attackerId: uid, defenderId: tid, phase: 'melee' });
        assert.match(g.live[0], /^modifiers: generic/);
        assert.ok(g.scenario.attackers[0].weapons.every((w) => w.mods === undefined) && g.scenario.attackers[0].mods.rerollHits === undefined);
        break;
      }
      if (found > 0) break;
    }
  }
  assert.equal(found, 1, 'a recorded state with Dacatarai active and a target');
});

test("distribution labels follow MathhammerUI.gd:1617-1625 / :1678", () => {
  assert.equal(distributionLabel(0.256, 10), '26%');
  assert.equal(distributionLabel(0.004, 10), '0.4%');
  assert.equal(distributionLabel(0.004, 18), '');
  assert.equal(distributionLabel(0.0004, 10), '');
  assert.equal(distributionLabel(0.256, 25), '25.6%');
  // every Godot capability the adapter lacked is covered now (Phase 5 row 12): the list is empty, tested below
  assert.deepEqual(MATHHAMMER_GAPS.map((g) => g.id), []);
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

// ── the gaps Godot's MathhammerUI covers (Phase 5 row 12), on G68 (Custodes vs Orks, recorded) ────────────────

/** The recorded state before the first Ork SHOOT of G68 that has 2+ ranged weapon rows, its shooter and target. */
function orkShot(): { model: UiModel; st: State; attacker: string; target: string } {
  const { source, states } = recordedStates(G68);
  for (let i = 1; i < source.steps.length; i++) {
    const a = source.steps[i].action as Dict | undefined;
    if (source.steps[i].kind !== 'action' || a?.type !== 'SHOOT') continue;
    const st = cloneValue(states[i - 1]) as State;
    const attacker = String(a.actor_unit_id);
    if (!((st.units[attacker]?.meta?.keywords ?? []) as string[]).includes('ORKS')) continue;
    const model: UiModel = { ctx: humanContext(source), state: st, viewer: Number(a.player ?? 1), log: [], selectedUnitId: null };
    const target = String((a.payload.assignments as Dict[])[0].target_unit_id);
    if (mathhammerScenario(model, { attackerId: attacker, defenderId: target, phase: 'shooting' }).weapons.length < 2) continue;
    return { model, st, attacker, target };
  }
  throw new Error('no Ork SHOOT with two weapons in G68');
}
const friendsOf = (st: State, id: string): string[] => Object.keys(st.units).filter((u) => u !== id && st.units[u].owner === st.units[id].owner && ((st.units[u].models ?? []) as Dict[]).some((m) => m.alive !== false));
const enemiesOf = (st: State, id: string): string[] => Object.keys(st.units).filter((u) => st.units[u].owner !== st.units[id].owner && ((st.units[u].models ?? []) as Dict[]).some((m) => m.alive !== false));

test('Attackers (select multiple): each selected unit is an attacker of the scenario; the defender never attacks', () => {
  const { model, st, attacker, target } = orkShot();
  const other = friendsOf(st, attacker).find((u) => mathhammerScenario(model, { attackerId: u, defenderId: target, phase: 'shooting' }).weapons.length > 0)!;
  const b = mathhammerScenario(model, { attackerId: attacker, attackerIds: [other, target], defenderId: target, phase: 'shooting' });
  assert.equal(b.scenario.attackers.length, 2);
  assert.ok(b.scenario.attackers.every((a) => a.weapons.length > 0));
  assert.ok(b.weapons.some((w) => w.unitId === other));
  assert.ok(Number.isFinite(calc.simulate({ ...b.scenario, trials: 500, seed: 1 }).meanWounds));
});

test('Custom Defender Stats: the defender is one group of the entered stats (starting from its datasheet)', () => {
  const { model, st, attacker, target } = orkShot();
  const ov = { ...defenderOverrideFrom(st, target), toughness: 3, save: 6, wounds: 1, models: 10, invuln: 0, fnp: 5 };
  const b = mathhammerScenario(model, { attackerId: attacker, defenderId: target, phase: 'shooting', defenderOverride: ov });
  assert.deepEqual(b.scenario.defender.groups.map((g) => [g.count, g.W, g.T, g.Sv, g.InSv, g.fnp]), [[10, 1, 3, 6, 0, 5]]);
  assert.ok(b.live.some((l) => /^defender: custom stats/.test(l)));
  const soft = calc.simulate({ ...b.scenario, trials: 2000, seed: 2 }).meanKills;
  const live = calc.simulate({ ...mathhammerScenario(model, { attackerId: attacker, defenderId: target, phase: 'shooting' }).scenario, trials: 2000, seed: 2 }).meanKills;
  assert.ok(soft > live, `a T3 6+ defender loses more models (${soft} vs ${live})`);
});

test('Compare Weapons: every selected weapon simulated alone (counts of the others at 0)', () => {
  const { model, attacker, target } = orkShot();
  const o = { attackerId: attacker, defenderId: target, phase: 'shooting' as const, trials: 1000, seed: 4 };
  const selected = mathhammerScenario(model, o).weapons.filter((w) => w.count > 0);
  const rows = compareWeapons(model, o, calc.simulate);
  assert.deepEqual(rows.map((r) => r.key), selected.map((w) => w.key));
  for (const r of rows) assert.ok(Number.isFinite(r.meanWounds) && r.pKill >= 0 && r.pKill <= 1);
});

test('Compare Targets: the same attack against each defender, best first', () => {
  const { model, st, attacker, target } = orkShot();
  const defs = [target, ...enemiesOf(st, attacker).filter((u) => u !== target).slice(0, 2)];
  const rows = compareTargets(model, { attackerId: attacker, defenderId: target, phase: 'shooting', trials: 1000, seed: 5 }, defs, calc.simulate);
  assert.deepEqual(new Set(rows.map((r) => r.key)), new Set(defs));
  for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].meanWounds >= rows[i].meanWounds);
});

test('Waaagh! Active: auto-on for ORKS attackers (MathhammerUI.gd:956), off on request; the live state is not touched', () => {
  const { model, st, attacker, target } = orkShot();
  const before = JSON.stringify(st.units[attacker].flags ?? {});
  assert.equal(mathhammerWaaagh(st, { attackerId: attacker, defenderId: target, phase: 'shooting' }), true);
  const on = mathhammerScenario(model, { attackerId: attacker, defenderId: target, phase: 'shooting' });
  assert.ok(on.live.includes('Waaagh! active'));
  assert.equal(JSON.stringify(st.units[attacker].flags ?? {}), before, 'the flag is set on a copy');
  const off = mathhammerScenario(model, { attackerId: attacker, defenderId: target, phase: 'shooting', waaagh: false });
  assert.ok(!off.live.includes('Waaagh! active'));
  // a non-Ork attacker gets no toggle
  assert.equal(mathhammerWaaagh(st, { attackerId: target, defenderId: attacker, phase: 'shooting' }), false);
});

test('mountMathhammer: the panel drives the five (attackers, defender stats, both comparisons, Waaagh!)', () => {
  const { model, st, attacker, target } = orkShot();
  const win = new Window({ width: 1440, height: 900 });
  const host = win.document.createElement('div') as unknown as HTMLElement;
  win.document.body.appendChild(host as never);
  const mh = mountMathhammer(host, model, { attackerId: attacker, defenderId: target, phase: 'shooting', trials: 500, seed: 3 }, { simulate: calc.simulate });
  const q = (sel: string) => mh.el.querySelector(sel) as unknown as HTMLInputElement;
  const change = (el: HTMLElement): void => void el.dispatchEvent(new win.Event('change', { bubbles: true }) as never);
  assert.ok(q('[data-uk-mh-waaagh]').checked, 'Waaagh! Active auto-checked for ORKS');
  q('[data-uk-mh-compare-weapons]').click();
  assert.ok(mh.el.querySelectorAll('[data-uk-mh-compare-row]').length >= 2);
  const other = friendsOf(st, attacker)[0];
  const box = q(`[data-uk-mh-attackers="${other}"]`);
  box.checked = true;
  change(box);
  assert.deepEqual(mh.options().attackerIds, [other]);
  const ov = q('[data-uk-mh-override]');
  ov.checked = true;
  change(ov);
  const tIn = q('[data-uk-mh-ov="toughness"]');
  tIn.value = '2';
  change(tIn);
  assert.equal(mh.build().scenario.defender.groups[0].T, 2);
  const md = q('[data-uk-mh-multidef]');
  md.checked = true;
  change(md);
  const second = enemiesOf(st, attacker).find((u) => u !== target)!;
  const d2 = q(`[data-uk-mh-def="${second}"]`);
  d2.checked = true;
  change(d2);
  q('[data-uk-mh-compare-targets]').click();
  assert.equal(mh.el.querySelectorAll('[data-uk-mh-compare-row]').length, 2);
});

test('HUD Mathhammer tab (Main._setup_mathhammer_ui, H): only with the host\'s simulate; "Unit Selection" lists every unit as "<name> (Player N)", Swap swaps, the selected unit attacks; Run uses the real calc; H toggles the tab', async () => {
  const { mountHud } = await import('../src/hud.ts');
  const { model, attacker, target } = shoot();
  const win = new Window({ width: 1440, height: 900 });
  const mk = (opts: { simulate?: Simulate }, m: UiModel): ReturnType<typeof mountHud> => {
    const host = win.document.createElement('div') as unknown as HTMLElement;
    win.document.body.appendChild(host as never);
    return mountHud(host, m, {}, opts);
  };
  // No simulate: no tab, no pane (as before).
  const plain = mk({}, model);
  assert.equal(plain.el.querySelector('[data-uk-hud-tab="calc"]'), null);
  assert.equal(plain.panels.calc, undefined);
  plain.destroy();
  // With simulate, the selected unit is the attacker; the defender is the first unit of another player.
  const hud = mk({ simulate: calc.simulate }, { ...model, selectedUnitId: attacker });
  assert.equal(hud.el.querySelector('[data-uk-hud-tab="calc"]')?.textContent, 'Mathhammer');
  const pane = hud.el.querySelector('[data-uk-tabpane="calc"]')!;
  // one Unit Selection: the analysis panel inside leaves out its own attacker / defender selects (Y4, one component)
  assert.equal(pane.querySelectorAll('[data-uk-mh-attacker]').length, 1, 'one attacker select');
  assert.equal(pane.querySelectorAll('[data-uk-mh-defender]').length, 1, 'one defender select');
  assert.ok(pane.querySelector('.uk-mh-multi, [data-uk-mh-override], [data-uk-mh-compare-weapons]') !== null, "the tab carries the gap controls (multi attackers, custom defender, comparisons)");
  const att = pane.querySelector('[data-uk-mh-attacker]') as unknown as HTMLSelectElement;
  const def = pane.querySelector('[data-uk-mh-defender]') as unknown as HTMLSelectElement;
  const units = Object.keys(model.state.units);
  assert.equal(att.querySelectorAll('option').length, units.length, 'every unit, as MathhammerUI lists them');
  assert.equal(def.querySelectorAll('option').length, units.length);
  for (const o of att.querySelectorAll('option')) assert.match(String(o.textContent), / \(Player [12]\)$/);
  assert.equal(hud.panels.calc!.mathhammer()!.options().attackerId, attacker, "the selected unit attacks");
  assert.equal(att.value, attacker, "its option is selected");
  assert.notEqual(Number(model.state.units[def.value].owner), Number(model.state.units[attacker].owner));
  // Pick the recorded target, then Swap.
  def.value = target;
  def.dispatchEvent(new win.Event('change', { bubbles: true }) as never);
  assert.equal(hud.panels.calc!.mathhammer()!.options().defenderId, target);
  (pane.querySelector('[data-uk-mh-swap]') as unknown as HTMLElement).click();
  assert.deepEqual([hud.panels.calc!.mathhammer()!.options().attackerId, hud.panels.calc!.mathhammer()!.options().defenderId], [target, attacker]);
  (pane.querySelector('[data-uk-mh-swap]') as unknown as HTMLElement).click();
  // (Y5 review) Attackers (select multiple) follow the Unit Selection: tick an extra attacker, then change the
  // attacker / Swap: the scenario's attackers are always one player's units, never twice the same unit.
  const ownerOf = (id: string): number => Number(model.state.units[id].owner);
  const oneSide = (what: string): void => {
    const o = hud.panels.calc!.mathhammer()!.options();
    const ids = mathhammerAttackers(model.state, o);
    assert.equal(new Set(ids.map(ownerOf)).size, 1, `${what}: one side (${ids.join(', ')})`);
    assert.equal(new Set(ids).size, ids.length, `${what}: no unit twice`);
  };
  const extra = pane.querySelector('[data-uk-mh-attackers]') as unknown as HTMLInputElement;
  assert.ok(extra !== null, 'an extra attacker to tick');
  const extraId = String(extra.getAttribute('data-uk-mh-attackers'));
  extra.checked = true;
  extra.dispatchEvent(new win.Event('change', { bubbles: true }) as never);
  assert.deepEqual(hud.panels.calc!.mathhammer()!.options().attackerIds, [extraId]);
  oneSide('an extra attacker ticked');
  // the extra attacker becomes THE attacker: not counted twice
  const att2 = pane.querySelector('[data-uk-mh-attacker]') as unknown as HTMLSelectElement;
  att2.value = extraId;
  att2.dispatchEvent(new win.Event('change', { bubbles: true }) as never);
  assert.ok(!(hud.panels.calc!.mathhammer()!.options().attackerIds ?? []).includes(extraId), 'the new attacker leaves Attackers (select multiple)');
  oneSide('the extra attacker picked as attacker');
  (pane.querySelector('[data-uk-mh-swap]') as unknown as HTMLElement).click();
  assert.deepEqual(hud.panels.calc!.mathhammer()!.options().attackerIds, [], 'Swap clears the extra attackers (the other side now attacks)');
  oneSide('after Swap');
  (pane.querySelector('[data-uk-mh-swap]') as unknown as HTMLElement).click();
  const att3 = pane.querySelector('[data-uk-mh-attacker]') as unknown as HTMLSelectElement;
  att3.value = attacker;
  att3.dispatchEvent(new win.Event('change', { bubbles: true }) as never);
  // A toggle survives a game update (the pane is re-mounted on the live state).
  const tog = pane.querySelector('[data-uk-mh-toggle]') as unknown as HTMLInputElement;
  const tid = String(tog.getAttribute('data-uk-mh-toggle'));
  tog.checked = true;
  tog.dispatchEvent(new win.Event('change', { bubbles: true }) as never);
  hud.update({ ...model, selectedUnitId: attacker });
  assert.equal(hud.panels.calc!.mathhammer()!.options().toggles?.[tid], true, 'kept across update');
  assert.equal((pane.querySelector(`[data-uk-mh-toggle="${tid}"]`) as unknown as HTMLInputElement).checked, true);
  // Run Simulation: the calc's summary.
  const r = hud.panels.calc!.mathhammer()!.run();
  assert.ok(r.summary.length > 0 && pane.querySelector('[data-uk-mh-bar]') !== null, 'results and the Damage Distribution');
  // H (toggle_mathhammer): to the Mathhammer tab and back.
  const key = (k: string): void => void win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, code: `Key${k.toUpperCase()}`, bubbles: true }) as never);
  assert.equal(hud.el.getAttribute('data-uk-tab-active'), 'unit');
  key('h');
  assert.equal(hud.el.getAttribute('data-uk-tab-active'), 'calc');
  key('h');
  assert.equal(hud.el.getAttribute('data-uk-tab-active'), 'unit');
  hud.destroy();
});
