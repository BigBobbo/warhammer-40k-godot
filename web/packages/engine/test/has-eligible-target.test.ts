// rules/targeting.ts hasEligibleTarget (ShootingPhase.hasEligibleTargets' existence check) must
// equal Object.keys(getEligibleTargets(actor, board, deps, true)).length > 0 on every call: the same
// answer, the same log lines (Lone Operative / Psychic Veil / [INDIRECT FIRE], in order) and the
// same lazy loadout stamps left in the state. Checked at every cf SHOOTING hash point for every unit,
// as recorded and with the branches the recordings rarely reach forced on clones: the actor engaged
// (the [PISTOL] / engagement-range path, MONSTER / VEHICLE or not) and targets under Psychic Veil.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Phase } from '../src/state/schema.ts';
import { fromBundle, replaySegments } from '../src/replay/index.ts';
import type { ReplaySource, SegmentOptions } from '../src/replay/index.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { recordedMissions } from './support/recorded-missions.ts';
import { cloneValue } from '../src/core/index.ts';
import type { EngineContext } from '../src/core/registry.ts';
import { shootingFor } from '../src/phases/shooting/phase.ts';
import { getEligibleTargets, hasEligibleTarget } from '../src/rules/targeting.ts';
import { FLAG_PSYCHIC_VEIL } from '../src/effects/vocabulary.ts';

type Obj = { [key: string]: any };

const DIR = new URL('./fixtures/replay/', import.meta.url);
const CF = readdirSync(fileURLToPath(DIR)).filter((f) => /^cf_.*\.json\.gz$/.test(f)).sort();
const load = (f: string): ReplaySource => fromBundle(readReplayFile(fileURLToPath(new URL(f, DIR))) as Obj, f);
const UI: SegmentOptions = { beforeAction: (s) => void applyTokenLoadoutStamping(s) };

interface Tally { calls: number; yes: number; logged: number }

/** Both forms on their own clone of `s` for `unitId`: same answer, logs and state afterwards. */
function same(ctx: EngineContext, s: Obj, unitId: string, where: string, t: Tally): void {
  const a = cloneValue(s);
  const b = cloneValue(s);
  const la: string[] = [];
  const lb: string[] = [];
  const pa = shootingFor(ctx, a, null);
  const pb = shootingFor(ctx, b, null);
  const ref = Object.keys(getEligibleTargets(unitId, a, { ...pa.targeting, log: (l: string) => { la.push(l); } }, true)).length > 0;
  const got = hasEligibleTarget(unitId, b, { ...pb.targeting, log: (l: string) => { lb.push(l); } });
  assert.equal(got, ref, `${where}: ${unitId} answer`);
  assert.deepEqual(lb, la, `${where}: ${unitId} logs`);
  assert.deepEqual(b, a, `${where}: ${unitId} state (loadout stamps)`);
  t.calls++;
  if (ref) t.yes++;
  if (la.length > 0) t.logged++;
}

test('hasEligibleTarget == getEligibleTargets(first match) non-empty: answers, logs and stamps at every cf SHOOTING hash point (as recorded, actor engaged, targets veiled)', () => {
  const plain: Tally = { calls: 0, yes: 0, logged: 0 };
  const engaged: Tally = { calls: 0, yes: 0, logged: 0 };
  const veiled: Tally = { calls: 0, yes: 0, logged: 0 };
  let points = 0;
  for (const file of CF) {
    const source = load(file);
    let ctx: EngineContext | null = null;
    const opts = recordedMissions(source).options({
      ...UI,
      atHashPoint: (s: Obj) => {
        if (ctx === null || Number(s.meta?.phase) !== Phase.SHOOTING) return;
        points++;
        const ids = Object.keys(s.units ?? {});
        for (const unitId of ids) same(ctx, s, unitId, file, plain);
        // Every 4th hash point: each unit engaged; then every enemy of it veiled.
        if (points % 4 !== 0) return;
        for (const unitId of ids) {
          const e = cloneValue(s);
          e.units[unitId].flags = { ...(e.units[unitId].flags ?? {}), in_engagement: true };
          same(ctx, e, unitId, `${file} (engaged)`, engaged);
          const v = cloneValue(s);
          for (const id of ids) {
            if (v.units[id].owner !== v.units[unitId].owner) v.units[id].flags = { ...(v.units[id].flags ?? {}), [FLAG_PSYCHIC_VEIL]: true };
          }
          same(ctx, v, unitId, `${file} (veiled)`, veiled);
        }
      },
    });
    const ctxFor = opts.ctxFor!;
    replaySegments(source, Phase.SHOOTING, { ...opts, ctxFor: (src, entry) => (ctx = ctxFor(src, entry)) });
  }
  console.log(`hash points ${points}; as recorded ${JSON.stringify(plain)}; engaged ${JSON.stringify(engaged)}; veiled ${JSON.stringify(veiled)}`);
  assert.ok(points > 100, `${points} hash points`);
  for (const [name, t] of [['as recorded', plain], ['engaged', engaged], ['veiled', veiled]] as const) {
    assert.ok(t.calls > 200 && t.yes > 20 && t.yes < t.calls, `${name}: ${JSON.stringify(t)} (both answers reached)`);
  }
  assert.ok(veiled.logged > 20, `veiled: ${veiled.logged} calls logged (the Psychic Veil lines compared)`);
});
