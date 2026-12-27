// ShootingController's GRENADE stratagem (Z2 sweep row 26): flows.grenadeOffer (_update_grenade_button_visibility:
// StratagemManager.get_grenade_eligible_units, CP >= 1; at 11e "grenade" resolves to EXPLOSIVES) and grenadeTargets
// (GrenadeTargetDialog step 2: RulesEngine.get_grenade_eligible_targets, enemies within 8"); the USE_GRENADE_STRATAGEM
// they build is accepted and returns the GrenadeResultDialog data (grenade_result: 6D6, mortal wounds, casualties).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { liveSessionFromRecipe } from '../src/setup.ts';
import * as F from '../src/flows.ts';
import { engineTables } from './support/cf-g01.ts';
import type { Dict } from '../src/flows.ts';

const SAVES = ['ork11e_orks_active', 'cus11e_c7_shoot', 'ork11e_ab_shoot', 'cus11e_c5_active'];
function shootingSession(save: string) {
  const r = loadSave(readFileSync(new URL(`../../../../40k/tests/saves/${save}.w40ksave`, import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  r.state.meta.phase = 8;
  return liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' });
}

test('grenadeOffer / grenadeTargets: the button, its units and targets, and the throw (USE_GRENADE_STRATAGEM) on a fixture with GRENADES units', () => {
  type Found = { save: string; s: ReturnType<typeof shootingSession>; unit: string; targets: ReturnType<typeof F.grenadeTargets> };
  let found = null as Found | null;
  for (const save of SAVES) {
    const s = shootingSession(save);
    for (let i = 0; i < 4; i++) { const w = F.pendingWindow(s.state); if (!w) break; s.dispatch(F.declineWindowAction(w)); }
    const offer = F.grenadeOffer(s.ctx, s.state);
    if (offer === null) continue;
    assert.equal(offer.label, `Use GRENADE (1 CP) — ${offer.units.length} unit${offer.units.length !== 1 ? 's' : ''}`);
    assert.equal(offer.player, Number(s.state.meta.active_player));
    for (const u of offer.units) {
      assert.equal(s.state.units[u.id].owner, offer.player, 'the active player\'s units');
      assert.ok((s.state.units[u.id].meta.keywords as string[]).some((k) => k.toUpperCase() === 'GRENADES'), `${u.id} has GRENADES`);
      const targets = F.grenadeTargets(s.ctx, s.state, u.id);
      if (targets.length > 0 && found === null) found = { save, s, unit: u.id, targets };
    }
    if (found) break;
  }
  assert.ok(found, `a fixture with a GRENADES unit within 8" of an enemy (${SAVES.join(', ')})`);
  const { s, unit, targets } = found as Found;
  for (const t of targets) assert.notEqual(s.state.units[t.id].owner, s.state.units[unit].owner, 'enemy targets only');
  const t = targets[0];
  const player = String(s.state.meta.active_player);
  const cp0 = Number(s.state.players[player].cp);
  const r = s.dispatch(t.action);
  assert.ok(r.success, r.error);
  const gr = (r.result as Dict).grenade_result as Dict;
  assert.equal((gr.dice_rolls as unknown[]).length, 6, 'Roll 6D6');
  assert.equal(Number(gr.mortal_wounds), (gr.dice_rolls as number[]).filter((v) => v >= 4).length, 'each 4+ = 1 mortal wound');
  assert.equal(Number(s.state.players[player].cp), cp0 - 1, '1 CP');
  assert.equal(s.state.units[unit].flags.has_shot, true, 'the GRENADES unit has shot');
  assert.ok(!(F.grenadeOffer(s.ctx, s.state)?.units ?? []).some((u) => u.id === unit), 'it is no longer offered');
});
