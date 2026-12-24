// G4 / G5 (AI4's app-turn findings): every recorded successful charge in these replay games, made with the board's
// Snap to Contact, is accepted by the phase — Godot's per-model snap (ChargeController._on_auto_path_charge) with the
// 11e targets inferred from the moves (ISS-049 _infer_11e_targets_from_moves), else the AI's legal charge formation
// (AIDecisionMaker._compute_charge_move) when the per-model snap is refused as a whole. Measured on all 19 replay
// fixtures when written: before 116 / 209 accepted, after 209 / 209 (138 per-model, 71 the AI formation).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGodotJson } from '@w40k/engine/state';
import { liveSessionFromBundle } from '../src/index.ts';
import type { BundleLike } from '../src/index.ts';
import * as F from '../src/flows.ts';
import type { Dict } from '../src/flows.ts';
import { aiChargeMoveActions } from '../src/charge-fallback.ts';
import { engineTables } from './support/cf-g01.ts';

const DIR = new URL('../../engine/test/fixtures/replay/', import.meta.url);
const GAMES = ['cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz', 'g03_cvo_disruption_vs_purge_the_foe_2_4003.json.gz', 'g11_cvc_take_and_hold_mirror_2_4011.json.gz'];

for (const g of GAMES) {
  test(`${g}: every recorded successful charge snaps into a move the phase accepts (per-model snap, else the AI formation)`, () => {
    const B = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(new URL(g, DIR))))) as BundleLike & Dict;
    const acts = B.actions as Dict[];
    let n = 0;
    let viaAi = 0;
    let inferredHelped = 0;
    for (let i = 0; i < acts.length; i++) {
      const a = (acts[i].action ?? acts[i]) as Dict;
      if (a.type !== 'APPLY_CHARGE_MOVE') continue;
      const s = liveSessionFromBundle(B, engineTables(), i + 1, { seats: 'recorded', warm: true });
      const uid = String(a.actor_unit_id);
      if (!s.state.phase_state?.charge?.pending_charges?.[uid]?.distance) continue;
      n++;
      const r = F.snapToContact(s.ctx, s.state, uid);
      const snap = (r.actions ?? []).filter((x) => x.type !== 'COMPLETE_UNIT_CHARGE');
      let ok = snap.length > 0 && s.trial(snap).valid;
      if (ok && snap[0].payload.target_unit_ids && !s.trial([{ ...snap[0], payload: { per_model_paths: snap[0].payload.per_model_paths } }]).valid) inferredHelped++;
      if (!ok) {
        const ai = (aiChargeMoveActions(s.ctx, s.state, uid) ?? []).filter((x) => x.type !== 'COMPLETE_UNIT_CHARGE');
        const v = ai.length ? s.trial(ai) : { valid: false, reason: 'no AI formation' };
        assert.ok(v.valid, `${uid} at action ${i + 1}: neither the snap nor the AI formation is accepted (${v.reason})`);
        ok = true;
        viaAi++;
      }
    }
    assert.ok(n > 0, 'the game has successful charges');
    process.stdout.write(`# ${g}: ${n} charges, ${n - viaAi} per-model snap (${inferredHelped} needed the inferred targets), ${viaAi} the AI formation\n`);
  });
}

test('the drag path carries the inferred targets too (chargeMoveActions)', () => {
  const B = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(new URL(GAMES[0], DIR))))) as BundleLike & Dict;
  const acts = B.actions as Dict[];
  const i = acts.findIndex((e) => ((e.action ?? e) as Dict).type === 'APPLY_CHARGE_MOVE');
  const s = liveSessionFromBundle(B, engineTables(), i + 1, { seats: 'recorded', warm: true });
  const a = (acts[i].action ?? acts[i]) as Dict;
  const r = F.snapToContact(s.ctx, s.state, String(a.actor_unit_id));
  const p = r.actions![0].payload.per_model_paths as Dict;
  const [k] = Object.keys(p);
  const [[x0, y0], [x1, y1]] = p[k] as number[][];
  const [apply] = F.chargeMoveActions(s.state, String(a.actor_unit_id), x1 - x0, y1 - y0);
  assert.ok(Array.isArray(apply.payload.target_unit_ids) && apply.payload.target_unit_ids.length > 0, JSON.stringify(apply.payload.target_unit_ids));
});
