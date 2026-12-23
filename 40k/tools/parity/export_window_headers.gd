extends SceneTree

## export_window_headers.gd — goldens for StratagemDialog._window_header_text
## (dialogs/StratagemDialog.gd:140-226), the "Header" label of a stratagem
## window (/root/StratagemDialog/Content/Header), for the engine's
## web/packages/engine/src/stratagems/window-header.ts.
##
## Loads tests/saves/cus11e_c5_active (Custodes vs Orks: real display names),
## then for every window id the header names (plus window ids that fall back to
## "Stratagem opportunity: <when>") and a set of ctx shapes (unit_id present /
## missing / unknown, attacker_unit_id / enemy_unit_id, a ctx.header override,
## phase_end's ctx.phase spellings) builds a StratagemDialog, sets window_id /
## window_ctx as setup_window does, and records _window_header_text().
##
## Usage (from the repo root):
##   godot --headless --path 40k -s tools/parity/export_window_headers.gd -- \
##     --out=$PWD/web/packages/engine/test/fixtures/stratagem-window-headers.json

const FIXTURE := "cus11e_c5_active"

const WINDOWS := [
	"unit_selected_to_fight", "unit_selected_to_shoot", "unit_selected_to_move", "unit_has_shot",
	"enemy_targets_unit_shooting", "enemy_targets_unit_fight", "enemy_has_shot", "enemy_ended_move",
	"enemy_selected_to_fall_back", "unit_ended_normal_move", "unit_destroyed", "unit_battle_shocked",
	"battle_shock_step_start", "unit_declares_charge", "unit_ended_charge_move", "enemy_unit_has_attacked",
	"fight_phase_start", "command_phase_main", "phase_end", "unit_ended_advance_move",
	"unit_selected_to_ingress", "unit_selected_to_pile_in", "unit_selected_to_consolidate",
	"enemy_has_fought", "charge_phase_start", "charge_phase_end",
	# fall back to "Stratagem opportunity: <StratagemManager.window_when_text>"
	"movement_phase_start", "shooting_phase_end", "fight_phase_end", "unit_selected_to_advance",
	"no_such_window_id",
]


func _initialize() -> void:
	await create_timer(0.5).timeout
	quit(0 if _run() else 1)


func _arg(name: String, d: String) -> String:
	for a in OS.get_cmdline_user_args():
		if a.begins_with("--%s=" % name):
			return a.substr(name.length() + 3)
	return d


func _run() -> bool:
	var out_path := _arg("out", "")
	if out_path == "":
		printerr("export_window_headers: --out=<abs path> required")
		return false
	GameConstants.edition = 11
	var slm = root.get_node("SaveLoadManager")
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(slm.save_directory))
	for ext in [".w40ksave", ".meta"]:
		var src = "res://tests/saves/" + FIXTURE + ext
		if FileAccess.file_exists(src):
			DirAccess.copy_absolute(ProjectSettings.globalize_path(src), ProjectSettings.globalize_path(slm.save_directory + FIXTURE + ext))
	if not slm.load_game(FIXTURE):
		printerr("export_window_headers: could not load %s" % FIXTURE)
		return false
	var ctxs: Array = [
		{},
		{"unit_id": "U_CUSTODIAN_GUARD_A"},
		{"unit_id": "U_ALLARUS_CUSTODIANS_A", "phase": "movement"},
		{"unit_id": "U_NO_SUCH_UNIT"},
		{"unit_id": ""},
		{"attacker_unit_id": "U_NOBZ_A"},
		{"enemy_unit_id": "U_GRETCHIN_C"},
		{"attacker_unit_id": "", "enemy_unit_id": "U_GRETCHIN_C"},
		{"unit_id": "U_CUSTODIAN_GUARD_A", "attacker_unit_id": "U_NOBZ_A", "target_unit_ids": ["U_CUSTODIAN_GUARD_A"]},
		{"unit_id": "U_CUSTODIAN_GUARD_A", "header": "Mob Rule: pick a unit"},
		{"phase": "SHOOTING"},
		{"phase": "FIGHT"},
		{"phase": "charge"},
		{"phase": "command_phase"},
	]
	var DialogScript = load("res://dialogs/StratagemDialog.gd")
	var cases: Array = []
	for w in WINDOWS:
		for c in ctxs:
			var d = DialogScript.new()
			d.window_id = w
			d.window_ctx = c
			cases.append({"window_id": w, "ctx": c, "text": d._window_header_text()})
			d.free()
	var units := {}
	for uid in ["U_CUSTODIAN_GUARD_A", "U_ALLARUS_CUSTODIANS_A", "U_NOBZ_A", "U_GRETCHIN_C", "U_NO_SUCH_UNIT"]:
		units[uid] = root.get_node("GameState").get_unit_display_name(uid)
	var git := ""
	var outp: Array = []
	if OS.execute("git", ["rev-parse", "HEAD"], outp) == 0 and outp.size() > 0:
		git = str(outp[0]).strip_edges()
	var doc := {
		"format": "w40k-stratagem-window-headers",
		"godot_version": Engine.get_version_info().string,
		"git_commit": git,
		"fixture": FIXTURE,
		"display_names": units,
		"cases": cases,
	}
	var f := FileAccess.open(out_path, FileAccess.WRITE)
	if f == null:
		printerr("export_window_headers: cannot write %s" % out_path)
		return false
	f.store_string(JSON.stringify(doc, " ", false) + "\n")
	f.close()
	print("export_window_headers: %d cases -> %s" % [cases.size(), out_path])
	return true
