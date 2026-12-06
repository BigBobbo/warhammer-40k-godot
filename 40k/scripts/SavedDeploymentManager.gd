extends RefCounted
class_name SavedDeploymentManager

# Saved Deployments — a PLAYER's own deployments, kept for practice and reuse.
#
# A saved deployment is a `wh40k_ai_plan` v1 document (40k/docs/PLAN_FORMAT.md)
# with `purpose: "player_deployment"` and no earmarks. Reusing the AI plan format
# means every hard part is already solved and tested:
#   - recording a laid-out board            -> PlanRecorder.build_plan
#   - validating it (zones, coherency, caps) -> PlanValidator.validate_plan
#   - placing it again, legally, at EITHER seat (the seat-2 [44-x, 60-y] mirror,
#     the `_P<n>` mirror-match re-key, overlap/wall/zone repair) -> the
#     AIDecisionMaker plan-consumption statics
#
# What is deliberately different from an AI plan:
#   - it lives in user://deployments/, NOT user://ai_plans/, so it never shows up
#     in the AI plan pickers and never auto-matches onto an AI seat;
#   - it is always stored in the PLAYER-1 frame: a deployment recorded at seat 2
#     is mirrored and re-keyed on save, so one file loads at either seat;
#   - it is placed on the human's behalf one unit per click (deployment
#     alternates), not by an AI turn.
#
# Everything here is static. Functions that need the AI consumption code
# load() it lazily (never preload) so this file stays parseable from a `-s`
# headless test, where autoloads are not yet in the tree at parse time — same
# trap PlanRecorder.gd documents.

const PlanRecorderScript = preload("res://scripts/PlanRecorder.gd")
const PlanValidatorScript = preload("res://scripts/PlanValidator.gd")
const PlanManagerScript = preload("res://scripts/PlanManager.gd")

const AIDM_PATH := "res://scripts/AIDecisionMaker.gd"

const DEPLOYMENTS_DIR: String = "user://deployments/"
const PURPOSE_TAG: String = "player_deployment"

const BOARD_WIDTH_IN: float = 44.0
const BOARD_HEIGHT_IN: float = 60.0

# Match quality between a saved deployment and the game it is loaded into.
const MATCH_EXACT: String = "exact"            # same zone, same terrain layout
const MATCH_OTHER_LAYOUT: String = "layout"    # same zone, different terrain
const MATCH_OTHER_ZONE: String = "zone"        # different deployment zone


# ============================================================
# Logging
# ============================================================

static func _log(message: String) -> void:
	"""Console + debug file (CLAUDE.md: stdout is not always reachable)."""
	print("SavedDeployments: %s" % message)
	var main_loop = Engine.get_main_loop()
	if main_loop == null or not (main_loop is SceneTree):
		return
	var logger = (main_loop as SceneTree).root.get_node_or_null("DebugLogger")
	if logger != null and logger.has_method("info"):
		logger.info("[SavedDeployments] %s" % message)


# ============================================================
# Recording
# ============================================================

static func build_from_state(state: Dictionary, player: int, info: Dictionary = {}) -> Dictionary:
	"""Record `player`'s current deployment as a saved deployment, in the P1 frame.

	`info` accepts name, description, author. Units not yet placed (and not in
	reserve / embarked / attached) are simply absent — a part-finished
	deployment saves what is there."""
	var rec_info := info.duplicate()
	rec_info["player"] = player
	var plan: Dictionary = PlanRecorderScript.build_plan(state, rec_info, [])
	plan["purpose"] = PURPOSE_TAG
	plan["earmarks"] = []
	plan["recorded_at_seat"] = player
	plan["saved_at"] = Time.get_datetime_string_from_system(false, true)
	if str(info.get("name", "")).strip_edges().is_empty():
		plan["name"] = default_name(state, player)
	return normalize_to_p1_frame(plan, player)


static func normalize_to_p1_frame(plan: Dictionary, player: int) -> Dictionary:
	"""Make a recording seat-independent.

	- Unit ids lose the `_P<player>` suffix ArmyListManager adds when both
	  seats use the same list (PlanManager.resolve_unit_id adds it back).
	- Seat-2 positions are mirrored through [44-x, 60-y] — exactly the
	  transform the consumer applies, so a P2 recording replays where it was
	  drawn when loaded at seat 2, and lands in the P1 zone at seat 1.
	- Derived anchors are dropped for seat 2 (they were measured in the
	  wrong frame; they are recorded-only and never consumed)."""
	var out := plan.duplicate(true)
	var suffix := "_P%d" % player
	var strip := func(uid) -> String:
		var s := str(uid)
		return s.substr(0, s.length() - suffix.length()) if s.ends_with(suffix) else s

	var dep: Dictionary = out.get("deployment", {})
	var order: Array = []
	for uid in dep.get("order", []):
		order.append(strip.call(uid))
	dep["order"] = order
	for placement in dep.get("placements", []):
		placement["unit"] = strip.call(placement.get("unit", ""))
		if player != 1:
			placement.erase("anchors")
			var mirrored: Array = []
			for pair in placement.get("models_inches", []):
				mirrored.append([
					snappedf(BOARD_WIDTH_IN - float(pair[0]), 0.01),
					snappedf(BOARD_HEIGHT_IN - float(pair[1]), 0.01)])
			placement["models_inches"] = mirrored
	for entry in dep.get("reserves", []):
		entry["unit"] = strip.call(entry.get("unit", ""))
	for entry in dep.get("embarkations", []):
		entry["unit"] = strip.call(entry.get("unit", ""))
		entry["transport"] = strip.call(entry.get("transport", ""))
	for entry in dep.get("attachments", []):
		entry["character"] = strip.call(entry.get("character", ""))
		entry["bodyguard"] = strip.call(entry.get("bodyguard", ""))
	out["deployment"] = dep
	return out


static func default_name(state: Dictionary, player: int) -> String:
	"""'<Army> — <zone> — <layout>' so two saves for different maps do not collide."""
	var game_config = state.get("meta", {}).get("game_config", {})
	if not (game_config is Dictionary):
		game_config = {}
	var identity: Dictionary = PlanManagerScript.resolve_game_identity(player, state)
	var army := str(identity.get("army_key", ""))
	if army.is_empty():
		army = str(identity.get("faction_name", "Army"))
	var zone := str(identity.get("zone_id", ""))
	if zone.is_empty():
		zone = str(game_config.get("deployment", ""))
	var layout := str(identity.get("layout_id", ""))
	if layout.is_empty():
		layout = str(game_config.get("terrain", ""))
	var parts: Array = [army.replace("_", " ").capitalize()]
	if not zone.is_empty():
		parts.append(zone.replace("_", " ").capitalize())
	if not layout.is_empty():
		parts.append(layout.replace("_", " ").capitalize())
	return " — ".join(parts)


static func summarize(deployment: Dictionary) -> Dictionary:
	var dep: Dictionary = deployment.get("deployment", {}) if deployment.get("deployment", {}) is Dictionary else {}
	return {
		"placed": dep.get("placements", []).size(),
		"reserves": dep.get("reserves", []).size(),
		"embarked": dep.get("embarkations", []).size(),
		"attached": dep.get("attachments", []).size(),
	}


# ============================================================
# Storage
# ============================================================

static func ensure_dir() -> void:
	var dir = DirAccess.open("user://")
	if dir == null:
		return
	if not dir.dir_exists("deployments"):
		dir.make_dir_recursive("deployments")


static func path_for_name(deployment_name: String) -> String:
	return DEPLOYMENTS_DIR + PlanManagerScript.slugify(deployment_name) + ".json"


static func save(deployment: Dictionary, army: Dictionary = {}) -> Dictionary:
	"""Validate then write to user://deployments/<slug>.json (overwrites a save
	of the same name — re-saving is how a deployment is updated).

	Refuses a deployment with validation ERRORS (e.g. a placement outside the
	zone): loading it could never reproduce the board. Warnings are fine.
	Returns {success, path, errors, warnings, overwritten}."""
	var placed: int = deployment.get("deployment", {}).get("placements", []).size()
	var reserved: int = deployment.get("deployment", {}).get("reserves", []).size()
	if placed == 0 and reserved == 0:
		return {"success": false, "path": "", "overwritten": false,
			"errors": ["Nothing to save yet — deploy at least one unit first."], "warnings": []}
	var result: Dictionary = PlanValidatorScript.validate_plan(deployment, army)
	if not result.get("valid", false):
		_log("Refused to save '%s': %s" % [deployment.get("name", "?"), "; ".join(result.get("errors", []))])
		return {"success": false, "path": "", "overwritten": false,
			"errors": result.get("errors", []), "warnings": result.get("warnings", [])}
	ensure_dir()
	var path := path_for_name(str(deployment.get("name", "")))
	var overwritten := FileAccess.file_exists(path)
	var file = FileAccess.open(path, FileAccess.WRITE)
	if file == null:
		var err := "Could not write %s" % path
		push_warning("SavedDeploymentManager: %s" % err)
		return {"success": false, "path": "", "overwritten": false, "errors": [err], "warnings": []}
	file.store_string(JSON.stringify(deployment, "\t"))
	file.close()
	_log("Saved deployment '%s' -> %s (%s)" % [deployment.get("name", "?"), path,
		"overwrote" if overwritten else "new"])
	return {"success": true, "path": path, "overwritten": overwritten,
		"errors": [], "warnings": result.get("warnings", [])}


static func load_file(path: String) -> Dictionary:
	return PlanValidatorScript.load_plan_file(path)


static func delete(path: String) -> bool:
	if not path.begins_with(DEPLOYMENTS_DIR):
		return false
	var dir = DirAccess.open(DEPLOYMENTS_DIR)
	if dir == null:
		return false
	var ok: bool = dir.remove(path.get_file()) == OK
	_log("Delete %s: %s" % [path, "ok" if ok else "FAILED"])
	return ok


static func list_deployments(army_file: String = "") -> Array:
	"""Every saved deployment as {name, path, deployment, army_file, zone,
	layout, mission, saved_at, summary}, newest first. `army_file` filters."""
	ensure_dir()
	var entries: Array = []
	var dir = DirAccess.open(DEPLOYMENTS_DIR)
	if dir == null:
		return entries
	dir.list_dir_begin()
	var file_name = dir.get_next()
	while file_name != "":
		if not dir.current_is_dir() and file_name.ends_with(".json"):
			var path: String = DEPLOYMENTS_DIR + file_name
			var dep := load_file(path)
			if not dep.is_empty():
				var keys: Dictionary = dep.get("keys", {}) if dep.get("keys", {}) is Dictionary else {}
				var entry := {
					"name": str(dep.get("name", file_name.get_basename())),
					"path": path,
					"deployment": dep,
					"army_file": str(keys.get("army_file", "")),
					"zone": str(keys.get("deployment_zone_id", "")),
					"layout": str(keys.get("terrain_layout_id", "")),
					"mission": str(keys.get("mission_id", "")),
					"saved_at": str(dep.get("saved_at", "")),
					"summary": summarize(dep),
				}
				if army_file.is_empty() or entry["army_file"] == army_file:
					entries.append(entry)
		file_name = dir.get_next()
	dir.list_dir_end()
	entries.sort_custom(func(a, b): return str(a["saved_at"]) > str(b["saved_at"]))
	return entries


static func match_kind(entry: Dictionary, zone_id: String, layout_id: String) -> String:
	if str(entry.get("zone", "")) != zone_id:
		return MATCH_OTHER_ZONE
	var layout := str(entry.get("layout", ""))
	if layout.is_empty() or layout == layout_id:
		return MATCH_EXACT
	return MATCH_OTHER_LAYOUT


static func match_label(kind: String) -> String:
	match kind:
		MATCH_EXACT:
			return "Same zone & terrain"
		MATCH_OTHER_LAYOUT:
			return "Same zone, different terrain"
		_:
			return "Different zone — units won't fit"


# ============================================================
# Applying (on the human's behalf)
# ============================================================

static func formations_choices(deployment: Dictionary, player: int, units: Dictionary) -> Dictionary:
	"""The saved deployment's Formations declarations, re-keyed onto this game's
	unit ids: {leader_attachments: {char: bodyguard}, transport_embarkations:
	{transport: [units]}, reserves: [unit_id]}. Unresolvable ids are dropped."""
	var dep: Dictionary = deployment.get("deployment", {}) if deployment.get("deployment", {}) is Dictionary else {}
	var out := {"leader_attachments": {}, "transport_embarkations": {}, "reserves": []}
	for entry in dep.get("attachments", []):
		var c := PlanManagerScript.resolve_unit_id(str(entry.get("character", "")), player, units)
		var b := PlanManagerScript.resolve_unit_id(str(entry.get("bodyguard", "")), player, units)
		if c != "" and b != "":
			out["leader_attachments"][c] = b
	for entry in dep.get("embarkations", []):
		var u := PlanManagerScript.resolve_unit_id(str(entry.get("unit", "")), player, units)
		var t := PlanManagerScript.resolve_unit_id(str(entry.get("transport", "")), player, units)
		if u != "" and t != "":
			if not out["transport_embarkations"].has(t):
				out["transport_embarkations"][t] = []
			out["transport_embarkations"][t].append(u)
	for entry in dep.get("reserves", []):
		var r := PlanManagerScript.resolve_unit_id(str(entry.get("unit", "")), player, units)
		if r != "":
			out["reserves"].append(r)
	return out


static func pending_units(deployment: Dictionary, player: int, snapshot: Dictionary, skipped: Dictionary = {}) -> Array:
	"""Live ids of units the saved deployment still has to place or reserve
	(still UNDEPLOYED, not skipped), in saved order."""
	var units: Dictionary = snapshot.get("units", {})
	var dep: Dictionary = deployment.get("deployment", {}) if deployment.get("deployment", {}) is Dictionary else {}
	var ordered: Array = []
	for uid in dep.get("order", []):
		ordered.append(str(uid))
	for placement in dep.get("placements", []):
		var u := str(placement.get("unit", ""))
		if not (u in ordered):
			ordered.append(u)
	for entry in dep.get("reserves", []):
		var u := str(entry.get("unit", ""))
		if not (u in ordered):
			ordered.append(u)
	var out: Array = []
	for plan_uid in ordered:
		var live := PlanManagerScript.resolve_unit_id(plan_uid, player, units)
		if live.is_empty() or skipped.has(live):
			continue
		# UnitStatus.UNDEPLOYED == 0
		if int(units.get(live, {}).get("status", -1)) != 0:
			continue
		out.append(live)
	return out


static func next_action(deployment: Dictionary, player: int, snapshot: Dictionary,
		available_actions: Array, skipped: Dictionary) -> Dictionary:
	"""The next Deployment-phase action that reproduces the saved deployment, or
	{} when nothing more can be placed this turn.

	Returns {action: Dictionary, unit_id: String} — or {skipped_unit: id} when
	the next unit's saved spot will not validate here (opponent / terrain in the
	way, different map). The caller records the skip and asks again; that unit
	is then left for the player to place by hand.

	Reserves the saved deployment wanted but Formations did not declare (the
	deployment was loaded only after Formations) go in first through the phase's
	PLACE_IN_RESERVES safety net, exactly as the AI's retrofit does."""
	var AIDM = load(AIDM_PATH)
	var deploy_actions: Array = available_actions.filter(func(a): return str(a.get("type", "")) == "DEPLOY_UNIT")
	if deploy_actions.is_empty():
		return {}
	var deployable := {}
	for a in deploy_actions:
		deployable[str(a.get("unit_id", ""))] = true

	var reserve_action: Dictionary = AIDM._plan_deployment_reserve_action(deployment, deploy_actions, player, snapshot)
	if not reserve_action.is_empty() and not skipped.has(str(reserve_action.get("unit_id", ""))):
		var r := _humanize(reserve_action, player)
		return {"action": r, "unit_id": str(r.get("unit_id", ""))}

	var units: Dictionary = snapshot.get("units", {})
	var zone_bounds: Dictionary = AIDM._get_deployment_zone_bounds(snapshot, player)
	var reserve_ids := {}
	for entry in deployment.get("deployment", {}).get("reserves", []):
		reserve_ids[PlanManagerScript.resolve_unit_id(str(entry.get("unit", "")), player, units)] = true
	for live_id in pending_units(deployment, player, snapshot, skipped):
		if reserve_ids.has(live_id) or not deployable.has(live_id):
			continue
		var unit: Dictionary = units.get(live_id, {})
		var action: Dictionary = AIDM._plan_deployment_action(deployment, live_id, unit, player, snapshot, zone_bounds)
		if action.is_empty():
			_log("Player %d: saved spot for %s does not fit here — leaving it to the player" % [player, live_id])
			return {"skipped_unit": live_id}
		return {"action": _humanize(action, player), "unit_id": live_id}
	return {}


static func _humanize(action: Dictionary, player: int) -> Dictionary:
	"""The AI builders tag actions with _ai_* keys; this is the human's action."""
	var out := {}
	for k in action.keys():
		if not str(k).begins_with("_ai"):
			out[k] = action[k]
	out["player"] = player
	out["from_saved_deployment"] = true
	return out
