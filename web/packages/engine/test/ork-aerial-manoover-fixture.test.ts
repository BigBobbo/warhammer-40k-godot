// The board / e2e fixture tests/saves/ork11e_aerial_manoover_pretrigger.w40ksave (Godot-built by
// 40k/tests/helpers/gen_ork11e_aerial_manoover_fixture.gd: the Deffkoptas with their codex
// datasheet, "Aerial Manoover", saved in P2's Charge phase): in P2's Fight phase the port's
// OrkAbilities11e.window_offers(1, 'fight_phase_end') equals Godot's on the same state
// (test/fixtures/godot-ork-aerial-manoover-offer.json), AERIAL MANOOVER on the Deffkoptas
// included, and USE puts them in strategic reserves.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyChanges } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import * as A from '../src/codex/orks/abilities-activated.ts';
import { DATA, makeCtx } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { loadoutCtx } from './support/targeting-deps.ts';
import { REPO_40K } from './support/save-roundtrip.ts';
import { SeedSource } from '../src/rng/index.ts';
import { UnitStatus } from '../src/state/schema.ts';

const golden = JSON.parse(readFileSync(new URL('./fixtures/godot-ork-aerial-manoover-offer.json', import.meta.url), 'utf8')) as Obj;

test('AERIAL MANOOVER fixture: the fight_phase_end offers equal Godot, and USE places the Deffkoptas in strategic reserves', () => {
  const r = loadSave(readFileSync(new URL(`tests/saves/${golden.save}`, REPO_40K)), { codec: nodeGzipCodec }) as Obj;
  assert.ok(r.ok);
  const s = r.state as Obj;
  assert.equal(s.meta.phase, 9, 'saved in the Charge phase (board: &phase=10)');
  assert.equal(s.meta.active_player, golden.active_player);
  s.meta.phase = golden.phase;
  const env = { ctx: makeCtx({ codex: registerCodexModules(), seeds: new SeedSource({ testModeSeed: 1 }), data: { ...DATA, loadout: loadoutCtx() } }), state: s };
  const offers = A.windowOffers(env, golden.player, golden.window_id, {});
  assert.deepEqual(JSON.parse(JSON.stringify(offers)), golden.offers);
  const res = A.use(env, golden.player, 'ork11e_ab_aerial_manoover', 'U_DEFFKOPTAS_A', { window_id: golden.window_id }) as Obj;
  assert.equal(res.success, true, String(res.error ?? ''));
  applyChanges(s, res.diffs as Change[]);
  assert.equal(s.units.U_DEFFKOPTAS_A.status, UnitStatus.IN_RESERVES);
  assert.equal(s.units.U_DEFFKOPTAS_A.reserve_type, 'strategic_reserves');
});
