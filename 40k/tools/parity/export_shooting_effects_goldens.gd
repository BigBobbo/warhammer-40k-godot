extends "res://tools/parity/export_shooting_goldens.gd"

# Parity oracle for the EFFECTS of the Ork / Custodes shooting rules on the attacks they modify
# (session Z3, Orks / Custodes SHOOTING + COMMAND rule-effect parity). It is Y6's live
# ShootingPhase oracle (export_shooting_goldens.gd: the same fixtures staging, data-only
# prep, phase entry, scripted autoplay, digest — every unit's models / flags, CP, the
# pending window, the dice_log entries added, the RNG counter) with other cases: each Ork
# shooting stratagem USED on the unit selected to shoot (or, for the defensive ones, on the
# unit an enemy shoots), then the atomic SHOOT whose dice the stratagem changes
# (RulesEngine.gd:10608-10830 — Rapid Fire +1, sustained / lethal hits, +1 to wound,
# +1 AP within 9", hazardous, -1 to wound, the 1-3 hit fail band), and the same shot with
# the window DECLINED (the unmodified baseline, same seed). VINDICTIVE ARTILLERISTS: every
# option, and a USE without one (require_variant: refused).
#
# Not reachable on these fixtures (recorded as gaps, not cases): DRIVE-BY BUSTIN' (needs a
# Firing Deck transport with an embarked unit; the Trukk carries none), LONG, UNCONTROLLED
# BURSTS' re-roll (only against a FLY target; the Custodes of ork11e_orks_active have none).
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_shooting_effects_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-shooting-effects-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-shooting-effects-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const CSV_CRD := "close-range-dakka-war-horde"
const CSV_VA := "vindictive-artillerists-madcap-meks"
const CSV_KUSTOM := "kustom-dakka-shoota-boyz"
const CSV_GLOWIN := "glowin-dakka-shoota-boyz"
const CSV_NED := "never-enough-dakka-shoota-boyz"
const CSV_LUB := "long-uncontrolled-bursts-flyboyz"
const CSV_DAKKASTORM := "dakkastorm-kult-of-speed"
const CSV_HB := "hulking-brutes-bully-boyz"
const CSV_SPF := "speediest-freeks-kult-of-speed"

func _initialize() -> void:
	super._initialize()
	if _out_path == "user://parity/godot-shooting-goldens.json":
		_out_path = "user://parity/godot-shooting-effects-goldens.json"
	for a in OS.get_cmdline_user_args():
		if str(a).begins_with("--only="):
			_only = str(a).split("=", true, 1)[1]

## --only=<prefix>: export only the cases whose name starts with it (probing; the committed golden has all).
var _only := ""

## A used case and its declined twin (same prep, same shot, same seed).
func _pair(out: Array, name: String, fixture: String, det: Dictionary, shot: Dictionary, use: Dictionary, extra: Dictionary = {}) -> void:
	var used := {"name": name, "fixture": fixture, "prep": {"detachments": det, "unready": true}, "shots": [shot]}
	for k in extra:
		used[k] = extra[k]
	for k in use:
		used[k] = use[k]
	out.append(used)
	var declined := {"name": name + "_declined", "fixture": fixture, "prep": {"detachments": det, "unready": true}, "shots": [shot]}
	for k in extra:
		declined[k] = extra[k]
	out.append(declined)

func _cases() -> Array:
	var out: Array = []
	# ── ork11e_orks_active: P1 Orks (active), P2 Custodes ──
	# Boyz B (19, 28.9) shoot Custodian Guard A (20.2, 31.3): within half range (Rapid Fire) and 9" (GLOWIN').
	var boyz := {"unit": "U_BOYZ_B", "target": "U_CUSTODIAN_GUARD_A", "rng_seed": 101}
	_pair(out, "close_range_dakka", "ork11e_orks_active", {"1": "War Horde"}, boyz,
		{"use": {"unit_selected_to_shoot": {"csv": CSV_CRD, "target": "U_BOYZ_B"}}})
	_pair(out, "kustom_dakka", "ork11e_orks_active", {"1": "Shoota Boyz"}, boyz,
		{"use": {"unit_selected_to_shoot": {"csv": CSV_KUSTOM, "target": "U_BOYZ_B"}}})
	out.append({"name": "glowin_dakka", "fixture": "ork11e_orks_active", "prep": {"detachments": {"1": "Shoota Boyz"}, "unready": true},
		"shots": [boyz], "use": {"unit_selected_to_shoot": {"csv": CSV_GLOWIN, "target": "U_BOYZ_B"}}})
	out.append({"name": "never_enough_dakka", "fixture": "ork11e_orks_active", "prep": {"detachments": {"1": "Shoota Boyz"}, "unready": true},
		"shots": [boyz], "use": {"unit_selected_to_shoot": {"csv": CSV_NED, "target": "U_BOYZ_B"}}})
	# Mek Gunz (15.5, 11.9) shoot Custodian Guard C (6.2, 38.8): every VINDICTIVE ARTILLERISTS option,
	# a USE without one (require_variant), and declined.
	var mek := {"unit": "U_MEK_GUNZ_A", "target": "U_CUSTODIAN_GUARD_C", "rng_seed": 202}
	for v in ["lethal_hits", "sustained_hits", "overcharge"]:
		out.append({"name": "vindictive_artillerists_" + v, "fixture": "ork11e_orks_active", "prep": {"detachments": {"1": "Madcap Meks"}, "unready": true},
			"shots": [mek], "use": {"unit_selected_to_shoot": {"csv": CSV_VA, "target": "U_MEK_GUNZ_A", "variant": v}}})
	out.append({"name": "vindictive_artillerists_no_option", "fixture": "ork11e_orks_active", "prep": {"detachments": {"1": "Madcap Meks"}, "unready": true},
		"shots": [mek], "use": {"unit_selected_to_shoot": {"csv": CSV_VA, "target": "U_MEK_GUNZ_A"}}})
	out.append({"name": "vindictive_artillerists_declined", "fixture": "ork11e_orks_active", "prep": {"detachments": {"1": "Madcap Meks"}, "unready": true},
		"shots": [mek]})
	# The Trukk (SPEED FREEKS, 17.5, 5.5) shoots Custodian Guard D (20.2, 38.8): DAKKASTORM (sustained hits).
	_pair(out, "dakkastorm", "ork11e_orks_active", {"1": "Kult of Speed"}, {"unit": "U_TRUKK_A", "target": "U_CUSTODIAN_GUARD_D", "rng_seed": 303},
		{"use": {"unit_selected_to_shoot": {"csv": CSV_DAKKASTORM, "target": "U_TRUKK_A"}}})
	# The Dakkajet (32, 6.1) shoots Custodian Guard E (34.2, 38.8): LONG, UNCONTROLLED BURSTS used (no FLY target here:
	# the re-roll does not apply, the use and its CP are what is compared).
	_pair(out, "long_uncontrolled_bursts", "ork11e_orks_active", {"1": "Flyboyz"}, {"unit": "U_DAKKAJET_A", "target": "U_CUSTODIAN_GUARD_E", "rng_seed": 404},
		{"use": {"unit_selected_to_shoot": {"csv": CSV_LUB, "target": "U_DAKKAJET_A"}}})
	# ── ork11e_orks_reactive: P1 Custodes (active), P2 Orks ──
	# The Nobz moved to (38, 36), in sight of Custodian Guard C (37.8, 21.2), who shoot them: HULKING
	# BRUTES (-1 to wound when S > T; the +1 CP option for every ranged attack).
	var cgb := {"unit": "U_CUSTODIAN_GUARD_C", "target": "U_NOBZ_A", "rng_seed": 505}
	out.append({"name": "hulking_brutes", "fixture": "ork11e_orks_reactive", "prep": {"detachments": {"2": "Bully Boyz"}, "unready": true, "move_to": {"U_NOBZ_A": [38.0, 36.0]}},
		"shots": [cgb], "reactive": {"csv": CSV_HB, "target": "U_NOBZ_A"}})
	out.append({"name": "hulking_brutes_all_ranged", "fixture": "ork11e_orks_reactive", "prep": {"detachments": {"2": "Bully Boyz"}, "unready": true, "move_to": {"U_NOBZ_A": [38.0, 36.0]}},
		"shots": [cgb], "reactive": {"csv": CSV_HB, "target": "U_NOBZ_A", "variant": "all_ranged"}})
	out.append({"name": "hulking_brutes_declined", "fixture": "ork11e_orks_reactive", "prep": {"detachments": {"2": "Bully Boyz"}, "unready": true, "move_to": {"U_NOBZ_A": [38.0, 36.0]}},
		"shots": [cgb], "reactive": {"decline": true}})
	# The Warbikers moved to (38, 36), shot by Custodian Guard C: SPEEDIEST FREEKS (hit rolls of 1-3 fail).
	var allarus := {"unit": "U_CUSTODIAN_GUARD_C", "target": "U_WARBIKERS_A", "rng_seed": 606}
	out.append({"name": "speediest_freeks", "fixture": "ork11e_orks_reactive", "prep": {"detachments": {"2": "Kult of Speed"}, "unready": true, "move_to": {"U_WARBIKERS_A": [38.0, 36.0]}},
		"shots": [allarus], "reactive": {"csv": CSV_SPF, "target": "U_WARBIKERS_A"}})
	out.append({"name": "speediest_freeks_declined", "fixture": "ork11e_orks_reactive", "prep": {"detachments": {"2": "Kult of Speed"}, "unready": true, "move_to": {"U_WARBIKERS_A": [38.0, 36.0]}},
		"shots": [allarus], "reactive": {"decline": true}})
	_batch_2(out)
	_batch_3(out)
	_batch_4(out)
	if _only != "":
		return out.filter(func(c): return Array(_only.split(",")).any(func(pre): return str(c.name).begins_with(pre)))
	return out

const ORK_DETACHMENTS := ["War Horde", "Madcap Meks", "Wurrband", "Runt Swarm", "Wreckas", "Brute Bosses", "Bully Boyz", "Da Big Hunt", "Dread Mob", "Shoota Boyz", "Flyboyz", "Kult of Speed", "Blitz Brigade", "Green Tide", "Taktikal Brigade"]
const CUSTODES_DETACHMENTS := ["Shield Host", "Lions of the Emperor", "Talons of the Emperor", "Auric Champions", "Null Maiden Vigil", "Solar Spearhead", "Guardians of the Throne", "Emperor’s Chosen", "Aquilan Shield", "Dread Host", "Honoured Companions", "Might of the Moritoi", "Shadowkeepers", "Solar Watch"]

## Batch 2: the detachment rules' passive shooting effects (every Ork / Custodes detachment, the whole army
## shooting with every window declined: Dakka! Dakka! Dakka!, Unpredictable Genius, Skyborne Loons, Adrenaline
## Junkies, Da Hunt is On, Magna Imperator, ...), the Shooting-phase window offers that are not stratagems
## (TRY DAT BUTTON! — Dread Mob, one / two D6 / no option; AMMO RUNTS; PURITY OF EXECUTION; the SALVUS
## ka'tah) and TIP OF THE TALON (Aquilan Shield).
func _batch_2(out: Array) -> void:
	# Every Ork shooter of ork11e_orks_active with a target in sight (zz probe: RulesEngine.get_eligible_targets).
	var ork_shots := [["U_BOYZ_B", "U_CUSTODIAN_GUARD_A"], ["U_DEFF_DREAD_A", "U_CUSTODIAN_GUARD_C"], ["U_MEK_GUNZ_A", "U_CUSTODIAN_GUARD_C"],
		["U_TANKBUSTAS_A", "U_CUSTODIAN_GUARD_C"], ["U_TRUKK_A", "U_CUSTODIAN_GUARD_D"], ["U_DAKKAJET_A", "U_CUSTODIAN_GUARD_E"],
		["U_FLASH_GITZ_A", "U_CUSTODIAN_GUARD_E"], ["U_MEGANOBZ_A", "U_BLADE_CHAMPION_A"], ["U_BATTLEWAGON_A", "U_CUSTODIAN_GUARD_C"],
		["U_BEAST_SNAGGA_BOYZ_A", "U_ALLARUS_CUSTODIANS_A"]]
	for d in ORK_DETACHMENTS:
		out.append({"name": "ork_detachment_" + str(d).to_lower().replace(" ", "_"), "fixture": "ork11e_orks_active",
			"prep": {"detachments": {"1": d}, "unready": true}, "shots": _shots(ork_shots, 700)})
	# TRY DAT BUTTON! (Dread Mob): the Deff Dread selected to shoot; one D6, two D6 (hazard roll), no option.
	var dread := {"unit": "U_DEFF_DREAD_A", "target": "U_CUSTODIAN_GUARD_C", "rng_seed": 808}
	for v in ["one", "two"]:
		out.append({"name": "try_dat_button_" + v, "fixture": "ork11e_orks_active", "prep": {"detachments": {"1": "Dread Mob"}, "unready": true},
			"shots": [dread], "use": {"unit_selected_to_shoot": {"id": "ork11e_rule_try_dat_button", "target": "U_DEFF_DREAD_A", "variant": v}}})
	out.append({"name": "try_dat_button_no_option", "fixture": "ork11e_orks_active", "prep": {"detachments": {"1": "Dread Mob"}, "unready": true},
		"shots": [dread], "use": {"unit_selected_to_shoot": {"id": "ork11e_rule_try_dat_button", "target": "U_DEFF_DREAD_A", "retry": false}}})
	out.append({"name": "try_dat_button_declined", "fixture": "ork11e_orks_active", "prep": {"detachments": {"1": "Dread Mob"}, "unready": true}, "shots": [dread]})
	# AMMO RUNTS (Boyz B, War Horde).
	out.append({"name": "ammo_runts", "fixture": "ork11e_orks_active", "prep": {"detachments": {"1": "War Horde"}, "unready": true},
		"shots": [{"unit": "U_BOYZ_B", "target": "U_CUSTODIAN_GUARD_A", "rng_seed": 101}],
		"use": {"unit_selected_to_shoot": {"id": "ork11e_ab_ammo_runts", "target": "U_BOYZ_B"}}})
	# Every Custodes shooter of cus11e_c5_active with a target in sight, spread over the Ork units.
	var cus_shots := [["U_CALADIUS_A", "U_NOBZ_A"], ["U_CONTEMPTOR_A", "U_MEGANOBZ_A"], ["U_CUSTODIAN_GUARD_B", "U_DEFF_DREAD_A"],
		["U_CUSTODIAN_WARDENS_A", "U_DEFF_DREAD_A"], ["U_PROSECUTORS_A", "U_GRETCHIN_C"], ["U_SHIELD_CAPTAIN_A", "U_GRETCHIN_C"],
		["U_TELEMON_A", "U_DEFF_DREAD_A"], ["U_TRAJANN_A", "U_DEFF_DREAD_A"], ["U_WITCHSEEKERS_A", "U_GRETCHIN_C"]]
	for d in CUSTODES_DETACHMENTS:
		out.append({"name": "custodes_detachment_" + str(d).to_lower().replace(" ", "_").replace("’", ""), "fixture": "cus11e_c5_active",
			"prep": {"detachments": {"1": d}, "unready": true}, "shots": _shots(cus_shots, 750)})
	# The Prosecutors (readied: no "unready") shoot Gretchin C: the SALVUS ka'tah, PURITY OF EXECUTION,
	# TIP OF THE TALON (Aquilan Shield); their declined twin.
	var pros := {"unit": "U_PROSECUTORS_A", "target": "U_GRETCHIN_C", "rng_seed": 7}
	out.append({"name": "salvus", "fixture": "cus11e_c5_active", "prep": {"detachments": {"1": "Shield Host"}},
		"shots": [pros], "use": {"unit_selected_to_shoot": {"id": "cus11e_katah_salvus", "target": "U_PROSECUTORS_A"}}})
	out.append({"name": "purity_of_execution", "fixture": "cus11e_c5_active", "prep": {"detachments": {"1": "Shield Host"}},
		"shots": [pros], "use": {"unit_selected_to_shoot": {"id": "cus11e_ab_purity_of_execution", "target": "U_PROSECUTORS_A"}}})
	out.append({"name": "prosecutors_declined", "fixture": "cus11e_c5_active", "prep": {"detachments": {"1": "Shield Host"}}, "shots": [pros]})
	out.append({"name": "tip_of_the_talon", "fixture": "cus11e_c5_active", "prep": {"detachments": {"1": "Aquilan Shield"}, "unready": true},
		"shots": [pros], "use": {"unit_selected_to_shoot": {"id": "faction_ac_aquilan_shield_tip_of_the_talon", "target": "U_PROSECUTORS_A"}}})
	out.append({"name": "tip_of_the_talon_declined", "fixture": "cus11e_c5_active", "prep": {"detachments": {"1": "Aquilan Shield"}, "unready": true}, "shots": [pros]})

## Batch 3: the rules no earlier save offered (gen_ork11e_z3_fixtures.gd boards and the WP-O6 / WP-C7
## ability fixtures).
func _batch_3(out: Array) -> void:
	# ork11e_ab_shoot (P1 Orks, War Horde): every shooter, windows declined.
	var ab := [["U_BOYZ_C", "U_WITCHSEEKERS_C"], ["U_TANKBUSTAS_A", "U_CONTEMPTOR-ACHILLUS_DREADNOUGHT_H"], ["U_RUKKATRUKK_SQUIGBUGGIES_A", "U_WITCHSEEKERS_D"],
		["U_WARTRAKKS_A", "U_WITCHSEEKERS_D"], ["U_WARBIKERS_A", "U_TELEMON_HEAVY_DREADNOUGHT_I"], ["U_MEK_GUNZ_A", "U_TELEMON_HEAVY_DREADNOUGHT_I"],
		["U_DAKKAJET_A", "U_CUSTODIAN_GUARD_B"]]
	out.append({"name": "z3_ab_shoot_declined", "fixture": "ork11e_ab_shoot", "prep": {}, "shots": _shots(ab, 900)})
	# Post-shot abilities: split fire at two units (one hit unit resolves automatically, two open unit_has_shot).
	var post := {"rokkit": ["U_TANKBUSTAS_A", "U_WITCHSEEKERS_D", "U_CONTEMPTOR-ACHILLUS_DREADNOUGHT_H"],
		"squig": ["U_RUKKATRUKK_SQUIGBUGGIES_A", "U_WITCHSEEKERS_D", "U_CONTEMPTOR-ACHILLUS_DREADNOUGHT_H"],
		"bust": ["U_WARTRAKKS_A", "U_WITCHSEEKERS_D", "U_TELEMON_HEAVY_DREADNOUGHT_I"],
		"madcap": ["U_MEK_GUNZ_A", "U_TELEMON_HEAVY_DREADNOUGHT_I", "U_CONTEMPTOR-ACHILLUS_DREADNOUGHT_H"],
		# Two INFANTRY units hit (Squig Barrage skips MONSTER / VEHICLE): the window rather than the automatic pick.
		"rokkit2": ["U_TANKBUSTAS_A", "U_WITCHSEEKERS_C", "U_WITCHSEEKERS_D"],
		"squig2": ["U_RUKKATRUKK_SQUIGBUGGIES_A", "U_WITCHSEEKERS_D", "U_WITCHSEEKERS_C"]}
	for k in post:
		for sd in [1, 2, 3]:
			var row: Array = post[k]
			out.append({"name": "z3_post_%s_s%d" % [k, sd], "fixture": "ork11e_ab_shoot", "prep": {"detachments": {"1": "Madcap Meks" if k == "madcap" else "War Horde"}},
				"shots": [{"unit": row[0], "target": row[1], "split": [row[1], row[2]], "rng_seed": 960 + sd}]})
	# cus11e_c7_enemy_shoot (P1 Orks shoot P2 Custodes): Vengeful Surge (Shield-Captain), Repulsor Suspensor Technology (Coronus).
	for sd in [1]:
		out.append({"name": "z3_enemy_shoot_s%d" % sd, "fixture": "cus11e_c7_enemy_shoot", "prep": {},
			"shots": [{"unit": "U_FLASH_GITZ_A", "target": "U_SHIELD_CAPTAIN_A", "rng_seed": 920 + sd}, {"unit": "U_TANKBUSTAS_A", "target": "U_SHIELD_CAPTAIN_A", "rng_seed": 925 + sd}]})
	out.append({"name": "z3_enemy_shoot_declined", "fixture": "cus11e_c7_enemy_shoot", "prep": {},
		"shots": _shots([["U_TANKBUSTAS_A", "U_SHIELD_CAPTAIN_A"], ["U_FLASH_GITZ_A", "U_CORONUS_A"]], 920)})
	# cus11e_c5_reactive (P1 Orks shoot P2 Custodes): Moment Shackle at the start of the opponent's Shooting phase,
	# Trajann moved in front of Boyz B.
	# ork11e_z3_drive_by (Wreckas): the Trukk with Boyz D embarked shoots Custodian Guard B.
	# Selected first (SELECT_SHOOTER): the Firing Deck loan is auto-resolved then (one gun per Boy, 10 <= 12).
	var trukk := [{"unit": "U_TRUKK_A", "target": "U_CUSTODIAN_GUARD_B", "rng_seed": 941, "select": true}]
	out.append({"name": "z3_drive_by_declined", "fixture": "ork11e_z3_drive_by", "prep": {}, "shots": trukk})
	# ork11e_z3_lub_fly (Flyboyz): the Dakkajet shoots the Caladius (FLY).
	out.append({"name": "z3_lub_fly_declined", "fixture": "ork11e_z3_lub_fly", "prep": {}, "shots": _shots([["U_DAKKAJET_A", "U_CALADIUS_GRAV-TANK_E"]], 950)})
	# Used variants.
	var sel := "unit_selected_to_shoot"
	out.append({"name": "z3_boss_ammo_runt", "fixture": "ork11e_ab_shoot", "prep": {}, "shots": _shots([["U_BOYZ_C", "U_WITCHSEEKERS_C"]], 900),
		"use": {sel: {"id": "ork11e_ab_boss_ammo_runt", "target": "U_WARBOSS_A"}}})
	out.append({"name": "z3_ammo_runts_ab", "fixture": "ork11e_ab_shoot", "prep": {}, "shots": _shots([["U_BOYZ_C", "U_WITCHSEEKERS_C"]], 900),
		"use": {sel: {"id": "ork11e_ab_ammo_runts", "target": "U_BOYZ_C"}}})
	out.append({"name": "z3_pulsa_rokkit", "fixture": "ork11e_ab_shoot", "prep": {}, "shots": _shots([["U_TANKBUSTAS_A", "U_CONTEMPTOR-ACHILLUS_DREADNOUGHT_H"]], 901),
		"use": {sel: {"id": "ork11e_ab_pulsa_rokkit", "target": "U_TANKBUSTAS_A"}}})
	out.append({"name": "z3_pulsa_rokkit_declined", "fixture": "ork11e_ab_shoot", "prep": {}, "shots": _shots([["U_TANKBUSTAS_A", "U_CONTEMPTOR-ACHILLUS_DREADNOUGHT_H"]], 901)})
	for k in ["rokkit2", "squig2", "bust", "madcap"]:
		var row: Array = post[k]
		out.append({"name": "z3_post_%s_used" % k, "fixture": "ork11e_ab_shoot", "prep": {"detachments": {"1": "Madcap Meks" if k == "madcap" else "War Horde"}},
			"shots": [{"unit": row[0], "target": row[1], "split": [row[1], row[2]], "rng_seed": 961}],
			"use": {"unit_has_shot": {"id": "ork11e_ab_" + {"rokkit": "rokkit_barrage", "rokkit2": "rokkit_barrage", "squig": "squig_barrage", "squig2": "squig_barrage", "bust": "bust_em", "madcap": "madcap_artillery"}[k]}}})
	var vs := [{"unit": "U_FLASH_GITZ_A", "target": "U_SHIELD_CAPTAIN_A", "rng_seed": 921}, {"unit": "U_TANKBUSTAS_A", "target": "U_SHIELD_CAPTAIN_A", "rng_seed": 926}]
	out.append({"name": "z3_vengeful_surge_used", "fixture": "cus11e_c7_enemy_shoot", "prep": {}, "shots": vs,
		"use": {"enemy_has_shot": {"id": "cus11e_ab_vengeful_surge"}}})
	out.append({"name": "z3_repulsor_used", "fixture": "cus11e_c7_enemy_shoot", "prep": {},
		"shots": _shots([["U_TANKBUSTAS_A", "U_SHIELD_CAPTAIN_A"], ["U_FLASH_GITZ_A", "U_CORONUS_A"]], 920),
		"use": {"enemy_has_shot": {"id": "cus11e_ab_repulsor_suspensor_technology"}}})
	var ms := {"move_to": {"U_TRAJANN_A": [12.0, 36.0]}}
	out.append({"name": "z3_moment_shackle_used", "fixture": "cus11e_c5_reactive", "prep": ms, "shots": _shots([["U_DEFF_DREAD_A", "U_TRAJANN_A"]], 934),
		"use": {"phase_start": {"id": "cus11e_ab_moment_shackle"}}})
	out.append({"name": "z3_moment_shackle_invuln", "fixture": "cus11e_c5_reactive", "prep": ms, "shots": _shots([["U_DEFF_DREAD_A", "U_TRAJANN_A"]], 934),
		"use": {"phase_start": {"id": "cus11e_ab_moment_shackle", "variant": "invuln"}}})
	out.append({"name": "z3_moment_shackle_declined", "fixture": "cus11e_c5_reactive", "prep": ms, "shots": _shots([["U_DEFF_DREAD_A", "U_TRAJANN_A"]], 934)})
	out.append({"name": "z3_drive_by_used", "fixture": "ork11e_z3_drive_by", "prep": {}, "shots": trukk,
		"use": {sel: {"csv": "drive-by-bustin-wreckas", "target": "U_TRUKK_A"}}})
	out.append({"name": "z3_lub_fly_used", "fixture": "ork11e_z3_lub_fly", "prep": {}, "shots": _shots([["U_DAKKAJET_A", "U_CALADIUS_GRAV-TANK_E"]], 950),
		"use": {sel: {"csv": CSV_LUB, "target": "U_DAKKAJET_A"}}})
	out.append({"name": "z3_lub_not_fly_used", "fixture": "ork11e_z3_lub_fly", "prep": {}, "shots": _shots([["U_DAKKAJET_A", "U_CUSTODIAN_GUARD_B"]], 950),
		"use": {sel: {"csv": CSV_LUB, "target": "U_DAKKAJET_A"}}})

## Batch 4: R1's never-fired Shooting-phase stratagems (.llm/orks-custodes-rule-coverage.md).
func _batch_4(out: Array) -> void:
	# GOADED INTO ACTION (Da Big Hunt, P2): the Beast Snagga Boyz moved to (38, 36), unengaged and in sight of
	# Custodian Guard C, who shoot them; the surge move (up to D6") when they lost a wound.
	var goad := {"detachments": {"2": "Da Big Hunt"}, "unready": true, "move_to": {"U_BEAST_SNAGGA_BOYZ_A": [38.0, 36.0]}}
	var cgc := [{"unit": "U_CUSTODIAN_GUARD_C", "target": "U_BEAST_SNAGGA_BOYZ_A", "rng_seed": 970}]
	out.append({"name": "z4_goaded_into_action", "fixture": "ork11e_orks_reactive", "prep": goad, "shots": cgc,
		"use": {"enemy_has_shot": {"csv": "goaded-into-action-da-big-hunt", "target": "U_BEAST_SNAGGA_BOYZ_A"}}})
	out.append({"name": "z4_goaded_into_action_declined", "fixture": "ork11e_orks_reactive", "prep": goad, "shots": cgc})
	# ADVANCED STABILISERS (Grav-Assault Force): the Caladius advanced; used, its non-Assault guns may fire.
	var stab := {"detachments": {"1": "Grav-Assault Force"}, "unready": true, "flags": {"U_CALADIUS_A": {"advanced": true}}}
	var cal := [{"unit": "U_CALADIUS_A", "target": "U_NOBZ_A", "rng_seed": 975, "select": true}]
	out.append({"name": "z4_advanced_stabilisers", "fixture": "cus11e_c5_active", "prep": stab, "shots": cal,
		"use": {"unit_selected_to_shoot": {"csv": "advanced-stabilisers-grav-assault-force", "target": "U_CALADIUS_A"}}})
	out.append({"name": "z4_advanced_stabilisers_declined", "fixture": "cus11e_c5_active", "prep": stab, "shots": cal})
	# HONOURED INTERRED (Might of the Moritoi, panel stratagem, your Shooting phase): the Contemptor's aura
	# (friendly Custodes within 6" re-roll hit rolls of 1); the Contemptor shoots the Meganobz.
	var hi := {"detachments": {"1": "Might of the Moritoi"}, "unready": true}
	var cont := _shots([["U_CONTEMPTOR_A", "U_MEGANOBZ_A"]], 980)
	out.append({"name": "z4_honoured_interred", "fixture": "cus11e_c5_active", "prep": hi, "shots": cont,
		"actions": [{"type": "USE_STRATAGEM", "player": 1, "stratagem_id": "faction_ac_might_of_the_moritoi_honoured_interred", "target_unit_id": "U_CONTEMPTOR_A"}]})
	out.append({"name": "z4_honoured_interred_declined", "fixture": "cus11e_c5_active", "prep": hi, "shots": cont})

## A split-fire SHOOT: each (weapon, model) pair in turn goes to the next of `targets` it is in range of.
func _split_assignments(shooter: String, targets: Array) -> Array:
	var board: Dictionary = GS.create_snapshot()
	var elig: Dictionary = RE.get_eligible_targets(shooter, board)
	var uw: Dictionary = RE.get_unit_weapons(shooter, board)
	var groups := {}
	var order: Array = []
	var k := 0
	for mid in uw:
		for wid in uw[mid]:
			var tgt := ""
			for j in range(targets.size()):
				var t := str(targets[(k + j) % targets.size()])
				if wid in elig.get(t, {}).get("weapons_in_range", []):
					tgt = t
					break
			if tgt == "":
				continue
			k += 1
			var key := str(wid) + "|" + tgt
			if not groups.has(key):
				groups[key] = {"weapon_id": str(wid), "target_unit_id": tgt, "model_ids": []}
				order.append(key)
			groups[key].model_ids.append(str(mid))
	var out: Array = []
	for key in order:
		out.append(groups[key])
	return out

func _shots(pairs: Array, seed0: int) -> Array:
	var sh: Array = []
	var i := 0
	for p in pairs:
		i += 1
		sh.append({"unit": p[0], "target": p[1], "rng_seed": seed0 + i})
	return sh

## Y6's autoplay, plus the reactive dialog's variant pick (USE_REACTIVE_STRATAGEM context.variant_id,
## ShootingPhase._process_use_reactive_stratagem: "the action may carry the dialog's variant/secondary
## picks in action.context").
func _next_actions(phase, c: Dictionary) -> Array:
	# A window offer named by its id (rule / ability offers have no stratagem csv_id): "use": {wid: {"id": ...}}.
	if phase.has_pending_stratagem_window():
		var pend: Dictionary = phase.get_pending_stratagem_window()
		var wid := str(pend.get("window_id", ""))
		var want: Dictionary = c.get("use", {}).get(wid, {})
		if want.has("id"):
			for o in pend.get("offers", []):
				if str(o.get("stratagem_id", "")) != str(want.id):
					continue
				for t in o.get("targets", []):
					var tgt := str(t.get("unit_id", ""))
					if str(want.get("target", "")) != "" and tgt != str(want.target):
						continue
					c.use.erase(wid)  # once per case
					var use := {"type": "USE_WINDOW_STRATAGEM", "player": int(pend.get("player", 0)), "window_id": wid, "stratagem_id": str(o.stratagem_id), "target_unit_id": tgt}
					if want.has("variant"):
						use["context"] = {"variant_id": str(want.variant)}
					# An option to pick (variants + require_variant): a try without it (refused), then the case's
					# variant or the first one offered.
					var vs: Array = t.get("variants", [])
					if not want.has("variant") and bool(want.get("retry", true)) and bool(t.get("require_variant", false)) and not vs.is_empty():
						var with_variant := use.duplicate(true)
						with_variant["context"] = {"variant_id": str(vs[0].get("id", ""))}
						return [use, with_variant]
					var sec = t.get("secondary", null)
					if sec is Dictionary and not sec.get("options", []).is_empty():
						# As Y6's: a try without the secondary choice (refused), then the first option offered.
						var with_choice := use.duplicate(true)
						var cx: Dictionary = with_choice.get("context", {})
						cx["secondary_id"] = str(sec.options[0].get("id", ""))
						with_choice["context"] = cx
						return [use, with_choice]
					return [use]
	# The case's scripted actions first (panel stratagems), once each.
	if not c.has("_acted"):
		c["_acted"] = 0
	var scripted: Array = c.get("actions", [])
	if int(c._acted) < scripted.size() and not phase.has_pending_stratagem_window():
		var sa: Dictionary = scripted[int(c._acted)].duplicate(true)
		c["_acted"] = int(c._acted) + 1
		return [sa]
	var actions: Array = super._next_actions(phase, c)
	for a in actions:
		if str(a.get("type", "")) != "SHOOT":
			continue
		for sh in c.get("shots", []):
			if str(sh.unit) == str(a.get("actor_unit_id", "")) and sh.has("split"):
				a.payload["assignments"] = _split_assignments(str(sh.unit), sh.split)
	var rw: Dictionary = c.get("reactive", {})
	if rw.has("variant"):
		for a in actions:
			if str(a.get("type", "")) == "USE_REACTIVE_STRATAGEM":
				a["context"] = {"variant_id": str(rw.variant)}
	return actions
