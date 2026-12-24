// Parity of the PASSIVE Codex: Orks (11e) datasheet abilities against
// Godot's own OrkAbilities11e (tools/parity/export_ork_passive_goldens.gd;
// Ork parity audit, session Z1): the three codex rosters (55 datasheets) on
// the GUT test board, in seven board variants (own Shooting phase; own Fight
// phase charged + riled up + arrived from reserves; the same flags in the own
// and in the opponent's Shooting phase; the activated-ability flags spread
// over the units; own Fight / Shooting phase with seven leaders attached and
// two units in the Hunta Rig). Godot recorded every attack_mods(actor, target, weapon)
// answer for each P1 unit x weapon x target, and per unit every other hook a
// passive ability answers through (defence mods, roll bonuses, move,
// leadership, lone operative, detection, overwatch, transport space, CP
// discount, actions, charge moves through models, engine, Shokk-boosta,
// Da Jump's Deep Strike). The port answers the same on Godot's own states.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cloneValue } from '../src/core/diff.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import type { HookEnv } from '../src/codex/hooks.ts';
import * as C from '../src/codex/orks/abilities-combat.ts';
import { transportSpace } from '../src/codex/orks/index.ts';
import { DATA, makeCtx, readFixture } from './support/stratagem-goldens.ts';
import type { Obj } from './support/stratagem-goldens.ts';
import { loadoutCtx } from './support/targeting-deps.ts';

const GOLDEN = new URL('./fixtures/godot-ork-passive-goldens.json.gz', import.meta.url);
const golden: Obj | null = existsSync(GOLDEN) ? readFixture(GOLDEN) : null;

function norm(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(norm);
  if (v !== null && typeof v === 'object') {
    const o = v as Obj;
    const out: Obj = {};
    for (const k of Object.keys(o).sort()) out[k] = norm(o[k]);
    return out;
  }
  if (typeof v === 'number' && Number.isFinite(v) && !Number.isInteger(v)) return Number(v.toPrecision(12));
  return v;
}

function unitAnswers(env: HookEnv, uid: string): Obj {
  const s = env.state as Obj;
  const u = s.units[uid] as Obj;
  const alive = (u.models ?? []).filter((m: Obj) => m.alive ?? true).length;
  return {
    defence_now: C.defenceModsNow(env, u),
    defence_melee: C.defenceMods(env, u, true),
    defence_ranged: C.defenceMods(env, u, false),
    iwp_8_4: C.incomingWoundPenalty(s, u, 8, 4),
    iwp_4_4: C.incomingWoundPenalty(s, u, 4, 4),
    charge: C.chargeRollBonus(s, uid),
    advance: C.advanceRollBonus(s, uid),
    move: C.moveModifier(env, u),
    skies: C.cannotTakeToSkies(s, uid),
    ld_pen: C.leadershipPenalty(env, uid),
    best_ld: C.bestLeadership(env, uid),
    lone_op: C.conditionalLoneOperative(env, u),
    detect: C.detectionRangeBonus(env, u),
    cannot_hidden: C.cannotBeHidden(s, u),
    no_overwatch: C.blocksFireOverwatch(s, uid),
    transport_space: transportSpace(s, uid, alive),
    cp_discount: C.stratagemCpDiscount(s, 'CRUSHING IMPACT', uid),
    engaged_action: C.engagedCanStartAction(s, uid),
    through_models: C.chargeMovesThroughModels(s, uid),
    engine: C.engineOf(s, uid),
    shokk: C.shokkBoostaActive(s, uid),
    deep_strike: C.grantsDeepStrikeAb(u),
  };
}

test('passive Ork datasheet abilities: attack_mods and the per-unit hooks match Godot on the three codex rosters', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = golden as Obj;
  const codex = registerCodexModules();
  const ctx = makeCtx({ codex, data: { ...DATA, loadout: loadoutCtx() } });
  const sources = new Set<string>();
  let calls = 0;
  for (const v of g.variants as Obj[]) {
    const env: HookEnv = { ctx, state: cloneValue(v.state) };
    const s = env.state as Obj;
    const wrong: string[] = [];
    for (const a of v.attacks as Obj[]) {
      const actor = s.units[a.a] as Obj;
      const weapon = (actor.meta.weapons as Obj[]).find((w) => String(w.name ?? '') === a.w) as Obj;
      const got = C.attackMods(env, actor, s.units[a.t], weapon, a.melee, {}, []);
      calls += 1;
      for (const src of (a.mods.sources ?? []) as Obj[]) sources.add(String(src.name ?? ''));
      if (JSON.stringify(norm(got)) !== JSON.stringify(norm(a.mods))) wrong.push(`${a.a} -> ${a.t} ${a.w}: ${JSON.stringify(norm(got))} vs Godot ${JSON.stringify(norm(a.mods))}`);
      // Godot's attack_mods as a direct caller sees it (with OrkEnhancements11e.merge_attack_mods).
      const full = C.attackModsWithEnhancements(env, actor, s.units[a.t], weapon, a.melee, {}, []);
      if (JSON.stringify(norm(full)) !== JSON.stringify(norm(a.mods))) wrong.push(`(with enhancements) ${a.a} -> ${a.t} ${a.w}: ${JSON.stringify(norm(full))} vs Godot ${JSON.stringify(norm(a.mods))}`);
    }
    assert.deepEqual(wrong.slice(0, 5), [], `${v.name}: ${wrong.length} attack_mods answers differ`);
    for (const uid of Object.keys(v.units)) {
      assert.deepEqual(norm(unitAnswers(env, uid)), norm(v.units[uid]), `${v.name}: ${uid}`);
      const u = v.units[uid] as Obj;
      for (const n of [...u.defence_melee.sources, ...u.defence_ranged.sources, ...u.charge.sources] as string[]) sources.add(n);
      if (u.move === 4) sources.add("Runnin' wiv da Herd (+4\" move)");
    }
  }
  assert.ok(calls > 13000, `attack_mods calls ${calls}`);
  // The passive sources the golden exercises (a silent fixture change would drop them).
  for (const name of ['Might Is Right', 'Tide of Muscle', 'Krumpin\' Time', 'More Dakka', 'Even More Dakka', 'Kustom Dakka', "Nazdreg's Know-wotz", 'Prophet of da Great Waaagh!', 'Deff from Above', 'Strafing Run', 'Go fer da Weak Spot', 'High-speed Carnage', 'Spiteful Power Trip', "Big an' Shooty", "Big an' Stompy", 'Mobile Arsenal', 'Finderz Keeperz', 'Walking Bastion', 'Dodge Dis!', 'Da Bigger Dey Iz…', 'Brutal Impact', "Sumfin' to Prove", 'Blitz Dem Gitz!', 'Madcap Artillery (wobbled)', 'Burna Bomb', 'Squig Barrage', 'Clever Know-wotz', 'Beastscent', "Bust 'Em",
    'Super Runts', 'Fully Loaded Butchery', 'Arrogant Invulnerability', 'Kustom Force Field', 'Blastajet Force Field', "Dread 'Ard", 'Mobile Fortress',
    'Trophy Hunters', 'Waaagh! Banner', 'Thundering Stampede', "Runnin' wiv da Herd (+4\" move)"]) {
    assert.ok(sources.has(name), `golden exercises ${name}`);
  }
});
