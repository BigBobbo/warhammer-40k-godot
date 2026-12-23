// AI shooting parity for Orks / Custodes (session AI1): every shooting-phase
// stratagem and datasheet-ability offer of Codex: Orks and Codex: Adeptus
// Custodes, for ALL their detachments, answered by the TS AI exactly as Godot's
// AIDecisionMaker answers it (fixture: 40k/tools/parity/export_ai_shooting_window_goldens.gd
// over 4 recorded games, every Shooting-phase entry, detachment swaps / CP 6 /
// gating keywords as recorded pokes; see test/support/shooting-window-goldens.ts).
//
// The recorded games play only Kult of Speed and Lions of the Emperor, so the
// replay / trace oracles (shooting-oracle.test.ts, window-oracle.test.ts) never
// see the other 24 detachments' shooting stratagems; this covers them, plus the
// enemy_targets_unit_shooting fold-in (evaluateReactiveStratagem) and the
// unit_has_shot / enemy_has_shot windows.
//
// The proactive Shooting-phase pass (evaluateProactiveFactionStratagems: GILDED
// CHAMPION, HONOURED INTERRED) is asked once per sample; Godot holds in all of
// them, and so must the TS AI. Neither can be used by Godot's AI at all: the
// codex scorer takes precedence over the named heuristic, and it returns 0 for
// GILDED CHAMPION (CustodesCodexOther.ai_score) and at most 1.5 for HONOURED
// INTERRED (CustodesCodexFight.ai_score), below the 2.0 use threshold.
//
// Not reachable here: PURGATION SWEEP (Null Maiden Vigil) needs a WITCHSEEKER
// unit with a [TORRENT] weapon; these lists have none, and a weapon poke is
// overwritten by the loadout re-stamp when Godot loads the state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadShootingWindowGoldens, runShootingWindowGoldens, type ShootingWindowCheck } from './support/shooting-window-goldens.ts';

const golden = loadShootingWindowGoldens();
test('AI shooting-window goldens fixture is present', () => assert.ok(golden));

const all: ShootingWindowCheck[] = [];
for (const file of (golden?.bundles ?? []) as string[]) {
  test(`Ork / Custodes shooting stratagem + ability answers == Godot: ${file}`, () => {
    const checks = runShootingWindowGoldens(golden!, file);
    all.push(...checks);
    assert.ok(checks.length > 1000, `only ${checks.length} calls`);
    assert.deepEqual(checks.filter((c) => !c.ok).slice(0, 10).map((c) => `s${c.sample} c${c.call} ${c.window} [${c.offered.join(', ')}]: ${c.detail}`), []);
  });
}

test('every reachable Ork / Custodes shooting-window row is checked alone, used and declined', () => {
  const alone = new Map<string, { n: number; used: number }>();
  for (const s of golden?.samples ?? []) {
    for (const c of s.calls) {
      if (c.kind === 'proactive') continue;
      const ids: string[] = c.kind === 'window' ? c.offers.map((o: { stratagem_id: string }) => o.stratagem_id) : c.available.map((e: { stratagem: { id: string } }) => e.stratagem.id);
      if (ids.length !== 1) continue;
      const t = alone.get(ids[0]) ?? { n: 0, used: 0 };
      t.n += 1;
      if (c.kind === 'window' ? c.decision?.use === true : Boolean(c.decision?.stratagem_id)) t.used += 1;
      alone.set(ids[0], t);
    }
  }
  const expected = [
    // Orks
    'faction_ork_bully_boyz_armed_to_da_teef', 'faction_ork_bully_boyz_hulking_brutes', 'faction_ork_flyboyz_long_uncontrolled_bursts',
    'faction_ork_kult_of_speed_dakkastorm', 'faction_ork_kult_of_speed_speediest_freeks', 'faction_ork_madcap_meks_vindictive_artillerists',
    'faction_ork_runt_swarm_grot_shields', 'faction_ork_shoota_boyz_glowin_dakka', 'faction_ork_shoota_boyz_kustom_dakka',
    'faction_ork_shoota_boyz_never_enough_dakka', 'faction_ork_war_horde_close_range_dakka', 'faction_ork_wreckas_grab_it',
    'faction_ork_wreckas_drive_by_bustin', 'faction_ork_wreckas_gun_crazy_show_offs', 'faction_ork_da_big_hunt_goaded_into_action',
    // Custodes
    'faction_ac_aquilan_shield_tip_of_the_talon', 'faction_ac_emperor’s_chosen_in_auramite_clad', 'faction_ac_grav_assault_force_advanced_stabilisers',
    'faction_ac_grav_assault_force_inevitable_annihilation', 'faction_ac_guardians_of_the_throne_in_auramite_clad', 'faction_ac_guardians_of_the_throne_prime_target',
    'faction_ac_lions_of_the_emperor_vigil_unending', 'faction_ac_null_maiden_vigil_psy_chaff_volley', 'cus11e_ab_purity_of_execution',
    // core
    'smokescreen_11e',
  ];
  // The kw2-only rows are rarer (a Firing Deck transport, a hit FLASH GITZ / TANKBUSTAS unit in range of its attacker).
  const min: { [id: string]: number } = { faction_ork_wreckas_drive_by_bustin: 10, faction_ork_wreckas_gun_crazy_show_offs: 20 };
  for (const id of expected) assert.ok((alone.get(id)?.n ?? 0) >= (min[id] ?? 50), `${id}: ${alone.get(id)?.n ?? 0} single-offer calls`);
  // Both answers occur for the rows Godot's AI sometimes takes and sometimes holds.
  for (const id of ['faction_ork_kult_of_speed_dakkastorm', 'faction_ork_bully_boyz_armed_to_da_teef', 'faction_ac_guardians_of_the_throne_prime_target',
    'faction_ac_aquilan_shield_tip_of_the_talon', 'faction_ork_kult_of_speed_speediest_freeks', 'faction_ac_guardians_of_the_throne_in_auramite_clad',
    'faction_ork_da_big_hunt_goaded_into_action']) {
    const t = alone.get(id)!;
    assert.ok(t.used > 0 && t.used < t.n, `${id}: used ${t.used} of ${t.n}`);
  }
});
