extends SceneTree

# Parity oracle for the Codex: Space Marines stratagems no recorded window offers (session Z5,
# .llm/sm-sw-parity-audit.md "depth gap"): LAYERED CERAMITE, DUTY IS NEVER DONE, AGGRESSIVE
# DISEMBARKATION, TRANSHUMAN SWIFTNESS, HAIL OF VENGEANCE. Each is reached on the WP-M3a / M3b
# test fixtures (tests/saves/sm11e_m3{a,b}_{active,reactive}.w40ksave, the Space Marine player
# given the test's detachments, as tests/test_sm11e_stratagems_{a,b}.gd stage them), its window
# is OPENED through the real phase (PhaseManager transitions; the real DISEMBARK_UNIT /
# FightPhase._finish_fight_activation_11e hooks where the test has one, else
# phase.open_stratagem_window as the test does), and recorded:
#
#   samples  the serialized game state at the open window (StateSerializer, as a .w40ksave), the
#            window id / player / ctx, the pending window's offers (stratagem ids -> target ids,
#            what the StratagemDialog lists), and for each SM row under test: ai_kind,
#            eligible_targets and ai_score(strat, p, target, window, ctx) of every eligible
#            target (the window path decide_window_stratagem reaches, AIDecisionMaker.gd:27019)
#            — plus, for LAYERED CERAMITE (no window: the S panel), ai_score(strat, p, unit, "",
#            {"phase": ...}) of every own unit (the S-panel path, AIDecisionMaker.gd:26428).
#            In the Fight phase, the phase's 11e sequencer too (phase-local, not in the save).
#   flows    AGGRESSIVE DISEMBARKATION end to end through the Movement phase: DISEMBARK_UNIT opens
#            unit_selected_to_move (move_type "disembark"); USE (or DECLINE) resumes
#            MovementPhase._process_disembark_unit_after_windows; CONFIRM_DISEMBARK with a
#            placement whose fifth model is only WITHIN 3" of the Rhino. Each step: success /
#            error, the pending window after it, both players' CP, the unit's flags and
#            embarked_in, and (after the confirm) the models' positions.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_sm11e_window_flow_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-sm11e-window-flow-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-sm11e-window-flow-goldens.json
#
# Pure tooling: changes no game behaviour; writes only the output file (and the fixture copies
# SaveLoadManager loads from user://, as the Godot tests do).

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const FORMAT := "w40k-sm11e-window-flow-goldens"
const FORMAT_VERSION := 1
const TEST_SEED := 4343

const PHASE_COMMAND := 6
const PHASE_MOVEMENT := 7
const PHASE_SHOOTING := 8
const PHASE_FIGHT := 10
const PX := 40.0

const M3A_ACTIVE := "sm11e_m3a_active"
const M3A_REACTIVE := "sm11e_m3a_reactive"
const M3B_REACTIVE := "sm11e_m3b_reactive"
const DETS_A := ["Gladius Task Force", "Ironstorm Spearhead", "Stormlance Task Force", "Gauntlet Task Force",
	"Phobos Shadow Force", "Tacticus Attack Force", "Phobos Shock Force"]
const DETS_B := ["Terminator Storm Force", "Assault Brethren", "Gravis Linebreaker Force", "Devastator Brethren",
	"Gravis Siege Force", "Tactical Brethren", "Ironclad Champions", "Tacticus Firestorm Force"]

const CSV_CERAMITE := "layered-ceramite-ironstorm-spearhead"
const CSV_DUTY := "duty-is-never-done-gauntlet-task-force"
const CSV_AGGRESSIVE := "aggressive-disembarkation-gauntlet-task-force"
const CSV_SWIFTNESS := "transhuman-swiftness-tacticus-attack-force"
const CSV_HAIL := "hail-of-vengeance-devastator-brethren"

var _out_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false

var CX
var GS
var SM
var PM
var RE
var _sm_player := 1

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-sm11e-window-flow-goldens.json"

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[SmWindowFlowGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	GS = root.get_node("GameState")
	SM = root.get_node("StratagemManager")
	PM = root.get_node("PhaseManager")
	RE = root.get_node("RulesEngine")
	var ai = root.get_node_or_null("AIPlayer")
	if ai:
		ai.enabled = false
	CX = load("res://scripts/codex/space_marines/SMCodex11e.gd")
	GameConstants.edition = 11
	RE.RNGService.test_mode_seed = TEST_SEED
	RE.RNGService._test_seed_counter = 0
	var out := {
		"header": Lib.header("sm11e_window_flow", {"format": FORMAT, "format_version": FORMAT_VERSION}),
		"samples": [],
		"flows": [],
	}
	_samples_aggressive(out.samples)
	_samples_duty(out.samples)
	_samples_swiftness(out.samples)
	_samples_hail(out.samples)
	_samples_ceramite(out.samples)
	for variant in ["use", "decline"]:
		out.flows.append(_flow_aggressive(variant))
	var totals := {"samples": out.samples.size(), "flows": out.flows.size(), "window_scores": 0, "nonzero": 0, "panel_scores": 0}
	for s in out.samples:
		for r in s.rows:
			for a in r.ai:
				totals.window_scores += 1
				if float(a.score) != 0.0:
					totals.nonzero += 1
			for sc in r.get("panel", []):
				totals.panel_scores += 1
				if float(sc.score) != 0.0:
					totals.nonzero += 1
	out["totals"] = totals
	print("[SmWindowFlowGoldens] totals %s" % JSON.stringify(totals))
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[SmWindowFlowGoldens] wrote %s" % _out_path)
	return 0

# ───────────────────────────────────────────── staging (the Godot tests' helpers) ──

## test_sm11e_stratagems_{a,b}.gd _stage_fixture.
func _stage(fixture: String, dets: Array) -> bool:
	var slm = root.get_node("SaveLoadManager")
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(slm.save_directory))
	for ext in [".w40ksave", ".meta"]:
		var src = "res://tests/saves/" + fixture + ext
		if FileAccess.file_exists(src):
			DirAccess.copy_absolute(ProjectSettings.globalize_path(src), ProjectSettings.globalize_path(slm.save_directory + fixture + ext))
	var ok = slm.load_game(fixture)
	GameConstants.edition = 11
	_sm_player = 1 if fixture.ends_with("_active") else 2
	GS.state.factions[str(_sm_player)]["detachment"] = dets[0]
	GS.state.factions[str(_sm_player)]["detachments"] = dets.duplicate()
	SM.load_faction_stratagems_for_player(_sm_player)
	root.get_node("TerrainManager").terrain_features = []
	_reset_usage()
	return ok

func _reset_usage(cp: int = 6) -> void:
	SM._usage_history = {"1": [], "2": []}
	SM.active_effects = []
	GS.state.players["1"]["cp"] = cp
	GS.state.players["2"]["cp"] = cp

## _phase: Command, then the phase (phase_completed disconnected), pending windows declined.
func _phase(phase_id: int):
	_reset_usage()
	PM.transition_to_phase(PHASE_COMMAND)
	if phase_id != PHASE_COMMAND:
		PM.transition_to_phase(phase_id)
	var phase = PM.get_current_phase_instance()
	if phase.phase_completed.is_connected(PM._on_phase_completed):
		phase.phase_completed.disconnect(PM._on_phase_completed)
	_decline_pending(phase)
	return phase

func _decline_pending(phase) -> int:
	var n := 0
	while phase.has_pending_stratagem_window() and n < 8:
		var w: Dictionary = phase.get_pending_stratagem_window()
		phase.execute_action({"type": "DECLINE_WINDOW_STRATAGEM", "player": int(w.get("player", 0)), "window_id": str(w.get("window_id", ""))})
		n += 1
	return n

func _sid(player: int, csv: String) -> String:
	for s in SM.get_faction_stratagems_for_player(player):
		if str(s.get("csv_id", "")) == csv:
			return str(s.get("id", ""))
	return ""

func _unit(uid: String) -> Dictionary:
	return GS.state.units.get(uid, {})

func _flags(uid: String) -> Dictionary:
	var u := _unit(uid)
	if not u.has("flags"):
		u["flags"] = {}
	return u.flags

func _translate(uid: String, dx_in: float, dy_in: float) -> void:
	for m in _unit(uid).get("models", []):
		var p = m.get("position", null)
		if p is Dictionary:
			m["position"] = {"x": float(p.x) + dx_in * PX, "y": float(p.y) + dy_in * PX}

## Moves every model of `mover` by one offset so its first model's base sits `gap_in`" from
## `anchor`'s first model's base (along the line between them). A pose, recorded in the state.
func _place_near(mover: String, anchor: String, gap_in: float) -> void:
	var meas = root.get_node("Measurement")
	var am: Dictionary = _unit(anchor).models[0]
	var mm: Dictionary = _unit(mover).models[0]
	var a := Vector2(float(am.position.x), float(am.position.y))
	var b := Vector2(float(mm.position.x), float(mm.position.y))
	var dir := (b - a).normalized() if b != a else Vector2(1, 0)
	var want: Vector2 = a + dir * (float(meas.base_extent_px(am)) + float(meas.base_extent_px(mm)) + gap_in * PX)
	_translate(mover, (want.x - b.x) / PX, (want.y - b.y) / PX)

## The nearest enemy unit of `uid` (by first-model distance), skipping `skip`.
func _nearest_enemy(uid: String, skip: Array) -> String:
	var own := int(_unit(uid).get("owner", 0))
	var p0: Dictionary = _unit(uid).models[0].position
	var best := ""
	var bd := INF
	var ids: Array = GS.state.units.keys()
	ids.sort()
	for eid in ids:
		var e: Dictionary = GS.state.units[eid]
		if int(e.get("owner", 0)) == own or str(eid) in skip or e.get("embarked_in", null) != null:
			continue
		var ms: Array = e.get("models", [])
		if ms.is_empty() or not ms[0].get("alive", true) or ms[0].get("position", null) == null:
			continue
		var d := Vector2(float(p0.x), float(p0.y)).distance_to(Vector2(float(ms[0].position.x), float(ms[0].position.y)))
		if d < bd:
			bd = d
			best = str(eid)
	return best

## Pile-in steps closed (as section F of test_sm11e_stratagems_a.gd).
func _close_pile_in(phase) -> void:
	for _i in [1, 2]:
		if int(phase.pile_in_step_11e) != int(phase.PileInStep11e.ACTIVE):
			break
		phase.execute_action({"type": "END_PILE_IN", "player": int(phase.piling_in_player_11e)})
		_decline_pending(phase)

# ───────────────────────────────────────────────────────── sample recording ──

func _offers_rec(offers: Array) -> Array:
	var out: Array = []
	for o in offers:
		var ts: Array = []
		for t in o.get("targets", []):
			ts.append(str(t.get("unit_id", "")))
		out.append({"id": str(o.get("stratagem_id", "")), "targets": ts})
	return out

## One window-path sample: the state, the pending window (as opened) and every listed row's AI.
func _sample(name: String, phase, player: int, window_id: String, ctx: Dictionary, csvs: Array, panel_phase: String = "") -> Dictionary:
	var pend: Dictionary = phase.get_pending_stratagem_window() if phase != null else {}
	var snap: String = root.get_node("StateSerializer").serialize_game_state(GS.create_snapshot())
	var rows: Array = []
	for csv in csvs:
		var sid := _sid(player, csv)
		var st: Dictionary = SM.get_stratagem(sid)
		var row := {"csv": csv, "sid": sid, "kind": CX.ai_kind(st), "eligible": [], "ai": []}
		if window_id != "":
			row.eligible = CX.eligible_targets(st, player, window_id, ctx.duplicate(true))
			for e in row.eligible:
				var tid := str(e.get("unit_id", "")) if e is Dictionary else str(e)
				row.ai.append({"t": tid, "score": CX.ai_score(st, player, tid, window_id, ctx.duplicate(true))})
		if panel_phase != "":
			var panel: Array = []
			for uid in _own_units(player):
				panel.append({"t": uid, "can_use": bool(SM.can_use_stratagem(player, sid, uid).get("can_use", false)), "score": CX.ai_score(st, player, uid, "", {"phase": panel_phase})})
			row["panel"] = panel
			row["panel_probe"] = bool(SM.can_use_stratagem(player, sid).get("can_use", false))
		rows.append(row)
	var s := {
		"name": name, "player": player, "window_id": window_id, "ctx": ctx,
		"pending": {"window_id": str(pend.get("window_id", "")), "player": int(pend.get("player", 0)), "offers": _offers_rec(pend.get("offers", []))},
		"offers": _offers_rec(SM.get_window_offers(player, window_id, ctx.duplicate(true))) if window_id != "" else [],
		"rows": rows, "state": snap, "sequencer_11e": _sequencer(phase),
	}
	var n := 0
	for r in rows:
		n += r.ai.size() + r.get("panel", []).size()
	print("[SmWindowFlowGoldens] sample %s: pending '%s' P%d, %d offers, %d scores" % [name, s.pending.window_id, s.pending.player, s.offers.size(), n])
	return s

## The Fight phase's 11e sequencer (FightSequencer.gd, a RefCounted outside GameState: not in
## the save). SMCodexAMovement._eligible_to_fight reads it; the TS keeps it in
## phase_state.fight.sequencer_11e (passed keyed by the player as a string).
func _sequencer(phase) -> Variant:
	if phase == null or not ("sequencer_11e" in phase) or phase.sequencer_11e == null:
		return null
	var sq = phase.sequencer_11e
	var passed := {}
	for k in sq.passed:
		passed[str(k)] = sq.passed[k]
	return {"active_player": sq.active_player, "picker": sq.picker, "step": sq.step, "fought": sq.fought.duplicate(true),
		"engaged_at_step_start": sq.engaged_at_step_start.duplicate(true), "passed": passed}

func _own_units(p: int) -> Array:
	var out: Array = []
	for uid in GS.state.units:
		if int(GS.state.units[uid].get("owner", 0)) == p:
			out.append(str(uid))
	out.sort()
	return out

# ───────────────────────────────────────────────────────────── the samples ──

## AGGRESSIVE DISEMBARKATION: the real DISEMBARK_UNIT opens unit_selected_to_move.
func _samples_aggressive(samples: Array) -> void:
	_stage(M3A_ACTIVE, DETS_A)
	var phase = _phase(PHASE_MOVEMENT)
	phase.execute_action({"type": "DISEMBARK_UNIT", "actor_unit_id": "U_INTERCESSOR_SQUAD_A", "player": 1})
	var pend: Dictionary = phase.get_pending_stratagem_window()
	samples.append(_sample("aggressive_disembark_window", phase, 1, str(pend.get("window_id", "")), pend.get("ctx", {}).duplicate(true), [CSV_AGGRESSIVE]))
	_decline_pending(phase)

## DUTY IS NEVER DONE: fight_phase_end (active). The Sternguard fought this phase (the test's
## setup flag); "clear": every enemy unit moved 30" away, so the AI's safe-ride test passes.
func _samples_duty(samples: Array) -> void:
	for variant in ["base", "clear"]:
		_stage(M3A_ACTIVE, DETS_A)
		var phase = _phase(PHASE_FIGHT)
		_flags("U_STERNGUARD_VETERAN_SQUAD_A")["was_eligible_to_fight"] = true
		if variant == "clear":
			for uid in GS.state.units:
				if int(GS.state.units[uid].get("owner", 0)) == 2:
					_translate(str(uid), 0.0, 30.0)
		var c := {"phase": "fight"}
		phase.open_stratagem_window(1, "fight_phase_end", c, "")
		samples.append(_sample("duty_fight_phase_end_" + variant, phase, 1, "fight_phase_end", c, [CSV_DUTY]))
		_decline_pending(phase)

## TRANSHUMAN SWIFTNESS: the Nobz finish their activation (the real FightPhase hook) and
## enemy_has_fought opens — for P2 in the reactive fixture, for P1 (active) in the active one.
func _samples_swiftness(samples: Array) -> void:
	for fv in [[M3A_REACTIVE, "base"], [M3A_ACTIVE, "base"]]:
		var fx: String = fv[0]
		_stage(fx, DETS_A)
		var phase = _phase(PHASE_FIGHT)
		_close_pile_in(phase)
		phase.active_fighter_id = "U_NOBZ_A"
		phase._finish_fight_activation_11e(phase.create_result(true, []))
		var pend: Dictionary = phase.get_pending_stratagem_window()
		var p := int(pend.get("player", _sm_player))
		samples.append(_sample("swiftness_enemy_has_fought_" + fx.get_slice("_", 2), phase, p, str(pend.get("window_id", "")), pend.get("ctx", {}).duplicate(true), [CSV_SWIFTNESS]))
		_decline_pending(phase)

## HAIL OF VENGEANCE: enemy_has_shot (reactive) after the Flash Gitz destroyed a Hellblaster.
func _samples_hail(samples: Array) -> void:
	for variant in ["destroyed", "none"]:
		_stage(M3B_REACTIVE, DETS_B)
		var phase = _phase(PHASE_SHOOTING)
		var c := {"phase": "shooting", "attacker_unit_id": "U_FLASH_GITZ_A", "hit_unit_ids": ["U_HELLBLASTER_SQUAD_A"],
			"destroyed_unit_ids": [] if variant == "none" else ["U_HELLBLASTER_SQUAD_A"]}
		phase.open_stratagem_window(2, "enemy_has_shot", c, "")
		samples.append(_sample("hail_enemy_has_shot_" + variant, phase, 2, "enemy_has_shot", c, [CSV_HAIL]))
		_decline_pending(phase)

## LAYERED CERAMITE: no window — the S panel, in the opponent's Shooting and in the Fight phase.
func _samples_ceramite(samples: Array) -> void:
	for pv in [[PHASE_SHOOTING, "base"], [PHASE_FIGHT, "base"], [PHASE_SHOOTING, "hazardous"], [PHASE_FIGHT, "devastating"]]:
		var ph: int = pv[0]
		var pname := "shooting" if ph == PHASE_SHOOTING else "fight"
		_stage(M3A_REACTIVE, DETS_A)
		var phase = _phase(ph)
		if pv[1] == "hazardous":
			# Poke: the Gladiator Lancer carries a [HAZARDOUS] ranged weapon.
			_unit("U_GLADIATOR_LANCER_A").meta.weapons.append({"name": "Test Hazard Gun", "type": "Ranged", "range": "24", "attacks": "1", "ballistic_skill": "3", "strength": "8", "ap": "-2", "damage": "2", "special_rules": "hazardous"})
		elif pv[1] == "devastating":
			# Poke + pose: the nearest enemy unit gets a [DEVASTATING WOUNDS] weapon, 4" from the Lancer.
			var en := _nearest_enemy("U_GLADIATOR_LANCER_A", [])
			_unit(en).meta.weapons.append({"name": "Test Dev Blade", "type": "Melee", "range": "Melee", "attacks": "3", "weapon_skill": "3", "strength": "6", "ap": "-1", "damage": "1", "special_rules": "devastating wounds"})
			_place_near(en, "U_GLADIATOR_LANCER_A", 4.0)
		samples.append(_sample("ceramite_panel_%s_%s" % [pname, pv[1]], phase, 2, "", {}, [CSV_CERAMITE], pname))

# ─────────────────────────────────────────────────── the disembark flow ──

## test_sm11e_stratagems_a.gd _disembark_positions: four models wholly within 3" of the Rhino,
## the fifth only WITHIN 3".
func _disembark_positions(uid: String, transport_id: String) -> Array:
	var t = _unit(transport_id).models[0]
	var c := Vector2(float(t.position.x), float(t.position.y))
	var meas = root.get_node("Measurement")
	var rt: float = float(meas.base_extent_px(t))
	var mods: Array = _unit(uid).models
	var r: float = float(meas.base_extent_px(mods[0]))
	var out: Array = []
	for a in [-75.0, -25.0, 25.0, 75.0]:
		var dir := Vector2(0, -1).rotated(deg_to_rad(a))
		out.append(c + dir * (rt + 0.3 * PX + r))
	var dir2 := Vector2(0, -1).rotated(deg_to_rad(-25.0))
	out.append(c + dir2 * (rt + 2.5 * PX + r))
	return out

func _step(name: String, phase, action: Dictionary, r: Dictionary) -> Dictionary:
	var pend: Dictionary = phase.get_pending_stratagem_window()
	var u := _unit("U_INTERCESSOR_SQUAD_A")
	var pos: Array = []
	for m in u.get("models", []):
		var p = m.get("position", null)
		pos.append(null if p == null else [float(p.x), float(p.y)])
	return {
		"name": name, "action": action, "success": bool(r.get("success", false)), "error": str(r.get("error", "")),
		"pending": {"window_id": str(pend.get("window_id", "")), "player": int(pend.get("player", 0)),
			"move_type": str(pend.get("ctx", {}).get("move_type", "")), "unit_id": str(pend.get("ctx", {}).get("unit_id", "")),
			"offers": _offers_rec(pend.get("offers", []))},
		"cp": [int(GS.state.players["1"].cp), int(GS.state.players["2"].cp)],
		"flags": u.get("flags", {}).duplicate(true),
		"embarked_in": u.get("embarked_in", null),
		"positions": pos,
	}

func _flow_aggressive(variant: String) -> Dictionary:
	_stage(M3A_ACTIVE, DETS_A)
	var phase = _phase(PHASE_MOVEMENT)
	var ag := _sid(1, CSV_AGGRESSIVE)
	var steps: Array = []
	var positions: Array = []
	for v in _disembark_positions("U_INTERCESSOR_SQUAD_A", "U_RHINO_A"):
		positions.append({"x": v.x, "y": v.y})
	var a1 := {"type": "DISEMBARK_UNIT", "actor_unit_id": "U_INTERCESSOR_SQUAD_A", "player": 1}
	steps.append(_step("disembark_unit", phase, a1, phase.execute_action(a1)))
	var a2: Dictionary
	if variant == "use":
		a2 = {"type": "USE_WINDOW_STRATAGEM", "player": 1, "window_id": "unit_selected_to_move", "stratagem_id": ag, "target_unit_id": "U_INTERCESSOR_SQUAD_A"}
	else:
		a2 = {"type": "DECLINE_WINDOW_STRATAGEM", "player": 1, "window_id": "unit_selected_to_move"}
	steps.append(_step(variant, phase, a2, phase.execute_action(a2)))
	var a3 := {"type": "CONFIRM_DISEMBARK", "actor_unit_id": "U_INTERCESSOR_SQUAD_A", "player": 1, "payload": {"positions": positions}}
	steps.append(_step("confirm_disembark", phase, a3, phase.execute_action(a3)))
	print("[SmWindowFlowGoldens] flow aggressive/%s: %s" % [variant, JSON.stringify(steps.map(func(s): return [s.name, s.success, s.error, s.pending.window_id, s.cp]))])
	return {"name": "aggressive_disembarkation_" + variant, "fixture": M3A_ACTIVE, "detachments": DETS_A, "steps": steps}
