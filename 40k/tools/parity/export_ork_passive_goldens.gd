extends SceneTree

# Parity oracle for the PASSIVE Codex: Orks (11e) datasheet abilities
# (scripts/codex/orks/OrkAbilities11e.gd; session Z1, Ork parity audit): every
# hook a passive ability answers through, asked for every unit of the three
# codex rosters (tests/fixtures/ork11e_ab_roster_{a,b,c}.json, 55 datasheets)
# on the GUT test board tests/saves/ork11e_orks_active (P2 Custodian Guard A–C
# kept), the rosters laid out in a grid so the 3" / 6" checks (Prophet of da
# Great Waaagh!, Thundering Stampede, Da Grand Warlord's Ladz, Speednob
# Support, …) see real neighbours.
#   attack_mods(actor, target, weapon, is_melee) for every P1 unit x each of
#     its weapons x the targets (Custodian Guard A–C + the first P1 VEHICLE,
#     MONSTER, FLY and T7+ units);
#   per unit: defence_mods_now / defence_mods (melee, ranged),
#     incoming_wound_penalty, charge_roll_bonus, advance_roll_bonus,
#     move_modifier, cannot_take_to_skies, leadership_penalty, best_leadership,
#     conditional_lone_operative, detection_range_bonus, cannot_be_hidden,
#     blocks_fire_overwatch, transport_space, stratagem_cp_discount (CRUSHING
#     IMPACT), engaged_can_start_action, charge_moves_through_models,
#     engine_of, shokk_boosta_active, grants_deep_strike.
# Variants: own Shooting phase; own Fight phase with every P1 unit charged,
# riled up and arrived from reserves this round; the same flags in the own /
# the opponent's Shooting phase; the activated-ability flags (Madcap
# Artillery effects, Squig Barrage, Clever Know-wotz, Beastscent, Found 'Em!,
# Drive-by Skorchin', Burna Bomb, Bust 'Em, Shokk-boosta, Full Throttle,
# Da Jump) spread over the units; and, own Fight / Shooting phase, seven
# leaders attached (Zodgrod -> Gretchin, Painboss -> Squighog Boyz, Big Mek in
# Mega Armour -> Meganobz, …) with Breaka Boyz + Flash Gitz in the Hunta Rig.
# Each variant records its full state.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_ork_passive_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-ork-passive-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-ork-passive-goldens.json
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

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-ork-passive-goldens.json"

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
		push_error("[OrkPassiveGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	OA = load("res://scripts/codex/orks/OrkAbilities11e.gd")
	GameConstants.edition = 11
	var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(SAVE))
	if base.is_empty():
		push_error("[OrkPassiveGoldens] cannot read %s" % SAVE)
		return 2
	var alm = root.get_node("ArmyListManager")
	var rosters := {}
	for r in ROSTERS:
		rosters[r] = alm._process_army_data(_json(r), 1)
	var board := _board(base, rosters)
	var variants: Array = []
	variants.append(_variant("own_shooting", board, 8, 1, false, false))
	variants.append(_variant("charged_fight", board, 10, 1, true, false))
	variants.append(_variant("riled_shooting", board, 8, 1, true, false))
	variants.append(_variant("enemy_shooting", board, 8, 2, true, false))
	variants.append(_variant("activated_flags", board, 8, 1, false, true))
	variants.append(_variant("attached_fight", board, 10, 1, true, false, true))
	variants.append(_variant("attached_shooting", board, 8, 1, true, false, true))
	var out := {"header": Lib.header("ork_passive", {"format": "w40k-ork-passive-goldens", "format_version": 1}),
		"save": SAVE.get_file(), "rosters": ROSTERS, "variants": variants}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	var n := 0
	for v in variants:
		n += v.attacks.size()
	print("[OrkPassiveGoldens] wrote %s (%d variants, %d attack_mods calls)" % [_out_path, variants.size(), n])
	return 0

## The GUT test's _fresh() board: P2 keeps Custodian Guard A–C, P1 is the three
## codex rosters; P1 laid out in a grid (models in rows of 8, 1.5" apart).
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

func _p1_ids(s: Dictionary) -> Array:
	var ids: Array = []
	for uid in s.units:
		if int(s.units[uid].get("owner", 0)) == 1:
			ids.append(str(uid))
	ids.sort()
	return ids

func _targets(s: Dictionary) -> Array:
	var out: Array = KEEP_P2.duplicate()
	for want in ["VEHICLE", "MONSTER", "FLY"]:
		for uid in _p1_ids(s):
			if want in s.units[uid].get("meta", {}).get("keywords", []) and not uid in out:
				out.append(uid)
				break
	for uid in _p1_ids(s):
		if int(s.units[uid].get("meta", {}).get("stats", {}).get("toughness", 0)) >= 7 and not uid in out:
			out.append(uid)
			break
	return out

## Leader -> bodyguard pairs and the units embarked in the Hunta Rig of the
## attached variants (group abilities: Super Runts, Runnin' wiv da Herd,
## Kustom Force Field / More Dakka through the bodyguard, Fully Loaded
## Butchery's embarked models).
const ATTACH := {"U_ZODGROD_WORTSNAGGA_A": "U_GRETCHIN_E", "U_PAINBOSS_A": "U_SQUIGHOG_BOYZ_A",
	"U_BIG_MEK_IN_MEGA_ARMOUR_A": "U_MEGANOBZ_B", "U_WARBOSS_A": "U_BOYZ_C", "U_NAZDREG_A": "U_BOYZ_D",
	"U_DEFFKILLA_WARTRIKE_A": "U_WARBIKERS_A", "U_BEASTBOSS_A": "U_BEAST_SNAGGA_BOYZ_B"}
const EMBARK := {"U_BREAKA_BOYZ_A": "U_HUNTA_RIG_A", "U_FLASH_GITZ_A": "U_HUNTA_RIG_A"}

func _attach_and_embark(s: Dictionary) -> void:
	for cid in ATTACH:
		var bid: String = ATTACH[cid]
		if not s.units.has(cid) or not s.units.has(bid):
			continue
		var b: Dictionary = s.units[bid]
		b["attachment_data"] = {"attached_characters": [cid]}
		s.units[cid]["attached_to"] = bid
		var p: Dictionary = b.models[0].position
		s.units[cid].models[0]["position"] = {"x": float(p.x), "y": float(p.y) + 1.6 * PX}
	for uid in EMBARK:
		var tid: String = EMBARK[uid]
		var u: Dictionary = s.units[uid]
		u["embarked_in"] = tid
		for m in u.get("models", []):
			m["position"] = null
		var t: Dictionary = s.units[tid]
		if not t.has("transport_data"):
			t["transport_data"] = {}
		var emb: Array = t.transport_data.get("embarked_units", [])
		emb.append(uid)
		t.transport_data["embarked_units"] = emb

func _variant(name: String, board: Dictionary, phase: int, active: int, charged: bool, activated: bool, attached: bool = false) -> Dictionary:
	var s: Dictionary = board.duplicate(true)
	if attached:
		_attach_and_embark(s)
	s.meta["phase"] = phase
	s.meta["active_player"] = active
	var ids := _p1_ids(s)
	if charged:
		for uid in ids:
			var u: Dictionary = s.units[uid]
			u.flags["charged_this_turn"] = true
			u.flags["ork11e_riled_up"] = true
			u["arrived_from_reserves_turn"] = 2
	if activated:
		var madcap := ["wobbled", "zapped", "smashed", "grounded"]
		for i in range(ids.size()):
			var f: Dictionary = s.units[ids[i]].flags
			match i % 8:
				0: f[OA.F_MADCAP] = {"player": 2, "effect": madcap[(i / 8) % 4]}
				1: f[OA.F_SQUIG_COVERED] = {"player": 2}
				2: f[OA.F_KNOW_WOTZ] = {"player": 1}
				3: f[OA.F_BEASTSCENT] = {"player": 1}
				4: f[OA.F_FOUND_EM] = {"player": 1}
				5: f[OA.F_NO_OVERWATCH] = {"player": 2}
				6:
					f[OA.F_SHOKK_BOOSTA] = true
					f[OA.F_ENGINE] = {"player": 1, "engine": "turbo"}
				7: f[OA.F_DA_JUMP_DS] = true
		s.units["U_CUSTODIAN_GUARD_A"].flags[OA.F_BURNA_BOMBED] = {"player": 1}
		s.units["U_CUSTODIAN_GUARD_B"].flags[OA.F_BUSTED] = {"player": 1}
	_gs.load_from_snapshot(s.duplicate(true))
	var rec := {"name": name, "state": _gs.state.duplicate(true)}
	var targets := _targets(_gs.state)
	rec["targets"] = targets
	var attacks: Array = []
	for uid in ids:
		var a: Dictionary = _gs.state.units[uid]
		if a.get("embarked_in", null) != null:
			continue
		for w in a.get("meta", {}).get("weapons", []):
			var melee := str(w.get("type", "")).to_lower() == "melee"
			for tid in targets:
				if tid == uid:
					continue
				attacks.append({"a": uid, "t": tid, "w": str(w.get("name", "")), "melee": melee,
					"mods": OA.attack_mods(a, _gs.state.units[tid], w, melee, {}, [])})
	rec["attacks"] = attacks
	var units := {}
	for uid in ids + KEEP_P2:
		var u: Dictionary = _gs.state.units[uid]
		var alive := 0
		for m in u.get("models", []):
			if m.get("alive", true):
				alive += 1
		units[uid] = {
			"defence_now": OA.defence_mods_now(u),
			"defence_melee": OA.defence_mods(u, true),
			"defence_ranged": OA.defence_mods(u, false),
			"iwp_8_4": OA.incoming_wound_penalty(u, 8, 4),
			"iwp_4_4": OA.incoming_wound_penalty(u, 4, 4),
			"charge": OA.charge_roll_bonus(uid),
			"advance": OA.advance_roll_bonus(uid),
			"move": OA.move_modifier(u),
			"skies": OA.cannot_take_to_skies(uid),
			"ld_pen": OA.leadership_penalty(uid),
			"best_ld": OA.best_leadership(uid),
			"lone_op": OA.conditional_lone_operative(u),
			"detect": OA.detection_range_bonus(u),
			"cannot_hidden": OA.cannot_be_hidden(u),
			"no_overwatch": OA.blocks_fire_overwatch(uid),
			"transport_space": OA.transport_space(uid, alive),
			"cp_discount": OA.stratagem_cp_discount("CRUSHING IMPACT", uid),
			"engaged_action": OA.engaged_can_start_action(uid),
			"through_models": OA.charge_moves_through_models(uid),
			"engine": OA.engine_of(uid),
			"shokk": OA.shokk_boosta_active(uid),
			"deep_strike": OA.grants_deep_strike(u),
		}
	rec["units"] = units
	return rec
