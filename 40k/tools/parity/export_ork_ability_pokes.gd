extends SceneTree

# Parity oracle for the Codex: Orks (11e) datasheet abilities no other golden
# reaches with an effect (session Z1, .llm/orks-parity-audit.md "7 test-less
# rows"): each is POKED onto the three codex rosters' board (the passive-ability
# golden's board, tools/parity/export_ork_passive_goldens.gd) and the Godot
# functions that read it are recorded, with the ability's effect and without:
#   paired_krumpas      OrkAbilities11e.attack_mods (the Nobz' Kustom Krumpa, Fight phase),
#                       with and without "Paired Krumpas" on the Nobz
#   speednob_support    OrkAbilities11e.conditional_lone_operative (the Wartrakks
#                       far from / within 3" of the Warbikers)
#   turbo_engine /      OrkAbilities11e.window_offers (battle_shock_step_start) and use
#   pulse_jet           (Full Throttle, variants turbo / pulse / shokk; then pulse after turbo)
#   mobbed              OrkAbilities11e.on_charge_move_ended (Beast Snagga Boyz engaged
#                       with an enemy VEHICLE; 10 and 13 models; seeds 1-4)
#   waaagh_energy /     OrkArmyRules11e.psyker_level / is_budgeted_psyker / can_use_psychic
#   wurrboy             (Weirdboy, Kill Rig), record_psychic_use, can_use_psychic after
# Each case records its full state (pokes applied) and every call's answer;
# a call with a seed ran after RulesEngine.set_test_seed(seed).
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_ork_ability_pokes.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-ork-ability-pokes.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-ork-ability-pokes.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const SAVE := "res://tests/saves/ork11e_orks_active.w40ksave"
const ROSTERS := ["ork11e_ab_roster_a", "ork11e_ab_roster_b", "ork11e_ab_roster_c"]
const KEEP_P2 := ["U_CUSTODIAN_GUARD_A", "U_CUSTODIAN_GUARD_B", "U_CUSTODIAN_GUARD_C"]
const PX := 40.0

var _out_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var _gs
var OA
var AR
var RE

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-ork-ability-pokes.json"

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

func _json(name: String) -> Dictionary:
	var d = JSON.parse_string(FileAccess.get_file_as_string("res://tests/fixtures/%s.json" % name))
	return d if typeof(d) == TYPE_DICTIONARY else {}

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[OrkAbilityPokes] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	RE = root.get_node("RulesEngine")
	OA = load("res://scripts/codex/orks/OrkAbilities11e.gd")
	AR = load("res://scripts/codex/orks/OrkArmyRules11e.gd")
	GameConstants.edition = 11
	var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(SAVE))
	if base.is_empty():
		push_error("[OrkAbilityPokes] cannot read %s" % SAVE)
		return 2
	var alm = root.get_node("ArmyListManager")
	var rosters := {}
	for r in ROSTERS:
		rosters[r] = alm._process_army_data(_json(r), 1)
	var board := _board(base, rosters)
	var cases: Array = []
	cases.append(_paired_krumpas(board, false))
	cases.append(_paired_krumpas(board, true))
	cases.append(_speednob(board, false))
	cases.append(_speednob(board, true))
	cases.append(_full_throttle(board))
	cases.append(_mobbed(board, 0))
	cases.append(_mobbed(board, 3))
	cases.append(_psykers(board))
	var out := {"header": Lib.header("ork_ability_pokes", {"format": "w40k-ork-ability-pokes", "format_version": 1}),
		"save": SAVE.get_file(), "rosters": ROSTERS, "cases": cases}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	var n := 0
	for c in cases:
		n += c.calls.size()
	print("[OrkAbilityPokes] wrote %s (%d cases, %d calls)" % [_out_path, cases.size(), n])
	return 0

func _board(base: Dictionary, rosters: Dictionary) -> Dictionary:
	var s: Dictionary = base.duplicate(true)
	for uid in s.units.keys():
		var u: Dictionary = s.units[uid]
		if int(u.get("owner", 0)) == 1 or not uid in KEEP_P2:
			s.units.erase(uid)
	var fac: Dictionary = {}
	var col := 0
	var y := 2.0
	var row_h := 0.0
	for r in ROSTERS:
		var data: Dictionary = rosters[r]
		fac = data.get("faction", {})
		for k in data.get("units", {}):
			var u: Dictionary = data.units[k].duplicate(true)
			u["id"] = k
			u["owner"] = 1
			u["status"] = 2
			u["flags"] = {}
			u.erase("attached_to")
			u["attachment_data"] = {"attached_characters": []}
			var x0 := 2.0 + col * 14.0
			var i := 0
			var big := 1.0
			for m in u.get("models", []):
				m["alive"] = true
				m["current_wounds"] = int(m.get("wounds", 1))
				var r_in := float(m.get("base_mm", 32)) / 25.4
				big = maxf(big, r_in)
				m["position"] = {"x": (x0 + (i % 8) * maxf(1.5, r_in + 0.3)) * PX, "y": (y + int(i / 8) * maxf(1.5, r_in + 0.3)) * PX}
				i += 1
			row_h = maxf(row_h, (int((i - 1) / 8) + 1) * maxf(1.5, big + 0.3))
			s.units[k] = u
			col += 1
			if col == 3:
				col = 0
				y += row_h + 1.0
				row_h = 0.0
	s.factions["1"] = fac.duplicate(true)
	for i in range(KEEP_P2.size()):
		var g: Dictionary = s.units[KEEP_P2[i]]
		g["flags"] = {}
		g["status"] = 2
		var cx := 6.0 + i * 12.0
		for m in g.get("models", []):
			var r_in := float(m.get("base_mm", 32)) / 25.4
			m["position"] = {"x": (cx + r_in / 2.0) * PX, "y": 52.0 * PX}
			cx += r_in + 0.2
	s.meta["battle_round"] = 2
	return s


func _start(name: String, board: Dictionary, phase: int, prep: Callable) -> Dictionary:
	var s: Dictionary = board.duplicate(true)
	s.meta["phase"] = phase
	s.meta["active_player"] = 1
	prep.call(s)
	_gs.load_from_snapshot(s.duplicate(true))
	return {"name": name, "state": _gs.state.duplicate(true), "calls": []}

func _call(rec: Dictionary, fn: String, args: Array, result, seed: int = -1) -> void:
	rec.calls.append({"fn": fn, "args": args, "seed": seed, "result": result})

func _paired_krumpas(board: Dictionary, poked: bool) -> Dictionary:
	var rec := _start("paired_krumpas" if poked else "paired_krumpas_off", board, 10, func(s):
		if poked:
			s.units["U_NOBZ_A"].meta.abilities.append({"name": "Paired Krumpas", "type": "Datasheet"}))
	var a: Dictionary = _gs.state.units["U_NOBZ_A"]
	for w in a.meta.get("weapons", []):
		var melee := str(w.get("type", "")).to_lower() == "melee"
		_call(rec, "attack_mods", ["U_NOBZ_A", "U_CUSTODIAN_GUARD_A", str(w.get("name", "")), melee], OA.attack_mods(a, _gs.state.units["U_CUSTODIAN_GUARD_A"], w, melee, {}, []))
	return rec

func _speednob(board: Dictionary, near: bool) -> Dictionary:
	var rec := _start("speednob_near" if near else "speednob_far", board, 8, func(s):
		if near:
			var p: Dictionary = s.units["U_WARBIKERS_A"].models[0].position
			for m in s.units["U_WARTRAKKS_A"].models:
				m["position"] = {"x": float(p.x), "y": float(p.y) + 2.5 * PX})
	for uid in ["U_WARTRAKKS_A", "U_WARBIKERS_A", "U_DEFFKILLA_WARTRIKE_A"]:
		_call(rec, "conditional_lone_operative", [uid], OA.conditional_lone_operative(_gs.state.units[uid]))
	return rec

func _full_throttle(board: Dictionary) -> Dictionary:
	var rec := _start("full_throttle", board, 6, func(_s): pass)
	_call(rec, "window_offers", [1, "battle_shock_step_start", {}], OA.window_offers(1, "battle_shock_step_start", {}))
	var snap: Dictionary = _gs.state.duplicate(true)
	for v in ["turbo", "pulse", "shokk"]:
		_gs.load_from_snapshot(snap.duplicate(true))
		RE.set_test_seed(7)
		var ctx := {"window_id": "battle_shock_step_start", "variant_id": v}
		_call(rec, "use", [1, OA.sid_of("full_throttle"), "U_WAZDAKKA_GUTSMEK_A", ctx], OA.use(1, OA.sid_of("full_throttle"), "U_WAZDAKKA_GUTSMEK_A", ctx), 7)
	# Pulse Jet after Turbo Engine: the previous engine's effects are removed first.
	_gs.load_from_snapshot(snap.duplicate(true))
	RE.set_test_seed(7)
	var r1: Dictionary = OA.use(1, OA.sid_of("full_throttle"), "U_WAZDAKKA_GUTSMEK_A", {"window_id": "battle_shock_step_start", "variant_id": "turbo"})
	_gs.apply_state_changes(r1.get("diffs", []))
	_gs.state.players["1"].erase("ork11e_ab_uses")
	for uid in _gs.state.units:
		var f: Dictionary = _gs.state.units[uid].get("flags", {})
		f.erase(OA.F_USES)
	rec["state_after_turbo"] = _gs.state.duplicate(true)
	RE.set_test_seed(8)
	var ctx2 := {"window_id": "battle_shock_step_start", "variant_id": "pulse"}
	_call(rec, "use_after_turbo", [1, OA.sid_of("full_throttle"), "U_WAZDAKKA_GUTSMEK_A", ctx2], OA.use(1, OA.sid_of("full_throttle"), "U_WAZDAKKA_GUTSMEK_A", ctx2), 8)
	_call(rec, "engine_of", ["U_WAZDAKKA_GUTSMEK_A"], OA.engine_of("U_WAZDAKKA_GUTSMEK_A"))
	return rec

func _mobbed(board: Dictionary, extra: int) -> Dictionary:
	var rec := _start("mobbed_%d" % (10 + extra), board, 9, func(s):
		var b: Dictionary = s.units["U_BEAST_SNAGGA_BOYZ_B"]
		for i in range(extra):
			var m: Dictionary = b.models[i].duplicate(true)
			m["id"] = "mx%d" % (i + 1)
			b.models.append(m)
		var wagon: Dictionary = s.units["U_BATTLEWAGON_A"]
		wagon["owner"] = 2
		var p: Dictionary = b.models[0].position
		wagon.models[0]["position"] = {"x": float(p.x), "y": float(p.y) - 2.0 * PX}
		b.flags["charged_this_turn"] = true)
	for seed in [1, 2, 3, 4]:
		RE.set_test_seed(seed)
		_call(rec, "on_charge_move_ended", ["U_BEAST_SNAGGA_BOYZ_B"], OA.on_charge_move_ended("U_BEAST_SNAGGA_BOYZ_B"), seed)
	return rec

func _psykers(board: Dictionary) -> Dictionary:
	var rec := _start("psykers", board, 7, func(_s): pass)
	for uid in ["U_WEIRDBOY_A", "U_KILL_RIG_A", "U_WARBOSS_A"]:
		var u: Dictionary = _gs.state.units[uid]
		_call(rec, "psyker_level", [uid], AR.psyker_level(u))
		_call(rec, "is_budgeted_psyker", [uid], AR.is_budgeted_psyker(u))
		for n in ["Da Jump", "Warpath", "Roar of Mork", "Beastscent"]:
			_call(rec, "can_use_psychic", [uid, n], AR.can_use_psychic(uid, n))
	var d: Array = AR.record_psychic_use("U_WEIRDBOY_A", "Da Jump")
	_call(rec, "record_psychic_use", ["U_WEIRDBOY_A", "Da Jump"], d)
	_gs.apply_state_changes(d)
	for n in ["Da Jump", "Warpath"]:
		_call(rec, "can_use_psychic_after", ["U_WEIRDBOY_A", n], AR.can_use_psychic("U_WEIRDBOY_A", n))
	return rec
