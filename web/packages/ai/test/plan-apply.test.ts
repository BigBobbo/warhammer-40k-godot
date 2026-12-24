// plans/apply.ts: Main._apply_configured_plans (PM-7a), the menu's per-seat plan choice on the AI,
// and PlanManager.load_plan_file over the injected search path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AiContext } from '../src/context.ts';
import { createAiMemory } from '../src/memory.ts';
import { applyConfiguredPlans, loadPlanFile } from '../src/plans/apply.ts';
import { resolvePlanFor } from '../src/plans/consume.ts';
import { SHIPPED_PLANS_DIR, USER_PLANS_DIR } from '../src/plans/match.ts';
import { loadAiData } from './support/setup-oracle.ts';

const BASE = loadAiData();
const GRIP = 'orks_free_grab_grip_hammer_anvil.json';
const MINE = { ...(BASE.plans[GRIP] as object), name: 'My Grip' };
const DATA = { ...BASE, userPlans: { 'my_grip.json': MINE } };

/** set_player_plan & co. read only the memory, the data and the log. */
function ctx(lines: string[] = []): AiContext {
  const log = (m: string): void => void lines.push(m);
  return { mem: createAiMemory(), data: DATA, log, debug: log } as unknown as AiContext;
}

test('loadPlanFile: user://ai_plans/ from AiData.userPlans, res://data/ai_plans/ from AiData.plans, else {}', () => {
  assert.equal(loadPlanFile(DATA, SHIPPED_PLANS_DIR + GRIP).name, 'Orks — Da Free-Grab Grip');
  assert.equal(loadPlanFile(DATA, `${USER_PLANS_DIR}my_grip.json`).name, 'My Grip');
  assert.deepEqual(loadPlanFile(DATA, `${USER_PLANS_DIR}${GRIP}`), {});
  assert.deepEqual(loadPlanFile(DATA, 'user://elsewhere/my_grip.json'), {});
  assert.deepEqual(loadPlanFile({ ...BASE, userPlans: undefined }, `${USER_PLANS_DIR}my_grip.json`), {});
});

test('a plan path installs that plan for the AI seat (set_player_plan: no auto-match afterwards)', () => {
  const lines: string[] = [];
  const c = ctx(lines);
  const out = applyConfiguredPlans(c, { player1_type: 'HUMAN', player2_type: 'AI', player1_plan: SHIPPED_PLANS_DIR + GRIP, player2_plan: `${USER_PLANS_DIR}my_grip.json` });
  assert.deepEqual(out, ['Player 2 AI plan: My Grip']);
  assert.equal(c.mem.config.playerPlans.get(2)?.name, 'My Grip');
  assert.equal(c.mem.config.playerPlans.has(1), false, 'a human seat is never touched');
  assert.equal(c.mem.config.planAutoMatchAttempted.get(2), true);
  assert.equal(resolvePlanFor(c, 2, {}).name, 'My Grip');
  assert.ok(lines.some((l) => l === `Main: PM-7a — Player 2 plan: 'My Grip' (${USER_PLANS_DIR}my_grip.json)`), lines.join('\n'));
});

test('"none" suppresses (no plan, no auto-match); "" leaves the seat to auto-match', () => {
  const c = ctx();
  const out = applyConfiguredPlans(c, { player1_type: 'AI', player2_type: 'AI', player1_plan: 'none', player2_plan: '' });
  assert.deepEqual(out, ['Player 1 AI plan: None — playing off its own judgement', 'Player 2 AI plan: Auto (best match)']);
  assert.equal(c.mem.config.playerPlans.size, 0);
  assert.equal(c.mem.config.planAutoMatchAttempted.get(1), true, 'None: the attempted-match flag is set');
  assert.equal(c.mem.config.planAutoMatchAttempted.has(2), false, 'Auto: nothing set');
  assert.deepEqual(resolvePlanFor(c, 1, {}), {});
});

test('an unreadable plan path falls back to Auto with a warning; no plan_* keys = Auto', () => {
  const lines: string[] = [];
  const c = ctx(lines);
  assert.deepEqual(applyConfiguredPlans(c, { player2_type: 'AI', player2_plan: `${USER_PLANS_DIR}gone.json` }), []);
  assert.equal(c.mem.config.playerPlans.size, 0);
  assert.equal(c.mem.config.planAutoMatchAttempted.has(2), false);
  assert.ok(lines.some((l) => l.startsWith('WARNING: Main: PM-7a — could not read plan')), lines.join('\n'));
  assert.deepEqual(applyConfiguredPlans(ctx(), { player2_type: 'AI' }), ['Player 2 AI plan: Auto (best match)']);
  assert.deepEqual(applyConfiguredPlans(ctx(), {}), [], 'both seats HUMAN by default');
});

test('explicit seat types override game_config', () => {
  const c = ctx();
  applyConfiguredPlans(c, { player1_type: 'HUMAN', player1_plan: SHIPPED_PLANS_DIR + GRIP }, { 1: 'AI', 2: 'HUMAN' });
  assert.equal(c.mem.config.playerPlans.get(1)?.name, 'Orks — Da Free-Grab Grip');
});
