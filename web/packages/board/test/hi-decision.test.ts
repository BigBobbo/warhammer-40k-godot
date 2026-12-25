// Y1 human-game (coordinator, wave 11): a board that never saw the heroic_intervention decision_required event (a
// networked page, a reload) only had ChargePhase's template "Use Heroic Intervention" (no unit_id), refused "No unit
// specified for Heroic Intervention". heroicInterventionDecision rebuilds HeroicInterventionDialog's per-unit prompt
// from the state, and asDispatchable never offers the template.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { availableActionsFor } from '../src/actions.ts';
import * as F from '../src/flows.ts';
import { engineTables } from './support/cf-g01.ts';
import type { Dict } from '../src/flows.ts';

test('END_CHARGE on hi_pretrigger: the HI decision rebuilt from the state lists the units; the template is not dispatchable', () => {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/hi_pretrigger.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  const s = liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 42, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'reenter' } as never);
  assert.equal(F.heroicInterventionDecision(s.ctx, s.state), null, 'nothing awaited before END_CHARGE');
  const end = availableActionsFor(s.ctx, s.state).actions.find((a) => a.type === 'END_CHARGE')!;
  const { description: _d, ...clean } = end;
  assert.ok(s.dispatch(clean).success);
  const tpl = availableActionsFor(s.ctx, s.state).actions.find((a) => a.type === 'USE_HEROIC_INTERVENTION');
  assert.ok(tpl && !tpl.unit_id, 'the engine offers the unit-less template');
  assert.equal(F.asDispatchable(tpl as Dict), null, 'never a button');
  const d = F.heroicInterventionDecision(s.ctx, s.state);
  assert.ok(d && d.kind === 'heroic_intervention' && d.player === 1, JSON.stringify(d));
  const answers = F.decisionAnswers((a) => s.validate(a), availableActionsFor(s.ctx, s.state).actions as Dict[], d!, s.state);
  const uses = answers.filter((a) => a.type === 'USE_HEROIC_INTERVENTION');
  assert.ok(uses.length >= 1 && uses.every((a) => typeof a.unit_id === 'string' && a.unit_id !== ''), JSON.stringify(uses.map((a) => a.description)));
  assert.ok(uses.some((a) => a.unit_id === 'U_CONTEMPTOR-ACHILLUS_DREADNOUGHT_H' && a.mode === 'into_the_fray'));
  assert.ok(answers.some((a) => a.type === 'DECLINE_HEROIC_INTERVENTION'));
});
