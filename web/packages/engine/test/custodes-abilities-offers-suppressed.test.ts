// CustodesAbilities.offers_suppressed (CustodesAbilities.gd:860-870): ScenarioRunner's custodes_abilities
// policy (ScenarioRunner.gd:1914-1931) — a scenario that does not opt in ("custodes_abilities": true) gets
// NO ability cards from window_offers (the passive abilities still apply); every card path goes through
// window_offers (phase_start_entries :893-907, the re-offer after a use :1152). The engine's switch is
// ctx.settings.offersSuppressed (as SMAbilitiesC). Godot's own oracle: the windowed scenarios
// sp/cus11e_psy_chaff_volley and sp/attached_char_untargetable_11e (no opt-in) pass in Godot only because
// the cards are not offered (Y2's run-all failed on them: a Purity of Execution / Moment Shackle card
// opened a window Godot never opens).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { windowOffers, phaseStartEntries } from '../src/codex/custodes/abilities.ts';
import { DATA, makeCtx } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { REPO_40K } from './support/save-roundtrip.ts';
import { runConverted } from './support/scenarios/run.ts';

const board = (save: string): Obj => {
  const r = loadSave(readFileSync(new URL(`tests/saves/${save}.w40ksave`, REPO_40K)), { codec: nodeGzipCodec }) as Obj;
  assert.ok(r.ok, r.error);
  return r.state as Obj;
};
const envFor = (state: Obj, suppressed: boolean) => ({ ctx: makeCtx({ codex: registerCodexModules(), data: DATA, settings: { offersSuppressed: suppressed } as never }), state });

test('offers_suppressed: no ability card from window_offers / phase_start_entries; the cards are back when opted in', () => {
  // tests/saves/cus11e_c7_round1 (Command, R1): Sword of the Throne opens phase_start for the Blade Champion
  const st = board('cus11e_c7_round1');
  const on = envFor(st, false);
  const off = envFor(st, true);
  const ctx = { phase: 'command', window_id: 'phase_start' };
  assert.ok(windowOffers(on as never, 1, 'phase_start', ctx).some((o) => o.stratagem_id === 'cus11e_ab_sword_of_the_throne'), 'opted in: Sword of the Throne offered');
  assert.equal(phaseStartEntries(on as never, 6).length > 0, true, 'opted in: the phase_start window opens');
  assert.deepEqual(windowOffers(off as never, 1, 'phase_start', ctx), [], 'suppressed: no card');
  assert.deepEqual(phaseStartEntries(off as never, 6), [], 'suppressed: no phase_start window');
  // through the registered window_offers hook (StratagemManager.get_all_window_offers' codex step)
  const hook = (e: Obj): string[] => (e.ctx.codex.concat('window_offers', e, 1, 'phase_start', ctx) as Obj[]).map((o) => String(o.stratagem_id)).filter((s) => s.startsWith('cus11e_ab_'));
  assert.ok(hook(on).length > 0 && hook(off).length === 0, `hook: ${hook(on)} / ${hook(off)}`);
});

test("the Godot scenarios that do not opt in (sp/cus11e_psy_chaff_volley, sp/attached_char_untargetable_11e) pass (Godot's own result)", () => {
  const all = JSON.parse(readFileSync(new URL('./fixtures/scenarios/converted.json', import.meta.url), 'utf8')) as Obj;
  const list: Obj[] = Array.isArray(all) ? all : (all.scenarios ?? Object.values(all));
  for (const id of ['cus11e_psy_chaff_volley', 'attached_char_untargetable_11e']) {
    const c = list.find((x) => x.id === id);
    assert.ok(c, `${id} converted`);
    assert.equal(c!.options?.custodes_abilities ?? false, false, `${id} does not opt in`);
    const r = runConverted(c as never);
    assert.equal(r.outcome, 'pass', `${id}: ${JSON.stringify(r).slice(0, 300)}`);
  }
});
