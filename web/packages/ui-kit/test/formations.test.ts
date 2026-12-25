// FormationsDeclarationDialog (forms.ts formationsRequest) on R1's FORMATIONS recordings g70-g73
// (Orks Blitz Brigade with 3 Battlewagons vs Custodes, exporter 2.1.0; each game starts in FORMATIONS).
// For each declaring player: the form is filled with Godot's recorded declarations, Confirm Formations
// is clicked in the mounted prompt, and the state after the sent sequence must equal the state Godot's
// recorded choices reach (the form sends Main._on_formations_dialog_confirmed's order); where Godot's AI
// declared in that order, it is Godot's recorded state (hash), ROLL_OFF entry included. Plus Godot's
// texts, the skip button, and a refused combination shown in place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { cloneValue, dispatch } from '@w40k/engine/core';
import type { Action, EngineContext } from '@w40k/engine/core';
import { engineContextFor } from '@w40k/engine/replay';
import type { ReplaySource } from '@w40k/engine/replay';
import { stateHash } from '@w40k/engine/replay';
import { formationsRequest } from '../src/forms.ts';
import { mountPrompt } from '../src/prompt.ts';
import type { DecisionRequest } from '../src/prompt.ts';
import type { State } from '../src/model.ts';
import { loadSource } from './fixture.ts';

const GAMES = ['g70_ovc_take_and_hold_vs_purge_the_foe_1_4070', 'g71_cvo_disruption_vs_reconnaissance_2_4071', 'g72_ovc_priority_assets_vs_priority_assets_1_4072', 'g73_cvo_take_and_hold_vs_priority_assets_2_4073'];
const path = (g: string): string => fileURLToPath(new URL(`../../engine/test/fixtures/replay-extra/${g}.json.gz`, import.meta.url));
const human = (s: ReplaySource): EngineContext => engineContextFor(s, { windowDecider: null, seats: { isAi: () => false, networked: false } });

/**
 * Godot's recorded FORMATIONS declarations per player: the ENGINE's state before them (the recorded
 * declarations dispatched from the recorded start: Godot keeps a declarer's choices in FormationsPhase
 * until the phase ends, so the recorded state between the two declarers does not hold the first one's),
 * and Godot's recorded hash after that player's CONFIRM_FORMATIONS (after the ROLL_OFF entry it may cause).
 */
function declarations(source: ReplaySource): Array<{ player: number; before: State; actions: Action[]; afterHash: unknown }> {
  const out: Array<{ player: number; before: State; actions: Action[]; afterHash: unknown }> = [];
  const ctx = human(source);
  const st = cloneValue(source.initialState) as State;
  let cur: { player: number; before: State; actions: Action[] } | null = null;
  source.steps.forEach((s, i) => {
    const a = s.action as (Action & { player?: number }) | undefined;
    if (s.kind !== 'action' || a === undefined || !/^(DECLARE_LEADER_ATTACHMENT|DECLARE_TRANSPORT_EMBARKATION|DECLARE_RESERVES|DESIGNATE_WARLORD|CONFIRM_FORMATIONS)$/.test(String(a.type))) return;
    if (cur === null) cur = { player: Number(a.player), before: cloneValue(st) as State, actions: [] };
    cur.actions.push(a);
    assert.ok(dispatch(ctx, st, a).success, `recorded ${String(a.type)}`);
    if (a.type === 'CONFIRM_FORMATIONS') {
      let j = i;
      while (source.steps[j + 1]?.kind === 'phase') j++;
      out.push({ ...cur, afterHash: source.steps[j].hashAfter });
      cur = null;
    }
  });
  return out;
}

function mount(ctx: EngineContext, state: State, req: DecisionRequest): { el: HTMLElement; sent: () => Action[] } {
  const w = new Window();
  const host = w.document.createElement('div') as unknown as HTMLElement;
  w.document.body.appendChild(host as never);
  const got: Action[] = [];
  const p = mountPrompt(host, { ctx, state, viewer: req.player }, { onAction: (a) => got.push(a) }, req);
  return { el: p.el, sent: () => got };
}

/** The form's map for Godot's recorded declarations. */
function mapFor(req: DecisionRequest, actions: readonly Action[]): { [row: string]: string } {
  const map: { [row: string]: string } = {};
  // Godot's recorded declarations only: the AI path sends no DESIGNATE_WARLORD unless it chose one (the dialog
  // pre-selects a lone CHARACTER; the separate test below checks that).
  for (const r of req.assign!.rows) map[r.id] = '';
  for (const a of actions as Array<Action & { [k: string]: unknown }>) {
    if (a.type === 'DECLARE_LEADER_ATTACHMENT') map[`leader:${String(a.character_id)}`] = String(a.bodyguard_id);
    if (a.type === 'DECLARE_TRANSPORT_EMBARKATION') for (const u of a.unit_ids as string[]) map[`embark:${u}`] = String(a.transport_id);
    if (a.type === 'DECLARE_RESERVES') map[`reserve:${String(a.unit_id)}`] = String(a.reserve_type);
    if (a.type === 'DESIGNATE_WARLORD') map.warlord = String(a.unit_id);
  }
  return map;
}

test('FormationsDeclarationDialog on g70-g73: Godot\'s recorded declarations through the form reach Godot\'s state after each CONFIRM_FORMATIONS', () => {
  let checked = 0;
  let godotExact = 0;
  const sections = new Set<string>();
  for (const g of GAMES) {
    const source = loadSource(path(g));
    const ctx = human(source);
    for (const d of declarations(source)) {
      const req = formationsRequest(ctx, d.before, d.player);
      assert.ok(req, `${g} P${d.player}: the form`);
      assert.equal(req.dialog, 'FormationsDeclarationDialog');
      assert.equal(req.title, `Player ${d.player} — Declare Battle Formations`);
      assert.equal(req.decline?.label, 'Skip (No Declarations)');
      for (const r of req.assign!.rows) if (r.section) sections.add(r.section);
      const map = mapFor(req, d.actions);
      for (const [row, v] of Object.entries(map)) assert.ok(req.assign!.rowTargets![row].some((t) => t.id === v), `${g} P${d.player}: Godot's ${row} = ${v} is a choice of the form`);
      const { el, sent } = mount(ctx, d.before, req);
      for (const s of el.querySelectorAll('select[data-uk-assign]') as unknown as Iterable<HTMLSelectElement>) s.value = map[s.getAttribute('data-uk-assign') ?? ''] ?? '';
      (el.querySelector('[data-uk-submit="assign"]') as unknown as HTMLElement).click();
      assert.equal(el.querySelector('[data-uk-problem]')?.textContent ?? '', '', `${g} P${d.player}: no refusal`);
      assert.equal(sent().at(-1)?.type, 'CONFIRM_FORMATIONS');
      // A fresh context: the confirm completing the phase rolls the ROLL_OFF dice from the context's seed counter.
      const st = cloneValue(d.before) as State;
      const c1 = human(source);
      for (const a of sent()) assert.ok(dispatch(c1, st, a).success, `${g} P${d.player}: ${String(a.type)} accepted`);
      // Same choices as Godot; the form's order is the dialog's (leaders, transports in engine order, reserves by row,
      // warlord, confirm) while Godot's AI declared in its own order, which the state keeps (arrays).
      const ref = cloneValue(d.before) as State;
      const c2 = human(source);
      const rank = (a: Action): number => ['DECLARE_LEADER_ATTACHMENT', 'DECLARE_TRANSPORT_EMBARKATION', 'DECLARE_RESERVES', 'DESIGNATE_WARLORD', 'CONFIRM_FORMATIONS'].indexOf(String(a.type));
      const rowOrder = req.assign!.rows.map((r) => r.id);
      const at = (a: Action & { [k: string]: unknown }): number => (a.type === 'DECLARE_RESERVES' ? rowOrder.indexOf(`reserve:${String(a.unit_id)}`) : 0);
      const tOrder = req.assign!.rowTargets!;
      const transportRank = (a: Action & { [k: string]: unknown }): number => (a.type === 'DECLARE_TRANSPORT_EMBARKATION' ? Object.values(tOrder).flat().findIndex((t) => t.id === a.transport_id) : 0);
      const ordered = [...d.actions]
        .map((a) => (a.type === 'DECLARE_TRANSPORT_EMBARKATION' ? ({ ...a, unit_ids: [...((a as never as { unit_ids: string[] }).unit_ids)].sort((u, v) => rowOrder.indexOf(`embark:${u}`) - rowOrder.indexOf(`embark:${v}`)) } as Action) : a))
        .sort((x, y) => rank(x) - rank(y) || at(x as never) - at(y as never) || transportRank(x as never) - transportRank(y as never));
      for (const a of ordered) assert.ok(dispatch(c2, ref, a).success, `${g} P${d.player}: recorded ${String(a.type)}`);
      assert.equal(stateHash(st as never), stateHash(ref as never), `${g} P${d.player}: the form reaches the state of Godot's choices`);
      // Where Godot declared in the dialog's order, the state is Godot's recorded one.
      if (stateHash(st as never) === d.afterHash) godotExact++;
      checked++;
    }
  }
  assert.equal(checked, 8, `${checked} declaring players checked (4 games x 2)`);
  assert.ok(godotExact >= 4, `${godotExact} of ${checked} declaring players hash-equal to Godot's recorded state`);
  console.log(`# formations form: ${godotExact} of ${checked} declarers hash-equal to Godot's recording`);
  for (const s of ['LEADER ATTACHMENTS', 'TRANSPORT EMBARKATION', 'STRATEGIC RESERVES / DEEP STRIKE']) assert.ok(sections.has(s), `section ${s}`);
});

test('FormationsDeclarationDialog: a combination the engine refuses is shown in place and nothing is sent; Skip (No Declarations) confirms alone', () => {
  const source = loadSource(path(GAMES[0]));
  const ctx = human(source);
  const d = declarations(source)[0];
  const req = formationsRequest(ctx, d.before, d.player)!;
  const rows = req.assign!.rows;
  // Every reserve row at its reserve type: past the 50% limits (Godot caps the ticks; the engine refuses).
  const map = mapFor(req, []);
  for (const r of rows) if (r.id.startsWith('reserve:')) map[r.id] = req.assign!.rowTargets![r.id][1].id;
  const { el, sent } = mount(ctx, d.before, req);
  for (const s of el.querySelectorAll('select[data-uk-assign]') as unknown as Iterable<HTMLSelectElement>) s.value = map[s.getAttribute('data-uk-assign') ?? ''] ?? '';
  (el.querySelector('[data-uk-submit="assign"]') as unknown as HTMLElement).click();
  assert.deepEqual(sent(), [], 'nothing sent');
  assert.match(el.querySelector('[data-uk-problem]')?.textContent ?? '', /DECLARE_RESERVES|CONFIRM_FORMATIONS/);
  // Section headings render in Godot's order.
  const heads = [...el.querySelectorAll('.uk-assign-section th')].map((h) => h.textContent);
  assert.deepEqual(heads, [...new Set(rows.map((r) => r.section))]);
  const st = cloneValue(d.before) as State;
  assert.ok(dispatch(ctx, st, req.decline!.action).success, 'Skip (No Declarations) = CONFIRM_FORMATIONS');
});

test('WARLORD DESIGNATION as FormationsDeclarationDialog._build_warlord_section: every CHARACTER that can lead, the current Warlord included (the engine offers leave it out), "(Auto-select)" first; a codex-blocked CHARACTER left out, as the engine refuses it', async () => {
  const { setupQueries, findSupremeCommanderUnit } = await import('@w40k/engine/phases/setup');
  const { humanContextFor, loadGodotSave } = await import('./codex-astartes-scenarios.ts');
  let checked = 0;
  for (const name of ['audit_378_formations', 'iss059b_support_formations', 'fullauto_formations', 'sw11e_s4_formations', 'sm11e_m4c_formations']) {
    const s = loadGodotSave(name);
    const ctx = humanContextFor(s);
    for (const p of [1, 2]) {
      const req = formationsRequest(ctx, s, p);
      if (req === null) continue;
      const chars = setupQueries.charactersForPlayer(ctx, s as never, p);
      const targets = req.assign!.rowTargets!.warlord.map((t) => t.id);
      assert.deepEqual(targets, ['', ...chars], `${name} P${p}: (Auto-select) + GameState.get_characters_for_player`);
      assert.equal(req.assign!.selected?.warlord, chars.length === 1 ? chars[0] : undefined, `${name} P${p}: the lone CHARACTER pre-selected, else Auto-select`);
      // The current Warlord is offered; the engine accepts designating it — unless a Supreme Commander must be the
      // Warlord (Godot's dialog lists the others all the same; FormationsPhase refuses them, copied GODOT DEFECT Y2-5).
      const cur = chars.find((c) => s.units[c].meta?.is_warlord === true);
      if (cur !== undefined) {
        const sc = String(findSupremeCommanderUnit(s as never, p) ?? '');
        const r = dispatch(ctx, cloneValue(s) as State, { type: 'DESIGNATE_WARLORD', unit_id: cur, player: p } as unknown as Action);
        assert.equal(r.success, sc === '' || sc === cur, `${name}: ${cur} (current Warlord; Supreme Commander ${sc || 'none'}): ${r.error ?? ''}`);
        if (sc !== '' && sc !== cur) assert.match(String(r.error), /has Supreme Commander and must be your Warlord/);
        checked++;
      }
    }
  }
  assert.ok(checked > 0, 'a save with a Warlord already designated');
  // TEST SETUP (no recorded army has one): a Custodes CHARACTER given the ANATHEMA PSYKANA keyword, under a
  // detachment that does not allow it. CustodesKatah.warlord_block_reason blocks it: the dialog leaves it out and
  // the engine refuses DESIGNATE_WARLORD for it.
  const s = loadGodotSave('iss059b_support_formations');
  const ctx = humanContextFor(s);
  const victim = 'U_SHIELD_CAPTAIN_A';
  s.units[victim].meta.keywords = [...s.units[victim].meta.keywords, 'ANATHEMA PSYKANA'];
  const r = dispatch(ctx, cloneValue(s) as State, { type: 'DESIGNATE_WARLORD', unit_id: victim, player: 1 } as unknown as Action);
  assert.equal(r.success, false);
  assert.match(String(r.error ?? (r.errors ?? []).join()), /ANATHEMA PSYKANA model cannot be your WARLORD/);
  const ids = formationsRequest(ctx, s, 1)!.assign!.rowTargets!.warlord.map((t) => t.id);
  assert.ok(!ids.includes(victim) && ids.includes('U_BLADE_CHAMPION_A'), ids.join());
});
