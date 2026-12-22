// OrkEnhancements11e.afterUnitShot copies the state at its first write only
// (most shots write nothing). Exactness against the eager version (the whole
// state deep-copied up front, kept here verbatim as the reference): on every
// Godot test board, as saved and with Temperamental Shokka / Supa-glowy Fing
// flags planted on random shooters (seeded), for every unit as the shooter
// (hit units: every other unit), the same diffs, the same dice, and the live
// state never written. Also the enhancement has() fast path (no enhancement
// listed: false) against the full name test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { hazardRolls } from '../src/damage/hazardous.ts';
import { F_SUPA_SEL, F_TSHOKKA, afterUnitShot, has, holder, mortalWoundsToUnit, runtMawApply, runtMawCandidates, useKey } from '../src/codex/orks/enhancements.ts';
import { group, usedThisPhase } from '../src/codex/orks/abilities.ts';
import { ENHANCEMENT_NAMES } from '../src/codex/orks/names.ts';
import { gint, unit } from '../src/codex/common.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { makeCtx } from './support/stratagem-goldens.ts';
import { REPO_40K } from './support/save-roundtrip.ts';

type O = Record<string, any>;

/** The pre-perf afterUnitShot (eager deep copy), logging aside. */
function eagerAfterUnitShot(env: O, shooterId: string, hitUnitIds: readonly unknown[]): Change[] {
  const all: Change[] = [];
  if (shooterId === '') return all;
  const work = cloneValue(env.state);
  const wenv = { ctx: env.ctx, state: work };
  const apply = (d: Change[]): void => {
    if (d.length > 0) applyChanges(work, d);
    all.push(...d);
  };
  const player = gint(unit(work, shooterId).owner, 0);
  const rm = holder(work, shooterId, 'enhanced_runt_maw');
  if (rm !== '' && !usedThisPhase(work, rm, useKey('enhanced_runt_maw'))) {
    const cands = runtMawCandidates(work, player, [...hitUnitIds]);
    if (cands.length === 1) apply(runtMawApply(work, player, rm, cands[0]).diffs as Change[]);
  }
  for (const gid of group(work, shooterId)) {
    const g = unit(work, gid);
    const ts = (g.flags ?? {})[F_TSHOKKA];
    if (ts === null || typeof ts !== 'object' || Array.isArray(ts)) continue;
    const d: Change[] = [{ op: 'remove', path: `units.${gid}.flags.${F_TSHOKKA}` } as Change];
    if (gint(ts.result ?? 0) === 1) {
      const models: O[] = g.models ?? [];
      for (let i = 0; i < models.length; i++) {
        if (models[i].alive ?? true) {
          d.push({ op: 'set', path: `units.${gid}.models.${i}.current_wounds`, value: 0 } as Change);
          d.push({ op: 'set', path: `units.${gid}.models.${i}.alive`, value: false } as Change);
        }
      }
    }
    apply(d);
  }
  for (const gid of group(work, shooterId)) {
    const g = unit(work, gid);
    const n = gint((g.flags ?? {})[F_SUPA_SEL] ?? 0);
    if (n <= 0) continue;
    const d: Change[] = [{ op: 'remove', path: `units.${gid}.flags.${F_SUPA_SEL}` } as Change];
    const rng = env.ctx.seeds.make();
    const hz = hazardRolls(g, 2 * n, rng);
    apply(d);
    if (hz.mortal_wounds > 0) apply(mortalWoundsToUnit(wenv as never, gid, hz.mortal_wounds, rng).diffs);
  }
  return all;
}

test('afterUnitShot copying at its first write gives the eager diffs and dice, and never writes the live state', () => {
  const saves = new URL('tests/saves/', REPO_40K);
  let seed = 31;
  const rand = (n: number): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  const tally = { boards: 0, cases: 0, nonEmpty: 0 };
  for (const f of readdirSync(saves).filter((x) => x.endsWith('.w40ksave'))) {
    let base: O;
    try {
      const r = loadSave(readFileSync(new URL(f, saves)), { codec: nodeGzipCodec }) as O;
      if (!r.ok || r.state?.units === undefined) continue;
      base = r.state;
    } catch {
      continue;
    }
    const planted = cloneValue(base) as O;
    const ids = Object.keys(planted.units);
    for (let i = 0; i < 3 && ids.length > 0; i++) {
      const u = planted.units[ids[rand(ids.length)]];
      u.flags = { ...(u.flags ?? {}), ...(rand(2) === 0 ? { [F_TSHOKKA]: { result: 1 + rand(3) } } : { [F_SUPA_SEL]: 1 + rand(2) }) };
    }
    for (const board of [base, planted]) {
      tally.boards += 1;
      const uids = Object.keys(board.units);
      for (const a of ['', ...uids]) {
        const label = `${f} ${board === base ? 'as saved' : 'planted'} shooter ${a}`;
        const hits = uids.filter((x) => x !== a);
        const mk = (st: O) => ({ ctx: makeCtx({ seeds: new SeedSource({ testModeSeed: 5, counter: 0 }) }), state: st });
        const e1 = mk(cloneValue(board));
        const want = eagerAfterUnitShot(e1, a, hits);
        const live = cloneValue(board) as O;
        const e2 = mk(live);
        const before = JSON.stringify(live);
        assert.deepEqual(afterUnitShot(e2 as never, a, hits), want, label);
        assert.equal(e2.ctx.seeds.counter, e1.ctx.seeds.counter, `${label}: dice`);
        assert.equal(JSON.stringify(live), before, `${label}: the live state was written`);
        tally.cases += 1;
        if (want.length > 0) tally.nonEmpty += 1;
      }
    }
  }
  console.log(`afterUnitShot lazy copy: ${JSON.stringify(tally)}`);
  assert.ok(tally.nonEmpty > 20, 'writes exercised');
});

test('enhancement has(): no enhancement listed answers false, as the name test does', () => {
  const st = { factions: { '1': { name: 'Orks', detachment: 'Dread Mob' } }, units: {} };
  const name = ENHANCEMENT_NAMES.dreadherder;
  for (const enh of [undefined, null, [], [name], [{ name }], ['Other']]) {
    const u = { id: 'U', owner: 1, meta: { keywords: ['ORKS'], ...(enh === undefined ? {} : { enhancements: enh }) } };
    const expect = Array.isArray(enh) && enh.length > 0 ? has(st, { ...u, meta: { ...u.meta } }, 'dreadherder') : false;
    assert.equal(has(st, u, 'dreadherder'), expect, JSON.stringify(enh));
  }
  assert.equal(has(st, {}, 'dreadherder'), false);
});
