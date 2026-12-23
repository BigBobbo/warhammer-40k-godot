// Codex: Space Marines prompts (src/codex/astartes.ts, session Z5) on the
// recorded g25 game and the sm11e_m4c_formations Godot save
// (test/codex-astartes-scenarios.ts), rendered into a happy-dom document through
// the core prompt panel. Every answer is dispatched on a copy of the state (both
// seats human) and must succeed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { cloneValue, dispatch } from '@w40k/engine/core';
import type { Action, EngineContext } from '@w40k/engine/core';
import { GRANT, GRANT_SECTION, SPACE_MARINES_PROMPTS, smCardOptions, variantDisplayLabel } from '../src/codex/astartes.ts';
import type { OfferArgs } from '../src/codex/index.ts';
import { formationsRequest } from '../src/forms.ts';
import { mountPrompt, windowRequest } from '../src/prompt.ts';
import type { DecisionRequest, PromptOption } from '../src/prompt.ts';
import type { Dict, State, UiModel } from '../src/model.ts';
import { astartesScenarios, humanContextFor } from './codex-astartes-scenarios.ts';
import type { Scenario } from './scenarios.ts';

function scenario(id: string): Scenario {
  const sc = astartesScenarios().scenarios.find((s) => s.id === id);
  assert.ok(sc, `scenario ${id}`);
  return sc;
}

function rendered(ctx: EngineContext, sc: Scenario, req: DecisionRequest): string[] {
  const win = new Window({ width: 1440, height: 900 });
  const host = win.document.createElement('div') as unknown as HTMLElement;
  win.document.body.appendChild(host as never);
  const model: UiModel = { ctx, state: sc.state, viewer: sc.viewer, log: [], selectedUnitId: null };
  const p = mountPrompt(host, model, { onAction: () => {} }, req);
  return [...p.el.querySelectorAll('[data-uk-action]')].map((b) => (b.textContent ?? '').trim());
}

function smOptions(req: DecisionRequest, sid: RegExp): PromptOption[] {
  return req.options.filter((o) => sid.test(String(o.action.stratagem_id ?? '')));
}

function accepted(ctx: EngineContext, state: State, a: Action): Dict {
  const st = cloneValue(state) as State;
  const r = dispatch(ctx, st as never, a as never);
  assert.ok(r.success, `${JSON.stringify(a)}: ${JSON.stringify((r as Dict).error ?? (r as Dict).errors ?? '')}`);
  return st;
}

test('sm_strategic_acumen: a variant-only ability card shows one button per doctrine, no CP (StratagemDialog.gd:583-642), each accepted', () => {
  const sc = scenario('sm_strategic_acumen');
  const { human } = astartesScenarios();
  const req = windowRequest(sc.state)!;
  const opts = smOptions(req, /^sm11e_ab_a_strategic_acumen$/);
  assert.deepEqual(opts.map((o) => o.label), ['Assault Doctrine', 'Devastator Doctrine', 'Tactical Doctrine']);
  assert.ok(opts.every((o) => o.group === 'Strategic Acumen · Ability'), `group ${opts[0].group}`);
  assert.deepEqual(opts.map((o) => (o.action.context as Dict).variant_id), ['assault', 'devastator', 'tactical']);
  const buttons = rendered(human, sc, req);
  for (const l of ['Assault Doctrine', 'Devastator Doctrine', 'Tactical Doctrine', 'No stratagem']) assert.ok(buttons.includes(l), `button ${l}`);
  for (const o of opts) accepted(human, sc.state, o.action);
});

test('sm_teleport_homer: "Use on <unit>" then the objective pick (Main.gd:16420-16446) as context.secondary_id, accepted', () => {
  const sc = scenario('sm_teleport_homer');
  const { human } = astartesScenarios();
  const req = windowRequest(sc.state)!;
  const opts = smOptions(req, /teleport_homer$/);
  assert.ok(opts.length >= 2, `${opts.length} options`);
  for (const o of opts) {
    assert.match(o.label, /^Use on .+ → On objective /);
    assert.ok(String((o.action.context as Dict).secondary_id ?? '') !== '', 'secondary_id');
  }
  const st = accepted(human, sc.state, opts[0].action);
  assert.equal(windowRequest(st)?.options.some((o) => o.id === opts[0].id) ?? false, false, 'the card is not offered again for that use');
});

test('sm_force_dome: a plain ability use is "Use on <unit>" (no CP), accepted', () => {
  const sc = scenario('sm_force_dome');
  const { human } = astartesScenarios();
  const req = windowRequest(sc.state)!;
  const opts = smOptions(req, /^sm11e_ab_b_force_dome$/);
  assert.deepEqual(opts.map((o) => o.label), ['Use on Librarian']);
  assert.equal(opts[0].group, 'Force Dome · Ability');
  assert.ok(rendered(human, sc, req).includes('Use on Librarian'));
  accepted(human, sc.state, opts[0].action);
});

test('sm_formations: THUNDERHAWK INSERTION / CEREBREX rows first (FormationsDeclarationDialog.gd:222-280), each grant accepted and its row gone after', () => {
  const sc = scenario('sm_formations');
  const ctx = humanContextFor(sc.state);
  const req = formationsRequest(ctx, sc.state, sc.viewer)!;
  const grants = req.options.filter((o) => o.action.type === GRANT);
  assert.ok(grants.length >= 2, `${grants.length} grant options`);
  assert.deepEqual(req.options.slice(0, grants.length).map((o) => o.id), grants.map((o) => o.id), 'the grant rows come first');
  for (const o of grants) {
    assert.equal(o.detail, GRANT_SECTION);
    assert.match(String(o.group), /^(Thunderhawk Insertion \(.+\): select a GRAVIS\/PHOBOS\/TACTICUS unit — it has Deep Strike|Cerebrex Logic Engine \(.+\): select an INFANTRY unit — it has Scouts 6")$/);
  }
  const buttons = rendered(ctx, sc, req);
  for (const o of grants) assert.ok(buttons.includes(o.label), `button ${o.label}`);
  const groups = [...new Set(grants.map((o) => o.group))];
  for (const g of groups) {
    const pick = grants.find((o) => o.group === g)!;
    const st = accepted(ctx, sc.state, pick.action);
    const after = formationsRequest(ctx, st, sc.viewer);
    assert.ok(!(after?.options ?? []).some((o) => o.group === g), `${g}: the row is gone once applied`);
  }
});

/** smCardOptions on a synthetic offer (the button rules of StratagemDialog._create_window_offer_card). */
function labels(offer: Dict, target: Dict): Array<[string, string]> {
  const make = (variant: string, label: string, sec?: Dict): PromptOption => ({ id: `${variant}|${String(sec?.id ?? '')}`, label, action: { type: 'X', variant, sec: sec?.id ?? null } });
  const a: OfferArgs = { state: { units: { U1: { meta: { name: 'Infiltrator Squad' } } } } as unknown as State, player: 1, windowId: 'w', offer, target, group: 'g', base: 'b', make };
  return smCardOptions(a).map((o) => [String(o.action.variant), o.label]);
}

test('smCardOptions: Godot button texts for every target shape', () => {
  // SHADOW MASTERS (free rule card, variant required).
  assert.deepEqual(labels({ stratagem_id: 'sm11e_rule_shadow_masters', rule: true, cp_cost: 0 }, { unit_id: 'U1', require_variant: true, variants: [{ id: 'hidden', label: 'Stay hidden' }, { id: 'move', label: 'Normal move' }] }), [['hidden', 'Stay hidden'], ['move', 'Normal move']]);
  // A paid card with an upgrade beside the plain use.
  assert.deepEqual(labels({ stratagem_id: 'sm11e_x', cp_cost: 1 }, { unit_id: 'U1', variants: [{ id: 'up', label: '+1 CP: Better', cp_cost: 2 }] }), [['', 'Use on Infiltrator Squad (1 CP)'], ['up', 'Upgrade on Infiltrator Squad (2 CP): Better']]);
  // A paid variant-only card.
  assert.deepEqual(labels({ stratagem_id: 'sm11e_x', cp_cost: 1 }, { unit_id: 'U1', require_variant: true, variants: [{ id: 'a', label: 'A' }] }), [['a', 'A (1 CP)']]);
  // No unit, plain use; then with a secondary pick.
  assert.deepEqual(labels({ stratagem_id: 'sm11e_x', is_ability: true }, {}), [['', 'Use']]);
  assert.deepEqual(labels({ stratagem_id: 'sm11e_x', is_ability: true }, { unit_id: 'U1', secondary: { options: [{ id: 'E1', label: 'Boyz' }, { id: 'E2', label: 'Nobz' }] } }), [['', 'Use on Infiltrator Squad → Boyz'], ['', 'Use on Infiltrator Squad → Nobz']]);
  // Target label wins over the unit name; empty variant ids are skipped (StratagemDialog.gd:624). A plain use
  // beside variants is the upgrade layout (has_upgrade, :613) even on a free card: cp_cost defaults to 1.
  assert.deepEqual(labels({ stratagem_id: 'sm11e_x', rule: true }, { unit_id: 'U1', label: 'Tag', variants: [{ id: '', label: 'skip' }, { id: 'v', label: 'V' }] }), [['', 'Use on Tag (1 CP)'], ['v', 'Upgrade on Tag (1 CP): V']]);
  assert.equal(variantDisplayLabel(' +2 CP:  Heavy '), 'Heavy');
  assert.equal(variantDisplayLabel('+1 CP:'), '+1 CP:');
});

test('SPACE_MARINES_PROMPTS answers only sm11e_* cards and SM11E_FORMATION_GRANT rows', () => {
  const make = (v: string, l: string): PromptOption => ({ id: v, label: l, action: { type: 'X' } });
  const base = { state: { units: {} } as unknown as State, player: 1, windowId: 'w', target: {}, group: 'g', base: 'b', make };
  assert.equal(SPACE_MARINES_PROMPTS.offerOptions!({ ...base, offer: { stratagem_id: 'sw11e_ab_x' } }), null);
  assert.notEqual(SPACE_MARINES_PROMPTS.offerOptions!({ ...base, offer: { stratagem_id: 'sm11e_ab_x' } }), null);
  assert.equal(SPACE_MARINES_PROMPTS.formationOption!({ units: {} } as unknown as State, { id: 'x', label: 'l', action: { type: 'SW11E_SPLIT_UNIT' } }), null);
});
