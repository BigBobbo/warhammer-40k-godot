extends SceneTree
## Phase 1 geometry parity — ADVERSARIAL FUZZ oracle (second exporter).
## Same groups and case schema as export_geometry_goldens.gd, but different
## seeds and deliberately nasty input distributions: huge / tiny / negative /
## subnormal coordinates, float32 grid stress (|x| > 2^24), degenerate polygons
## (0-2 points, collinear, duplicate and closing vertices, bow-ties, slivers),
## zero-length segments, ovals / rects at 0 / 45 / 90 / 179.9 degrees (and
## deg_to_rad vs PI/4 variants), overlapping and coincident bases, models
## exactly on zone / objective / terrain boundaries, sight lines through
## polygon vertices and along edges, rays through polygon vertices, edge-
## nudges around CMP_EPSILON, a nastier synthetic terrain layout and a
## different real 11e layout.
## Spec: .llm/geometry-port-spec.md   Plan: .llm/web-migration-plan.md §3, §4 Phase 1.4
##
## Usage (from the repo root):
##   godot --headless --path 40k --script res://tools/parity/export_geometry_fuzz.gd -- [out.json]
## Default output: <repo>/web/packages/engine/test/fixtures/godot-geometry-fuzz.json
## Consumer: web/packages/engine/test/geometry-fuzz.test.ts
##
## Encoding conventions are identical to export_geometry_goldens.gd (px, radians,
## mm; 17-significant-digit doubles; "f64:<hex>" below 1e-14; Infinity/NaN strings).
## Unlike the golden exporter, _use_features() hands TerrainManager a COPY of the
## layout array, so reloading the real layout can never overwrite the synthetic
## layout (the golden exporter's cover-group defect, spec §8).

const PX := 40.0
const REAL_LAYOUT := "purge_the_foe_vs_purge_the_foe_3"
const CIRC_MM := [1, 2, 25, 28, 32, 40, 63, 100, 170, 250, 1000]
const OVAL_DIMS := [[60, 35], [35, 60], [500, 20], [20, 500], [100, 100], [170, 105], [61, 60], [1000, 999], [3, 1], [90, 52], [120.5, 92.25]]
const RECT_DIMS := [[100, 60], [60, 100], [500, 10], [10, 500], [100, 100], [1, 1], [220, 110], [180, 100], [33.3, 77.7]]
const GAPS_IN := [0.0, 1e-7, 1e-5, 0.0001, 0.001, 0.025, 0.05, 1.0, 1.9999, 2.0, 2.0001, 2.05, 2.0500001, 3.0, 3.78740157, 5.0, 6.0, 8.0, 9.0, 9.05, 12.0, 24.0]

var M      # Measurement autoload
var TM     # TerrainManager autoload
var ELOS   # EnhancedLineOfSight autoload (static funcs)
var MM     # MissionManager autoload
var RE     # RulesEngine autoload
var SS     # SettingsService autoload
var DZD    # DeploymentZoneData script
var GS     # GameState autoload

var ROTS: Array = []
var _mid := 0
var _fcount := 0
var _f64_check: Array = []
var _real_features: Array = []
var _synth_features: Array = []
var _layouts_out: Dictionary = {}
var _groups: Dictionary = {}

# ───────────────────────────────────────────────────────────── helpers ──

## Optional stress mode: `-- out.json <scale> <seed_offset>` multiplies every
## group's random case count by <scale> and shifts every seed by <seed_offset>
## (the committed fixture uses the defaults 1 and 0).
var _scale := 1
var _seed_off := 0

func _n(count: int) -> int:
	return count * _scale

func _rng(seed_value: int) -> RandomNumberGenerator:
	var r := RandomNumberGenerator.new()
	r.seed = seed_value + _seed_off
	return r

func _pick(rng: RandomNumberGenerator, arr: Array):
	return arr[rng.randi_range(0, arr.size() - 1)]

func _init_rots() -> void:
	ROTS = [0.0, PI / 4.0, deg_to_rad(45.0), PI / 2.0, deg_to_rad(90.0), deg_to_rad(179.9), PI, -PI,
		TAU, 1e-7, -1e-7, deg_to_rad(-179.9), 100.0 * PI, 3.0 * PI / 2.0, deg_to_rad(0.1), -PI / 2.0, deg_to_rad(135.0), 1e6]

func _rand_rot(rng: RandomNumberGenerator) -> float:
	if rng.randf() < 0.25:
		return rng.randf_range(-TAU, TAU)
	return _pick(rng, ROTS)

func _board_pos(rng: RandomNumberGenerator) -> Vector2:
	var p := Vector2(rng.randf_range(0, 1760), rng.randf_range(0, 2400))
	var k := rng.randi_range(0, 3)
	if k == 0:
		p = p.round()
	elif k == 1:
		p = (p * 4.0).round() / 4.0
	return p

## Nasty positions: board, huge, tiny, axis / origin, negative, >2^24 grid,
## subnormal, exact board edges, near-integer, float32-overflow extremes.
func _npos(rng: RandomNumberGenerator) -> Vector2:
	var k := rng.randi_range(0, 14)
	match k:
		0, 1, 2, 3:
			return _board_pos(rng)
		4:
			return Vector2(rng.randf_range(-1e7, 1e7), rng.randf_range(-1e7, 1e7))
		5:
			return Vector2(rng.randf_range(-1e-3, 1e-3), rng.randf_range(-1e-3, 1e-3))
		6:
			var t: int = rng.randi_range(0, 2)
			if t == 0:
				return Vector2.ZERO
			return Vector2(0.0, rng.randf_range(-500, 500)) if t == 1 else Vector2(rng.randf_range(-500, 500), 0.0)
		7:
			return Vector2(rng.randf_range(-2000, 0), rng.randf_range(-2000, 0))
		8:
			return Vector2(16777216.0 + rng.randi_range(-4, 4), 33554432.0 + rng.randi_range(-4, 4) * 1.5)
		9:
			return Vector2(rng.randf() * 1e-39, -rng.randf() * 1e-42)
		10:
			return Vector2(_pick(rng, [0.0, 1760.0]), rng.randf_range(0, 2400)) if rng.randf() < 0.5 else Vector2(rng.randf_range(0, 1760), _pick(rng, [0.0, 2400.0]))
		11:
			return _board_pos(rng).round() + Vector2(_pick(rng, [1e-4, -1e-4, 1e-6, 0.5]), _pick(rng, [0.0, 1e-5, -1e-5]))
		12:
			return Vector2(rng.randf_range(1e5, 1e6), -rng.randf_range(1e5, 1e6))
		13:
			# extreme: float32 overflow territory (differences become +-INF, then NaN);
			# 1e39 does not fit a float32 at all, so that component IS +-INF
			return Vector2(_pick(rng, [1e20, -1e20, 1e30, 3.4e38, -3.4e38, 1e39, -1e39]), _pick(rng, [0.0, 1e30, -3.4e38, 100.0, 1e39]))
		_:
			return _board_pos(rng)

func _make_model(bt: String, size, pos: Vector2, rot: float) -> Dictionary:
	var m := {"id": "f%d" % _mid, "base_type": bt}
	_mid += 1
	if bt == "circular" or not (bt in ["oval", "rectangular"]):
		m["base_mm"] = size
		m["base_dimensions"] = {}
	elif size is Array and size.size() == 2:
		m["base_mm"] = int(size[0])
		m["base_dimensions"] = {"length": float(size[0]), "width": float(size[1])}
	elif size is Dictionary:
		m["base_mm"] = 90
		m["base_dimensions"] = size
	else:
		m["base_mm"] = size
		m["base_dimensions"] = {}
	m["position"] = pos
	m["rotation"] = rot
	return m

func _rand_size(rng: RandomNumberGenerator, bt: String):
	match bt:
		"circular":
			var r := rng.randf()
			if r < 0.75:
				return _pick(rng, CIRC_MM)
			if r < 0.9:
				return _pick(rng, [32.7, 0.9, 40.5, 25.999])   # float base_mm (truncated by base_radius_px)
			return _pick(rng, [0, 32])
		"oval", "rectangular":
			var r2 := rng.randf()
			if r2 < 0.8:
				return _pick(rng, OVAL_DIMS if bt == "oval" else RECT_DIMS)
			if r2 < 0.87:
				return _pick(rng, [60, 90, 120, 32.5])          # no base_dimensions -> base_mm, base_mm*0.6
			if r2 < 0.9:
				return _pick(rng, [[0, 50], [50, 0], [0, 0]])   # zero axis: Inf / NaN paths
			return _pick(rng, [{"length": 150.0}, {"width": 40.0}, {"length": 80.0, "width": 80.0}])
	return 32

func _rand_model(rng: RandomNumberGenerator, bt: String = "", pos = null) -> Dictionary:
	if bt == "":
		bt = _pick(rng, ["circular", "circular", "oval", "oval", "rectangular", "rectangular"])
	var p: Vector2 = pos if pos != null else _npos(rng)
	var rot := 0.0 if (bt == "circular" and rng.randf() < 0.5) else _rand_rot(rng)
	var m := _make_model(bt, _rand_size(rng, bt), p, rot)
	# data-plumbing edge cases: keys absent from the model dict (defaults apply)
	var k := rng.randf()
	if k < 0.03:
		m.erase("rotation")
	elif k < 0.05:
		m.erase("id")
	elif k < 0.07 and bt == "circular":
		m.erase("base_mm")
	elif k < 0.09 and bt == "circular":
		m.erase("base_type")   # legacy model: circular from base_mm
	return m

## Same, but positions restricted to the board (terrain-relative groups).
func _board_model(rng: RandomNumberGenerator, bt: String = "", pos = null) -> Dictionary:
	return _rand_model(rng, bt, pos if pos != null else _board_pos(rng))

func _dir(angle: float) -> Vector2:
	return Vector2(cos(angle), sin(angle))

func _place_at_gap(a: Dictionary, b: Dictionary, gap_in: float, angle: float) -> void:
	var target := gap_in * PX
	var d := _dir(angle)
	var c0: float = M.base_extent_px(a) + M.base_extent_px(b) + target
	var c1 := c0 - 10.0
	b["position"] = a.position + d * c0
	var f0: float = M.model_to_model_distance_px(a, b) - target
	b["position"] = a.position + d * c1
	var f1: float = M.model_to_model_distance_px(a, b) - target
	for i in _n(30):
		if absf(f1) < 1e-5 or absf(f1 - f0) < 1e-9:
			break
		var c2 := c1 - f1 * (c1 - c0) / (f1 - f0)
		c0 = c1
		f0 = f1
		c1 = maxf(c2, 0.0)
		b["position"] = a.position + d * c1
		f1 = M.model_to_model_distance_px(a, b) - target

func _rect_poly(center: Vector2, half: Vector2, rot: float) -> PackedVector2Array:
	var poly := PackedVector2Array()
	for c in [Vector2(-half.x, -half.y), Vector2(half.x, -half.y), Vector2(half.x, half.y), Vector2(-half.x, half.y)]:
		poly.append(center + c.rotated(rot))
	return poly

func _star_poly(rng: RandomNumberGenerator, center: Vector2, rmin: float, rmax: float, n: int) -> PackedVector2Array:
	var poly := PackedVector2Array()
	for i in n:
		var a := TAU * i / n + rng.randf_range(-0.1, 0.1)
		poly.append(center + _dir(a) * (rmax if i % 2 == 0 else rmin))
	return poly

## Nasty polygons. Returns {"kind", "poly"}.
func _npoly(rng: RandomNumberGenerator, center: Vector2) -> Dictionary:
	var k := rng.randi_range(0, 16)
	var poly := PackedVector2Array()
	var kind := ""
	match k:
		0:
			kind = "rect"
			poly = _rect_poly(center, Vector2(rng.randi_range(1, 400), rng.randi_range(1, 400)), 0.0)
		1:
			kind = "rot_rect"
			poly = _rect_poly(center, Vector2(rng.randf_range(5, 400), rng.randf_range(5, 400)), _rand_rot(rng))
		2:
			kind = "star"
			poly = _star_poly(rng, center, rng.randf_range(10, 100), rng.randf_range(120, 400), 2 * rng.randi_range(3, 7))
		3:
			kind = "degenerate"
			var n := rng.randi_range(0, 2)
			for i in n:
				poly.append(center + Vector2(rng.randf_range(-50, 50), rng.randf_range(-50, 50)))
		4:
			kind = "collinear"
			var d := _dir(_pick(rng, [0.0, PI / 2.0, PI / 4.0, rng.randf_range(-PI, PI)]))
			for i in rng.randi_range(3, 6):
				poly.append(center + d * rng.randf_range(-200, 200))
		5:
			kind = "dup_vertices"
			var base := _rect_poly(center, Vector2(rng.randf_range(20, 300), rng.randf_range(20, 300)), _rand_rot(rng))
			for v in base:
				poly.append(v)
				if rng.randf() < 0.6:
					poly.append(v)
		6:
			kind = "closed_repeat"
			poly = _rect_poly(center, Vector2(rng.randf_range(20, 300), rng.randf_range(20, 300)), _rand_rot(rng))
			poly.append(poly[0])
		7:
			kind = "bowtie"
			var h := Vector2(rng.randf_range(20, 300), rng.randf_range(20, 300))
			poly = PackedVector2Array([center - h, center + Vector2(h.x, -h.y), center - Vector2(h.x, -h.y), center + h])
		8:
			kind = "sliver"
			var w: float = _pick(rng, [1e-3, 1e-5, 0.1])
			poly = _rect_poly(center, Vector2(rng.randf_range(50, 400), w), _rand_rot(rng))
		9:
			kind = "huge"
			poly = _rect_poly(center, Vector2(rng.randf_range(1e5, 1e7), rng.randf_range(1e5, 1e7)), _pick(rng, [0.0, 0.3]))
		10:
			kind = "tiny"
			poly = _rect_poly(center, Vector2(rng.randf_range(1e-3, 0.05), rng.randf_range(1e-3, 0.05)), _rand_rot(rng))
		11:
			kind = "origin"
			var s := rng.randf_range(5, 300)
			poly = _pick(rng, [
				PackedVector2Array([Vector2.ZERO, Vector2(s, 0), Vector2(0, s)]),
				PackedVector2Array([Vector2(-s, -s), Vector2(s, -s), Vector2(s, s), Vector2(-s, s)]),
				PackedVector2Array([Vector2(-s, 0), Vector2(0, -s), Vector2(s, 0), Vector2(0, s)]),
			])
		12:
			kind = "cw"
			poly = _rect_poly(center, Vector2(rng.randf_range(20, 300), rng.randf_range(20, 300)), _rand_rot(rng))
			poly.reverse()
		13:
			kind = "real"
			poly = _pick(rng, _real_features).polygon
		14:
			kind = "concave_notch"
			var s2 := rng.randf_range(40, 300)
			poly = PackedVector2Array([center + Vector2(-s2, -s2), center + Vector2(s2, -s2), center + Vector2(s2, s2), center + Vector2(0, 0), center + Vector2(-s2, s2)])
		15:
			kind = "far_board"
			poly = _rect_poly(center + Vector2(1e6, -1e6), Vector2(rng.randf_range(20, 300), rng.randf_range(20, 300)), _rand_rot(rng))
		_:
			kind = "triangle_axis"
			var s3 := rng.randf_range(10, 300)
			poly = PackedVector2Array([center, center + Vector2(s3, 0), center + Vector2(s3, s3)])
	return {"kind": kind, "poly": poly}

## The far point Godot's is_point_in_polygon casts its ray to (float32).
func _ray_far(poly: PackedVector2Array) -> Vector2:
	var further := Vector2(-1e20, -1e20)
	var opposite := Vector2(1e20, 1e20)
	for v in poly:
		further = further.max(v)
		opposite = opposite.min(v)
	return further + (further - opposite) * Vector2(1.221313, 1.512312)

## Points near a polygon (any size): vertices, exact edge points, edge
## extensions, CMP_EPSILON nudges, rays through vertices, centroid, random.
func _npoint_near(rng: RandomNumberGenerator, poly: PackedVector2Array) -> Dictionary:
	var n := poly.size()
	if n == 0:
		return {"kind": "empty_poly", "p": _npos(rng)}
	var i := rng.randi_range(0, n - 1)
	var a := poly[i]
	var b := poly[(i + 1) % n]
	var kind: String = _pick(rng, ["vertex", "vertex", "edge_mid", "edge_t", "edge_ext", "nudge_in", "nudge_out", "ray_through_vertex", "centroid", "random", "same_y_vertex"])
	var p := Vector2.ZERO
	match kind:
		"vertex":
			p = a
		"edge_mid":
			p = (a + b) * 0.5
		"edge_t":
			p = a.lerp(b, _pick(rng, [rng.randf(), 0.25, 0.5, 1e-7, 0.9999999]))
		"edge_ext":
			p = a.lerp(b, _pick(rng, [-0.5, 1.5, -1e-6, 1.000001, 2.0]))
		"nudge_in", "nudge_out":
			var e := a.lerp(b, rng.randf())
			var nrm := Vector2(-(b - a).y, (b - a).x).normalized()
			var eps: float = _pick(rng, [1e-7, 1e-6, 1e-5, 2e-5, 1e-4, 1e-3])
			p = e + nrm * eps * (1.0 if kind == "nudge_in" else -1.0)
		"ray_through_vertex":
			if n >= 3:
				var far := _ray_far(poly)
				p = a + (a - far) * _pick(rng, [1e-4, 1e-3, 0.01, 0.1])
			else:
				p = a
		"centroid":
			p = _poly_center(poly)
		"same_y_vertex":
			p = Vector2(a.x + rng.randf_range(-100, 100), a.y)
		_:
			var mn := poly[0]
			var mx := poly[0]
			for v in poly:
				mn = mn.min(v)
				mx = mx.max(v)
			var pad := (mx - mn) * 0.25 + Vector2(10, 10)
			p = Vector2(rng.randf_range(mn.x - pad.x, mx.x + pad.x), rng.randf_range(mn.y - pad.y, mx.y + pad.y))
	return {"kind": kind, "p": p}

func _poly_center(poly) -> Vector2:
	var s := Vector2.ZERO
	for v in poly:
		s += v
	return s / float(maxi(1, poly.size()))

func _sorted_keys(d: Dictionary) -> Array:
	var k := d.keys()
	k.sort()
	return k

# ── encoding (lossless doubles, Vector2 -> [x, y]) ───────────────────────

## Floats are replaced by "@@F<n>@@" placeholders during encoding and spliced
## back as raw numeric text after JSON.stringify, because JSON.stringify (even
## with full_precision) prints only ~15 significant digits for some values.
## _numtext uses String.num -> glibc "%.<d>lf" (exactly rounded) with 17
## significant digits, which always round-trips a double. Magnitudes below
## 1e-14 (where 32 decimals would not give 17 digits) are written as the string
## "f64:<16 hex digits, little-endian IEEE-754 bytes>".
var _ftext := PackedStringArray()
var _sampling := true

func _numtext(x: float) -> String:
	if x == 0.0:
		# keep the sign of zero (the golden exporter writes -0.0 as "0.0"; atan2 and
		# Vector2.angle() distinguish them)
		return "-0.0" if PackedFloat64Array([x]).to_byte_array()[7] == 0x80 else "0.0"
	var ax := absf(x)
	if ax < 1e-14:
		return "\"f64:%s\"" % PackedFloat64Array([x]).to_byte_array().hex_encode()
	# exact decimal exponent, then 17 significant digits (enough to round-trip a double)
	var e := int(floor(log(ax) / log(10.0)))
	if pow(10.0, e) > ax:
		e -= 1
	elif pow(10.0, e + 1) <= ax:
		e += 1
	var d := clampi(16 - e, 1, 32)
	return String.num(x, d)

func _f(x: float):
	if is_nan(x):
		return "NaN"
	if is_inf(x):
		return "Infinity" if x > 0.0 else "-Infinity"
	_fcount += 1
	if _sampling and _f64_check.size() < 4000 and (_fcount % 89 == 0 or (x != 0.0 and absf(x) < 1e-3) or absf(x) > 1e5):
		_f64_check.append([x, PackedFloat64Array([x]).to_byte_array().hex_encode()])
	_ftext.append(_numtext(x))
	return "@@F%d@@" % (_ftext.size() - 1)

func _splice_numbers(text: String) -> String:
	var parts := text.split("\"@@F")
	var out := PackedStringArray()
	out.append(parts[0])
	for i in range(1, parts.size()):
		var part: String = parts[i]
		var end := part.find("@@\"")
		out.append(_ftext[int(part.substr(0, end))])
		out.append(part.substr(end + 3))
	return "".join(out)

func _enc(v):
	match typeof(v):
		TYPE_FLOAT:
			return _f(v)
		TYPE_VECTOR2:
			return [_f(v.x), _f(v.y)]
		TYPE_PACKED_VECTOR2_ARRAY:
			var a := []
			for p in v:
				a.append([_f(p.x), _f(p.y)])
			return a
		TYPE_RECT2:
			return [_f(v.position.x), _f(v.position.y), _f(v.size.x), _f(v.size.y)]
		TYPE_ARRAY:
			var a := []
			for e in v:
				a.append(_enc(e))
			return a
		TYPE_DICTIONARY:
			var d := {}
			for k in v:
				if str(k) == "base_dimensions" and v[k] is Dictionary and v[k].is_empty():
					continue   # models: an absent base_dimensions == {} for create_base_shape
				d[str(k)] = _enc(v[k])
			return d
		TYPE_OBJECT:
			return str(v)
		_:
			return v

func _group(name: String, godot_ref: String, seed_value: int, cases: Array, notes: String = "") -> void:
	var g := {"godot": godot_ref, "seed": seed_value, "count": cases.size(), "cases": cases}
	if notes != "":
		g["notes"] = notes
	_groups[name] = g
	print("[geometry-fuzz] %-58s %5d cases" % [name, cases.size()])

func _layout_dump(features: Array) -> Array:
	var gm: Dictionary = TM.build_area_group_map(features)
	var out := []
	for p in features:
		var d := {
			"id": str(p.get("id", "")),
			"type": str(p.get("type", "")),
			"polygon": p.get("polygon", PackedVector2Array()),
			"height_category": str(p.get("height_category", "")),
			"traits": p.get("traits", []),
			"can_move_through": p.get("can_move_through", {}),
		}
		for k in ["piece_class", "category", "height_inches", "link_group", "parent_area_id", "floor", "is_objective", "objective_role"]:
			if p.has(k):
				d[k] = p[k]
		var walls := []
		for w in p.get("walls", []):
			walls.append({"id": str(w.get("id", "")), "start": w.get("start", Vector2.ZERO), "end": w.get("end", Vector2.ZERO), "blocks_los": w.get("blocks_los", true), "blocks_movement": w.get("blocks_movement", {})})
		d["walls"] = walls
		d["derived"] = {
			"category_of": TM.category_of(p),
			"cover_type_of": TM.cover_type_of(p),
			"height_inches_of": TM.height_inches_of(p),
			"is_terrain_obscuring": TM.is_terrain_obscuring(p),
			"group_key": gm.get(str(p.get("id", "")), ""),
		}
		out.append(d)
	return out


func _use_features(features: Array) -> void:
	# A COPY: TerrainManager.load_terrain_layout() clears + refills terrain_features
	# in place, which would otherwise overwrite the array we hand it.
	TM.terrain_features = features.duplicate()

# ─────────────────────────────────────────────────────────── layouts ──

func _build_synthetic_layout() -> Array:
	# Nasty hand-made layout: degenerate / collinear / duplicate-vertex pieces, a
	# piece with a vertex at the board origin, nested and overlapping areas,
	# shared edges, link_group halves far apart, a parent chain deeper than the
	# resolver's depth limit, a dangling parent_area_id, height_inches exactly at
	# the 2" / 4" step-over limits, a sliver wall, a huge piece, mixed-case types.
	var f := []
	var mk = func(id: String, type: String, poly: PackedVector2Array, extra: Dictionary) -> Dictionary:
		var d := {"id": id, "type": type, "polygon": poly, "height_category": "tall", "position": _poly_center(poly),
			"size": Vector2.ZERO, "rotation": 0.0, "traits": [],
			"can_move_through": {"INFANTRY": true, "VEHICLE": false, "MONSTER": false}}
		for k in extra:
			d[k] = extra[k]
		return d
	# origin-corner dense legacy ruin (vertex exactly at (0,0): truthiness quirk)
	f.append(mk.call("origin_ruin", "ruins", PackedVector2Array([Vector2(0, 0), Vector2(240, 0), Vector2(240, 160), Vector2(0, 160)]), {"traits": ["obscuring"]}))
	# outer dense area with a nested light area and a feature exactly sharing an edge
	f.append(mk.call("outer_A", "ruins", _rect_poly(Vector2(900, 600), Vector2(300, 220), 0.0), {"piece_class": "area", "category": "dense", "height_inches": 5.0, "traits": ["difficult_ground"]}))
	f.append(mk.call("inner_B", "ruins", _rect_poly(Vector2(900, 600), Vector2(100, 80), 0.0), {"piece_class": "area", "category": "light", "height_inches": 0.0}))
	f.append(mk.call("edge_wall", "ruins", PackedVector2Array([Vector2(600, 380), Vector2(1200, 380), Vector2(1200, 390), Vector2(600, 390)]), {"piece_class": "feature", "category": "dense", "height_inches": 2.0, "parent_area_id": "outer_A"}))
	f.append(mk.call("wall_4in", "ruins", _rect_poly(Vector2(800, 700), Vector2(80, 5), PI / 4.0), {"piece_class": "feature", "category": "dense", "height_inches": 4.0, "parent_area_id": "outer_A"}))
	f.append(mk.call("wall_4in_plus", "ruins", _rect_poly(Vector2(1000, 700), Vector2(80, 5), deg_to_rad(179.9)), {"piece_class": "feature", "category": "dense", "height_inches": 4.0000001, "parent_area_id": "outer_A"}))
	f.append(mk.call("sliver_wall", "container", _rect_poly(Vector2(900, 900), Vector2(150, 0.001), deg_to_rad(45.0)), {"piece_class": "feature", "category": "dense", "height_inches": 6.0}))
	# degenerate pieces (must never crash or match)
	f.append(mk.call("two_point", "ruins", PackedVector2Array([Vector2(300, 1000), Vector2(500, 1000)]), {"traits": ["difficult_ground"]}))
	f.append(mk.call("empty_poly", "ruins", PackedVector2Array(), {}))
	f.append(mk.call("collinear_piece", "woods", PackedVector2Array([Vector2(300, 1100), Vector2(400, 1100), Vector2(500, 1100), Vector2(350, 1100)]), {}))
	# duplicate + closing vertices
	var dupe := PackedVector2Array([Vector2(1300, 1000), Vector2(1300, 1000), Vector2(1600, 1000), Vector2(1600, 1300), Vector2(1600, 1300), Vector2(1300, 1300), Vector2(1300, 1000)])
	f.append(mk.call("dupe_area", "ruins", dupe, {"piece_class": "area", "category": "light", "height_inches": 0.0, "traits": ["difficult_ground"]}))
	# bow-tie (self-intersecting) dense feature
	f.append(mk.call("bowtie", "building", PackedVector2Array([Vector2(300, 1400), Vector2(600, 1700), Vector2(600, 1400), Vector2(300, 1700)]), {"piece_class": "feature", "category": "dense", "height_inches": 3.0}))
	# link_group halves FAR apart + a link_group piece that is also parented
	f.append(mk.call("lg_west", "ruins", _rect_poly(Vector2(150, 2000), Vector2(100, 100), 0.0), {"piece_class": "area", "category": "dense", "height_inches": 5.0, "link_group": "Far"}))
	f.append(mk.call("lg_east", "ruins", _rect_poly(Vector2(1600, 2000), Vector2(100, 100), deg_to_rad(90.0)), {"piece_class": "area", "category": "dense", "height_inches": 5.0, "link_group": "Far", "parent_area_id": "outer_A"}))
	# parent chain deeper than the depth-4 resolver limit, plus a dangling parent
	f.append(mk.call("chain_0", "ruins", _rect_poly(Vector2(900, 1500), Vector2(200, 150), 0.0), {"piece_class": "area", "category": "dense", "height_inches": 5.0}))
	for d in range(1, 7):
		f.append(mk.call("chain_%d" % d, "ruins", _rect_poly(Vector2(900 + d * 10, 1500), Vector2(20, 20), 0.0), {"piece_class": "feature", "category": "dense", "height_inches": 2.5, "parent_area_id": "chain_%d" % (d - 1)}))
	f.append(mk.call("orphan", "ruins", _rect_poly(Vector2(1200, 1500), Vector2(30, 30), 0.0), {"piece_class": "feature", "category": "dense", "height_inches": 3.0, "parent_area_id": "missing_area"}))
	# unknown explicit category (falls back to type), mixed-case type, exposed crater
	f.append(mk.call("weird_cat", "Ruins", _rect_poly(Vector2(400, 2250), Vector2(60, 60), 0.0), {"category": "heavy", "height_category": "medium"}))
	f.append(mk.call("crater", "crater", _star_poly(_rng(77), Vector2(1300, 2250), 30, 90, 10), {"height_category": "low", "traits": ["difficult_ground"]}))
	# barricades: one touching the origin-adjacent ruin, one crossing x == 0
	f.append(mk.call("barricade_edge", "barricade", PackedVector2Array([Vector2(240, 0), Vector2(400, 0), Vector2(400, 12), Vector2(240, 12)]), {"height_category": "low"}))
	f.append(mk.call("barricade_neg", "barricade", PackedVector2Array([Vector2(-40, 1200), Vector2(40, 1200), Vector2(40, 1210), Vector2(-40, 1210)]), {"height_category": "low"}))
	# huge low piece covering a corner far beyond the board
	f.append(mk.call("huge_exposed", "debris", _rect_poly(Vector2(-1e5, 3e5), Vector2(1e5, 2.999e5), 0.0), {"height_category": "low"}))
	# walls: zero-length, collinear-with-edge, and a dict-less wall on a low piece
	var lw = mk.call("walled", "statuary", _rect_poly(Vector2(1500, 600), Vector2(100, 100), 0.0), {"height_category": "low"})
	lw["walls"] = [
		{"id": "walled_zero", "start": Vector2(1500, 600), "end": Vector2(1500, 600), "type": "solid", "blocks_movement": {"INFANTRY": false, "VEHICLE": true, "MONSTER": true}, "blocks_los": true},
		{"id": "walled_edge", "start": Vector2(1400, 500), "end": Vector2(1600, 500), "type": "solid", "blocks_movement": {"INFANTRY": false, "VEHICLE": true, "MONSTER": true}, "blocks_los": true},
		{"id": "walled_diag", "start": Vector2(1400, 700), "end": Vector2(1600, 500), "type": "window", "blocks_movement": {"INFANTRY": false, "VEHICLE": true, "MONSTER": true}, "blocks_los": false},
	]
	f.append(lw)
	return f

# ──────────────────────────────────────────────────────────── groups ──

func g_vector2_distance() -> void:
	var s := 9101
	var rng := _rng(s)
	var cases := []
	for i in _n(300):
		var a := _npos(rng)
		var b: Vector2
		var r := rng.randf()
		if r < 0.25:
			b = a + _dir(_rand_rot(rng)) * (float(_pick(rng, GAPS_IN)) * PX)
		elif r < 0.35:
			b = a
		elif r < 0.45:
			b = -a
		else:
			b = _npos(rng)
		cases.append({"in": {"a": a, "b": b}, "out": {"distance_px": M.distance_px(a, b), "distance_inches": M.distance_inches(a, b), "distance_squared": a.distance_squared_to(b)}})
	_group("Vector2.distance_to (Measurement.distance_px/_inches)", "Measurement.gd:58,62", s, cases)

func g_polyline() -> void:
	var s := 9102
	var rng := _rng(s)
	var cases := []
	for i in _n(220):
		var n := rng.randi_range(0, 12)
		var pts := []
		var p := _npos(rng)
		for k in n:
			pts.append(p)
			var r := rng.randf()
			if r < 0.2:
				pass   # repeated point (zero-length segment)
			elif r < 0.3:
				p = -p
			else:
				p = p + _dir(_rand_rot(rng)) * _pick(rng, [0.0, 1e-6, 1.0, 300.0, 1e6])
		cases.append({"in": {"points": pts}, "out": {"px": M.distance_polyline_px(pts), "inches": M.distance_polyline_inches(pts)}})
	_group("Measurement.distance_polyline_px", "Measurement.gd:65,77", s, cases)

func g_base_radius() -> void:
	var s := 9103
	var cases := []
	for mm in [-5, -1, 0, 1, 7, 13, 25, 32, 33, 63, 127, 255, 1000, 4096, 65535, 1000000]:
		cases.append({"in": {"base_mm": mm}, "out": {"base_radius_px": M.base_radius_px(mm), "mm_to_px": M.mm_to_px(mm), "px_to_mm": M.px_to_mm(float(mm))}})
	for x in [0.999999, -0.5, -1.5, 32.0000001, 31.9999999, 1e6 + 0.5, 0.1, 99.99, 25.4, 12.7, 1e-300]:
		var mmf: float = x
		cases.append({"in": {"base_mm": mmf, "note": "float base_mm"}, "out": {"base_radius_px": M.base_radius_px(mmf), "mm_to_px": M.mm_to_px(mmf), "px_to_mm": M.px_to_mm(mmf)}})
	_group("Measurement.base_radius_px / mm_to_px / px_to_mm", "Measurement.gd:13-28", s, cases)

func g_base_extent_and_shape() -> void:
	var s := 9104
	var rng := _rng(s)
	var cases := []
	for i in _n(240):
		var m := _rand_model(rng)
		var shape = M.create_base_shape(m)
		cases.append({"in": {"model": m}, "out": {"type": shape.get_type(), "bounds": shape.get_bounds(), "base_extent_px": M.base_extent_px(m)}})
	for odd in [_make_model("hexagon", 40, Vector2(100, 100), 0.0), _make_model("", 25, Vector2.ZERO, 1.0), _make_model("OVAL", 60, Vector2(5, 5), 0.0), _make_model("oval", {"length": 0.0, "width": 50.0}, Vector2(1, 1), 0.0)]:
		var sh = M.create_base_shape(odd)
		cases.append({"in": {"model": odd}, "out": {"type": sh.get_type(), "bounds": sh.get_bounds(), "base_extent_px": M.base_extent_px(odd)}})
	_group("Measurement.create_base_shape + get_bounds + base_extent_px", "Measurement.gd:30, :91; bases/*.gd get_bounds", s, cases)

func g_contains_point() -> void:
	var s := 9105
	var rng := _rng(s)
	var cases := []
	for bt in ["circular", "oval", "rectangular"]:
		for i in _n(90):
			var m := _rand_model(rng, bt)
			var shape = M.create_base_shape(m)
			var b: Rect2 = shape.get_bounds()
			var ang: float = _pick(rng, [rng.randf_range(-PI, PI), 0.0, PI / 2.0, PI / 4.0, PI])
			var local: Vector2
			var kind: String = _pick(rng, ["boundary", "boundary", "scaled", "random", "center", "corner", "axis_end"])
			var hx := b.size.x / 2.0
			var hy := b.size.y / 2.0
			match kind:
				"boundary", "scaled":
					var k := 1.0
					if kind == "scaled":
						k = _pick(rng, [1.0 - 1e-7, 1.0 + 1e-7, 0.99999, 1.00001, 1e-6, 1e3])
					if bt == "rectangular":
						local = Vector2(hx * k, rng.randf_range(-hy, hy)) if rng.randf() < 0.5 else Vector2(rng.randf_range(-hx, hx), hy * k)
					else:
						local = Vector2(hx * cos(ang), hy * sin(ang)) * k
				"corner":
					local = Vector2(hx * _pick(rng, [-1.0, 1.0]), hy * _pick(rng, [-1.0, 1.0]))
				"axis_end":
					local = _pick(rng, [Vector2(hx, 0), Vector2(-hx, 0), Vector2(0, hy), Vector2(0, -hy)])
				"center":
					local = Vector2.ZERO
				_:
					local = Vector2(rng.randf_range(-b.size.x, b.size.x), rng.randf_range(-b.size.y, b.size.y))
			var world: Vector2 = shape.to_world_space(local, m.position, m.get("rotation", 0.0))
			cases.append({"in": {"model": m, "point": world, "kind": kind}, "out": shape.contains_point(world, m.position, m.get("rotation", 0.0))})
	_group("BaseShape.contains_point", "bases/*.gd contains_point", s, cases)

func g_closest_edge_point() -> void:
	var s := 9106
	var rng := _rng(s)
	var cases := []
	for bt in ["circular", "oval", "rectangular"]:
		for i in _n(90):
			var m := _rand_model(rng, bt)
			var shape = M.create_base_shape(m)
			var p: Vector2
			var kind: String = _pick(rng, ["outside", "inside", "center", "near_center", "snap_edge", "far", "axis", "diagonal", "huge_far"])
			match kind:
				"center":
					p = m.position
				"near_center":
					p = m.position + _dir(rng.randf_range(-PI, PI)) * float(_pick(rng, [0.0099, 0.01, 0.0101, 1e-6, 0.004]))
				"snap_edge":
					# local length just around the 0.01 px oval snap
					p = shape.to_world_space(Vector2(float(_pick(rng, [0.00999, 0.01, 0.01001])), 0.0), m.position, m.get("rotation", 0.0))
				"inside":
					p = m.position + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, 20.0)
				"far":
					p = m.position + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(400.0, 2000.0)
				"huge_far":
					p = m.position + _dir(rng.randf_range(-PI, PI)) * 1e7
				"axis":
					p = shape.to_world_space(_pick(rng, [Vector2(1, 0), Vector2(0, 1), Vector2(-1, 0), Vector2(0, -1)]) * rng.randf_range(0.0, 200.0), m.position, m.get("rotation", 0.0))
				"diagonal":
					p = shape.to_world_space(Vector2(1, 1) * float(_pick(rng, [5.0, 10.0, 50.0, 500.0])) * _pick(rng, [1.0, -1.0]), m.position, m.get("rotation", 0.0))
				_:
					p = m.position + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(20.0, 300.0)
			cases.append({"in": {"model": m, "point": p, "kind": kind}, "out": {"edge_point": shape.get_closest_edge_point(p, m.position, m.get("rotation", 0.0)), "model_edge_to_point_distance_px": M.model_edge_to_point_distance_px(m, p)}})
	_group("BaseShape.get_closest_edge_point (+ Measurement.model_edge_to_point_distance_px)", "bases/*.gd get_closest_edge_point; Measurement.gd:117", s, cases)

func g_edge_point() -> void:
	var s := 9134
	var rng := _rng(s)
	var cases := []
	for bt in ["circular", "oval", "rectangular"]:
		for i in _n(80):
			var m := _rand_model(rng, bt)
			var shape = M.create_base_shape(m)
			var reach: float = M.base_extent_px(m) * float(_pick(rng, [0.0, 0.5, 1.0, 1.5, 3.0, 1e4]))
			var ang: float = _pick(rng, [rng.randf_range(-PI, PI), 0.0, PI / 2.0, PI, PI / 4.0, m.get("rotation", 0.0)])
			var from: Vector2 = m.position
			var to: Vector2 = from + _dir(ang) * reach
			var kind := "centre_ray"
			var r := rng.randf()
			if r < 0.3:
				kind = "random"
				from = m.position + Vector2(rng.randf_range(-200, 200), rng.randf_range(-200, 200))
				to = from + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, 400.0)
			elif r < 0.4:
				kind = "zero"
				to = from
			elif r < 0.5:
				kind = "axis_parallel"
				# nearly parallel to a local axis: |den| around the 0.001 rect threshold
				var d := Vector2(1.0, float(_pick(rng, [0.0, 0.0009, 0.001, 0.0011, 1e-6])))
				from = shape.to_world_space(Vector2(0, 0.5 * M.base_extent_px(m) * rng.randf()), m.position, m.get("rotation", 0.0))
				to = from + d.rotated(m.get("rotation", 0.0)) * reach
			elif r < 0.6:
				kind = "outside_in"
				from = m.position + _dir(ang) * (M.base_extent_px(m) * 3.0 + 1.0)
				to = m.position
			cases.append({"in": {"model": m, "from": from, "to": to, "kind": kind}, "out": shape.get_edge_point(from, to, m.position, m.get("rotation", 0.0))})
	_group("BaseShape.get_edge_point", "bases/*.gd get_edge_point", s, cases)

func _pair_cases(rng: RandomNumberGenerator, per_combo: int, with_gaps: bool) -> Array:
	var out := []
	var types := ["circular", "oval", "rectangular"]
	for ta in types:
		for tb in types:
			for i in per_combo:
				var a := _rand_model(rng, ta)
				var b := _rand_model(rng, tb)
				var ang: float = rng.randf_range(-PI, PI) if rng.randf() < 0.5 else _pick(rng, [0.0, PI / 2.0, PI, -PI / 2.0, PI / 4.0, deg_to_rad(179.9), a.get("rotation", 0.0)])
				var mode := i % 4
				if with_gaps and mode <= 1:
					_place_at_gap(a, b, _pick(rng, GAPS_IN), ang)
				elif mode == 2:
					# coincident / nearly coincident centres
					b["position"] = a.position + _dir(ang) * float(_pick(rng, [0.0, 1e-6, 0.01, 1.0]))
				else:
					b["position"] = a.position + _dir(ang) * rng.randf_range(0.0, 600.0)
				out.append([a, b])
	return out

func g_models_overlap() -> void:
	var s := 9107
	var rng := _rng(s)
	var cases := []
	for pr in _pair_cases(rng, _n(26), true):
		cases.append({"in": {"a": pr[0], "b": pr[1]}, "out": {"overlap_ab": M.models_overlap(pr[0], pr[1]), "overlap_ba": M.models_overlap(pr[1], pr[0])}})
	for mm in [1, 25, 63, 1000]:
		for ang in [0.0, PI / 4.0, PI / 2.0]:
			var a := _make_model("circular", mm, Vector2(1e6, -3e5), 0.0)
			var b := _make_model("circular", mm, a.position + _dir(ang) * M.base_radius_px(mm) * 2.0, 0.0)
			cases.append({"in": {"a": a, "b": b, "kind": "touching_huge"}, "out": {"overlap_ab": M.models_overlap(a, b), "overlap_ba": M.models_overlap(b, a)}})
	_group("Measurement.models_overlap (BaseShape.overlaps_with, all 9 shape pairs)", "Measurement.gd:194; bases/*.gd overlaps_with", s, cases)

func g_model_distance() -> void:
	var s := 9108
	var rng := _rng(s)
	var cases := []
	for pr in _pair_cases(rng, _n(22), true):
		var a: Dictionary = pr[0]
		var b: Dictionary = pr[1]
		cases.append({"in": {"a": a, "b": b}, "out": {"px": M.model_to_model_distance_px(a, b), "inches": M.model_to_model_distance_inches(a, b), "px_ba": M.model_to_model_distance_px(b, a)}})
	# models whose position is missing / a dict
	var pa := _make_model("oval", [170, 105], Vector2(300, 300), PI / 4.0)
	var pb := _make_model("circular", 32, Vector2.ZERO, 0.0)
	pb.erase("position")
	cases.append({"in": {"a": pa, "b": pb, "kind": "missing_position"}, "out": {"px": M.model_to_model_distance_px(pa, pb), "inches": M.model_to_model_distance_inches(pa, pb), "px_ba": M.model_to_model_distance_px(pb, pa)}})
	_group("Measurement.model_to_model_distance_px / _inches", "Measurement.gd:132,175", s, cases)

func g_coherency_pair() -> void:
	var s := 9109
	var rng := _rng(s)
	var cases := []
	for i in _n(260):
		var a := _rand_model(rng)
		var b := _rand_model(rng)
		var g: float = _pick(rng, [2.0, 2.05, 2.0499999, 2.0500001, 2.049, 2.051, 0.0, 1e-6, 5.0])
		_place_at_gap(a, b, g, _rand_rot(rng))
		if rng.randf() < 0.5:
			a["elevation"] = float(_pick(rng, [0.0, -5.0, 3.0, 5.0, 1e6]))
			b["elevation"] = float(_pick(rng, [0.0, 5.05, 5.0500001, 5.0499999, 10.05, -0.05, 1e6 + 5.05]))
		cases.append({"in": {"a": a, "b": b}, "out": {"within": M.is_within_coherency(a, b), "horizontal_in": M.model_to_model_distance_inches(a, b), "vertical_in": M.model_vertical_distance_inches(a, b)}})
	_group("Measurement.is_within_coherency", "Measurement.gd:178,185", s, cases)

func g_engagement() -> void:
	var s := 9110
	var rng := _rng(s)
	var cases := []
	for i in _n(260):
		var a := _rand_model(rng)
		var b := _rand_model(rng)
		var g: float = _pick(rng, [0.0, 1.0, 1.0000001, 0.9999999, 2.0, 2.0000001, 1.9999999, 1e-6, 3.0])
		_place_at_gap(a, b, g, _rand_rot(rng))
		if rng.randf() < 0.3:
			a["elevation"] = float(_pick(rng, [0.0, 3.0, -2.0]))
			b["elevation"] = float(_pick(rng, [0.0, 5.0, 8.0, 8.0000001, 3.0]))
		var er: float = _pick(rng, [-1.0, -0.0, 0.0, 1e-9, 1.0, 2.0, 2.0000001, 1e6, -1e-9])
		var ed: int = _pick(rng, [11, 11, 10])
		GameConstants.edition = ed
		var res: bool = M.is_in_engagement_range_shape_aware(a, b, er)
		GameConstants.edition = 11
		cases.append({"in": {"a": a, "b": b, "er_inches": er, "edition": ed}, "out": {"in_er": res, "distance_px": M.model_to_model_distance_px(a, b)}})
	_group("Measurement.is_in_engagement_range_shape_aware", "Measurement.gd:362", s, cases)

func g_overlaps_wall() -> void:
	var s := 9111
	var rng := _rng(s)
	var cases := []
	for bt in ["circular", "oval", "rectangular"]:
		for i in _n(80):
			var m := _rand_model(rng, bt)
			var shape = M.create_base_shape(m)
			var ext: float = M.base_extent_px(m)
			var kind: String = _pick(rng, ["tangent", "through", "degenerate", "degenerate_edge", "far", "endpoint_inside", "corner_graze", "along_edge", "huge_wall"])
			var a: Vector2
			var b: Vector2
			match kind:
				"tangent":
					var ang := rng.randf_range(-PI, PI)
					var ep: Vector2 = shape.get_closest_edge_point(m.position + _dir(ang) * 500.0, m.position, m.get("rotation", 0.0))
					var t := Vector2(-sin(ang), cos(ang))
					var nudge: float = _pick(rng, [0.0, 1e-6, -1e-6, 1e-4, -1e-4])
					a = ep + _dir(ang) * nudge - t * 200.0
					b = ep + _dir(ang) * nudge + t * 200.0
				"through":
					a = m.position + _dir(rng.randf_range(-PI, PI)) * (ext + 50.0)
					b = 2.0 * m.position - a
				"degenerate":
					a = m.position + _dir(rng.randf_range(-PI, PI)) * ext * float(_pick(rng, [0.0, 0.5, 0.999, 1.0, 1.001, 1.5]))
					b = a
				"degenerate_edge":
					a = shape.get_closest_edge_point(m.position + _dir(rng.randf_range(-PI, PI)) * 500.0, m.position, m.get("rotation", 0.0))
					b = a
				"far":
					a = m.position + Vector2(ext + 100.0, -200.0)
					b = m.position + Vector2(ext + 100.0, 200.0)
				"endpoint_inside":
					a = m.position
					b = a + _dir(rng.randf_range(-PI, PI)) * 1e-3
				"corner_graze":
					var bb: Rect2 = shape.get_bounds()
					var c: Vector2 = shape.to_world_space(bb.position + bb.size, m.position, m.get("rotation", 0.0))
					var dd := _dir(m.get("rotation", 0.0) + PI / 4.0)
					a = c - dd.orthogonal() * 100.0
					b = c + dd.orthogonal() * 100.0
				"along_edge":
					var bb2: Rect2 = shape.get_bounds()
					var c1: Vector2 = shape.to_world_space(Vector2(bb2.position.x, bb2.position.y), m.position, m.get("rotation", 0.0))
					var c2: Vector2 = shape.to_world_space(Vector2(bb2.position.x + bb2.size.x, bb2.position.y), m.position, m.get("rotation", 0.0))
					a = c1.lerp(c2, -0.5)
					b = c1.lerp(c2, 1.5)
				_:
					a = m.position + Vector2(-1e7, rng.randf_range(-ext, ext))
					b = m.position + Vector2(1e7, rng.randf_range(-ext, ext))
			var wall := {"start": a, "end": b}
			cases.append({"in": {"model": m, "wall": wall, "kind": kind}, "out": M.model_overlaps_wall(m, wall)})
	_group("Measurement.model_overlaps_wall (BaseShape.overlaps_with_segment)", "Measurement.gd:267; bases/*.gd overlaps_with_segment", s, cases)

func g_outside_board() -> void:
	var s := 9112
	var rng := _rng(s)
	var cases := []
	var W: float = SS.get_board_width_px()
	var H: float = SS.get_board_height_px()
	for i in _n(260):
		var m := _rand_model(rng)
		var b: Rect2 = M.create_base_shape(m).get_bounds()
		var edge := rng.randi_range(0, 6)
		var nudge: float = _pick(rng, [0.0, 1e-7, -1e-7, 1e-4, -1e-4, 0.001, -0.001, 3e-5])
		var p := _board_pos(rng)
		match edge:
			0:
				p.x = -b.position.x + nudge
			1:
				p.y = -b.position.y + nudge
			2:
				p.x = W - (b.position.x + b.size.x) + nudge
			3:
				p.y = H - (b.position.y + b.size.y) + nudge
			4:
				p = Vector2(-b.position.x + nudge, H - (b.position.y + b.size.y) + nudge)
			5:
				p = _npos(rng)
		cases.append({"in": {"pos": p, "model": m}, "out": M.model_outside_board(p, m)})
	_group("Measurement.model_outside_board", "Measurement.gd:328", s, cases)

func g_point_to_line() -> void:
	var s := 9113
	var rng := _rng(s)
	var cases := []
	for i in _n(300):
		var a := _npos(rng)
		var b: Vector2
		var r := rng.randf()
		if r < 0.1:
			b = a
		elif r < 0.2:
			b = a + _dir(_rand_rot(rng)) * float(_pick(rng, [1e-20, 1e-6, 1e-3, 0.1]))
		else:
			b = a + _dir(_rand_rot(rng)) * rng.randf_range(0.0, 400.0)
		var kind: String = _pick(rng, ["random", "beyond_end", "before_start", "on_segment", "perp", "endpoint", "collinear_far"])
		var p: Vector2
		match kind:
			"beyond_end":
				p = b + (b - a) * rng.randf_range(0.0, 1.0)
			"before_start":
				p = a - (b - a) * rng.randf_range(0.0, 1.0)
			"on_segment":
				p = a.lerp(b, _pick(rng, [rng.randf(), 0.0, 1.0, 0.5]))
			"perp":
				var nrm := Vector2(-(b - a).y, (b - a).x).normalized()
				p = a.lerp(b, rng.randf()) + nrm * float(_pick(rng, [rng.randf_range(-100, 100), 1e-5, 20.0]))
			"endpoint":
				p = _pick(rng, [a, b])
			"collinear_far":
				p = a + (b - a) * 1e4
			_:
				p = _npos(rng)
		cases.append({"in": {"point": p, "a": a, "b": b, "kind": kind}, "out": M.point_to_line_distance(p, a, b)})
	# float32 overflow: line_vec / dot become INF, t = INF / INF = NaN (GDScript max(0, min(1, NaN)) == 1)
	var big := 3.4e38
	for tri in [[Vector2(0, 100), Vector2(big, 0), Vector2(-big, 0)], [Vector2(5, 5), Vector2(-big, big), Vector2(big, -big)],
			[Vector2(big, big), Vector2(-big, -big), Vector2(0, 0)], [Vector2(1e20, 0), Vector2(-1e20, 0), Vector2(1e20, 1)],
			[Vector2(0, 0), Vector2(big, 0), Vector2(big, 0)], [Vector2(-big, 0), Vector2(big, 0), Vector2(0, big)]]:
		cases.append({"in": {"point": tri[0], "a": tri[1], "b": tri[2], "kind": "overflow"}, "out": M.point_to_line_distance(tri[0], tri[1], tri[2])})
	_group("Measurement.point_to_line_distance", "Measurement.gd:379", s, cases)

func g_circle_wholly_in_polygon() -> void:
	var s := 9114
	var rng := _rng(s)
	var cases := []
	for i in _n(260):
		var c := _board_pos(rng)
		var np := _npoly(rng, c)
		var poly: PackedVector2Array = np.poly
		var r: float = M.base_radius_px(_pick(rng, CIRC_MM)) if rng.randf() < 0.85 else float(_pick(rng, [0.0, 1e-6, 1e6]))
		var center: Vector2 = _poly_center(poly) if poly.size() > 0 else c
		var kind: String = _pick(rng, ["center", "tangent", "tangent", "vertex", "random"])
		if kind == "tangent" and poly.size() >= 2:
			var j := rng.randi_range(0, poly.size() - 1)
			var a := poly[j]
			var b := poly[(j + 1) % poly.size()]
			if a != b:
				var e := a.lerp(b, rng.randf_range(0.2, 0.8))
				var nrm := Vector2(-(b - a).y, (b - a).x).normalized()
				if not Geometry2D.is_point_in_polygon(e + nrm, poly):
					nrm = -nrm
				center = e + nrm * (r + float(_pick(rng, [0.0, 1e-6, -1e-6, 1e-4])))
		elif kind == "vertex" and poly.size() > 0:
			center = poly[rng.randi_range(0, poly.size() - 1)]
		elif kind == "random":
			center = c + Vector2(rng.randf_range(-300, 300), rng.randf_range(-300, 300))
		cases.append({"in": {"center": center, "radius": r, "polygon": poly, "kind": "%s/%s" % [kind, np.kind]}, "out": M.circle_wholly_in_polygon(center, r, poly)})
	_group("Measurement.circle_wholly_in_polygon", "Measurement.gd:394", s, cases)

func _zone_polys() -> Array:
	var out := []
	for t in DZD.DEPLOYMENT_TYPES:
		for z in DZD.get_zones_px(t):
			out.append({"type": t, "player": z.player, "poly": z.poly})
	return out

func g_shape_wholly_in_polygon() -> void:
	var s := 9115
	var rng := _rng(s)
	var cases := []
	var zones := _zone_polys()
	for i in _n(260):
		var poly: PackedVector2Array
		var src := "random"
		var m: Dictionary
		if i % 2 == 0 and zones.size() > 0:
			var z: Dictionary = _pick(rng, zones)
			poly = z.poly
			src = "zone:%s:p%s" % [z.type, str(z.player)]
			var q := _npoint_near(rng, poly)
			m = _board_model(rng, "", q.p)
		else:
			var c := _board_pos(rng)
			var np := _npoly(rng, c)
			poly = np.poly
			src = "random:" + np.kind
			var q2 := _npoint_near(rng, poly)
			m = _board_model(rng, "", q2.p)
		var rot: float = m.get("rotation", 0.0) if rng.randf() < 0.5 else _rand_rot(rng)
		cases.append({"in": {"center": m.position, "model": m, "rotation": rot, "polygon": poly, "polygon_src": src}, "out": M.shape_wholly_in_polygon(m.position, m, rot, poly)})
	_group("Measurement.shape_wholly_in_polygon", "Measurement.gd:462", s, cases)

func g_model_overlaps_polygon() -> void:
	var s := 9116
	var rng := _rng(s)
	var cases := []
	for i in _n(280):
		var c := _board_pos(rng)
		var np := _npoly(rng, c)
		var poly: PackedVector2Array = np.poly
		var q := _npoint_near(rng, poly)
		var m := _board_model(rng, "", q.p + _dir(rng.randf_range(-PI, PI)) * float(_pick(rng, [0.0, 0.0, rng.randf_range(0.0, 60.0)])))
		if rng.randf() < 0.15:
			# base edge exactly on a polygon vertex
			var shape = M.create_base_shape(m)
			var v: Vector2 = poly[0] if poly.size() > 0 else c
			var ep: Vector2 = shape.get_closest_edge_point(v, m.position, m.get("rotation", 0.0))
			m["position"] = m.position + (v - ep)
		cases.append({"in": {"model": m, "polygon": poly, "kind": np.kind}, "out": M.model_overlaps_polygon(m, poly)})
	_group("Measurement.model_overlaps_polygon", "Measurement.gd:414", s, cases)

func g_model_within_px_of_polygon() -> void:
	var s := 9117
	var rng := _rng(s)
	var cases := []
	for i in _n(240):
		var c := _board_pos(rng)
		var np := _npoly(rng, c)
		var poly: PackedVector2Array = np.poly
		var q := _npoint_near(rng, poly)
		var m := _board_model(rng, "", q.p + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, 400.0))
		var margin: float = float(_pick(rng, [0.0, -1.0, 1e-6, 1.0, 2.0, 3.0, 6.0, 9.0, 1e6])) * PX
		cases.append({"in": {"model": m, "polygon": poly, "margin_px": margin}, "out": M.model_within_px_of_polygon(m, poly, margin)})
	var big := 3.4e38
	for k in 12:
		var poly2 := PackedVector2Array([Vector2(big, 0), Vector2(-big, 0), Vector2(500, 600), Vector2(600, 600)])
		if k % 3 == 1:
			poly2 = PackedVector2Array([Vector2(500, 600), Vector2(big, -big), Vector2(-big, big), Vector2(600, 700)])
		elif k % 3 == 2:
			poly2 = PackedVector2Array([Vector2(500, 600), Vector2(600, 600), Vector2(1e20, 1e20), Vector2(-1e20, -1e20)])
		var m2 := _board_model(rng, "circular", Vector2(550, 650 + 40 * k))
		var margin2: float = [0.0, 80.0, 400.0][k % 3]
		cases.append({"in": {"model": m2, "polygon": poly2, "margin_px": margin2, "kind": "overflow"}, "out": M.model_within_px_of_polygon(m2, poly2, margin2)})
	_group("Measurement.model_within_px_of_polygon", "Measurement.gd:441", s, cases)

func g_nearest_non_overlapping() -> void:
	var s := 9118
	var rng := _rng(s)
	var cases := []
	for i in _n(200):
		var m := _rand_model(rng)
		var ideal := _npos(rng) if rng.randf() < 0.4 else _board_pos(rng)
		var occ := []
		var nocc := rng.randi_range(0, 8)
		for k in nocc:
			var r := rng.randf()
			if r < 0.3:
				occ.append(_rand_model(rng, "", ideal))   # exactly on the ideal spot
			else:
				occ.append(_rand_model(rng, "", ideal + _dir(_rand_rot(rng)) * rng.randf_range(0.0, 120.0)))
		if rng.randf() < 0.1:
			occ.append(null)
		var rings: int = _pick(rng, [48, 48, 3, 1, 0])
		cases.append({"in": {"model": m, "ideal": ideal, "occupied": occ, "max_rings": rings}, "out": M.find_nearest_non_overlapping_position(m, ideal, occ, rings)})
	_group("Measurement.find_nearest_non_overlapping_position", "Measurement.gd:230", s, cases)

func g_segment_intersects_segment() -> void:
	var s := 9119
	var rng := _rng(s)
	var cases := []
	for i in _n(400):
		var a := _npos(rng)
		var b := _npos(rng)
		var c: Vector2
		var d: Vector2
		var kind: String = _pick(rng, ["random", "crossing", "t_junction", "shared_endpoint", "collinear", "collinear_touch", "parallel", "zero_a", "zero_b", "zero_both", "near_parallel", "origin", "origin_t", "touch_eps", "huge", "tiny", "axis", "reversed_same"])
		match kind:
			"crossing":
				var m := a.lerp(b, rng.randf())
				var dd := _dir(rng.randf_range(-PI, PI)) * rng.randf_range(1e-3, 300)
				c = m - dd
				d = m + dd * rng.randf_range(0.1, 2.0)
			"t_junction":
				c = a.lerp(b, _pick(rng, [0.0, 1.0, 0.5, rng.randf()]))
				d = c + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(10, 300)
			"shared_endpoint":
				c = _pick(rng, [a, b])
				d = c + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(10, 300)
			"collinear":
				c = a.lerp(b, rng.randf_range(-0.5, 1.5))
				d = a.lerp(b, rng.randf_range(-0.5, 1.5))
			"collinear_touch":
				c = b
				d = b + (b - a)
			"parallel":
				var off := Vector2(-(b - a).y, (b - a).x).normalized() * float(_pick(rng, [1e-6, 1e-5, 2e-5, 1e-4, 1.0]))
				c = a + off
				d = b + off
			"zero_a":
				b = a
				c = a + Vector2(-30, -10)
				d = a + Vector2(30, 10)
			"zero_b":
				c = a.lerp(b, _pick(rng, [rng.randf(), 0.0, 1.0]))
				d = c
			"zero_both":
				b = a
				c = a
				d = a
			"near_parallel":
				c = a + Vector2(0, 5)
				d = b + Vector2(0, 5) + _dir(rng.randf_range(-PI, PI)) * 1e-6
			"origin":
				a = Vector2(-rng.randf_range(1e-3, 300), -rng.randf_range(1e-3, 300))
				b = -a * float(_pick(rng, [1.0, 2.0, 0.5]))
				c = Vector2(-rng.randf_range(1e-3, 300), rng.randf_range(1e-3, 300))
				d = -c * float(_pick(rng, [1.0, 3.0]))
			"origin_t":
				a = Vector2(-100, 0)
				b = Vector2(100, 0)
				c = Vector2.ZERO
				d = Vector2(0, float(_pick(rng, [50.0, -50.0])))
			"touch_eps":
				var e := a.lerp(b, rng.randf())
				var nrm := Vector2(-(b - a).y, (b - a).x).normalized()
				c = e + nrm * float(_pick(rng, [0.0, 1e-7, 1e-6, 5e-6, 1e-5, 2e-5, 1e-4]))
				d = c + nrm * rng.randf_range(10, 200)
			"huge":
				a = Vector2(rng.randf_range(-1e7, 1e7), rng.randf_range(-1e7, 1e7))
				b = -a + Vector2(rng.randf_range(-1, 1), 0)
				c = Vector2(a.x, -a.y)
				d = -c
			"tiny":
				a = Vector2(rng.randf_range(-1e-3, 1e-3), rng.randf_range(-1e-3, 1e-3))
				b = -a
				c = Vector2(a.y, -a.x)
				d = -c
			"axis":
				var y := rng.randf_range(0, 2400)
				a = Vector2(rng.randf_range(0, 500), y)
				b = Vector2(rng.randf_range(600, 1760), y)
				var x := rng.randf_range(a.x - 50, b.x + 50)
				c = Vector2(x, y - rng.randf_range(0, 100))
				d = Vector2(x, _pick(rng, [y, y + 100.0]))
			"reversed_same":
				c = b
				d = a
			_:
				c = _npos(rng)
				d = _npos(rng)
		var r = Geometry2D.segment_intersects_segment(a, b, c, d)
		cases.append({"in": {"a": a, "b": b, "c": c, "d": d, "kind": kind}, "out": {"hit": r != null, "point": r, "truthy": true if r else false}})
	_group("Geometry2D.segment_intersects_segment", "godot 4.4.1 core/math/geometry_2d.h:178-215", s, cases)

func g_point_in_polygon() -> void:
	var s := 9120
	var rng := _rng(s)
	var cases := []
	for i in _n(400):
		var c := _board_pos(rng) if rng.randf() < 0.8 else _npos(rng)
		var np := _npoly(rng, c)
		var poly: PackedVector2Array = np.poly
		var q := _npoint_near(rng, poly)
		cases.append({"in": {"point": q.p, "polygon": poly, "kind": "%s/%s" % [q.kind, np.kind]}, "out": Geometry2D.is_point_in_polygon(q.p, poly)})
	_group("Geometry2D.is_point_in_polygon", "godot 4.4.1 core/math/geometry_2d.h:372-407", s, cases)

func g_segment_intersects_circle() -> void:
	var s := 9121
	var rng := _rng(s)
	var cases := []
	for i in _n(280):
		var c := _npos(rng)
		var r: float = M.base_radius_px(_pick(rng, CIRC_MM)) if rng.randf() < 0.8 else float(_pick(rng, [0.0, 1e-6, 1e5, -5.0]))
		var a := c + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, 3.0 * absf(r) + 1.0)
		var b: Vector2
		var kind: String = _pick(rng, ["random", "tangent", "inside", "zero", "zero_on_rim", "end_on_rim", "through_centre", "start_at_centre"])
		match kind:
			"tangent":
				var ang := rng.randf_range(-PI, PI)
				var p := c + _dir(ang) * r
				var t := Vector2(-sin(ang), cos(ang))
				a = p - t * 50.0
				b = p + t * 50.0
			"inside":
				a = c + _dir(rng.randf_range(-PI, PI)) * r * 0.3
				b = c + _dir(rng.randf_range(-PI, PI)) * r * 0.5
			"zero":
				b = a
			"zero_on_rim":
				a = c + _dir(rng.randf_range(-PI, PI)) * r
				b = a
			"end_on_rim":
				b = c + _dir(rng.randf_range(-PI, PI)) * r
				a = b + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(1.0, 100.0)
			"through_centre":
				a = c - _dir(0.3) * (r + 10.0)
				b = c + _dir(0.3) * (r + 10.0)
			"start_at_centre":
				a = c
				b = c + _dir(rng.randf_range(-PI, PI)) * (r * float(_pick(rng, [0.5, 1.0, 2.0])))
			_:
				b = c + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, 3.0 * absf(r) + 1.0)
		cases.append({"in": {"a": a, "b": b, "center": c, "radius": r, "kind": kind}, "out": Geometry2D.segment_intersects_circle(a, b, c, r)})
	_group("Geometry2D.segment_intersects_circle", "godot 4.4.1 core/math/geometry_2d.h:221-254", s, cases)

func g_circle_overlaps_polygon() -> void:
	var s := 9122
	var rng := _rng(s)
	var cases := []
	for i in _n(260):
		var c := _board_pos(rng)
		var np := _npoly(rng, c)
		var poly: PackedVector2Array = np.poly
		var q := _npoint_near(rng, poly)
		var r: float = M.base_radius_px(_pick(rng, CIRC_MM)) if rng.randf() < 0.85 else float(_pick(rng, [0.0, 1e-6]))
		var center: Vector2 = q.p + _dir(rng.randf_range(-PI, PI)) * (r + float(_pick(rng, [0.0, 1e-6, -1e-6, 0.01, -0.01, 40.0])))
		cases.append({"in": {"center": center, "radius": r, "polygon": poly}, "out": TM._circle_overlaps_polygon(center, r, poly)})
	_group("TerrainManager._circle_overlaps_polygon", "TerrainManager.gd:912", s, cases)

func g_segment_intersects_polygon() -> void:
	var s := 9123
	var rng := _rng(s)
	var cases := []
	for i in _n(300):
		var c := _board_pos(rng)
		var np := _npoly(rng, c)
		var poly: PackedVector2Array = np.poly
		var a: Vector2
		var b: Vector2
		var kind: String = _pick(rng, ["random", "graze_vertex", "through_vertex", "along_edge", "end_on_edge", "end_on_vertex", "inside", "through", "origin_cross", "zero"])
		var n := poly.size()
		var v: Vector2 = poly[rng.randi_range(0, n - 1)] if n > 0 else c
		var j := rng.randi_range(0, maxi(n - 1, 0))
		var w: Vector2 = poly[(j + 1) % n] if n > 0 else c + Vector2(10, 0)
		if n > 0:
			v = poly[j]
		match kind:
			"graze_vertex":
				a = v + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(50, 500)
				b = v + (v - a).normalized() * rng.randf_range(0, 300)
			"through_vertex":
				var cen := _poly_center(poly)
				a = cen + (v - cen) * 3.0
				b = cen + (v - cen) * -3.0
			"along_edge":
				a = v.lerp(w, rng.randf_range(-0.5, 0.3))
				b = v.lerp(w, rng.randf_range(0.7, 1.5))
			"end_on_edge":
				b = v.lerp(w, rng.randf())
				a = b + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(20, 400)
			"end_on_vertex":
				b = v
				a = b + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(20, 400)
			"inside":
				a = _poly_center(poly)
				b = a + Vector2(rng.randf_range(-5, 5), rng.randf_range(-5, 5))
			"through":
				a = c + _dir(rng.randf_range(-PI, PI)) * 800.0
				b = c + _dir(rng.randf_range(-PI, PI)) * 800.0
			"origin_cross":
				poly = PackedVector2Array([Vector2(-40, 40), Vector2(40, -40), Vector2(60, -20), Vector2(-20, 60)])
				a = Vector2(-30, -30)
				b = _pick(rng, [Vector2(30, 30), Vector2(10, 10), Vector2(0, 0)])
			"zero":
				a = v
				b = v
			_:
				a = _npos(rng)
				b = c + Vector2(rng.randf_range(-300, 300), rng.randf_range(-300, 300))
		var dict_poly := []
		for p in poly:
			dict_poly.append({"x": p.x, "y": p.y})
		cases.append({"in": {"a": a, "b": b, "polygon": poly, "kind": "%s/%s" % [kind, np.kind]}, "out": {
			"elos": ELOS._segment_intersects_polygon(a, b, poly),
			"elos_dict_poly": ELOS._segment_intersects_polygon(a, b, dict_poly),
			"check_line_intersects_terrain": TM.check_line_intersects_terrain(a, b, {"polygon": poly}),
			"point_in_a": ELOS._point_in_polygon(a, poly)}})
	_group("EnhancedLineOfSight._segment_intersects_polygon (+ TerrainManager.check_line_intersects_terrain)", "EnhancedLineOfSight.gd:713; TerrainManager.gd:441", s, cases)

func g_sample_points() -> void:
	var s := 9124
	var rng := _rng(s)
	var cases := []
	for i in _n(240):
		var a := _rand_model(rng)
		var b := _rand_model(rng)
		var gap: float = _pick(rng, [0.0, 6.0, 12.0, 6.0000001, 5.9999999, 12.0000001, 11.9999999, 1e-6, 1e5])
		b["position"] = a.position + _dir(_rand_rot(rng)) * gap * PX
		var sp = ELOS._generate_shape_aware_sample_points(ELOS._get_model_shape(a), a.position, a.get("rotation", 0.0), ELOS._get_model_shape(b), b.position, b.get("rotation", 0.0))
		cases.append({"in": {"shooter": a, "target": b}, "out": sp})
	var lm := {"id": "legacy", "base_mm": 63, "position": Vector2(-500, 1e6)}
	var lt := {"id": "legacy_t", "base_mm": 1, "position": Vector2(-500, 1e6 + 240)}
	cases.append({"in": {"shooter": lm, "target": lt}, "out": ELOS._generate_shape_aware_sample_points(ELOS._get_model_shape(lm), lm.position, 0.0, ELOS._get_model_shape(lt), lt.position, 0.0)})
	_group("EnhancedLineOfSight._generate_shape_aware_sample_points", "EnhancedLineOfSight.gd:222", s, cases)

func _los_model(rng: RandomNumberGenerator, features: Array) -> Dictionary:
	var m: Dictionary
	var r := rng.randf()
	var polys := []
	for f in features:
		if f.polygon.size() >= 1:
			polys.append(f.polygon)
	if r < 0.55 and polys.size() > 0:
		var q := _npoint_near(rng, _pick(rng, polys))
		var off: Vector2 = Vector2.ZERO if rng.randf() < 0.5 else Vector2(rng.randf_range(-40, 40), rng.randf_range(-40, 40))
		m = _board_model(rng, "", q.p + off)
	elif r < 0.6:
		m = _board_model(rng, "", Vector2.ZERO)
	else:
		m = _board_model(rng)
	if rng.randf() < 0.2:
		m["elevation_inches"] = float(_pick(rng, [2.9999999, 3.0, 3.0000001, -1.0, 6.0]))
	if rng.randf() < 0.1:
		m["keywords"] = [_pick(rng, ["AIRCRAFT", "TOWERING", "INFANTRY", "VEHICLE"])]
	return m

func _ctx_out(ctx: Dictionary) -> Dictionary:
	var e11: Dictionary = ctx.get("e11", {})
	if e11.is_empty():
		return {"wholly_within_ruins": ctx.get("wholly_within_ruins", [])}
	return {"exclude_groups": _sorted_keys(e11.exclude_groups), "exclude_feature_ids": _sorted_keys(e11.exclude_feature_ids), "ground_level": e11.ground_level}

func g_enhanced_visibility() -> void:
	var s := 9125
	var rng := _rng(s)
	var cases := []
	for layout_name in ["real", "synthetic"]:
		var feats: Array = _real_features if layout_name == "real" else _synth_features
		_use_features(feats)
		var board := {"terrain_features": feats}
		for i in _n(130):
			var a := _los_model(rng, feats)
			var b := _los_model(rng, feats)
			var r := rng.randf()
			if r < 0.2:
				b["position"] = a.position + _dir(_rand_rot(rng)) * rng.randf_range(60, 300)
			elif r < 0.25:
				b["position"] = a.position
			var res: Dictionary = ELOS.check_enhanced_visibility(a, b, board)
			var sp = ELOS._generate_shape_aware_sample_points(ELOS._get_model_shape(a), a.position, a.get("rotation", 0.0), ELOS._get_model_shape(b), b.position, b.get("rotation", 0.0))
			var ctx: Dictionary = ELOS.build_pair_context(a, b, board, sp.shooter, a.position)
			cases.append({"in": {"layout": layout_name, "shooter": a, "target": b}, "out": {
				"has_los": res.has_los, "method": res.get("method", ""), "sight_line": res.get("sight_line", []),
				"blocking_terrain": res.get("blocking_terrain", []), "attempted": res.get("attempted_lines", []).size(),
				"context": _ctx_out(ctx)}})
	_group("EnhancedLineOfSight.check_enhanced_visibility (edition 11)", "EnhancedLineOfSight.gd:27", s, cases)

func g_single_line_11e() -> void:
	var s := 9126
	var rng := _rng(s)
	var cases := []
	for layout_name in ["real", "synthetic"]:
		var feats: Array = _real_features if layout_name == "real" else _synth_features
		_use_features(feats)
		var board := {"terrain_features": feats}
		var vert_pieces := []
		for f in feats:
			if f.polygon.size() >= 1:
				vert_pieces.append(f)
		for i in _n(140):
			var a := _los_model(rng, feats)
			var b := _los_model(rng, feats)
			var sp = ELOS._generate_shape_aware_sample_points(ELOS._get_model_shape(a), a.position, a.get("rotation", 0.0), ELOS._get_model_shape(b), b.position, b.get("rotation", 0.0))
			var ctx: Dictionary = ELOS.build_pair_context(a, b, board, sp.shooter, a.position)
			var from: Vector2 = _pick(rng, sp.shooter)
			var to: Vector2 = _pick(rng, sp.target)
			var kind := "sample_pair"
			var r := rng.randf()
			var piece: Dictionary = _pick(rng, vert_pieces)
			var poly: PackedVector2Array = piece.polygon
			var vi := rng.randi_range(0, poly.size() - 1)
			var v: Vector2 = poly[vi]
			if r < 0.25:
				kind = "through_vertex"
				to = v + (v - from).normalized() * rng.randf_range(0.0, 200.0)
			elif r < 0.35:
				kind = "end_at_vertex"
				to = v
			elif r < 0.45:
				kind = "start_at_vertex"
				from = v
			elif r < 0.55:
				kind = "along_edge"
				var w: Vector2 = poly[(vi + 1) % poly.size()]
				from = v.lerp(w, -0.5)
				to = v.lerp(w, 1.5)
			elif r < 0.6:
				kind = "zero_length"
				to = from
			cases.append({"in": {"layout": layout_name, "from": from, "to": to, "kind": kind, "context": _ctx_out(ctx)}, "out": {}})
			var res: Dictionary = ELOS._check_single_line_of_sight_11e(from, to, feats, ctx.e11, true)
			cases[-1]["out"] = {"has_los": res.has_los, "blocking_terrain": res.blocking_terrain, "block_point": res.get("block_point", null), "block_id": res.get("block_id", "")}
	_group("EnhancedLineOfSight._check_single_line_of_sight_11e (+ _resolve_block_point)", "EnhancedLineOfSight.gd:496", s, cases)

func g_visibility_lines_11e() -> void:
	var s := 9127
	var rng := _rng(s)
	var cases := []
	for layout_name in ["real", "synthetic"]:
		var feats: Array = _real_features if layout_name == "real" else _synth_features
		_use_features(feats)
		for i in _n(130):
			var a := _los_model(rng, feats)
			var b := _los_model(rng, feats)
			if rng.randf() < 0.05:
				b["position"] = a.position
			var v: Dictionary = TM._visibility_lines_11e(a, b)
			var gm: Dictionary = TM.build_area_group_map(feats)
			var ex: Dictionary = TM.visibility_exclusions_for(a, b, feats, gm)
			var within_a := []
			for p in TM.pieces_model_within_of(a, feats):
				within_a.append(str(p.id))
			cases.append({"in": {"layout": layout_name, "observer": a, "target": b}, "out": {
				"clear": v.clear, "total": v.total,
				"model_visible_11e": TM.model_visible_11e(a, b), "model_fully_visible_11e": TM.model_fully_visible_11e(a, b),
				"obscured_by_dense_11e": TM._obscured_by_dense_11e(a, b),
				"is_obscured_between_centres": TM.is_obscured_between(a.position, b.position),
				"exclusions": {"groups": _sorted_keys(ex.groups), "feature_ids": _sorted_keys(ex.feature_ids)},
				"pieces_observer_within": within_a}})
	_group("TerrainManager visibility 11e (_visibility_lines_11e, model_(fully_)visible_11e, _obscured_by_dense_11e, is_obscured_between, visibility_exclusions_for, pieces_model_within_of)", "TerrainManager.gd:1113-1214", s, cases)

func g_move_through_11e() -> void:
	var s := 9128
	var rng := _rng(s)
	var cases := []
	var kw_sets := [["INFANTRY"], ["VEHICLE"], ["MONSTER"], ["VEHICLE", "SUPER-HEAVY WALKER"], ["super-heavy walker"], ["MONSTER", "TOWERING"], ["Beasts"], [], ["vehicle", "fly"], ["SWARM"], ["constructor"], ["__proto__"]]
	for layout_name in ["real", "synthetic"]:
		var feats: Array = _real_features if layout_name == "real" else _synth_features
		_use_features(feats)
		for i in _n(130):
			var m := _los_model(rng, feats)
			var to: Vector2
			var r := rng.randf()
			if r < 0.1:
				to = m.position
			elif r < 0.2:
				var piece: Dictionary = _pick(rng, feats)
				var q := _npoint_near(rng, piece.polygon)
				to = q.p
			else:
				to = m.position + _dir(_rand_rot(rng)) * rng.randf_range(0.0, 480.0)
			var kws: Array = _pick(rng, kw_sets)
			var extra: Array = [_pick(rng, ["MOBILE", "mobile", "SUPER-HEAVY WALKER"])] if rng.randf() < 0.15 else []
			var with_model := rng.randf() < 0.6
			var res: Dictionary = TM.can_move_through_11e(kws, m.position, to, extra, m if with_model else {})
			var test := m.duplicate()
			test["position"] = to
			cases.append({"in": {"layout": layout_name, "model": m, "to": to, "keywords": kws, "extra_keywords": extra, "pass_model": with_model}, "out": {
				"allowed": res.allowed, "blockers": res.blockers,
				"endpoint_blocker_at_to": TM.solid_terrain_endpoint_blocker_11e(test, kws, extra),
				"model_overlaps_any_wall_at_to": M.model_overlaps_any_wall(test, kws)}})
	_group("TerrainManager.can_move_through_11e (+ solid_terrain_endpoint_blocker_11e, Measurement.model_overlaps_any_wall)", "TerrainManager.gd:1249", s, cases)

func g_terrain_penalties() -> void:
	var s := 9129
	var rng := _rng(s)
	var cases := []
	var kw_sets := [["INFANTRY"], ["VEHICLE"], ["MONSTER"], ["MONSTER", "MOBILE"], [], ["BEASTS"], ["infantry"], ["constructor"], ["__proto__"], ["toString", "VEHICLE"], ["hasOwnProperty"]]
	for layout_name in ["real", "synthetic"]:
		var feats: Array = _real_features if layout_name == "real" else _synth_features
		_use_features(feats)
		for i in _n(130):
			var piece: Dictionary = _pick(rng, feats)
			var c := _poly_center(piece.polygon)
			var a: Vector2
			var b: Vector2
			var r := rng.randf()
			if r < 0.3 and piece.polygon.size() > 0:
				a = _npoint_near(rng, piece.polygon).p
				b = _npoint_near(rng, piece.polygon).p
			elif r < 0.4:
				a = c
				b = c
			else:
				a = c + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, 400.0)
				b = c + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, 400.0)
			var fly := rng.randf() < 0.25
			var kws: Array = _pick(rng, kw_sets)
			cases.append({"in": {"layout": layout_name, "from": a, "to": b, "has_fly": fly, "keywords": kws}, "out": {
				"movement_penalty_in": TM.calculate_movement_terrain_penalty(a, b, fly, kws),
				"charge_penalty_in": TM.calculate_charge_terrain_penalty(a, b, fly, kws),
				"crossing_distance_px_piece": TM._get_terrain_crossing_distance(a, b, piece.polygon),
				"piece": str(piece.id)}})
	_group("TerrainManager.calculate_movement/charge_terrain_penalty (+ _get_terrain_crossing_distance)", "TerrainManager.gd:509, :590, :626", s, cases)

func g_area_at_and_barricade() -> void:
	var s := 9130
	var rng := _rng(s)
	var cases := []
	for layout_name in ["real", "synthetic"]:
		var feats: Array = _real_features if layout_name == "real" else _synth_features
		_use_features(feats)
		var board := {"terrain_features": feats}
		for i in _n(130):
			var piece: Dictionary = _pick(rng, feats)
			var p: Vector2
			if piece.polygon.size() > 0:
				p = _npoint_near(rng, piece.polygon).p
			else:
				p = _board_pos(rng)
			var r := rng.randf()
			var p2: Vector2
			if r < 0.1:
				p2 = p
			elif r < 0.2:
				p2 = Vector2.ZERO
			elif r < 0.3 and piece.polygon.size() > 0:
				p2 = piece.polygon[rng.randi_range(0, piece.polygon.size() - 1)]
			else:
				p2 = p + _dir(_rand_rot(rng)) * rng.randf_range(0.0, 200.0)
			var hit: Dictionary = TM.area_at(p)
			var crossing := []
			for f in TM.features_crossing(p, p2):
				crossing.append(str(f.id))
			cases.append({"in": {"layout": layout_name, "point": p, "point2": p2}, "out": {
				"area_at": str(hit.get("id", "")),
				"features_crossing": crossing,
				"barricade_between": TM.is_barricade_between(p, p2),
				"er_for_positions_tm": TM.get_engagement_range_for_positions(p, p2),
				"er_effective_rules": RE._get_effective_engagement_range_rules(p, p2, board)}})
	_group("TerrainManager.area_at / features_crossing / is_barricade_between / get_engagement_range_for_positions (+ RulesEngine._get_effective_engagement_range_rules)", "TerrainManager.gd:847, :857, :415, :427; RulesEngine.gd:12455", s, cases)

func g_unit_coherency() -> void:
	var s := 9131
	var rng := _rng(s)
	var cases := []
	for i in _n(240):
		var n := rng.randi_range(0, 12)
		var bt: String = "circular" if rng.randf() < 0.5 else ""
		var models := []
		if n > 0:
			models.append(_rand_model(rng, bt))
		var spread: float = _pick(rng, [2.0, 2.05, 2.0500001, 2.0499999, 0.0, 9.05, 4.0])
		for k in range(1, n):
			var anchor: Dictionary = _pick(rng, models)
			var m := _rand_model(rng, bt)
			var g: float = spread if rng.randf() < 0.8 else rng.randf_range(0.0, 4.0)
			_place_at_gap(anchor, m, g, _rand_rot(rng))
			if rng.randf() < 0.08:
				m["alive"] = false
			models.append(m)
		for m in models:
			if rng.randf() < 0.04:
				m["position"] = null
		var unit := {"models": models}
		GameConstants.edition = 10
		var r10: Dictionary = AttackSequence.check_unit_coherency(unit)
		GameConstants.edition = 11
		var r11: Dictionary = AttackSequence.check_unit_coherency(unit)
		cases.append({"in": {"models": models}, "out": {"e11": r11, "e10": r10}})
	_group("AttackSequence.check_unit_coherency", "scripts/rules/AttackSequence.gd:229", s, cases)

func _objectives_px(rng: RandomNumberGenerator) -> Array:
	var objs := []
	for o in TM.layout_objectives:
		var pos = o.get("position", [0, 0])
		objs.append({"id": str(o.get("id", "")), "position": Vector2(M.inches_to_px(float(pos[0])), M.inches_to_px(float(pos[1]))),
			"radius_mm": int(o.get("radius_mm", 40)), "zone": str(o.get("zone", "no_mans_land")), "source_pieces": o.get("source_pieces", []).duplicate()})
	# open-ground markers on nasty spots: piece vertices, edges, origin, board corner
	var spots := [Vector2.ZERO, Vector2(1760, 2400)]
	for k in 6:
		var piece: Dictionary = _pick(rng, _real_features)
		spots.append(_npoint_near(rng, piece.polygon).p)
	for k in spots.size():
		objs.append({"id": "open_%d" % k, "position": spots[k], "radius_mm": 40, "zone": "no_mans_land", "source_pieces": []})
	# a marker whose source_pieces list a missing id and a non-area feature
	objs.append({"id": "odd_sources", "position": _poly_center(_real_features[0].polygon), "radius_mm": 40, "zone": "no_mans_land", "source_pieces": ["does_not_exist", str(_real_features[0].id)]})
	return objs

func g_objective_range() -> void:
	var s := 9132
	var rng := _rng(s)
	var cases := []
	_use_features(_real_features)
	var objs := _objectives_px(rng)
	for i in _n(300):
		var o: Dictionary = _pick(rng, objs)
		var m: Dictionary
		var host: Array = MM._objective_host_areas_for_edition(o)
		var r := rng.randf()
		if host.size() > 0 and r < 0.45:
			var q := _npoint_near(rng, _pick(rng, host).polygon)
			m = _board_model(rng, "", q.p)
			if rng.randf() < 0.5:
				# base edge exactly on the area boundary point
				var shape = M.create_base_shape(m)
				var ep: Vector2 = shape.get_closest_edge_point(q.p + Vector2(1000, 0), m.position, m.get("rotation", 0.0))
				m["position"] = m.position + (q.p - ep)
		else:
			m = _board_model(rng, "")
			_place_at_gap(_make_model("circular", 40, o.position, 0.0), m, _pick(rng, [2.99, 3.0, 3.0000001, 2.9999999, 0.0, 5.9999999, 6.0, 6.0000001, 3.78740157 - 0.78740157]), _rand_rot(rng))
		var host_ids := []
		for h in host:
			host_ids.append(str(h.id))
		cases.append({"in": {"model": m, "objective": o}, "out": {
			"host_area_ids": host_ids,
			"in_range": MM.model_in_objective_range(m, o),
			"within_3": MM.model_within_inches_of_objective(m, o, 3.0),
			"within_6": MM.model_within_inches_of_objective(m, o, 6.0),
			"distance_px": MM.model_distance_to_objective_px(m, o),
			"gap_px": MM.model_gap_to_objective_range_px(m, o)}})
	_group("MissionManager objective range (model_in_objective_range, model_within_inches_of_objective, model_distance_to_objective_px, model_gap_to_objective_range_px)", "MissionManager.gd:475-606", s, cases)

func g_unit_cover_11e() -> void:
	var s := 9133
	var rng := _rng(s)
	var cases := []
	for layout_name in ["real", "synthetic"]:
		var feats: Array = _real_features if layout_name == "real" else _synth_features
		_use_features(feats)
		for i in _n(110):
			var kw: Array = _pick(rng, [["INFANTRY"], ["VEHICLE"], ["BEASTS"], ["SWARM"], ["infantry"], []])
			var n := rng.randi_range(0, 5)
			var anchor := _los_model(rng, feats)
			var models := [anchor] if n > 0 else []
			for k in range(1, n):
				var m := _rand_model(rng, "circular")
				_place_at_gap(anchor, m, rng.randf_range(0.0, 2.0), rng.randf_range(-PI, PI))
				if rng.randf() < 0.1:
					m["alive"] = false
				models.append(m)
			var unit := {"id": "U_F", "owner": 2, "meta": {"keywords": kw, "abilities": []}, "models": models, "flags": {}}
			var att := _los_model(rng, feats) if rng.randf() < 0.85 else {}
			cases.append({"in": {"layout": layout_name, "unit": unit, "attacker_model": att}, "out": TM.unit_has_cover_11e(unit, att)})
	_group("TerrainManager.unit_has_cover_11e", "TerrainManager.gd:1380", s, cases)

func g_unit_fully_visible_11e() -> void:
	var s := 9135
	var rng := _rng(s)
	var cases := []
	for layout_name in ["real", "synthetic"]:
		var feats: Array = _real_features if layout_name == "real" else _synth_features
		_use_features(feats)
		for i in _n(90):
			var obs := _los_model(rng, feats)
			var n := rng.randi_range(0, 5)
			var models := []
			for k in n:
				var m := _los_model(rng, feats)
				if rng.randf() < 0.15:
					m["alive"] = false
				if rng.randf() < 0.05:
					m["position"] = null
				models.append(m)
			var unit := {"id": "U_V", "models": models}
			cases.append({"in": {"layout": layout_name, "observer": obs, "unit": unit}, "out": TM.unit_fully_visible_11e(obs, unit)})
	_group("TerrainManager.unit_fully_visible_11e", "TerrainManager.gd:1216", s, cases)

## DeploymentPhase._validate_infiltrators_position needs live GameState: a
## minimal state (board size, both zones, one enemy unit) is swapped in per
## case and restored afterwards. Only the two stand-off verdicts are recorded
## (the other checks — overlap, walls, board — have their own groups).
func g_infiltrators() -> void:
	var s := 9136
	var rng := _rng(s)
	var cases := []
	var DP = load("res://phases/DeploymentPhase.gd")
	var dp = DP.new()
	var saved_state: Dictionary = GS.state
	_use_features(_real_features)
	for i in _n(260):
		var t: String = _pick(rng, DZD.DEPLOYMENT_TYPES)
		var zones: Array = DZD.get_zones(t)
		var zones_in := []
		for z in zones:
			var poly_in := []
			for pt in z.get("poly", []):
				poly_in.append({"x": float(pt.x), "y": float(pt.y)})
			zones_in.append({"player": int(z.player), "poly": poly_in})
		var me := 1 if rng.randf() < 0.5 else 2
		var enemy_zone: Dictionary = {}
		for z in zones_in:
			if z.player == 3 - me:
				enemy_zone = z
		var enemy_poly_px := PackedVector2Array()
		for pt in enemy_zone.get("poly", []):
			enemy_poly_px.append(Vector2(pt.x * 40.0, pt.y * 40.0))
		var m := _board_model(rng, "")
		var pos: Vector2 = m.position
		var kind: String = _pick(rng, ["random", "near_zone", "near_zone", "on_zone_edge", "near_enemy"])
		if kind == "near_zone" or kind == "on_zone_edge":
			var q := _npoint_near(rng, enemy_poly_px)
			pos = q.p
			if kind == "near_zone":
				# about 8" (11e) / 9" (10e) + base radius out from a zone edge point, either side
				var c := _poly_center(enemy_poly_px)
				var out_dir := (pos - c).normalized()
				var r_in := (float(m.get("base_mm", 32)) / 2.0) / 25.4
				pos = pos + out_dir * (float(_pick(rng, [8.0, 9.0, 7.9999, 8.0001, 8.5])) + r_in) * PX
		var enemies := []
		for k in rng.randi_range(0, 4):
			var e := _board_model(rng, "circular")
			if kind == "near_enemy" and k == 0:
				var r1 := (float(m.get("base_mm", 32)) / 2.0) / 25.4
				var r2 := (float(e.get("base_mm", 32)) / 2.0) / 25.4
				e["position"] = pos + _dir(rng.randf_range(-PI, PI)) * (float(_pick(rng, [8.0, 9.0, 7.99, 8.01])) + r1 + r2) * PX
			if rng.randf() < 0.1:
				e["alive"] = false
			enemies.append(e)
		var enemy_models_state := []
		for e in enemies:
			var ed: Dictionary = e.duplicate()
			ed["position"] = {"x": e.position.x, "y": e.position.y}
			enemy_models_state.append(ed)
		var rot: float = m.get("rotation", 0.0)
		var unit := {"id": "U_INF", "owner": me, "status": GS.UnitStatus.UNDEPLOYED, "meta": {"keywords": ["INFANTRY"]}, "models": [m]}
		var ed_edition: int = _pick(rng, [11, 11, 11, 10])
		GS.state = {
			"board": {"size": {"width": 44, "height": 60}, "deployment_zones": zones_in},
			"units": {"U_ENEMY": {"id": "U_ENEMY", "owner": 3 - me, "status": GS.UnitStatus.DEPLOYED, "meta": {"keywords": []}, "models": enemy_models_state}, "U_INF": unit},
		}
		GameConstants.edition = ed_edition
		var res: Dictionary = dp._validate_infiltrators_position(pos, unit, 0, me, rot)
		GameConstants.edition = 11
		GS.state = saved_state
		var zone_err := false
		var zone_inside := false
		var model_err := false
		for err in res.get("errors", []):
			var e_s := str(err)
			if e_s.contains("from enemy deployment zone"):
				zone_err = true
				zone_inside = e_s.contains("inside enemy zone")
			if e_s.contains("from enemy models"):
				model_err = true
		cases.append({"in": {"pos": pos, "model": m, "enemy_zone_in": enemy_zone, "enemies": enemies, "edition": ed_edition, "kind": kind, "deployment": t}, "out": {
			"zone_error": zone_err, "zone_inside": zone_inside, "model_error": model_err}})
	dp.free()
	_group("DeploymentPhase._validate_infiltrators_position (zone + enemy-model stand-off)", "phases/DeploymentPhase.gd:327 (+ :404 _min_distance_to_polygon_edge, GameState.get_enemy_model_positions)", s, cases,
		"enemy_zone_in.poly is in INCHES (as GameState stores it); every other position is px. Only the two stand-off verdicts are recorded.")

# ─────────────────────────────────────────────────────────── entry ──

var _ran := false
var _out_path := ""

func _initialize() -> void:
	var out_path := ProjectSettings.globalize_path("res://").path_join("../web/packages/engine/test/fixtures/godot-geometry-fuzz.json").simplify_path()
	var args := OS.get_cmdline_user_args()
	if args.size() > 0:
		out_path = args[0]
	if args.size() > 1:
		_scale = maxi(1, int(args[1]))
	if args.size() > 2:
		_seed_off = int(args[2])
	_out_path = out_path

## Work runs on the first frame (absolute /root/... lookups need the tree).
func _process(_delta: float) -> bool:
	if _ran:
		return false
	_ran = true
	_run(_out_path)
	return false

func _run(out_path: String) -> void:
	M = root.get_node("Measurement")
	TM = root.get_node("TerrainManager")
	ELOS = root.get_node("EnhancedLineOfSight")
	MM = root.get_node("MissionManager")
	RE = root.get_node("RulesEngine")
	SS = root.get_node("SettingsService")
	GS = root.get_node("GameState")
	DZD = load("res://scripts/data/DeploymentZoneData.gd")
	_init_rots()
	GameConstants.edition = 11
	SS.disable_vehicle_collision = false
	SS.board_width_inches = 44.0
	SS.board_height_inches = 60.0
	SS.px_per_inch = 40.0

	TM.load_terrain_layout(REAL_LAYOUT)
	_real_features = TM.terrain_features.duplicate(true)
	var real_objectives: Array = TM.layout_objectives.duplicate(true)
	_synth_features = _build_synthetic_layout()
	_layouts_out = {
		"real": {"source": "res://terrain_layouts/%s.json (loaded by TerrainManager.load_terrain_layout)" % REAL_LAYOUT, "pieces": _layout_dump(_real_features), "objectives_raw": real_objectives},
		"synthetic": {"source": "export_geometry_fuzz.gd _build_synthetic_layout", "pieces": _layout_dump(_synth_features)},
	}
	var zones := {}
	for t in DZD.DEPLOYMENT_TYPES:
		zones[t] = {"zones_px": DZD.get_zones_px(t), "objectives_px": DZD.get_objectives_px(t)}

	g_vector2_distance()
	g_polyline()
	g_base_radius()
	g_base_extent_and_shape()
	g_contains_point()
	g_closest_edge_point()
	g_edge_point()
	g_models_overlap()
	g_model_distance()
	g_coherency_pair()
	g_engagement()
	g_overlaps_wall()
	g_outside_board()
	g_point_to_line()
	g_circle_wholly_in_polygon()
	g_shape_wholly_in_polygon()
	g_model_overlaps_polygon()
	g_model_within_px_of_polygon()
	g_nearest_non_overlapping()
	g_segment_intersects_segment()
	g_point_in_polygon()
	g_segment_intersects_circle()
	g_circle_overlaps_polygon()
	g_segment_intersects_polygon()
	g_sample_points()
	g_enhanced_visibility()
	g_single_line_11e()
	g_visibility_lines_11e()
	g_move_through_11e()
	g_terrain_penalties()
	g_area_at_and_barricade()
	g_unit_coherency()
	TM.load_terrain_layout(REAL_LAYOUT)   # restores layout_objectives (our layout arrays are copies)
	g_objective_range()
	g_unit_cover_11e()
	g_unit_fully_visible_11e()
	g_infiltrators()

	var doc := {
		"meta": {
			"generator": "40k/tools/parity/export_geometry_fuzz.gd",
			"godot_version": Engine.get_version_info().string,
			"edition": 11,
			"px_per_inch": PX,
			"real_layout": REAL_LAYOUT,
			"scale": _scale,
			"seed_offset": _seed_off,
			"board_px": [SS.get_board_width_px(), SS.get_board_height_px()],
			"units": {"position": "px (40 per inch), Vector2 float32 widened to double", "rotation": "radians", "base_mm/base_dimensions": "mm", "elevation/elevation_inches": "inches"},
			"non_finite": "Infinity / -Infinity / NaN are strings; magnitudes below 1e-14 are strings \"f64:<little-endian IEEE-754 hex>\"",
			"number_encoding": "every other float is printed with 17 significant digits, so JSON.parse recovers the exact double",
			"spec": ".llm/geometry-port-spec.md",
		},
		"layouts": _enc(_layouts_out),
		"deployment_zones": _enc(zones),
		"functions": _enc(_groups),
	}
	_sampling = false
	doc["f64_check"] = _enc(_f64_check)
	var text := _splice_numbers(JSON.stringify(doc, "", false, false))
	var fa := FileAccess.open(out_path, FileAccess.WRITE)
	if fa == null:
		push_error("[geometry-fuzz] cannot write %s (error %d)" % [out_path, FileAccess.get_open_error()])
		quit(1)
		return
	fa.store_string(text)
	fa.close()
	var total := 0
	for k in _groups:
		total += _groups[k].count
	print("[geometry-fuzz] wrote %s (%d bytes, %d groups, %d cases)" % [out_path, text.length(), _groups.size(), total])
	quit(0)
