// Wave 13 (Z5): fixed-mode tests for the Space Marines / Space Wolves copied Godot defects
// R5, Z5-A1, Z5-A2, Z5-B2, Z5-C1, Z5-C2, C1-1 (.llm/defect-fix-plan.md §5 / §6). Each test runs the
// site Godot-faithful (the defect reproduced) and fixed (godotDefectsWithout(id)), and asserts the
// fixed behaviour; the faithful assertions are the ones the existing goldens already pin.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { godotDefectsWithout, GODOT_FAITHFUL } from '../src/engine/defects.ts';
import type { GodotDefectId } from '../src/engine/defects.ts';
import { ChargeMove } from '../src/rules/movetypes/charge-move.ts';
import { SeedSource } from '../src/rng/seeds.ts';

type Dict = Record<string, any>;

const ctxWith = (defects: ReadonlySet<GodotDefectId>) => createContext({ registry: new PhaseRegistry([]), settings: { godotDefects: defects } as never });

test('R5 fixed: PURGATION RUN (SMAbilitiesC.blocks_charge) stops an 11e charge declaration', () => {
  const unit: Dict = { id: 'U_LS', owner: 1, status: 2, flags: {}, meta: { keywords: [] }, models: [{ id: 'm1', alive: true, position: { x: 400, y: 400 } }] };
  const board: Dict = { units: { U_LS: unit }, meta: { battle_round: 2, active_player: 1 } };
  for (const fixed of [false, true]) {
    const ctx = ctxWith(fixed ? godotDefectsWithout('R5') : GODOT_FAITHFUL);
    ctx.codex.register('blocks_charge', () => false, 'CustodesAbilities.blocks_charge').register('blocks_charge', () => true, 'SMAbilitiesC.blocks_charge');
    const env = { ctx, eng: { isUnitEngaged: () => false } } as never;
    const e = new ChargeMove().eligible(env, 'U_LS', board);
    if (fixed) {
      assert.equal(e.eligible, false, 'fixed: SMAbilitiesC blocks the charge');
      assert.match(String(e.reasons[0]), /PURGATION RUN/);
    } else {
      // Godot ChargeMove11e.gd:48 asks CustodesAbilities only (the copied defect)
      assert.ok(!(e.reasons ?? []).some((r: string) => /PURGATION RUN|Mobile Hunter/.test(r)), 'faithful: not blocked by SMAbilitiesC');
    }
  }
});

test('C1-1 fixed: Assault Shooting (10.05) counts every module\'s ranged_attacks_have_assault grant', async () => {
  const { sw11eAssault, AssaultShooting } = await import('../src/rules/shootingtypes/assault.ts');
  for (const script of ['OrkDetachments11e', 'SWArmyRules11e', 'SWAbilities11e', 'SMAbilitiesC']) {
    for (const fixed of [false, true]) {
      const ctx = ctxWith(fixed ? godotDefectsWithout('C1-1') : GODOT_FAITHFUL);
      ctx.codex.register('ranged_attacks_have_assault', () => true, `${script}.ranged_attacks_have_assault`);
      const env = { ctx, state: { units: {} } } as never;
      assert.equal(sw11eAssault({}, env), fixed || script === 'SWArmyRules11e', `${script} ${fixed ? 'fixed' : 'faithful'}`);
      // a Wind Walker-style grant on a unit without [ASSAULT] weapons that advanced: eligible for 10.05 only when fixed
      const unit: Dict = { id: 'U', owner: 1, status: 2, flags: { advanced: true }, meta: { keywords: ['INFANTRY'], weapons: [{ name: 'Bolt pistol', type: 'Ranged', special_rules: '' }] }, models: [{ id: 'm1', alive: true, position: { x: 400, y: 400 } }] };
      const board: Dict = { units: { U: unit }, meta: { battle_round: 2, active_player: 1 } };
      const deps = { env, checkUnitsInEngagementRange: () => false, isUnitEngaged: () => false, isUnitUnengaged: () => true } as never;
      const e = AssaultShooting.eligible('U', board, deps);
      assert.equal(e.eligible, fixed || script === 'SWArmyRules11e', `${script} ${fixed ? 'fixed' : 'faithful'}: 10.05 eligibility (${e.reasons.join('; ')})`);
    }
  }
});

test('Z5-C2 fixed: Seeker of the Unfound counts a terrain objective\'s host area (14.02)', async () => {
  const C = await import('../src/codex/space_marines/abilities-c.ts');
  // Vulkan 8.75" from the marker of an objective hosted by a 20" x 10" area piece, inside that area
  const vulkan: Dict = {
    id: 'U_VULKAN', owner: 1, status: 2, flags: { [C.F_SEEKER_OBJ]: 'obj_t' },
    meta: { name: "Vulkan He'stan", keywords: ['ADEPTUS ASTARTES', 'INFANTRY', 'CHARACTER'], abilities: [{ name: 'Seeker of the Unfound' }] },
    models: [{ id: 'm1', alive: true, base_mm: 40, position: { x: 1150, y: 800 } }],
  };
  const state: Dict = {
    factions: { '1': { name: 'Space Marines' } },
    units: { U_VULKAN: vulkan },
    meta: { battle_round: 2, active_player: 1, phase: 6 },
    board: {
      objectives: [{ id: 'obj_t', position: { x: 800, y: 800 }, source_pieces: ['T1'] }],
      terrain_features: [{ id: 'T1', piece_class: 'area', type: 'area', polygon: [{ x: 400, y: 600 }, { x: 1200, y: 600 }, { x: 1200, y: 1000 }, { x: 400, y: 1000 }] }],
    },
  };
  for (const fixed of [false, true]) {
    const ctx = ctxWith(fixed ? godotDefectsWithout('Z5-C2') : GODOT_FAITHFUL);
    assert.equal(C.seekerActive({ ctx, state } as never, vulkan), fixed, fixed ? 'fixed: within the terrain area = within range' : 'faithful: open-ground 3.787" only');
  }
});

test('Z5-A2 fixed: a power recorded by SWCommon.librarius_use_diffs (power key) blocks its SMAbilitiesA / SWAbilities11e re-use this phase', async () => {
  const SMA = await import('../src/codex/space_marines/abilities-a-core.ts');
  const SWA = await import('../src/codex/space_wolves/abilities-core.ts');
  const { librariusUseDiffs } = await import('../src/codex/astartes/common.ts');
  const { applyStateChanges } = await import('../src/core/diff.ts');
  const cases = [
    { name: 'SMAbilitiesA', faction: 'Space Marines', sheet: 'Librarian in Terminator Armour', kw: ['ADEPTUS ASTARTES', 'PSYKER', 'INFANTRY', 'CHARACTER'], slug: 'thunderous_force', power: 'Thunderous Force', check: (s: Dict) => SMA.psychicBudgetCheck(s, 'U_P', 'thunderous_force') },
    { name: 'SWAbilities11e', faction: 'Space Wolves', sheet: 'Rune Priest', kw: ['ADEPTUS ASTARTES', 'SPACE WOLVES', 'PSYKER', 'INFANTRY', 'CHARACTER'], slug: 'storm_caller', power: 'Storm Caller', check: (s: Dict) => SWA.canUsePsychic(s, 'U_P', 'storm_caller') },
  ];
  for (const c of cases) {
    for (const fixed of [false, true]) {
      const s: Dict = {
        factions: { '1': { name: c.faction } },
        meta: { battle_round: 2, active_player: 1, phase: 8, ...(fixed ? { rules_profile: { fixed: ['Z5-A2'] } } : {}) },
        units: { U_P: { id: 'U_P', owner: 1, status: 2, flags: {}, meta: { name: c.sheet, keywords: c.kw, abilities: [{ name: 'Psyker level 2' }] }, models: [{ id: 'm1', alive: true, position: { x: 400, y: 400 } }] } },
      };
      assert.equal(c.check(s).ok, true, `${c.name}: usable before any use`);
      // the same power used through SWCommon's Librarius record (it stores the power KEY, "thunderous force")
      applyStateChanges(s as never, librariusUseDiffs(null, s, 'U_P', c.power, 1) as never);
      assert.deepEqual(s.units.U_P.flags.sw11e_psy_phase_names, [c.power.toLowerCase()], 'SWCommon records the power key');
      const r = c.check(s);
      if (fixed) {
        assert.equal(r.ok, false, `${c.name} fixed: already used this phase`);
        assert.match(String(r.reason), /already used/);
      } else {
        assert.ok(!/already used/.test(String(r.reason ?? '')), `${c.name} faithful: the slug "${c.slug}" does not match the key (${r.reason})`);
      }
    }
  }
});

test('Z5-A1 fixed: mortal wounds spill bodyguard -> attached character with the character\'s own FNP (06.02 / 24.12)', async () => {
  const A = await import('../src/codex/space_marines/abilities-a-cards.ts');
  const B = await import('../src/codex/space_marines/codex-b-action.ts');
  const mk = (): Dict => ({
    units: {
      U_BG: { id: 'U_BG', owner: 2, status: 2, flags: {}, attachment_data: { attached_characters: ['U_CH'] }, meta: { name: 'Bodyguard', keywords: ['INFANTRY'], stats: {} }, models: [{ id: 'b1', alive: true, wounds: 2, current_wounds: 2, position: { x: 400, y: 400 } }] },
      U_CH: { id: 'U_CH', owner: 2, status: 2, flags: {}, attached_to: 'U_BG', meta: { name: 'Leader', keywords: ['INFANTRY', 'CHARACTER'], stats: { fnp: 2 } }, models: [{ id: 'c1', alive: true, wounds: 5, current_wounds: 5, position: { x: 420, y: 400 } }] },
    },
    meta: { battle_round: 2, active_player: 1 },
  });
  for (const [site, fn] of [['abilities-a-cards', A.mortalWounds], ['codex-b-action', B.mortalWounds]] as const) {
    for (const fixed of [false, true]) {
      const ctx = createContext({ registry: new PhaseRegistry([]), seeds: new SeedSource({ testModeSeed: 4242, counter: 0 }), settings: { godotDefects: fixed ? godotDefectsWithout('Z5-A1') : GODOT_FAITHFUL } as never });
      const state = mk();
      const r = fn({ ctx, state } as never, 'U_BG', 10);
      const chDead = r.diffs.some((d: Dict) => String(d.path) === 'units.U_CH.models.0.alive' && d.value === false);
      const bgDead = r.diffs.some((d: Dict) => String(d.path) === 'units.U_BG.models.0.alive' && d.value === false);
      assert.ok(bgDead, `${site} ${fixed ? 'fixed' : 'faithful'}: bodyguard (2W, no FNP) is destroyed`);
      // faithful: Godot rolls FNP at the first component only; the leader takes 8 unsaved wounds and dies.
      // fixed: the leader's FNP 2+ is rolled on each of the 8 spilled wounds (seeded: it survives).
      assert.equal(chDead, !fixed, `${site} ${fixed ? 'fixed' : 'faithful'}: leader destroyed = ${!fixed} (diffs ${JSON.stringify(r.diffs)})`);
    }
  }
});

test('Z5-B2 fixed: optics-flag-cleared-after-shot (the re-applied USE diffs cannot set the cover flag again)', async () => {
  const { ShootingPhase } = await import('../src/phases/shooting/phase.ts');
  const { createResult } = await import('../src/phases/base.ts');
  const { Tx } = await import('../src/core/tx.ts');
  const { applyChanges } = await import('../src/core/diff.ts');
  const { Phase } = await import('../src/state/schema.ts');
  const { F_OPTICS_COVER } = await import('../src/codex/space_marines/abilities-b-core.ts');
  const { onUnitHasShot } = await import('../src/codex/space_marines/abilities-b.ts');
  for (const fixed of [false, true]) {
    const { makeCtx } = await import('./support/stratagem-goldens.ts');
    const ctx = makeCtx({ seeds: new SeedSource({ testModeSeed: 4242, counter: 0 }), settings: { godotDefects: fixed ? godotDefectsWithout('Z5-B2') : GODOT_FAITHFUL } as never });
    ctx.codex.register('on_unit_has_shot', (env, uid) => onUnitHasShot(env, uid), 'SMAbilitiesB.on_unit_has_shot');
    const state: Dict = {
      units: {
        U_ELIM: { id: 'U_ELIM', owner: 1, status: 2, flags: {}, meta: { name: 'Eliminator Squad', keywords: ['ADEPTUS ASTARTES', 'INFANTRY'] }, models: [{ id: 'm1', alive: true, wounds: 2, current_wounds: 2, position: { x: 400, y: 400 } }] },
        U_BOYZ: { id: 'U_BOYZ', owner: 2, status: 2, flags: {}, meta: { name: 'Boyz', keywords: ['INFANTRY'] }, models: [{ id: 'b1', alive: true, wounds: 1, current_wounds: 1, position: { x: 900, y: 400 } }] },
      },
      meta: { phase: Phase.SHOOTING, battle_round: 2, active_player: 1 },
    };
    const tx = new Tx(state);
    const sp = new ShootingPhase(ctx as never, state as never, tx);
    sp.L._ork11e_post_shot_queue.push('U_ELIM');
    // the action's own diffs: the Special-issue Optics USE (cover) made before the shot, in the same result
    const use = { op: 'set', path: `units.U_ELIM.flags.${F_OPTICS_COVER}`, value: true };
    const out = sp.ork11eRunPostShotWindows(createResult(true, [use as never]));
    assert.equal(Object.hasOwn(state.units.U_ELIM.flags, F_OPTICS_COVER), false, 'the in-place end cleared the flag');
    // BasePhase re-applies the result's changes after the action
    applyChanges(state, out.changes ?? []);
    assert.equal(Object.hasOwn(state.units.U_ELIM.flags, F_OPTICS_COVER), !fixed, `${fixed ? 'fixed' : 'faithful'}: cover flag after the re-apply`);
  }
});

test('Z5-C1 fixed: the Aquilon Optics once-only re-roll is spent across board copies, as diffs (undoable)', async () => {
  const { takeSingleReroll, singleRerollAvailable } = await import('../src/codex/custodes/stratagems/shooting.ts');
  const { takeAttackSpends } = await import('../src/attack/spend-queue.ts');
  const { applyChanges, applyReverse, cloneValue } = await import('../src/core/diff.ts');
  const { F_AQUILON, PT_FLAG } = await import('../src/codex/space_marines/abilities-c.ts');
  const key = '2:1:3';
  const mk = (): Dict => ({
    units: {
      U_LANCER: { id: 'U_LANCER', owner: 1, status: 2, meta: { name: 'Gladiator Lancer', keywords: ['VEHICLE'] }, models: [{ id: 'm1', alive: true }],
        flags: { [F_AQUILON]: { hit: true, wound: true, damage: true, key }, [PT_FLAG]: { hit: true, wound: true, damage: true, sm11e_aquilon: true } } },
    },
    meta: { battle_round: 2, active_player: 1, phase: 3 },
  });
  for (const fixed of [false, true]) {
    const label = fixed ? 'fixed' : 'faithful';
    const ctx = ctxWith(fixed ? godotDefectsWithout('Z5-C1') : GODOT_FAITHFUL);
    const live = mk();
    const env = { ctx, state: live };
    // the attack runs on a board copy of the live unit (unitsWorkBoard / create_snapshot)
    const copy1 = cloneValue(live.units.U_LANCER) as Dict;
    assert.equal(takeSingleReroll(env as never, copy1, 'hit'), true, `${label}: the hit re-roll is taken`);
    assert.equal(singleRerollAvailable(copy1, 'hit', false), false, `${label}: the attack's own copy reads it spent`);
    assert.equal(takeSingleReroll(env as never, copy1, 'wound'), true, `${label}: the wound re-roll is taken`);
    const spends = takeAttackSpends(env);
    assert.equal(live.units.U_LANCER.flags[PT_FLAG].hit, true, `${label}: no in-place write on the live unit from a board-copy attack`);
    const applied = applyChanges(live, spends); // the phase applies the attack's result diffs
    const copy2 = cloneValue(live.units.U_LANCER) as Dict; // the next attack's board copy
    assert.equal(singleRerollAvailable(copy2, 'hit', false), !fixed, `${label}: hit re-roll available again on the next board copy`);
    assert.equal(singleRerollAvailable(copy2, 'wound', false), !fixed, `${label}: wound re-roll available again on the next board copy`);
    if (fixed) {
      assert.deepEqual(live.units.U_LANCER.flags[F_AQUILON], { hit: false, wound: false, damage: true, key }, 'fixed: the ledger is spent too');
      applyReverse(live, applied.reverse); // undo the action
      assert.deepEqual(live.units.U_LANCER.flags, mk().units.U_LANCER.flags, 'fixed: undo restores the grant and the ledger');
    } else assert.deepEqual(spends, [], 'faithful: nothing queued');
  }
});
