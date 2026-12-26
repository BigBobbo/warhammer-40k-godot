// GODOT DEFECT AI2-HI-VEHICLE: StratagemManager.get_heroic_intervention_eligible_units_11e lets a VEHICLE in when it is a
// CHARACTER or a WALKER; ChargePhase._validate_use_heroic_intervention refuses every VEHICLE that is not a WALKER. So a
// CHARACTER VEHICLE (Wazdakka Gutsmek) is listed — the AI picks it, the board's offer lists it — and its USE is refused.
// Fixed: the list follows the validator. State: AI2's human game cf_g01 --human 2 --active (desktop, faithful) seq 665,
// the end-of-charge Heroic Intervention window for P2 (test/fixtures/ai2-hi-vehicle-seq665.json.gz).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { State } from '../src/core/index.ts';
import { engineContextFor } from '../src/replay/engine-context.ts';
import { heroicInterventionEligibleUnits11e } from '../src/stratagems/core/charge-fight.ts';

type O = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- dump JSON
const WAZ = 'U_WAZDAKKA_GUTSMEK_A';

function at(fixed: boolean): { st: State; ctx: ReturnType<typeof engineContextFor>; listed: string[]; useValid: boolean } {
  const d = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/ai2-hi-vehicle-seq665.json.gz', import.meta.url))).toString('utf8')) as O;
  const st = structuredClone(d.before.state) as O;
  st.meta.rules_profile = { fixed: fixed ? ['AI2-HI-VEHICLE'] : [] };
  const ctx = engineContextFor({ initialState: st as State });
  const listed = heroicInterventionEligibleUnits11e(ctx, st as State, 2).map((r) => String(r.unit_id));
  const h = ctx.registry.get(Number(st.meta.phase))! as unknown as { validate(c: unknown, s: unknown, a: unknown): { valid: boolean } };
  const useValid = h.validate(ctx, st, { type: 'USE_HEROIC_INTERVENTION', player: 2, unit_id: WAZ, mode: 'leap_to_defend' }).valid;
  return { st: st as State, ctx, listed, useValid };
}

test('AI2-HI-VEHICLE faithful: Wazdakka Gutsmek (CHARACTER VEHICLE, not a WALKER) is listed and its USE refused', () => {
  const r = at(false);
  assert.deepEqual(((r.st as O).units[WAZ].meta.keywords as string[]).filter((k) => ['CHARACTER', 'VEHICLE', 'WALKER'].includes(k)), ['CHARACTER', 'VEHICLE']);
  assert.ok(r.listed.includes(WAZ), JSON.stringify(r.listed));
  assert.equal(r.useValid, false);
});

test('AI2-HI-VEHICLE fixed: the list follows the validator (no non-WALKER VEHICLE)', () => {
  const r = at(true);
  assert.ok(!r.listed.includes(WAZ), JSON.stringify(r.listed));
  assert.equal(r.useValid, false);
  const h = r.ctx.registry.get(Number((r.st as O).meta.phase))! as unknown as { validate(c: unknown, s: unknown, a: unknown): { valid: boolean; errors?: string[] } };
  for (const uid of r.listed) {
    const kws = ((r.st as O).units[uid].meta.keywords ?? []) as string[];
    assert.ok(!kws.includes('VEHICLE') || kws.includes('WALKER'), `${uid}: ${kws.join(',')}`);
    const v = h.validate(r.ctx, r.st, { type: 'USE_HEROIC_INTERVENTION', player: 2, unit_id: uid, mode: 'leap_to_defend' });
    assert.ok(!(v.errors ?? []).some((e) => /VEHICLE/.test(e)), `${uid}: ${JSON.stringify(v.errors)}`);
  }
});
