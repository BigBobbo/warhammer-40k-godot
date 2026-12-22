extends SceneTree

# Parity oracle for checklist item 3.2 (Codex: Orks 11e stratagems,
# scripts/stratagems/ork_codex/*): every Ork codex stratagem's dispatcher API
# over real fixture states, recorded for the TS port
# (web/packages/engine/src/codex/orks/stratagems, test/ork-stratagem-goldens.test.ts).
#
# Per fixture (tests/saves/<name>.w40ksave, loaded with
# SaveLoadManager.load_game_from_file_path) the exporter writes the loaded
# GameState snapshot once, then per VARIANT a list of pokes (diffs applied with
# GameState.apply_state_changes: keyword sets, flags, casualties, objective
# control) and the MissionManager facts the code reads, then the calls:
#   targets  OrkCodex11e.eligible_targets(strat, player, window, ctx) for every
#            window the stratagem serves and generated window contexts
#   v        OrkCodex11e.validate(strat, player, target, ctx) for the selected
#            unit, "", another friendly and an enemy unit (+ every target
#            entry with each variant / secondary choice)
#   ai       OrkCodex11e.ai_score(...) for every target entry
#   apply    OrkCodex11e.apply(...) for every (target, variant/secondary)
#            choice, with the RNG counter before/after (test seed set), the
#            result (diffs or {diffs, followup}); its diffs are then applied,
#            the post-apply hook answers recorded (fod_roll_modifier,
#            where_dya_fink_*), then
#   clear    OrkCodex11e.clear(strat, target) (Godot erases in place): the flags
#            of every unit it changed, and the MissionManager sticky/control
#            state after apply; then the fixture state is restored
#   meta     cp_cost_for, variant_label, allows_battle_shocked_target, ai_kind
#   helpers  public group helpers the phases call (fod_roll_modifier,
#            assault_disembark_candidates, objective_range_gap_inches,
#            heal_unit_diffs, controlled_objectives, objective_label,
#            units_engaged_with_each_other, where_dya_fink_*,
#            gun_crazy_weapons_in_range, delicious_squigs_targets)
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_ork_stratagem_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-ork-stratagem-goldens.json [--fixtures=a,b]
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-ork-stratagem-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const OrkCodex = preload("res://scripts/stratagems/ork_codex/OrkCodex11e.gd")
const Fight = preload("res://scripts/stratagems/ork_codex/OrkCodexFight.gd")
const Movement = preload("res://scripts/stratagems/ork_codex/OrkCodexMovement.gd")
const SR = preload("res://scripts/stratagems/ork_codex/OrkCodexShootingReactive.gd")
const RulesEngineScript = preload("res://autoloads/RulesEngine.gd")

const FORMAT := "w40k-ork-stratagem-goldens"
const FORMAT_VERSION := 1
const TEST_SEED := 31337

const DEFAULT_FIXTURES := ["ork11e_orks_active", "ork11e_orks_reactive", "ork11e_ab_fight", "ork11e_ab_enemy_move", "ork11e_ab_charge", "mirror_orks_2000_postdeploy"]
const VARIANTS := ["plain", "kw_a", "kw_b", "casualties", "transport_mob"]

const KW_A := ["ORKS", "INFANTRY", "BOYZ", "MEGANOBZ", "TRANSPORT", "WAGON", "BEAST SNAGGA", "MEK GUNZ",
	"SPEED FREEKS", "DEFFKOPTAS", "RUKKATRUKK SQUIGBUGGIES", "BREAKA BOYZ", "FLASH GITZ", "KOMMANDOS",
	"MOUNTED", "VEHICLE", "AIRCRAFT"]
const KW_B := ["ORKS", "INFANTRY", "NOBZ", "WALKER", "DEFF DREAD", "TITANIC", "GRETCHIN", "TANKBUSTAS",
	"STORMBOYZ", "VEHICLE", "FLY", "BEAST SNAGGA BOYZ", "MONSTER", "AIRCRAFT", "TRANSPORT", "CHARACTER"]

# csv_id -> windows it is offered in ("" = panel stratagem: validate / apply per unit).
const WINDOWS := {
	"hit-em-harder-war-horde": ["unit_selected_to_fight"],
	"mow-em-down-war-horde": ["unit_selected_to_fight"],
	"unbridled-carnage-green-tide": ["unit_selected_to_fight"],
	"armed-to-da-teef-bully-boyz": ["unit_selected_to_fight", "unit_selected_to_shoot"],
	"orks-is-never-beaten-war-horde": ["enemy_targets_unit_fight"],
	"too-arrogant-to-die-bully-boyz": ["enemy_targets_unit_fight"],
	"crazed-rampage-dread-mob": ["enemy_targets_unit_fight"],
	"keep-it-runnin-blitz-brigade": ["fight_phase_end"],
	"instinctive-hunters-da-big-hunt": ["fight_phase_end"],
	"close-range-dakka-war-horde": ["unit_selected_to_shoot"],
	"vindictive-artillerists-madcap-meks": ["unit_selected_to_shoot"],
	"drive-by-bustin-wreckas": ["unit_selected_to_shoot"],
	"kustom-dakka-shoota-boyz": ["unit_selected_to_shoot"],
	"glowin-dakka-shoota-boyz": ["unit_selected_to_shoot"],
	"never-enough-dakka-shoota-boyz": ["unit_selected_to_shoot"],
	"long-uncontrolled-bursts-flyboyz": ["unit_selected_to_shoot"],
	"dakkastorm-kult-of-speed": ["unit_selected_to_shoot"],
	"grab-it-wreckas": ["unit_has_shot"],
	"grot-shields-runt-swarm": ["enemy_targets_unit_shooting"],
	"hulking-brutes-bully-boyz": ["enemy_targets_unit_shooting"],
	"speediest-freeks-kult-of-speed": ["enemy_targets_unit_shooting"],
	"gun-crazy-show-offs-wreckas": ["enemy_has_shot"],
	"goaded-into-action-da-big-hunt": ["enemy_has_shot"],
	"fungus-fuel-injection-war-horde": ["unit_selected_to_move"],
	"ere-we-go-green-tide": ["unit_selected_to_move"],
	"stomping-juggernaut-dread-mob": ["unit_selected_to_move", "unit_declares_charge"],
	"mind-mostly-on-the-mission-taktikal-brigade": ["unit_selected_to_move"],
	"dubious-restraint-taktikal-brigade": ["movement_phase_start", "movement_phase_end"],
	"readied-brawlers-blitz-brigade": ["unit_ended_normal_move"],
	"scarper-runt-swarm": ["enemy_ended_move"],
	"whirligig-evasion-flyboyz": ["enemy_ended_move"],
	"where-dya-fink-youre-going-da-big-hunt": ["enemy_selected_to_fall_back"],
	"while-their-backs-are-turned-taktikal-brigade": ["movement_phase_end"],
	"dread-power-dread-mob": [""],
	"delicious-eating-squigs-kult-of-speed": [""],
	"mob-mentality-green-tide": ["battle_shock_step_start"],
	"breakin-heads-war-horde": ["unit_battle_shocked"],
	"impending-krunch-blitz-brigade": ["unit_ended_charge_move"],
	"flyin-headbutt-flyboyz": ["unit_destroyed"],
	"infested-war-zone-runt-swarm": ["enemy_unit_has_attacked"],
}

var _out_path := ""
var _allow_dirty := false
var _fixtures: Array = []
var _frames := 0
var _done := false

var _gs
var _sm
var _mm
var _pm
var _reasons: Array = [""]
var _reason_ix: Dictionary = {"": 0}
var _strats: Dictionary = {}   # csv_id -> row
var _calls: Array = []
var _base_units: Dictionary = {}
var _base_mm: Dictionary = {}

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--fixtures="):
			_fixtures = Array(s.split("=", true, 1)[1].split(",", false))
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-ork-stratagem-goldens.json"
	if _fixtures.is_empty():
		_fixtures = DEFAULT_FIXTURES.duplicate()

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

func _reason(r: String) -> int:
	if not _reason_ix.has(r):
		_reason_ix[r] = _reasons.size()
		_reasons.append(r)
	return int(_reason_ix[r])

func _rng_counter() -> int:
	return int(RulesEngineScript.RNGService._test_seed_counter)

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[OrkStratGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	_sm = root.get_node("StratagemManager")
	_mm = root.get_node("MissionManager")
	_pm = root.get_node("PhaseManager")
	GameConstants.edition = 11
	for s in _sm._faction_loader.load_faction_stratagems("Orks", ""):
		if OrkCodex.handles(s):
			_strats[str(s.get("csv_id", ""))] = {"id": s.get("id", ""), "csv_id": s.get("csv_id", ""), "name": s.get("name", ""),
				"cp_cost": s.get("cp_cost", 1), "effects": s.get("effects", [])}
	var out := {
		"header": Lib.header("ork_stratagems", {"format": FORMAT, "format_version": FORMAT_VERSION, "test_seed": TEST_SEED}),
		"strats": _strats,
		"fixtures": [],
		"reasons": _reasons,
	}
	var t0 := Time.get_ticks_msec()
	var slm = root.get_node("SaveLoadManager")
	for fx in _fixtures:
		var path := "res://tests/saves/%s.w40ksave" % fx
		if not slm.load_game_from_file_path(path):
			push_error("[OrkStratGoldens] cannot load %s" % path)
			return 4
		GameConstants.edition = 11
		RulesEngineScript.set_test_seed(TEST_SEED)
		_base_units = _gs.state.get("units", {}).duplicate(true)
		_base_mm = _mm_vars()
		var fx_out := {"fixture": fx, "state": _gs.create_snapshot(false), "phase_fight": _phase_fight(), "variants": []}
		for variant in VARIANTS:
			_restore_all()
			var pokes := _variant_pokes(variant)
			_gs.apply_state_changes(pokes)
			_mm_pokes(variant)
			var variant_mm := _mm_vars()
			_calls = []
			_run_variant(variant_mm)
			fx_out.variants.append({"variant": variant, "pokes": pokes, "mm": variant_mm, "calls": _calls})
			print("[OrkStratGoldens] %s/%s: %d calls" % [fx, variant, _calls.size()])
		out.fixtures.append(fx_out)
	out["reasons"] = _reasons
	out.header["elapsed_ms"] = Time.get_ticks_msec() - t0
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		push_error("[OrkStratGoldens] cannot write %s" % _out_path)
		return 5
	print("[OrkStratGoldens] wrote %s (%d fixtures, %d ms)" % [_out_path, out.fixtures.size(), Time.get_ticks_msec() - t0])
	return 0

# ---------------------------------------------------------------------------
# State: pokes, MissionManager, restore
# ---------------------------------------------------------------------------

func _mm_vars() -> Dictionary:
	return {
		"objective_control_state": _mm.objective_control_state.duplicate(true),
		"objective_contested_state": _mm.objective_contested_state.duplicate(true),
		"sticky_objectives": _mm._sticky_objectives.duplicate(true),
		"burned_objectives": _mm.burned_objectives.duplicate(true),
		"removed_objectives": _mm.removed_objectives.duplicate(true),
	}

func _mm_restore(v: Dictionary) -> void:
	_mm.objective_control_state = v.objective_control_state.duplicate(true)
	_mm.objective_contested_state = v.objective_contested_state.duplicate(true)
	_mm._sticky_objectives = v.sticky_objectives.duplicate(true)
	_mm.burned_objectives = v.burned_objectives.duplicate(true)
	_mm.removed_objectives = v.removed_objectives.duplicate(true)

func _restore_all() -> void:
	_gs.state["units"] = _base_units.duplicate(true)
	_mm_restore(_base_mm)

## Restore only the units an apply/clear cycle changed, and the MM state.
func _restore_units(snapshot: Dictionary, mm: Dictionary) -> void:
	var units: Dictionary = _gs.state.get("units", {})
	for uid in snapshot:
		if not units.has(uid) or units[uid] != snapshot[uid]:
			units[uid] = snapshot[uid].duplicate(true)
	_mm_restore(mm)

func _phase_fight():
	var inst = _pm.current_phase_instance if _pm != null else null
	if inst != null and inst.has_method("_ork11e_group_selected_to_fight"):
		return {"selected": inst._ork11e_selected_to_fight.duplicate(true), "fought": inst.units_that_fought.duplicate(true)}
	return null

func _unit_ids() -> Array:
	return _gs.state.get("units", {}).keys()

func _owned(player: int) -> Array:
	var out: Array = []
	for uid in _unit_ids():
		if int(_gs.state.units[uid].get("owner", 0)) == player:
			out.append(str(uid))
	return out

func _variant_pokes(variant: String) -> Array:
	var pokes: Array = []
	if variant == "plain":
		return pokes
	if variant == "transport_mob":
		return _transport_mob_pokes()
	var i := 0
	for uid in _unit_ids():
		var u: Dictionary = _gs.state.units[uid]
		var base_kw: Array = u.get("meta", {}).get("keywords", []).duplicate()
		var set_a: bool = (i % 2 == 0) if variant != "kw_b" else (i % 2 == 1)
		var add: Array = KW_A if set_a else KW_B
		var kws: Array = base_kw.duplicate()
		for k in add:
			if not k in kws:
				kws.append(k)
		pokes.append({"op": "set", "path": "units.%s.meta.keywords" % uid, "value": kws})
		var off := 0 if variant != "kw_b" else 1
		var j := i + off
		if j % 3 == 0:
			pokes.append({"op": "set", "path": "units.%s.flags.charged_this_turn" % uid, "value": true})
		if j % 2 == 0:
			pokes.append({"op": "set", "path": "units.%s.flags.was_eligible_to_fight" % uid, "value": true})
		if j % 4 == 1:
			pokes.append({"op": "set", "path": "units.%s.flags.waaagh_active" % uid, "value": true})
		if j % 5 == 2:
			pokes.append({"op": "set", "path": "units.%s.flags.has_fought" % uid, "value": true})
		if j % 3 == 1:
			pokes.append({"op": "set", "path": "units.%s.flags.battle_shocked" % uid, "value": true})
		if j % 4 == 0:
			pokes.append({"op": "set", "path": "units.%s.flags.effect_reroll_hits" % uid, "value": "ones"})
		if j % 6 == 0:
			pokes.append({"op": "set", "path": "units.%s.flags.effect_lethal_hits_melee" % uid, "value": true})
		if j % 2 == 1:
			pokes.append({"op": "set", "path": "units.%s.flags.has_shot" % uid, "value": true})
		if j % 7 == 3:
			pokes.append({"op": "set", "path": "units.%s.flags.advanced" % uid, "value": true})
		if j % 5 == 4:
			pokes.append({"op": "set", "path": "units.%s.flags.effect_invuln" % uid, "value": 4})
		if variant == "casualties":
			var models: Array = u.get("models", [])
			if i % 9 == 0:
				for mi in models.size():
					pokes.append({"op": "set", "path": "units.%s.models.%d.alive" % [uid, mi], "value": false})
					pokes.append({"op": "set", "path": "units.%s.models.%d.current_wounds" % [uid, mi], "value": 0})
			elif models.size() > 1 and i % 3 != 1:
				var last := models.size() - 1
				pokes.append({"op": "set", "path": "units.%s.models.%d.alive" % [uid, last], "value": false})
				pokes.append({"op": "set", "path": "units.%s.models.%d.current_wounds" % [uid, last], "value": 0})
				if models.size() > 2:
					pokes.append({"op": "set", "path": "units.%s.models.%d.alive" % [uid, last - 1], "value": false})
					pokes.append({"op": "set", "path": "units.%s.models.%d.current_wounds" % [uid, last - 1], "value": 0})
				var w := int(models[0].get("wounds", 1))
				if w > 1:
					pokes.append({"op": "set", "path": "units.%s.models.0.current_wounds" % uid, "value": w - 1})
		i += 1
	return pokes

## Per player: the first on-battlefield unit becomes an ORKS WAGON TRANSPORT
## with a Firing Deck carrying the second unit (DRIVE-BY BUSTIN', READIED
## BRAWLERS, KEEP IT RUNNIN'); the third becomes a 13+ model ORKS INFANTRY unit
## (MOB MENTALITY); every unit gets KW_A / KW_B alternately.
func _transport_mob_pokes() -> Array:
	var pokes: Array = []
	var i := 0
	for uid in _unit_ids():
		var u: Dictionary = _gs.state.units[uid]
		var kws: Array = u.get("meta", {}).get("keywords", []).duplicate()
		for k in (KW_A if i % 2 == 0 else KW_B):
			if not k in kws:
				kws.append(k)
		pokes.append({"op": "set", "path": "units.%s.meta.keywords" % uid, "value": kws})
		i += 1
	for player in [1, 2]:
		var on_field: Array = []
		for uid in _owned(player):
			var u: Dictionary = _gs.state.units[uid]
			if OrkCodex.Common.is_on_battlefield(u) and str(u.get("attached_to", "")) in ["", "<null>"] and u.get("attached_to", null) == null:
				on_field.append(uid)
		if on_field.size() < 3:
			continue
		var t: String = on_field[0]
		var e: String = on_field[1]
		var b: String = on_field[2]
		var td: Dictionary = _gs.state.units[t].get("transport_data", {}).duplicate(true)
		td["capacity"] = 30
		td["firing_deck"] = 2
		td["embarked_units"] = [e]
		pokes.append({"op": "set", "path": "units.%s.transport_data" % t, "value": td})
		pokes.append({"op": "set", "path": "units.%s.embarked_in" % e, "value": t})
		var models: Array = _gs.state.units[b].get("models", []).duplicate(true)
		var k := 0
		while models.size() < 14:
			var m: Dictionary = models[k % maxi(1, models.size())].duplicate(true)
			m["id"] = "%s_x%d" % [str(m.get("id", "m")), k]
			m["alive"] = true
			models.append(m)
			k += 1
		pokes.append({"op": "set", "path": "units.%s.models" % b, "value": models})
	return pokes

func _mm_pokes(variant: String) -> void:
	if variant == "plain":
		return
	var k := 0
	for obj in _gs.state.get("board", {}).get("objectives", []):
		var oid := str(obj.get("id", ""))
		if oid == "":
			continue
		var who := 1 if (k % 3 != 2) else 2
		if variant == "kw_b":
			who = 2 if (k % 3 != 2) else 1
		_mm.objective_control_state[oid] = who if k % 4 != 3 else 0
		_mm.objective_contested_state[oid] = (k % 4 == 3)
		k += 1
	if variant == "kw_b":
		# One objective already secured by player 2 (DUBIOUS RESTRAINT skips it).
		for obj in _gs.state.get("board", {}).get("objectives", []):
			var oid2 := str(obj.get("id", ""))
			if oid2 != "":
				_mm._sticky_objectives[oid2] = {"player": 2, "source_unit_id": ""}
				break

# ---------------------------------------------------------------------------
# Contexts
# ---------------------------------------------------------------------------

func _ctxs(csv: String, window_id: String, player: int) -> Array:
	var mine := _owned(player)
	var theirs := _owned(3 - player)
	var out: Array = []
	match window_id:
		"unit_selected_to_fight", "unit_selected_to_shoot", "unit_declares_charge", "unit_ended_normal_move", \
				"unit_has_shot", "unit_ended_charge_move", "unit_battle_shocked", "unit_destroyed":
			for uid in mine:
				out.append({"unit_id": uid, "window_id": window_id})
		"unit_selected_to_move":
			for uid in mine:
				for mt in ["normal", "advance", "fall_back"]:
					out.append({"unit_id": uid, "move_type": mt, "window_id": window_id})
		"enemy_targets_unit_fight", "enemy_targets_unit_shooting":
			var attackers: Array = theirs.slice(0, 3)
			for a in attackers:
				for t in mine:
					out.append({"attacker_unit_id": a, "target_unit_ids": [t], "window_id": window_id})
				out.append({"attacker_unit_id": a, "target_unit_ids": mine.duplicate(), "window_id": window_id})
		"enemy_has_shot":
			for a in theirs.slice(0, 3):
				out.append({"attacker_unit_id": a, "hit_unit_ids": mine.duplicate(), "wounded_unit_ids": mine.duplicate(), "window_id": window_id})
				var half: Array = []
				for ix in mine.size():
					if ix % 2 == 0:
						half.append(mine[ix])
				out.append({"attacker_unit_id": a, "hit_unit_ids": half, "wounded_unit_ids": half.slice(0, 1), "window_id": window_id})
		"fight_phase_end", "movement_phase_start":
			out.append({"window_id": window_id})
		"movement_phase_end":
			out.append({"window_id": window_id})
			var engaged: Array = []
			for ix in mine.size():
				if ix % 2 == 1:
					engaged.append(mine[ix])
			out.append({"window_id": window_id, "engaged_at_phase_start": engaged})
			out.append({"window_id": window_id, "engaged_at_phase_start": mine.duplicate()})
		"enemy_ended_move", "enemy_selected_to_fall_back":
			for e in theirs.slice(0, 6):
				out.append({"enemy_unit_id": e, "move_type": "normal", "window_id": window_id})
		"battle_shock_step_start":
			out.append({"units_needing_test": mine.duplicate(), "window_id": window_id})
			out.append({"units_needing_test": mine.slice(0, 2), "window_id": window_id})
		"enemy_unit_has_attacked":
			var dead: Array = []
			for uid in mine:
				if not OrkCodex.Common.is_alive(_gs.state.units[uid]):
					dead.append(uid)
			out.append({"destroyed_unit_ids": dead, "attacker_unit_id": theirs[0] if not theirs.is_empty() else "", "window_id": window_id})
			out.append({"destroyed_unit_ids": mine.duplicate(), "window_id": window_id})
		"":
			out.append({})
	return out

## Context choices for one target entry: plain, each variant, each secondary option (max 3).
func _choices(entry: Dictionary) -> Array:
	var out: Array = [{}]
	for v in entry.get("variants", []):
		out.append({"variant_id": str(v.get("id", ""))})
	var sec = entry.get("secondary", {})
	if typeof(sec) == TYPE_DICTIONARY:
		var n := 0
		for o in sec.get("options", []):
			if n >= 3:
				break
			out.append({"secondary_id": str(o.get("id", ""))})
			n += 1
	return out

func _merged(a: Dictionary, b: Dictionary) -> Dictionary:
	var c := a.duplicate(true)
	c.merge(b, true)
	return c

# ---------------------------------------------------------------------------
# Calls
# ---------------------------------------------------------------------------

func _v(strat: Dictionary, player: int, target: String, ctx: Dictionary) -> void:
	var r: Dictionary = OrkCodex.validate(strat, player, target, ctx)
	_calls.append({"f": "v", "s": str(strat.csv_id), "p": player, "t": target, "c": ctx,
		"r": [bool(r.get("ok", false)), _reason(str(r.get("reason", "")))]})

func _run_variant(mm: Dictionary) -> void:
	var csvs: Array = WINDOWS.keys()
	for player in [1, 2]:
		var mine := _owned(player)
		var theirs := _owned(3 - player)
		for csv in csvs:
			if not _strats.has(csv):
				push_error("[OrkStratGoldens] no CSV row for %s" % csv)
				continue
			var strat: Dictionary = _strats[csv]
			for window_id in WINDOWS[csv]:
				var applied := {}
				for ctx in _ctxs(csv, window_id, player):
					var targets: Array = []
					if window_id != "":
						var c0 := _rng_counter()
						targets = OrkCodex.eligible_targets(strat, player, window_id, ctx)
						_calls.append({"f": "targets", "s": csv, "p": player, "w": window_id, "c": ctx, "r": targets, "rng": [c0, _rng_counter()]})
						# validate matrix: the selected unit, "", another friendly, an enemy
						var probe: Array = [str(ctx.get("unit_id", "")), ""]
						for uid in mine:
							if uid != probe[0]:
								probe.append(uid)
								break
						if not theirs.is_empty():
							probe.append(theirs[0])
						for t in probe:
							_v(strat, player, t, ctx)
					else:
						# Panel stratagem: every friendly unit is a candidate.
						_v(strat, player, "", ctx)
						for uid in mine:
							var r: Dictionary = OrkCodex.validate(strat, player, uid, ctx)
							_calls.append({"f": "v", "s": csv, "p": player, "t": uid, "c": ctx, "r": [bool(r.get("ok", false)), _reason(str(r.get("reason", "")))]})
							if bool(r.get("ok", false)):
								targets.append({"unit_id": uid})
					for entry in targets:
						var tid := str(entry.get("unit_id", ""))
						var a0 := _rng_counter()
						var score := float(OrkCodex.ai_score(strat, player, tid, window_id, ctx))
						_calls.append({"f": "ai", "s": csv, "p": player, "t": tid, "w": window_id, "c": ctx, "r": score, "rng": [a0, _rng_counter()]})
						for choice in _choices(entry):
							var vctx := _merged(ctx, choice)
							_v(strat, player, tid, vctx)
							var key := "%s|%s" % [tid, JSON.stringify(vctx)]
							if applied.has(key) or applied.size() >= 24:
								continue
							applied[key] = true
							_apply_cycle(strat, player, tid, vctx, mm)
			# meta
			_calls.append({"f": "meta", "s": csv, "p": player,
				"r": {"kind": OrkCodex.ai_kind(strat), "cp": OrkCodex.cp_cost_for(strat, {}),
					"cp_variants": [OrkCodex.cp_cost_for(strat, {"variant_id": "all_ranged"}), OrkCodex.cp_cost_for(strat, {"variant_id": "overcharge"}), OrkCodex.cp_cost_for(strat, {"variant_id": "non_crit"})],
					"labels": [OrkCodex.variant_label(strat, "lethal_hits"), OrkCodex.variant_label(strat, "overcharge"), OrkCodex.variant_label(strat, "bogus"), OrkCodex.variant_label(strat, "")],
					"abs": OrkCodex.allows_battle_shocked_target(strat, {})}})
	_helpers()

func _apply_cycle(strat: Dictionary, player: int, tid: String, ctx: Dictionary, mm: Dictionary) -> void:
	var snapshot: Dictionary = _gs.state.get("units", {}).duplicate(true)
	var c0 := _rng_counter()
	var res = OrkCodex.apply(strat, tid, ctx)
	var c1 := _rng_counter()
	var diffs: Array = res if typeof(res) == TYPE_ARRAY else res.get("diffs", [])
	_gs.apply_state_changes(diffs)
	var rec := {"f": "apply", "s": str(strat.csv_id), "p": player, "t": tid, "c": ctx, "r": res, "rng": [c0, c1],
		"mm_after": {"objective_control_state": _mm.objective_control_state.duplicate(true), "sticky_objectives": _mm._sticky_objectives.duplicate(true)}}
	# Post-apply hook answers.
	var post := {}
	var csv := str(strat.csv_id)
	if csv in ["orks-is-never-beaten-war-horde", "too-arrogant-to-die-bully-boyz", "crazed-rampage-dread-mob"]:
		for gid in OrkCodex.Common.attached_group_ids(tid):
			post[str(gid)] = Fight.fod_roll_modifier(str(gid))
	if csv == "where-dya-fink-youre-going-da-big-hunt":
		for uid in _owned(3 - player):
			post[uid] = {"force": Movement.where_dya_fink_forces_desperate_escape(uid, _gs.state), "hazard": Movement.where_dya_fink_extra_hazard(uid, _gs.state)}
	rec["post"] = post
	# clear (in place)
	var before: Dictionary = _gs.state.get("units", {}).duplicate(true)
	OrkCodex.clear(strat, tid)
	var changed := {}
	for uid in _gs.state.get("units", {}):
		var fa = _gs.state.units[uid].get("flags", {})
		var fb = before.get(uid, {}).get("flags", {})
		if fa != fb:
			changed[str(uid)] = fa.duplicate(true)
	rec["clear_flags"] = changed
	_calls.append(rec)
	_restore_units(snapshot, mm)

func _helpers() -> void:
	var units: Dictionary = _gs.state.get("units", {})
	var ids: Array = units.keys()
	for uid in ids:
		var u: Dictionary = units[uid]
		var own := int(u.get("owner", 0))
		var c0 := _rng_counter()
		_calls.append({"f": "h", "n": "unit", "u": uid, "r": {
			"fod": Fight.fod_roll_modifier(uid),
			"fod_mode": [Fight.fod_roll_modifier_for_mode("crazed-rampage-dread-mob", uid), Fight.fod_roll_modifier_for_mode("orks-is-never-beaten-war-horde", uid)],
			"adc": Movement.assault_disembark_candidates(uid),
			"gap": SR.objective_range_gap_inches(uid),
			"ctrl": Movement.controlled_objectives(uid, own),
			"eng": Movement.is_attached_unit_engaged(uid),
			"att": Movement.is_attached_unit(uid),
			"wdf": [Movement.where_dya_fink_forces_desperate_escape(uid, _gs.state), Movement.where_dya_fink_extra_hazard(uid, _gs.state)],
			"squigs": Movement.delicious_squigs_targets(uid, own),
			"heal": Movement.heal_unit_diffs(uid, 3),
			"heal1": Movement.heal_unit_diffs(uid, 1),
		}, "rng": [c0, _rng_counter()]})
	for obj in _gs.state.get("board", {}).get("objectives", []):
		var oid := str(obj.get("id", ""))
		_calls.append({"f": "h", "n": "objlabel", "u": oid, "r": Movement.objective_label(oid)})
	var p1 := _owned(1)
	var p2 := _owned(2)
	for a in p1:
		for b in p2:
			_calls.append({"f": "h", "n": "pair", "u": a, "o": b, "r": Movement.units_engaged_with_each_other(a, b)})
	for a in p1.slice(0, 6):
		for b in p2.slice(0, 6):
			_calls.append({"f": "h", "n": "gun", "u": a, "o": b, "r": SR.gun_crazy_weapons_in_range(a, b)})
			_calls.append({"f": "h", "n": "gun", "u": b, "o": a, "r": SR.gun_crazy_weapons_in_range(b, a)})
