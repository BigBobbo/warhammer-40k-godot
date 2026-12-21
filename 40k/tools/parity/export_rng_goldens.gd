extends SceneTree
## Phase 0 spike (b): exports reference values from Godot's RandomNumberGenerator
## (PCG32) and hash() so the web engine can reproduce them bit-exactly.
## See .llm/web-migration-plan.md §3 and web/packages/engine/src/rng/.
##
## Usage (from the repo root):
##   godot --headless --path 40k --script res://tools/parity/export_rng_goldens.gd -- <out.json>
## Default output: user://rng_goldens.json

const SEEDS := [0, 1, 2, 42, 1234, 99999, 2147483647, 4294967295, 4294967296,
	1234567890123, 4611686018427387904, 9223372036854775807, -1, -7, -9223372036854775807]

func _rng(seed_value: int) -> RandomNumberGenerator:
	var r := RandomNumberGenerator.new()
	r.seed = seed_value
	return r

func _initialize() -> void:
	var out_path := "user://rng_goldens.json"
	var args := OS.get_cmdline_user_args()
	if args.size() > 0:
		out_path = args[0]

	var per_seed := []
	for s in SEEDS:
		var row := {"seed": str(s)}
		var r := _rng(s)
		var a := []
		for i in 20:
			a.append(r.randi())
		row["randi"] = a

		r = _rng(s)
		a = []
		for i in 30:
			a.append(r.randi_range(1, 6))
		row["d6"] = a

		r = _rng(s)
		var ranges := [[1, 3], [0, 99], [-5, 5], [10, 1], [1, 8], [1, 2], [0, 0], [7, 7], [1, 1000000], [-100, -90], [0, 2147483646]]
		a = []
		for rg in ranges:
			for i in 3:
				a.append([rg[0], rg[1], r.randi_range(rg[0], rg[1])])
		row["ranges"] = a

		r = _rng(s)
		a = []
		for i in 20:
			a.append(r.randf())
		row["randf"] = a

		r = _rng(s)
		var franges := [[0.0, 1.5], [-2.5, 7.25], [0.1, 0.2], [100.0, -100.0], [0.0, 0.0]]
		a = []
		for fr in franges:
			for i in 3:
				a.append([fr[0], fr[1], r.randf_range(fr[0], fr[1])])
		row["franges"] = a

		# Interleaved calls share one stream: order of draws must match.
		r = _rng(s)
		a = []
		for i in 10:
			a.append(r.randi_range(1, 6))
			a.append(r.randf())
			a.append(r.randi())
			a.append(r.randf_range(-1.0, 1.0))
		row["mixed"] = a
		per_seed.append(row)

	# Bulk d6 sample: seeds 0..199, 5 rolls each = 1,000 rolls
	# (the shape RulesEngine.RNGService.roll_d6 produces for one action).
	var bulk := []
	for s in 200:
		var r := _rng(s)
		var rolls := []
		for i in 5:
			rolls.append(r.randi_range(1, 6))
		bulk.append(rolls)

	# hash(): used for seeding in SecondaryMissionManager (hash([seed, player, "secondary_deck"])),
	# AIDecisionMaker (hash("%d|%d|%s")), RNGService test mode (hash([seed, counter])), TerrainVisual (hash(id)).
	var hashes := []
	var samples := [
		0, 1, -1, 42, 2147483647, 4294967296, -9223372036854775807,
		"", "a", "secondary_deck", "1|2|{}", "Ørk ☠ Waaagh!", "terrain_ruin_03",
		[], [0], [1, 2], [12345, 1, "secondary_deck"], [12345, 2, "secondary_deck"],
		[7, 1], [[1, 2], "x"], ["a", ["b", ["c"]]], [-1, "neg"],
		true, false, 1.5, -0.25, 0.0, [1.5, 2],
	]
	for v in samples:
		# "str" keeps int64 values exact (JSON numbers lose precision past 2^53 in JS).
		hashes.append({"value": v, "type": type_string(typeof(v)), "str": str(v), "hash": hash(v)})
	# Strings built the way AIDecisionMaker builds its seed string.
	var snap := {"units": {"U_A": {"x": 1}}}
	var ai_str := "%d|%d|%s" % [3, 1, JSON.stringify(snap.get("units", {}))]
	hashes.append({"value": ai_str, "type": "String", "hash": hash(ai_str)})

	var data := {
		"format": "w40k-rng-goldens",
		"version": 1,
		"godot_version": Engine.get_version_info().get("string", ""),
		"note": "seeds are strings (int64); randf/randf_range values are float32 widened to double",
		"per_seed": per_seed,
		"bulk_d6_seeds_0_199": bulk,
		"hashes": hashes,
	}
	var f := FileAccess.open(out_path, FileAccess.WRITE)
	if f == null:
		push_error("export_rng_goldens: cannot open %s" % out_path)
		quit(1)
		return
	f.store_string(JSON.stringify(data, "", true, true))
	f.close()
	print("export_rng_goldens: wrote %s" % ProjectSettings.globalize_path(out_path))
	quit(0)
