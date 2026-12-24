extends SceneTree

# Parity oracle for enhancement BEARER legality at army load (session AI2): Godot's army-load path
# (ArmyListManager.load_army_list -> list build -> validate_army_construction_points, whose 11e part
# runs EnhancementRules11e.validate_army / OrkEnhancements11e.validate_army) against the web game's
# new-game path (board buildNewGame -> engine loadArmyListDetailed) and the Army Builder's offer
# (builder-core enhancement-rules canBear via store.enhancementChoices).
#
# Scope: every codex enhancement of the Orks and Adeptus Custodes detachments in
# data/40kdc/detachments.json (records with rules_text, superseded ones skipped), each put alone on
# every unit of the pool: each datasheet the Army Builder offers for the faction, exported by the builder
# (tools/parity/data/enhancement-bearer-pool.json, from gen_enhancement_bearer_pool.mjs), then each
# distinct datasheet name of the repo's Ork / Custodes army files (hand-made lists). Per pair a
# one-unit army in the enhancement's detachment is written to user://armies/ and loaded by
# load_army_list (the game's own path). Recorded: the bearer verdict the validator applies (the
# problem string, "" = accepted), the full construction result (valid / errors / warnings) and the
# bearer after load (enhancements, keywords, stats, ability and weapon names). The source units (army
# faction block + unit, as read) are stored with the pairs, so the TS side builds the same one-unit army. Godot never refuses a
# load over an enhancement: the problems are construction warnings (ArmyListManager.gd:333-337).
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_enhancement_bearer_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-enhancement-bearer-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-enhancement-bearer-goldens.json
#
# Pure tooling: changes no game behaviour; writes only user://armies/_bearer_probe.json (removed).

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const ER := preload("res://scripts/codex/EnhancementRules11e.gd")
const OE := preload("res://scripts/codex/orks/OrkEnhancements11e.gd")
const PROBE := "_bearer_probe"
const POOL := "res://tools/parity/data/enhancement-bearer-pool.json"
const FACTIONS := {"orks": "Orks", "adeptus-custodes": "Adeptus Custodes"}
const ARMY_FILES := ["orks", "Orks_2000", "battlewagons", "orks_taktikal", "recon_stomps", "tutorial_orks", "ork11e_codex_test",
	"adeptus_custodes", "custodes_lions", "cus11e_codex_test", "custodes_web_built_repro", "tutorial_custodes", "A_C_test"]

var _out_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-enhancement-bearer-goldens.json"

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

func _read(path: String):
	return JSON.parse_string(FileAccess.get_file_as_string(path))

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[BearerGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	GameConstants.edition = 11
	var AL = root.get_node("ArmyListManager")
	# --- the unit pool: first unit of each datasheet name per faction, from the army files ---
	var pool := {"orks": [], "adeptus-custodes": []}
	var units_src := {}   # "file|unit_id" -> {faction, unit}
	var bp = _read(POOL)
	if not bp is Dictionary:
		push_error("[BearerGoldens] cannot read %s" % POOL)
		return 2
	for fid in FACTIONS:
		for uid in bp[fid].units:
			pool[fid].append({"file": "builder", "unit_id": str(uid), "name": str(bp[fid].units[uid].meta.name)})
			units_src["builder|" + str(uid)] = {"faction": bp[fid].faction, "unit": bp[fid].units[uid]}
	var seen := {}
	for f in ARMY_FILES:
		var a = _read("res://armies/%s.json" % f)
		if not a is Dictionary:
			push_error("[BearerGoldens] cannot read army %s" % f)
			return 2
		var fid := ""
		for k in FACTIONS:
			if str(a.get("faction", {}).get("name", "")) == FACTIONS[k]:
				fid = k
		if fid == "":
			continue
		for uid in a.units:
			var nm := str(a.units[uid].get("meta", {}).get("name", ""))
			if nm == "" or seen.has(fid + "|" + nm):
				continue
			seen[fid + "|" + nm] = true
			pool[fid].append({"file": f, "unit_id": str(uid), "name": nm})
			units_src[f + "|" + str(uid)] = {"faction": a.faction, "unit": a.units[uid]}
	# --- the enhancements: codex records of the factions' detachments ---
	var enh_by_id := {}
	for e in _read("res://data/40kdc/enhancements.json"):
		enh_by_id[str(e.get("id", ""))] = e
	var enhs: Array = []
	for d in _read("res://data/40kdc/detachments.json"):
		var fid := str(d.get("faction_id", ""))
		if not FACTIONS.has(fid) or d.has("superseded_by_codex"):
			continue
		for eid in d.get("enhancement_ids", []):
			var r = enh_by_id.get(str(eid), null)
			if r is Dictionary and str(r.get("rules_text", "")) != "" and not r.has("superseded_by_codex"):
				enhs.append({"faction": fid, "detachment": str(d.name), "detachment_id": str(d.id), "id": str(r.id), "name": str(r.name), "upgrade": bool(r.get("upgrade_tag", false))})
	var pairs: Array = []
	var probe_path := "user://armies/%s.json" % PROBE
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path("user://armies"))
	for ei in range(enhs.size()):
		var e: Dictionary = enhs[ei]
		for ui in range(pool[e.faction].size()):
			var p: Dictionary = pool[e.faction][ui]
			var src: Dictionary = units_src[p.file + "|" + p.unit_id]
			var unit: Dictionary = src.unit.duplicate(true)
			unit.meta["enhancements"] = [e.name]
			var fac: Dictionary = src.faction.duplicate(true)
			fac["detachment"] = e.detachment
			fac.erase("detachments")
			var army := {"faction": fac, "units": {p.unit_id: unit}}
			var fw := FileAccess.open(probe_path, FileAccess.WRITE)
			fw.store_string(JSON.stringify(army))
			fw.close()
			var loaded: Dictionary = AL.load_army_list(PROBE, 1)
			var rec := {"e": ei, "u": ui}
			if loaded.is_empty():
				rec["load_failed"] = true
				pairs.append(rec)
				continue
			var cons: Dictionary = AL.validate_army_construction_points(loaded)
			var u: Dictionary = loaded.units[p.unit_id]
			rec["problem"] = _bearer_problem(e, loaded, u)
			rec["construction"] = {"valid": bool(cons.get("valid", true)), "errors": cons.get("errors", []), "warnings": cons.get("warnings", [])}
			rec["after"] = {"enhancements": u.meta.get("enhancements", []), "keywords": u.meta.get("keywords", []), "stats": u.meta.get("stats", {}),
				"abilities": u.meta.get("abilities", []).map(func(x): return str(x.get("name", "")) if x is Dictionary else str(x)),
				"weapons": u.meta.get("weapons", []).map(func(x): return str(x.get("name", "")) if x is Dictionary else str(x))}
			pairs.append(rec)
	DirAccess.remove_absolute(ProjectSettings.globalize_path(probe_path))
	var out := {"header": Lib.header("enhancement_bearer", {"format": "w40k-enhancement-bearer-goldens", "format_version": 1}),
		"army_files": ARMY_FILES, "pool": pool, "units": units_src, "enhancements": enhs, "pairs": pairs}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	var refused := pairs.filter(func(x): return str(x.get("problem", "")) != "").size()
	print("[BearerGoldens] wrote %s (%d enhancements, %d pairs, %d refused)" % [_out_path, enhs.size(), pairs.size(), refused])
	return 0

## The bearer verdict the load-time validator applies (OrkEnhancements11e.validate_army for an army it
## owns, else EnhancementRules11e.validate_army): "" = accepted, else the reason.
func _bearer_problem(e: Dictionary, army: Dictionary, u: Dictionary) -> String:
	if OE.owns_army_validation(army):
		var rec: Dictionary = OE.record(e.detachment, e.name)
		if rec.is_empty():
			return "record not found"
		var kws: Array = OE._unit_kw_set(u)
		if "EPIC HERO" in kws:
			return "EPIC HERO"
		if not bool(rec.get("upgrade_tag", false)) and not "CHARACTER" in kws:
			return "only CHARACTER units (not an Upgrade)"
		return OE.bearer_problem(rec, u)
	var r: Dictionary = ER.find_enhancement(e.detachment, e.name)
	return ER.bearer_problem(r, u, ER.is_upgrade(r) if not r.is_empty() else false)
