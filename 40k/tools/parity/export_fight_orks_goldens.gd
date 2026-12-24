extends SceneTree

# Parity oracle for every Codex: Orks (11e) rule effect that acts in the Fight phase
# (session Y6, fight parity audit .llm/fight-parity-audit.md §4): Godot's real FightPhase,
# entered through PhaseManager on the Orks test saves, driven by FightPhase.execute_action
# exactly as a player (or the network) drives it. The G-FIGHT harness
# (export_fight_goldens.gd) extended to the Orks rules:
#   - the 9 FIGHT-group codex stratagems (OrkCodexFight.gd): used, a refused try where the
#     stratagem needs a choice, and a not-offered / declined control
#   - the Fight-phase windowed datasheet abilities (OrkAbilities11e WINDOW_ABILITIES:
#     Rokkit Charge, Warpath, Kunnin' Infiltrator, Aerial Manoover, Burna Bomb, Boom Bomb,
#     That'll Learn Ya) and BREAKIN' HEADS on a unit battle-shocked in the Fight phase
#   - the passive melee datasheet abilities (OrkAbilities11e.attack_mods / defence_mods),
#     the detachment rules (OrkDetachments11e: Get Stuck In, Displays of Savagery,
#     Mob-handed Brutality, Da Hunt is On, Try Dat Button!, 'Ard as Nails, Visions of
#     Violence), the army rule (Waaagh!: riled up 5+ invulnerable save) and the melee
#     enhancements (OrkEnhancements11e.merge_attack_mods)
#   - the core flows with Ork units: Counter-Offensive, Epic Challenge
#
# A case = a save fixture, data-only prep (detachments, unit placements in inches, flags,
# abilities / keywords / enhancements added, CP, active player), the phase entry
# (COMMAND -> FIGHT, phase completion held like the Godot tests' _no_phase_advance), a
# scripted prefix (the window answers of the case) and a deterministic autoplay to the end
# of the phase. Recorded: every action FightPhase.execute_action ran (concrete, so the
# engine replays the same list), its success / error, and after each a digest: every
# unit's models (alive, current_wounds, position) and flags, the players' CP, the pending
# stratagem window (id, player, offers + targets), the phase members the flow turns on, the
# dice_log blocks added (context, rolls, successes, attack count), the RNG test-seed counter
# and whether the phase completed.
#
# Window answers ("use": window_id -> spec, or an Array of specs consumed in order). A spec
# is a csv_id / stratagem_id string or {id, target?, variant?, secondary?}. A target whose
# entry needs a choice (secondary / require_variant) is first USEd without it (Godot
# refuses: "<name> needs a <kind> choice" / "needs one of its options to be chosen"), then
# with it (the first option unless the spec names one). Every other window is declined.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_fight_orks_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-fight-orks-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-fight-orks-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res:// (the save fixtures
# are staged into user://saves/ the way the Godot tests stage them).

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const PHASE_COMMAND := 6
const PHASE_FIGHT := 10
const PX := 40.0
const TEST_SEED := 4242
const MAX_STEPS := 160
const FX := "ork11e_orks_active"
# The dice_log block fields compared (the effect of a rule on the dice).
const DICE_KEYS := ["context", "rolls_raw", "successes", "total_attacks", "critical_hits", "sustained_bonus_hits", "threshold"]

var _out_path := ""
var _allow_dirty := false
var _only := ""
var _seed_override := -1
var _frames := 0
var _done := false
var GS
var PM
var SM
var RE
var _phase_done := false
var _dice_seen := 0

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
		elif s.begins_with("--seed-override="):
			_seed_override = int(s.split("=", true, 1)[1])
		elif s.begins_with("--only="):
			_only = s.split("=", true, 1)[1]
	if _out_path == "":
		_out_path = "user://parity/godot-fight-orks-goldens.json"

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

# ── cases ────────────────────────────────────────────────────────────────

## Custodian Guard A (engaged with the Boyz + Warboss) fights first, so the Ork windows of
## enemy_targets_unit_fight / riled-up saves come early.
const CG_A_FIRST := {"U_CUSTODIAN_GUARD_A": {"fights_first": true, "charged_this_turn": true}}
## Riled up (army rule Waaagh!, FactionAbilityManager._apply_waaagh_effects): 5+ InSv.
const RILED := {"waaagh_active": true, "effect_invuln": 5, "effect_invuln_source": "Waaagh!"}
## The Nobz fight first (else Custodian Guard B destroys them before they are selected).
const NOBZ_FIRST := {"U_NOBZ_A": {"fights_first": true}}
## The weapons the loadouts carry (RulesEngine.get_unit_melee_weapons): the Boyz' Choppas
## (+ the Nob's Kustom Choppa), the attached Warboss' Kustom Choppa, the Nobz' Kustom Krumpas.
const BOYZ_W := {"U_BOYZ_B": "Choppa"}
## The attached Warboss moved into the Boyz' front rank (engaged with Custodian Guard A; the Boy
## there steps back to a second rank), so "this model" abilities / enhancements attack.
const BOSS_W := {"U_BOYZ_B": "Choppa", "U_WARBOSS_A": "Kustom Choppa"}
const NOBZ_W := {"U_NOBZ_A": "Kustom Krumpa"}
const MANZ_W := {"U_MEGANOBZ_A": "Power Klaw"}
## Blade Champion A moved against the Meganobz.
const BC_A_AT_MANZ := {"U_BLADE_CHAMPION_A": {"x": 36.0, "y": 30.6}}
## The WP-O6 fixtures: Stormboyz / Weirdboy / Kill Rig / Warboss engaged (P1 active), and the
## fight_phase_end abilities in the Custodes' Fight phase (P2 active, terrain).
const FX_AB := "ork11e_ab_fight"
const FX_END := "ork11e_ab_fight_end"
## A seed whose Warpath psychic roll (warpath_battle_shocked_breakin_heads) is a 1.
const WARPATH_ONE_SEED := 4252

func _boss_in(prep: Dictionary) -> Dictionary:
	var p := prep.duplicate(true)
	var place: Dictionary = p.get("place", {})
	place["U_WARBOSS_A"] = {"x": 22.0, "y": 28.9}
	p["place"] = place
	var place2: Dictionary = p.get("place2", {})
	place2["U_BOYZ_B"] = {"x": 22.0, "y": 27.4, "from": 2, "n": 1}
	p["place2"] = place2
	return p

func _cases() -> Array:
	var out: Array = []
	# ── FIGHT-group stratagems (OrkCodexFight.gd) ───────────────────────────
	# HIT 'EM HARDER (War Horde): the Boyz (+ Warboss) selected to fight -> melee [LETHAL HITS]
	# (with Get Stuck In's [SUSTAINED HITS 1]); control get_stuck_in (same board, declined).
	out.append({"name": "hit_em_harder", "prep": {"detachments": {"1": "War Horde"}},
		"weapons": BOYZ_W, "use": {"unit_selected_to_fight": {"id": "hit-em-harder-war-horde", "target": "U_BOYZ_B"}}})
	# No CP: never offered.
	out.append({"name": "hit_em_harder_no_cp", "prep": {"detachments": {"1": "War Horde"}, "cp": {"1": 0}},
		"weapons": BOYZ_W, "use": {"unit_selected_to_fight": {"id": "hit-em-harder-war-horde", "target": "U_BOYZ_B"}}})
	# MOW 'EM DOWN (War Horde): the Battlewagon (charged) engaged with Custodian Guard C:
	# [CLEAVE 1] (+1 attack die per 5 target models); control: not charged -> not offered.
	out.append({"name": "mow_em_down", "prep": {"detachments": {"1": "War Horde"},
			"place": {"U_CUSTODIAN_GUARD_C": {"x": 6.0, "y": 9.4, "dx": 1.8}},
			"flags": {"U_BATTLEWAGON_A": {"charged_this_turn": true}}},
		"weapons": {"U_BATTLEWAGON_A": "Crushin' Bulk"}, "targets": {"U_BATTLEWAGON_A": "U_CUSTODIAN_GUARD_C"},
		"use": {"unit_selected_to_fight": {"id": "mow-em-down-war-horde", "target": "U_BATTLEWAGON_A"}}})
	out.append({"name": "mow_em_down_not_charged", "prep": {"detachments": {"1": "War Horde"},
			"place": {"U_CUSTODIAN_GUARD_C": {"x": 6.0, "y": 9.4, "dx": 1.8}}},
		"weapons": {"U_BATTLEWAGON_A": "Crushin' Bulk"}, "targets": {"U_BATTLEWAGON_A": "U_CUSTODIAN_GUARD_C"},
		"use": {"unit_selected_to_fight": {"id": "mow-em-down-war-horde", "target": "U_BATTLEWAGON_A"}}})
	# UNBRIDLED CARNAGE (Green Tide): the charged Boyz +1 A (and Mob-handed Brutality); control:
	# mob_handed_brutality (same board, declined) and not charged -> not offered.
	out.append({"name": "unbridled_carnage", "prep": {"detachments": {"1": "Green Tide"},
			"flags": {"U_BOYZ_B": {"charged_this_turn": true}}},
		"weapons": BOYZ_W, "use": {"unit_selected_to_fight": {"id": "unbridled-carnage-green-tide", "target": "U_BOYZ_B"}}})
	out.append({"name": "unbridled_carnage_not_charged", "prep": {"detachments": {"1": "Green Tide"}},
		"weapons": BOYZ_W, "use": {"unit_selected_to_fight": {"id": "unbridled-carnage-green-tide", "target": "U_BOYZ_B"}}})
	# ARMED TO DA TEEF (Bully Boyz): the Meganobz (Power Klaws; the Nobz' Paired Krumpas would
	# already re-roll every failed hit) against Blade Champion A: re-roll hit rolls of 1; control
	# krumpin_time_not_riled (another detachment, same board).
	out.append({"name": "armed_to_da_teef", "prep": {"detachments": {"1": "Bully Boyz"}, "place": BC_A_AT_MANZ},
		"weapons": MANZ_W, "targets": {"U_MEGANOBZ_A": "U_BLADE_CHAMPION_A"},
		"use": {"unit_selected_to_fight": {"id": "armed-to-da-teef-bully-boyz", "target": "U_MEGANOBZ_A"}}})
	# Riled up with a critical-hit payoff ([LETHAL HITS] granted): the non_crit variant.
	out.append({"name": "armed_to_da_teef_riled_non_crit", "prep": {"detachments": {"1": "Bully Boyz"}, "place": BC_A_AT_MANZ,
			"flags": {"U_MEGANOBZ_A": {"waaagh_active": true, "effect_invuln": 5, "effect_invuln_source": "Waaagh!", "effect_lethal_hits_melee": true}}},
		"weapons": MANZ_W, "targets": {"U_MEGANOBZ_A": "U_BLADE_CHAMPION_A"},
		"use": {"unit_selected_to_fight": {"id": "armed-to-da-teef-bully-boyz", "target": "U_MEGANOBZ_A", "variant": "non_crit"}}})
	# Riled up, plain use (no variant chosen): re-roll every failed hit roll; control krumpin_time.
	out.append({"name": "armed_to_da_teef_riled", "prep": {"detachments": {"1": "Bully Boyz"}, "place": BC_A_AT_MANZ,
			"flags": {"U_MEGANOBZ_A": RILED}},
		"weapons": MANZ_W, "targets": {"U_MEGANOBZ_A": "U_BLADE_CHAMPION_A"},
		"use": {"unit_selected_to_fight": {"id": "armed-to-da-teef-bully-boyz", "target": "U_MEGANOBZ_A"}}})
	# CRAZED RAMPAGE (Dread Mob): the Prosecutors (Fights First; seed 4243: they destroy it) attack the Deff Dread (1 wound
	# left): Fight On Death D6 +3 (DEFF DREAD); the kept Dread fights, then is removed.
	out.append({"name": "crazed_rampage", "seed": 4243, "prep": {"detachments": {"1": "Dread Mob"},
			"wounds": {"U_DEFF_DREAD_A": 1},
			"flags": {"U_PROSECUTORS_A": {"fights_first": true, "charged_this_turn": true}}},
		"targets": {"U_PROSECUTORS_A": "U_DEFF_DREAD_A"},
		"use": {"enemy_targets_unit_fight": {"id": "crazed-rampage-dread-mob", "target": "U_DEFF_DREAD_A"}}})
	# Declined: the Deff Dread is removed at once.
	out.append({"name": "crazed_rampage_declined", "seed": 4243, "prep": {"detachments": {"1": "Dread Mob"},
			"wounds": {"U_DEFF_DREAD_A": 1},
			"flags": {"U_PROSECUTORS_A": {"fights_first": true, "charged_this_turn": true}}},
		"targets": {"U_PROSECUTORS_A": "U_DEFF_DREAD_A"}})
	# KEEP IT RUNNIN' (Blitz Brigade): the Boyz (charged, so eligible to fight; unengaged) in two
	# ranks in front of the Trukk, the Battlewagon also in range -> a transport choice (a bare
	# USE refused), then the embark follow-up.
	out.append({"name": "keep_it_runnin", "prep": {"detachments": {"1": "Blitz Brigade"},
			"place": {"U_BOYZ_B": {"x": 15.0, "y": 9.8, "dx": 1.3, "n": 5}, "U_WARBOSS_A": {"x": 13.6, "y": 9.9},
				"U_BATTLEWAGON_A": {"x": 17.6, "y": 15.6}},
			"place2": {"U_BOYZ_B": {"x": 15.0, "y": 11.1, "dx": 1.3, "from": 5}},
			"flags": {"U_BOYZ_B": {"charged_this_turn": true}}},
		"use": {"fight_phase_end": {"id": "keep-it-runnin-blitz-brigade", "target": "U_BOYZ_B"}}})
	# The Boyz never eligible to fight (not charged, unengaged): not offered.
	out.append({"name": "keep_it_runnin_not_eligible", "prep": {"detachments": {"1": "Blitz Brigade"},
			"place": {"U_BOYZ_B": {"x": 15.0, "y": 9.8, "dx": 1.3, "n": 5}, "U_WARBOSS_A": {"x": 13.6, "y": 9.9}},
			"place2": {"U_BOYZ_B": {"x": 15.0, "y": 11.1, "dx": 1.3, "from": 5}}},
		"use": {"fight_phase_end": {"id": "keep-it-runnin-blitz-brigade", "target": "U_BOYZ_B"}}})
	# INSTINCTIVE HUNTERS (Da Big Hunt): the Custodes' Fight phase (P2 active); the Beast
	# Snagga Boyz unengaged within 6" of a battlefield edge -> strategic reserves.
	out.append({"name": "instinctive_hunters", "prep": {"detachments": {"1": "Da Big Hunt"}, "active_player": 2,
			"place": {"U_BEAST_SNAGGA_BOYZ_A": {"x": 1.0, "y": 22.0, "dx": 1.3, "n": 5}},
			"place2": {"U_BEAST_SNAGGA_BOYZ_A": {"x": 1.0, "y": 23.3, "dx": 1.3, "from": 5}}},
		"use": {"fight_phase_end": {"id": "instinctive-hunters-da-big-hunt", "target": "U_BEAST_SNAGGA_BOYZ_A"}}})
	# The Orks' own Fight phase: not offered (opponent's turn only).
	out.append({"name": "instinctive_hunters_own_turn", "prep": {"detachments": {"1": "Da Big Hunt"},
			"place": {"U_BEAST_SNAGGA_BOYZ_A": {"x": 1.0, "y": 22.0, "dx": 1.3, "n": 5}},
			"place2": {"U_BEAST_SNAGGA_BOYZ_A": {"x": 1.0, "y": 23.3, "dx": 1.3, "from": 5}}},
		"use": {"fight_phase_end": {"id": "instinctive-hunters-da-big-hunt", "target": "U_BEAST_SNAGGA_BOYZ_A"}}})
	# TOO ARROGANT TO DIE / ORKS IS NEVER BEATEN used: export_fight_goldens.gd tatd_fight_on_death /
	# oinb_fight_on_death. Here the decline control on the same board.
	out.append({"name": "oinb_declined", "prep": {"detachments": {"1": "War Horde"}, "flags": CG_A_FIRST}})

	# ── stratagems of other groups usable in the Fight phase ─────────────────
	# BREAKIN' HEADS (War Horde, OrkCodexOther, unit_battle_shocked): the Boyz' attached Warboss
	# given PSYKER + Waaagh! Energy + Warpath; the Warpath psychic roll is a 1 (seed) -> the Boyz
	# are battle-shocked in the Fight phase -> the window.
	out.append({"name": "warpath_battle_shocked_breakin_heads", "seed": WARPATH_ONE_SEED, "prep": {"detachments": {"1": "War Horde"},
			"keywords": {"U_WARBOSS_A": ["PSYKER"]}, "abilities": {"U_WARBOSS_A": ["Waaagh! Energy", "Warpath"]}},
		"weapons": BOYZ_W, "use": {"unit_selected_to_fight": {"id": "ork11e_ab_warpath", "target": "U_WARBOSS_A"},
			"unit_battle_shocked": {"id": "breakin-heads-war-horde", "target": "U_BOYZ_B"}}})

	# Warphead (Wurrband enhancement: "can re-roll psychic rolls", a 1 is re-rolled): the same
	# Warpath roll of 1 (seed), the Warboss carrying Warphead -> re-rolled (Visions of Violence,
	# the Wurrband start-of-phase choice, declined).
	out.append({"name": "warphead_warpath_reroll", "seed": WARPATH_ONE_SEED, "prep": {"detachments": {"1": "Wurrband"},
			"keywords": {"U_WARBOSS_A": ["PSYKER"]}, "abilities": {"U_WARBOSS_A": ["Waaagh! Energy", "Warpath"]},
			"enhancements": {"U_WARBOSS_A": ["Warphead"]}},
		"weapons": BOYZ_W, "use": {"unit_selected_to_fight": {"id": "ork11e_ab_warpath", "target": "U_WARBOSS_A"}}})

	# ── detachment rules (OrkDetachments11e.gd) ────────────────────────────
	# Try Dat Button! (Dread Mob): the Deff Dread selected to fight; a bare USE refused
	# (require_variant), then one / two D6 (two: the hazard roll when it has fought).
	out.append({"name": "try_dat_button_two", "prep": {"detachments": {"1": "Dread Mob"}},
		"weapons": {"U_DEFF_DREAD_A": "Dread Klaws"},
		"use": {"unit_selected_to_fight": {"id": "ork11e_rule_try_dat_button", "target": "U_DEFF_DREAD_A", "variant": "two"}}})
	out.append({"name": "try_dat_button_one", "prep": {"detachments": {"1": "Dread Mob"}},
		"weapons": {"U_DEFF_DREAD_A": "Dread Klaws"},
		"use": {"unit_selected_to_fight": {"id": "ork11e_rule_try_dat_button", "target": "U_DEFF_DREAD_A", "variant": "one"}}})
	# 'Ard as Nails (Brute Bosses): the Warboss (1 wound left, the Boyz all destroyed) destroyed by Custodian
	# Guard A (Fights First) before the Boyz fight: D6 (+1 riled up), 3+ = kept until it has fought.
	out.append({"name": "ard_as_nails", "prep": _boss_in({"detachments": {"1": "Brute Bosses"},
			"wounds": {"U_WARBOSS_A": 1}, "alive": {"U_BOYZ_B": 0}, "flags": CG_A_FIRST}), "weapons": BOSS_W})
	out.append({"name": "ard_as_nails_control", "prep": _boss_in({"detachments": {"1": "Kult of Speed"},
			"wounds": {"U_WARBOSS_A": 1}, "alive": {"U_BOYZ_B": 0}, "flags": CG_A_FIRST}), "weapons": BOSS_W})
	# Get Stuck In (War Horde) vs no melee detachment rule (Kult of Speed): the Boyz' Choppas.
	out.append({"name": "get_stuck_in", "prep": {"detachments": {"1": "War Horde"}}, "weapons": BOYZ_W})
	out.append({"name": "no_melee_detachment_rule", "prep": {"detachments": {"1": "Kult of Speed"}}, "weapons": BOYZ_W})
	# Mob-handed Brutality (Green Tide): the charged Boyz [SUSTAINED HITS 1] + [LETHAL HITS].
	out.append({"name": "mob_handed_brutality", "prep": {"detachments": {"1": "Green Tide"},
			"flags": {"U_BOYZ_B": {"charged_this_turn": true}}}, "weapons": BOYZ_W})
	# Displays of Savagery (Bully Boyz): the Nobz [SUSTAINED HITS 1].
	out.append({"name": "displays_of_savagery", "prep": {"detachments": {"1": "Bully Boyz"}, "flags": NOBZ_FIRST}, "weapons": NOBZ_W})
	# Da Hunt is On (Da Big Hunt): the Beast Snagga Boyz +1 AP vs a MONSTER / VEHICLE target
	# (the Allarus Custodians given VEHICLE); control: Kult of Speed.
	out.append({"name": "da_hunt_is_on", "prep": {"detachments": {"1": "Da Big Hunt"},
			"keywords": {"U_ALLARUS_CUSTODIANS_A": ["VEHICLE"]}},
		"weapons": {"U_BEAST_SNAGGA_BOYZ_A": "Choppa – Standard"}, "targets": {"U_BEAST_SNAGGA_BOYZ_A": "U_ALLARUS_CUSTODIANS_A"}})
	out.append({"name": "da_hunt_is_on_control", "prep": {"detachments": {"1": "Kult of Speed"},
			"keywords": {"U_ALLARUS_CUSTODIANS_A": ["VEHICLE"]}},
		"weapons": {"U_BEAST_SNAGGA_BOYZ_A": "Choppa – Standard"}, "targets": {"U_BEAST_SNAGGA_BOYZ_A": "U_ALLARUS_CUSTODIANS_A"}})
	# Visions of Violence (Wurrband, start of the Fight phase): the Boyz' attached Warboss given
	# PSYKER + Waaagh! Energy (psyker level 1) -> the Boyz fight first.
	out.append({"name": "visions_of_violence", "prep": {"detachments": {"1": "Wurrband"},
			"keywords": {"U_WARBOSS_A": ["PSYKER"]}, "abilities": {"U_WARBOSS_A": ["Waaagh! Energy"]}},
		"weapons": BOYZ_W, "use": {"ork11e_fight_phase_start": {"id": "ork11e_rule_visions_of_violence"}}})
	out.append({"name": "visions_of_violence_declined", "prep": {"detachments": {"1": "Wurrband"},
			"keywords": {"U_WARBOSS_A": ["PSYKER"]}, "abilities": {"U_WARBOSS_A": ["Waaagh! Energy"]}}, "weapons": BOYZ_W})

	# ── army rule ──────────────────────────────────────────────────────────
	# Waaagh! (riled up): the Boyz' 5+ invulnerable save against Custodian Guard A (AP-2 spear),
	# and the not-riled-up control.
	out.append({"name": "waaagh_riled_invuln", "prep": {"detachments": {"1": "Kult of Speed"},
			"flags": {"U_CUSTODIAN_GUARD_A": CG_A_FIRST.U_CUSTODIAN_GUARD_A, "U_BOYZ_B": RILED, "U_WARBOSS_A": RILED}}})
	out.append({"name": "waaagh_not_riled", "prep": {"detachments": {"1": "Kult of Speed"}, "flags": CG_A_FIRST}})

	# ── windowed datasheet abilities (OrkAbilities11e WINDOW_ABILITIES) ──────
	# The WP-O6 fight fixture: Stormboyz (charged, Rokkit Charge), Weirdboy (Warpath), Kill Rig
	# (Warpath, kill_rig mode: [LETHAL HITS]), Warboss (charged, Might Is Right). All used / all declined.
	out.append({"name": "ab_fight_rokkit_charge_warpath", "fixture": FX_AB, "prep": {"detachments": {"1": "War Horde"}},
		"weapons": {"U_STORMBOYZ_A": "Choppas", "U_WARBOSS_A": "Power klaw", "U_KILL_RIG_A": "Savage Horns and Hooves"},
		"use": {"unit_selected_to_fight": [{"id": "ork11e_ab_rokkit_charge", "target": "U_STORMBOYZ_A"},
			{"id": "ork11e_ab_warpath", "target": "U_WEIRDBOY_A"}, {"id": "ork11e_ab_warpath", "target": "U_KILL_RIG_A"}]}})
	out.append({"name": "ab_fight_declined", "fixture": FX_AB, "prep": {"detachments": {"1": "War Horde"}},
		"weapons": {"U_STORMBOYZ_A": "Choppas", "U_WARBOSS_A": "Power klaw", "U_KILL_RIG_A": "Savage Horns and Hooves"}})
	# Rokkit Charge not charged: not offered.
	out.append({"name": "rokkit_charge_not_charged", "fixture": FX_AB, "prep": {"detachments": {"1": "War Horde"},
			"flags": {"U_STORMBOYZ_A": {"charged_this_turn": false}}},
		"weapons": {"U_STORMBOYZ_A": "Choppas"}, "use": {"unit_selected_to_fight": {"id": "ork11e_ab_rokkit_charge", "target": "U_STORMBOYZ_A"}}})
	# The WP-O6 fight-end fixture (the Custodes' Fight phase, P2 active, official layout with
	# terrain): Kunnin' Infiltrator (Snikrot hidden in dense ruins), Aerial Manoover (Deffkoptas),
	# Burna Bomb / Boom Bomb (a target choice: a bare USE refused).
	out.append({"name": "ab_fight_end_all", "fixture": FX_END, "prep": {"detachments": {"1": "War Horde"}},
		"use": {"fight_phase_end": [{"id": "ork11e_ab_kunnin_infiltrator", "target": "U_BOSS_SNIKROT_A"},
			{"id": "ork11e_ab_aerial_manoover", "target": "U_DEFFKOPTAS_A"},
			{"id": "ork11e_ab_burna_bomb", "target": "U_BURNA_BOMMER_A"}, {"id": "ork11e_ab_boom_bomb", "target": "U_BLITZA_BOMMER_A"}]}})
	out.append({"name": "ab_fight_end_declined", "fixture": FX_END, "prep": {"detachments": {"1": "War Horde"}}})
	# The Orks' own Fight phase: none of them offered.
	out.append({"name": "ab_fight_end_own_turn", "fixture": FX_END, "prep": {"detachments": {"1": "War Horde"}, "active_player": 1},
		"use": {"fight_phase_end": [{"id": "ork11e_ab_kunnin_infiltrator"}, {"id": "ork11e_ab_aerial_manoover"},
			{"id": "ork11e_ab_burna_bomb"}, {"id": "ork11e_ab_boom_bomb"}]}})

	# ── passive datasheet abilities (OrkAbilities11e.attack_mods / defence_mods) ──
	# Paired Krumpas (the Nobz' Kustom Krumpa: re-roll failed hits and wounds), Nobz first.
	out.append({"name": "paired_krumpas", "prep": {"detachments": {"1": "Kult of Speed"}, "flags": NOBZ_FIRST}, "weapons": NOBZ_W})
	# Krumpin' Time (the Meganobz riled up in the Fight phase: +1 to hit), Blade Champion A placed
	# against them; the not-riled-up control.
	out.append({"name": "krumpin_time", "prep": {"detachments": {"1": "Kult of Speed"},
			"place": BC_A_AT_MANZ, "flags": {"U_MEGANOBZ_A": RILED}},
		"weapons": {"U_MEGANOBZ_A": "Power Klaw"}, "targets": {"U_MEGANOBZ_A": "U_BLADE_CHAMPION_A"}})
	out.append({"name": "krumpin_time_not_riled", "prep": {"detachments": {"1": "Kult of Speed"},
			"place": BC_A_AT_MANZ},
		"weapons": {"U_MEGANOBZ_A": "Power Klaw"}, "targets": {"U_MEGANOBZ_A": "U_BLADE_CHAMPION_A"}})
	# Arrogant Invulnerability (the Meganobz targeted: worsen AP by 1), Blade Champion A fights first.
	out.append({"name": "arrogant_invulnerability", "prep": {"detachments": {"1": "Kult of Speed"},
			"place": BC_A_AT_MANZ,
			"flags": {"U_BLADE_CHAMPION_A": {"fights_first": true, "charged_this_turn": true}}},
		"targets": {"U_BLADE_CHAMPION_A": "U_MEGANOBZ_A"}})
	# Might Is Right (the Warboss, charged: +3 A, +2 S) + Tide of Muscle (the Boyz, charged:
	# [LETHAL HITS]); the uncharged control is no_melee_detachment_rule.
	out.append({"name": "might_is_right_tide_of_muscle", "prep": _boss_in({"detachments": {"1": "Kult of Speed"},
			"flags": {"U_BOYZ_B": {"charged_this_turn": true}, "U_WARBOSS_A": {"charged_this_turn": true}}}), "weapons": BOSS_W})
	# High-speed Carnage (the Warbikers, charged: +1 S, +1 D) against Custodian Guard E; control.
	out.append({"name": "high_speed_carnage", "prep": {"detachments": {"1": "Kult of Speed"},
			"place": {"U_WARBIKERS_A": {"x": 34.0, "y": 36.6, "dx": 2.6}}, "flags": {"U_WARBIKERS_A": {"charged_this_turn": true}}},
		"weapons": {"U_WARBIKERS_A": "Close combat weapon"}, "targets": {"U_WARBIKERS_A": "U_CUSTODIAN_GUARD_E"}})
	out.append({"name": "high_speed_carnage_control", "prep": {"detachments": {"1": "Kult of Speed"},
			"place": {"U_WARBIKERS_A": {"x": 34.0, "y": 36.6, "dx": 2.6}}},
		"weapons": {"U_WARBIKERS_A": "Close combat weapon"}, "targets": {"U_WARBIKERS_A": "U_CUSTODIAN_GUARD_E"}})
	# Spiteful Power Trip (the Killa Kans: +1 to hit vs no T7+ model) against Custodian Guard E.
	out.append({"name": "spiteful_power_trip", "prep": {"detachments": {"1": "Kult of Speed"},
			"place": {"U_KILLA_KANS_A": {"x": 34.0, "y": 36.0, "dx": 2.6}}},
		"weapons": {"U_KILLA_KANS_A": "Kan klaw"}, "targets": {"U_KILLA_KANS_A": "U_CUSTODIAN_GUARD_E"}})
	# Dread 'Ard (the Deff Dread targeted: -1 Damage), the Prosecutors fighting first.
	out.append({"name": "dread_ard", "prep": {"detachments": {"1": "Kult of Speed"},
			"flags": {"U_PROSECUTORS_A": {"fights_first": true, "charged_this_turn": true}}},
		"targets": {"U_PROSECUTORS_A": "U_DEFF_DREAD_A"}})
	# Datasheet abilities of other Ork units given by prep to the Boyz (one each): Brutal Impact
	# (+1 D after a charge), Sumfin' to Prove (+1 to hit), Big an' Stompy (re-roll hit rolls of 1),
	# Da Bigger Dey Iz (re-roll failed wounds vs MONSTER/VEHICLE: Custodian Guard A given VEHICLE).
	out.append({"name": "brutal_impact", "prep": {"detachments": {"1": "Kult of Speed"},
			"abilities": {"U_BOYZ_B": ["Brutal Impact"]}, "flags": {"U_BOYZ_B": {"charged_this_turn": true}}}, "weapons": BOYZ_W})
	out.append({"name": "sumfin_to_prove", "prep": {"detachments": {"1": "Kult of Speed"},
			"abilities": {"U_BOYZ_B": ["Sumfin' to Prove"]}}, "weapons": BOYZ_W})
	out.append({"name": "big_an_stompy", "prep": {"detachments": {"1": "Kult of Speed"},
			"abilities": {"U_BOYZ_B": ["Big an' Stompy"]}}, "weapons": BOYZ_W})
	out.append({"name": "da_bigger_dey_iz", "prep": {"detachments": {"1": "Kult of Speed"},
			"abilities": {"U_BOYZ_B": ["Da Bigger Dey Iz"]}, "keywords": {"U_CUSTODIAN_GUARD_A": ["VEHICLE"]}}, "weapons": BOYZ_W})
	# Prophet of da Great Waaagh! (aura, +1 hit / +1 wound within 6"): the Warboss given it.
	out.append({"name": "prophet_aura", "prep": {"detachments": {"1": "Kult of Speed"},
			"abilities": {"U_WARBOSS_A": ["Prophet of da Great Waaagh!"]}}, "weapons": BOYZ_W})
	# One Last Kill (Mozrog): the Warboss given it, 1 wound left, destroyed by Custodian Guard A
	# first: the 2+ Fight On Death roll set at the start of the Fight phase.
	out.append({"name": "one_last_kill", "prep": _boss_in({"detachments": {"1": "Kult of Speed"},
			"abilities": {"U_WARBOSS_A": ["One Last Kill"]}, "wounds": {"U_WARBOSS_A": 1}, "alive": {"U_BOYZ_B": 0}, "flags": CG_A_FIRST}),
		"weapons": BOSS_W})

	# ── enhancements (OrkEnhancements11e.merge_attack_mods) ───────────────
	# On the Warboss (attached to the Boyz): Headwoppa's Killchoppa (War Horde: +1 AP after a
	# charge), Brutal But Kunnin' (Brute Bosses: +1 D), Proper Killy (Brute Bosses: re-roll hit
	# rolls of 1), Ferocious Show-off (Green Tide: +1 A, +2 A with 11+ models); Throat-slittas
	# (Taktikal Brigade: the unit's melee [LETHAL HITS] vs non-MONSTER/VEHICLE).
	out.append({"name": "headwoppas_killchoppa", "prep": _boss_in({"detachments": {"1": "War Horde"},
			"enhancements": {"U_WARBOSS_A": ["Headwoppa's Killchoppa"]}, "flags": {"U_WARBOSS_A": {"charged_this_turn": true}}}), "weapons": BOSS_W})
	# Seeds where the effect shows on the dice (4243: an unsaved Warboss wound; 4244: a Warboss hit
	# roll of 1), each with its no-enhancement control at the same seed.
	out.append({"name": "brutal_but_kunnin", "seed": 4243, "prep": _boss_in({"detachments": {"1": "Brute Bosses"},
			"enhancements": {"U_WARBOSS_A": ["Brutal But Kunnin'"]}}), "weapons": BOSS_W})
	out.append({"name": "proper_killy", "seed": 4244, "prep": _boss_in({"detachments": {"1": "Brute Bosses"},
			"enhancements": {"U_WARBOSS_A": ["Proper Killy"]}}), "weapons": BOSS_W})
	out.append({"name": "brute_bosses_no_enhancement", "seed": 4243, "prep": _boss_in({"detachments": {"1": "Brute Bosses"}}), "weapons": BOSS_W})
	out.append({"name": "brute_bosses_no_enhancement_4244", "seed": 4244, "prep": _boss_in({"detachments": {"1": "Brute Bosses"}}), "weapons": BOSS_W})
	out.append({"name": "ferocious_show_off", "prep": _boss_in({"detachments": {"1": "Green Tide"},
			"enhancements": {"U_WARBOSS_A": ["Ferocious Show-off"]}}), "weapons": BOSS_W})
	out.append({"name": "throat_slittas", "prep": {"detachments": {"1": "Taktikal Brigade"},
			"enhancements": {"U_WARBOSS_A": ["Throat-slittas"]}}, "weapons": BOYZ_W})
	# Not in force outside its detachment (Kult of Speed): no [LETHAL HITS].
	out.append({"name": "throat_slittas_wrong_detachment", "prep": {"detachments": {"1": "Kult of Speed"},
			"enhancements": {"U_WARBOSS_A": ["Throat-slittas"]}}, "weapons": BOYZ_W})

	# ── core flows with Ork units ────────────────────────────────────────
	# Epic Challenge: the Boyz + Warboss (an Attached unit with a CHARACTER) selected to fight.
	out.append({"name": "epic_challenge", "prep": _boss_in({"detachments": {"1": "Kult of Speed"}}), "weapons": BOSS_W, "epic": "U_BOYZ_B"})
	# Counter-Offensive (11e 15.12: the non-active player only): the Custodes' Fight phase,
	# Custodian Guard A fights first; the Orks answer with the Nobz.
	out.append({"name": "counter_offensive", "prep": {"detachments": {"1": "Kult of Speed"}, "active_player": 2, "flags": CG_A_FIRST},
		"weapons": NOBZ_W, "counter_offensive": "U_NOBZ_A"})
	return out

# ── run ──────────────────────────────────────────────────────────────────

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[FightOrksGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	GameConstants.edition = 11
	GS = root.get_node("GameState")
	PM = root.get_node("PhaseManager")
	SM = root.get_node("StratagemManager")
	RE = load("res://autoloads/RulesEngine.gd")
	var ai = root.get_node_or_null("AIPlayer")
	if ai != null:
		ai.enabled = false
	var ss = root.get_node_or_null("SettingsService")
	if ss != null:
		ss.auto_allocate_wounds = true
	var cases: Array = []
	for c in _cases():
		if _only != "" and not str(c.name) in _only.split(","):
			continue
		print("[FightOrksGoldens] case %s" % c.name)
		cases.append(_run_case(c))
	RE.set_test_seed(-1)
	var out := {"header": Lib.header("fight-orks", {"format": "w40k-fight-orks-goldens", "format_version": 1,
		"test_seed": TEST_SEED, "auto_allocate_wounds": true, "dice_keys": DICE_KEYS}), "cases": cases}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[FightOrksGoldens] wrote %s (%d cases)" % [_out_path, cases.size()])
	return 0

func _stage_fixture(fixture: String) -> bool:
	var slm = root.get_node("SaveLoadManager")
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(slm.save_directory))
	for ext in [".w40ksave", ".meta"]:
		var src = "res://tests/saves/" + fixture + ext
		if FileAccess.file_exists(src):
			DirAccess.copy_absolute(ProjectSettings.globalize_path(src), ProjectSettings.globalize_path(slm.save_directory + fixture + ext))
	return slm.load_game(fixture)

func _place_models(uid: String, spec: Dictionary) -> void:
	var models: Array = GS.state.units[uid].get("models", [])
	var from := int(spec.get("from", 0))
	for i in range(from, models.size()):
		var k := i - from
		if k < int(spec.get("n", models.size())):
			models[i]["position"] = {"x": (float(spec.x) + k * float(spec.get("dx", 1.0))) * PX, "y": (float(spec.y) + k * float(spec.get("dy", 0.0))) * PX}

## export_fight_goldens.gd _apply_prep + place2 (a second rank from model `from`), enhancements,
## cp, active_player (in that order, after the template's keys).
func _apply_prep(prep: Dictionary) -> void:
	var dets: Dictionary = prep.get("detachments", {})
	for p in dets:
		GS.state.factions[str(p)]["detachment"] = str(dets[p])
		SM.load_faction_stratagems_for_player(int(p))
	var place: Dictionary = prep.get("place", {})
	for uid in place:
		_place_models(uid, place[uid])
	var place2: Dictionary = prep.get("place2", {})
	for uid in place2:
		_place_models(uid, place2[uid])
	var flags: Dictionary = prep.get("flags", {})
	for uid in flags:
		var f: Dictionary = GS.state.units[uid].get("flags", {})
		for k in flags[uid]:
			f[k] = flags[uid][k]
		GS.state.units[uid]["flags"] = f
	var alive: Dictionary = prep.get("alive", {})
	for uid in alive:
		var ms: Array = GS.state.units[uid].get("models", [])
		for i in range(ms.size()):
			if i >= int(alive[uid]):
				ms[i]["alive"] = false
				ms[i]["current_wounds"] = 0
	var wounds: Dictionary = prep.get("wounds", {})
	for uid in wounds:
		for m in GS.state.units[uid].get("models", []):
			if m.get("alive", true):
				m["current_wounds"] = int(wounds[uid])
	var kws: Dictionary = prep.get("keywords", {})
	for uid in kws:
		var kmeta: Dictionary = GS.state.units[uid].get("meta", {})
		var kl: Array = kmeta.get("keywords", [])
		for k in kws[uid]:
			if not str(k) in kl:
				kl.append(str(k))
		kmeta["keywords"] = kl
	var abilities: Dictionary = prep.get("abilities", {})
	for uid in abilities:
		var meta: Dictionary = GS.state.units[uid].get("meta", {})
		var abs: Array = meta.get("abilities", [])
		for name in abilities[uid]:
			abs.append({"name": str(name), "type": "Datasheet", "description": ""})
		meta["abilities"] = abs
		GS.state.units[uid]["meta"] = meta
	var enh: Dictionary = prep.get("enhancements", {})
	for uid in enh:
		var emeta: Dictionary = GS.state.units[uid].get("meta", {})
		var el: Array = emeta.get("enhancements", [])
		for name in enh[uid]:
			el.append(str(name))
		emeta["enhancements"] = el
		GS.state.units[uid]["meta"] = emeta
	var cp: Dictionary = prep.get("cp", {})
	for p in cp:
		GS.state.players[str(p)]["cp"] = int(cp[p])
	if prep.has("active_player"):
		GS.state.meta["active_player"] = int(prep.active_player)

func _run_case(c: Dictionary) -> Dictionary:
	var fixture := str(c.get("fixture", FX))
	var seed := int(c.get("seed", TEST_SEED)) if _seed_override < 0 else _seed_override
	_stage_fixture(fixture)
	GameConstants.edition = 11
	SM._usage_history = {"1": [], "2": []}
	SM.active_effects = []
	GS.state.players["1"]["cp"] = 6
	GS.state.players["2"]["cp"] = 6
	RE.set_test_seed(seed)
	PM.transition_to_phase(PHASE_COMMAND)
	_apply_prep(c.get("prep", {}))
	var pre_counter := _counter()
	PM.transition_to_phase(PHASE_FIGHT)
	var phase = PM.get_current_phase_instance()
	_phase_done = false
	if phase.phase_completed.is_connected(PM._on_phase_completed):
		phase.phase_completed.disconnect(PM._on_phase_completed)
	phase.phase_completed.connect(func(): _on_completed(phase))
	_dice_seen = phase.dice_log.size()
	var uses: Dictionary = {}
	for wid in c.get("use", {}):
		var u = c.use[wid]
		uses[wid] = (u.duplicate(true) if u is Array else [u])
	c["_uses"] = uses
	var rec := {"name": str(c.name), "fixture": fixture, "prep": c.get("prep", {}).duplicate(true), "use": c.get("use", {}).duplicate(true),
		"targets": c.get("targets", {}), "weapons": c.get("weapons", {}), "test_seed": seed,
		"rng_counter_before_fight": pre_counter, "entry": _digest(phase), "steps": []}
	var steps: Array = rec.steps
	var guard := 0
	while guard < MAX_STEPS and not _phase_done:
		guard += 1
		var actions: Array = _next_actions(phase, c)
		if actions.is_empty():
			break
		for action in actions:
			var r: Dictionary = phase.execute_action(action.duplicate(true))
			if bool(r.get("trigger_epic_challenge", false)):
				c["_epic_offer"] = {"unit_id": str(r.get("epic_challenge_unit_id", "")), "player": int(r.get("epic_challenge_player", 0))}
			var step := {"action": action, "success": bool(r.get("success", false)),
				"error": str(r.get("error", "")), "errors": r.get("errors", []), "result_dice": _dice_rows(r.get("dice", [])),
				"digest": _digest(phase)}
			steps.append(step)
			if _phase_done:
				break
	rec["phase_done"] = _phase_done
	root.remove_child(phase) if phase.get_parent() == root else null
	return rec

## The queued spec answering window `wid` for one of its offers (consumed), or {} (decline).
func _spec_for(c: Dictionary, wid: String, pend: Dictionary) -> Dictionary:
	var queue: Array = c._uses.get(wid, [])
	for qi in range(queue.size()):
		var spec = queue[qi]
		var sd: Dictionary = spec if spec is Dictionary else {"id": str(spec)}
		for o in pend.get("offers", []):
			var sid := str(o.get("stratagem_id", ""))
			var s = SM.get_stratagem(sid)
			var csv := str(s.get("csv_id", "")) if s is Dictionary else ""
			if sid != str(sd.id) and csv != str(sd.id):
				continue
			for t in o.get("targets", []):
				if sd.has("target") and str(t.get("unit_id", "")) != str(sd.target):
					continue
				queue.remove_at(qi)  # consumed
				return {"sid": sid, "entry": t, "spec": sd}
	return {}

## The next action(s) of the scripted autoplay (FightPhase members, Godot's own queries).
func _next_actions(phase, c: Dictionary) -> Array:
	if phase.has_pending_stratagem_window():
		var pend: Dictionary = phase.get_pending_stratagem_window()
		var wid := str(pend.get("window_id", ""))
		var player := int(pend.get("player", 0))
		var m := _spec_for(c, wid, pend)
		if not m.is_empty():
			var t0: Dictionary = m.entry
			var sd: Dictionary = m.spec
			var use := {"type": "USE_WINDOW_STRATAGEM", "player": player, "window_id": wid, "stratagem_id": str(m.sid), "target_unit_id": str(t0.get("unit_id", ""))}
			var ctx := {}
			var needs_choice := false
			var sec = t0.get("secondary", null)
			if sec is Dictionary and not sec.get("options", []).is_empty():
				ctx["secondary_id"] = str(sd.get("secondary", sec.options[0].get("id", "")))
				needs_choice = true
			var vs: Array = t0.get("variants", [])
			if sd.has("variant") and not vs.is_empty():
				ctx["variant_id"] = str(sd.variant)
				needs_choice = needs_choice or bool(t0.get("require_variant", false))
			if ctx.is_empty():
				return [use]
			var with_choice := use.duplicate(true)
			with_choice["context"] = ctx
			# A try without the choice (Godot refuses a missing secondary / required variant;
			# BasePhase reads action.get("context", {})), then the choice the dialog asks for.
			return [use, with_choice] if needs_choice else [with_choice]
		return [{"type": "DECLINE_WINDOW_STRATAGEM", "player": player, "window_id": wid}]
	if phase.awaiting_sweeping_advance and not phase.sweeping_advance_pending_units.is_empty():
		var su: Dictionary = phase.sweeping_advance_pending_units[0]
		return [{"type": "DECLINE_SWEEPING_ADVANCE", "unit_id": str(su.unit_id), "player": int(su.player)}]
	if phase.awaiting_acrobatic_escape and not phase.acrobatic_escape_pending_units.is_empty():
		var au: Dictionary = phase.acrobatic_escape_pending_units[0]
		return [{"type": "DECLINE_ACROBATIC_ESCAPE", "unit_id": str(au.unit_id), "player": int(au.player)}]
	if phase.awaiting_counter_offensive:
		var cop := int(phase.counter_offensive_player)
		var co_uid := str(c.get("counter_offensive", ""))
		if co_uid != "" and int(GS.state.units.get(co_uid, {}).get("owner", 0)) == cop and not c.get("_co_done", false):
			c["_co_done"] = true
			return [{"type": "USE_COUNTER_OFFENSIVE", "player": cop, "unit_id": co_uid}]
		return [{"type": "DECLINE_COUNTER_OFFENSIVE", "player": cop}]
	# Epic Challenge offered by the selection (result trigger_epic_challenge): the case's unit uses it.
	var eo: Dictionary = c.get("_epic_offer", {})
	c.erase("_epic_offer")
	if not eo.is_empty() and str(c.get("epic", "")) == str(eo.unit_id) and str(eo.unit_id) == str(phase.active_fighter_id):
		return [{"type": "USE_EPIC_CHALLENGE", "unit_id": str(eo.unit_id), "player": int(eo.player)}]
	for a in phase.get_available_actions():
		if str(a.get("type", "")) == "DECLINE_EPIC_CHALLENGE":
			return [a.duplicate(true)]
	if int(phase.pile_in_step_11e) == int(phase.PileInStep11e.ACTIVE):
		return [{"type": "END_PILE_IN", "player": int(phase.piling_in_player_11e)}]
	if int(phase.consolidation_step_11e) == int(phase.ConsolidationStep11e.ACTIVE):
		return [{"type": "END_CONSOLIDATION", "player": int(phase.consolidating_player_11e)}]
	# An activation is open (SELECT_FIGHTER ran; its window, if any, is answered): attack with
	# the case's weapon for the unit (else its first melee weapon by name) at the case's target
	# (else its first eligible target), or skip it.
	var open_uid := str(phase.active_fighter_id)
	if open_uid != "":
		var p0 := int(GS.state.units.get(open_uid, {}).get("owner", GS.get_active_player()))
		var targets: Array = phase._get_eligible_melee_targets(open_uid).keys()
		targets.sort()
		var prefer := str(c.get("targets", {}).get(open_uid, ""))
		if prefer != "" and prefer in targets:
			targets = [prefer]
		var weapons: Array = []
		var by_model: Dictionary = RE.get_unit_melee_weapons(open_uid, GS.state)
		for mid in by_model:
			for w in by_model[mid]:
				if not str(w) in weapons:
					weapons.append(str(w))
		weapons.sort()
		if targets.is_empty() or c.get("_tried", {}).has(open_uid):
			return [{"type": "SKIP_UNIT", "unit_id": open_uid, "player": p0}]
		var sub: Array = []
		if not weapons.is_empty():
			sub.append({"type": "ASSIGN_ATTACKS", "unit_id": open_uid, "target_id": str(targets[0]), "weapon_id": _weapon_choice(c, open_uid, weapons), "attacking_models": [], "player": p0})
		# The attached CHARACTER's own weapon when the case names one (19.03: it attacks in the
		# same activation; a Fight-On-Death model kept on the battlefield fights this way too).
		for cid in GS.state.units.get(open_uid, {}).get("attachment_data", {}).get("attached_characters", []):
			var cw := str(c.get("weapons", {}).get(str(cid), ""))
			if cw != "":
				var cweapons: Array = []
				var cby: Dictionary = RE.get_unit_melee_weapons(str(cid), GS.state)
				for mid in cby:
					for w in cby[mid]:
						if not str(w) in cweapons:
							cweapons.append(str(w))
				var cwid := _match_weapon(cw, cweapons)
				if cwid != "":
					sub.append({"type": "ASSIGN_ATTACKS", "unit_id": str(cid), "target_id": str(targets[0]), "weapon_id": cwid, "attacking_models": [], "player": p0})
		if sub.is_empty():
			return [{"type": "SKIP_UNIT", "unit_id": open_uid, "player": p0}]
		if not c.has("_tried"):
			c["_tried"] = {}
		c._tried[open_uid] = true
		sub.append({"type": "CONFIRM_AND_RESOLVE_ATTACKS", "player": p0})
		sub.append({"type": "ROLL_DICE", "player": p0, "payload": {"fast_roll": true}})
		return [{"type": "BATCH_FIGHT_ACTIONS", "player": p0, "sub_actions": sub}]
	if phase.sequencer_11e != null:
		var sel = phase.sequencer_11e.peek_selection(GS.state)
		if not sel.get("done", true) and not sel.get("candidates", []).is_empty():
			var cands: Array = sel.candidates.duplicate()
			cands.sort()
			return [{"type": "SELECT_FIGHTER", "unit_id": str(cands[0]), "player": int(sel.player)}]
	return [{"type": "END_FIGHT", "player": int(GS.get_active_player())}]

## The weapon id the case names for `uid` (matched on the weapon id or its display name), else
## the first by id.
func _weapon_choice(c: Dictionary, uid: String, weapons: Array) -> String:
	var want := str(c.get("weapons", {}).get(uid, ""))
	if want != "":
		var w := _match_weapon(want, weapons)
		if w != "":
			return w
	return str(weapons[0]) if not weapons.is_empty() else ""

func _match_weapon(want: String, weapons: Array) -> String:
	for w in weapons:
		if str(w) == want:
			return str(w)
	for key in [RE._generate_weapon_id(want), RE._generate_weapon_id(want, "Melee")]:
		for w in weapons:
			if str(w) == key:
				return str(w)
	return ""

func _opponent(p: int) -> int:
	return 2 if int(p) == 1 else 1

## PhaseManager._on_phase_completed (held): the Custodes phase_end window first
## (BasePhase.cus11e_open_phase_end_window); a window waiting for a decision keeps the phase
## open, and its resume completes the phase again.
func _on_completed(phase) -> void:
	if phase.cus11e_open_phase_end_window():
		return
	_phase_done = true

func _counter() -> int:
	return int(RE.RNGService._test_seed_counter)

## The DICE_KEYS of each dice block (the action result's `dice`, or the dice_log blocks added).
func _dice_rows(blocks) -> Array:
	var out: Array = []
	if not (blocks is Array):
		return out
	for d in blocks:
		var row := {}
		for k in DICE_KEYS:
			row[k] = d.get(k, null) if d is Dictionary else null
		out.append(row)
	return out

func _digest(phase) -> Dictionary:
	var units := {}
	for uid in GS.state.units:
		var u: Dictionary = GS.state.units[uid]
		var models: Array = []
		for m in u.get("models", []):
			models.append({"alive": m.get("alive", true), "current_wounds": m.get("current_wounds", null), "position": m.get("position", null)})
		units[str(uid)] = {"models": models, "flags": u.get("flags", {}).duplicate(true),
			"status": int(u.get("status", 0)), "embarked_in": u.get("embarked_in", null)}
	var window := {}
	if phase.has_pending_stratagem_window():
		var pend: Dictionary = phase.get_pending_stratagem_window()
		var offers: Array = []
		for o in pend.get("offers", []):
			var tg: Array = []
			for t in o.get("targets", []):
				tg.append(str(t.get("unit_id", "")))
			offers.append({"stratagem_id": str(o.get("stratagem_id", "")), "targets": tg})
		window = {"window_id": str(pend.get("window_id", "")), "player": int(pend.get("player", 0)), "offers": offers}
	var dice: Array = _dice_rows(phase.dice_log.slice(_dice_seen))
	_dice_seen = phase.dice_log.size()
	var members := {
		"active_fighter_id": str(phase.active_fighter_id),
		"units_that_fought": phase.units_that_fought.duplicate(),
		"current_selecting_player": int(phase.current_selecting_player),
		"awaiting_melee_saves": bool(phase.awaiting_melee_saves),
		"awaiting_counter_offensive": bool(phase.awaiting_counter_offensive),
		"pile_in_step_11e": int(phase.pile_in_step_11e),
		"consolidation_step_11e": int(phase.consolidation_step_11e),
	}
	return {"units": units, "cp": {"1": int(GS.state.players["1"].cp), "2": int(GS.state.players["2"].cp)},
		"window": window, "members": members, "dice": dice, "rng_counter": _counter(), "phase_done": _phase_done,
		"phase": int(GS.state.meta.phase), "active_player": int(GS.state.meta.get("active_player", 0))}
