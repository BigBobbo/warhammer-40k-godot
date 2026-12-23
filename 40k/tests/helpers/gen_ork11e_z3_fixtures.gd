extends "res://tests/helpers/gen_ork11e_ab_fixtures.gd"
## gen_ork11e_z3_fixtures.gd — builds the minimal Orks 11e boards the Z3
## rule-effect parity oracles need where no existing save offers the rule
## (tools/parity/export_shooting_effects_goldens.gd,
## tools/parity/export_command_effects_goldens.gd), with the WP-O6 builder
## (gen_ork11e_ab_fixtures.gd: same shell, open-field layout, rosters,
## placement and gates; reused like gen_ork11e_enh_fixtures.gd):
##
##   tests/saves/ork11e_z3_<name>.w40ksave — P1 = Orks in the detachment the
##       rule belongs to, P2 = Adeptus Custodes (armies/adeptus_custodes.json).
##       Battle round 2, P1's Command phase (the oracles transition from there).
##
##   mob_mentality — Green Tide: Boyz C at 20 models (MOB MENTALITY's 13+
##       ORKS INFANTRY target) and Boyz D below half strength 6" away, so the
##       Battle-shock step opens battle_shock_step_start with a unit to pick.
##   drive_by      — Wreckas: Boyz D embarked in the Trukk (Firing Deck 12),
##       Custodian Guard B 8" in front: DRIVE-BY BUSTIN' when the Trukk is
##       selected to shoot.
##   lub_fly       — Flyboyz: the Dakkajet 12" from the Caladius Grav-tank
##       (FLY) and Custodian Guard B (not FLY): LONG, UNCONTROLLED BURSTS'
##       re-roll applies to the FLY target only.
##
## Usage (from the repo root):
##   godot --headless --path 40k -s tests/helpers/gen_ork11e_z3_fixtures.gd [name ...]

const Z3_FIXTURES := {
	"mob_mentality": {
		"prefix": "ork11e_z3_", "detachment": "Green Tide", "active": 1,
		"p1": [
			["U_BOYZ_C", 10.0, 20.0, 5],
			["U_BOYZ_D", 26.0, 20.0, 5],
		],
		"p2": [
			["U_CUSTODIAN_GUARD_B", 18.0, 44.0, 3],
		],
		"models": {"U_BOYZ_C": 20},
		"dead": {"U_BOYZ_D": 6},
	},
	"drive_by": {
		"prefix": "ork11e_z3_", "detachment": "Wreckas", "active": 1,
		"p1": [
			["U_TRUKK_A", 20.0, 22.0, 1],
			["U_BOYZ_D", 34.0, 14.0, 5],
		],
		"p2": [
			["U_CUSTODIAN_GUARD_B", 20.0, 30.0, 3],
		],
		"embark": [["U_BOYZ_D", "U_TRUKK_A"]],
	},
	"lub_fly": {
		"prefix": "ork11e_z3_", "detachment": "Flyboyz", "active": 1,
		"p1": [
			["U_DAKKAJET_A", 20.0, 20.0, 1],
		],
		"p2": [
			["U_CALADIUS_GRAV-TANK_E", 14.0, 32.0, 1],
			["U_CUSTODIAN_GUARD_B", 28.0, 32.0, 3],
		],
	},
}


func _initialize() -> void:
	await create_timer(0.5).timeout
	var names: Array = []
	for a in OS.get_cmdline_user_args():
		names.append(a)
	if names.is_empty():
		names = Z3_FIXTURES.keys()
	# The builder loads its shell from user://saves: stage it from tests/saves.
	var slm = root.get_node("SaveLoadManager")
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(slm.save_directory))
	for ext in [".w40ksave", ".meta"]:
		var src: String = "res://tests/saves/" + SHELL + ext
		if FileAccess.file_exists(src):
			DirAccess.copy_absolute(ProjectSettings.globalize_path(src), ProjectSettings.globalize_path(slm.save_directory + SHELL + ext))
	var ok := true
	for n in names:
		if not Z3_FIXTURES.has(n):
			printerr("[ork11e-z3-fixture] unknown fixture %s" % n)
			ok = false
			continue
		print("[ork11e-z3-fixture] building ork11e_z3_%s" % n)
		ok = _build(str(n), Z3_FIXTURES[n]) and ok
	quit(0 if ok else 1)
