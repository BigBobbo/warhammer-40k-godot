extends SceneTree
## Phase 1 geometry parity oracle: exports golden cases for every Godot
## geometry function the rules depend on, computed by calling the REAL Godot
## functions (Measurement, BaseShape subclasses, Geometry2D, EnhancedLineOfSight,
## TerrainManager, MissionManager, AttackSequence, RulesEngine).
## The web engine (web/packages/engine/src/geometry/) replays these cases.
## Spec: .llm/geometry-port-spec.md   Plan: .llm/web-migration-plan.md §3, §4 Phase 1.4
##
## Usage (from the repo root):
##   godot --headless --path 40k --script res://tools/parity/export_geometry_goldens.gd -- [out.json]
## Default output: <repo>/web/packages/engine/test/fixtures/godot-geometry-goldens.json
##
## Conventions in the output (Godot units, converted at the TS boundary):
##   positions / polygons / distances : board px (40 px per inch), Vector2 = [x, y]
##   Vector2 components are float32 in Godot; every recorded value is the exact
##   double the float32 widens to. Doubles are written with 17+ significant
##   digits (JSON full_precision); "f64_check" lists [decimal, little-endian
##   hex] pairs so the consumer can prove the decimal encoding is lossless.
##   Non-finite floats are written as the strings "Infinity", "-Infinity", "NaN".
##   model rotation : radians.  base sizes : mm.  elevation(_inches) : inches.
## Every group uses its own fixed RandomNumberGenerator seed, so adding or
## reordering groups never changes another group's cases.

const PX := 40.0
const CIRC_MM := [25, 28, 32, 40, 50, 60, 80, 90, 100, 130, 160]
const OVAL_DIMS := [[60, 35], [75, 42], [42, 75], [90, 52], [105, 70], [120, 92], [150, 95], [95, 150], [170, 105], [180, 110]]
const RECT_DIMS := [[100, 60], [180, 100], [100, 180], [120, 80], [170, 109], [60, 60]]
const GAPS_IN := [0.0, 0.0001, 0.01, 0.05, 0.1, 0.5, 1.0, 1.05, 1.95, 2.0, 2.04, 2.05, 2.06, 2.1, 3.0, 3.78740157, 5.0, 6.0, 8.0, 9.0, 9.05, 12.0, 18.0, 24.0]
const REAL_LAYOUT := "take_and_hold_mirror_1"

var M      # Measurement autoload
var TM     # TerrainManager autoload
var ELOS   # EnhancedLineOfSight autoload (static funcs)
var MM     # MissionManager autoload
var RE     # RulesEngine autoload
var SS     # SettingsService autoload
var DZD    # DeploymentZoneData script (loaded at runtime: it references the Measurement autoload global)

var _mid := 0
var _fcount := 0
var _f64_check: Array = []
var _real_features: Array = []
var _synth_features: Array = []
var _layouts_out: Dictionary = {}
var _groups: Dictionary = {}

# ───────────────────────────────────────────────────────────── helpers ──

func _rng(seed_value: int) -> RandomNumberGenerator:
	var r := RandomNumberGenerator.new()
	r.seed = seed_value
	return r

func _pick(rng: RandomNumberGenerator, arr: Array):
	return arr[rng.randi_range(0, arr.size() - 1)]

func _rand_rot(rng: RandomNumberGenerator) -> float:
	var choices := [0.0, PI / 2.0, PI / 4.0, PI, -PI / 3.0, 3.0 * PI / 2.0, 0.1]
	if rng.randf() < 0.4:
		return rng.randf_range(-PI, PI)
	return _pick(rng, choices)

func _rand_pos(rng: RandomNumberGenerator, lo := Vector2(80, 80), hi := Vector2(1680, 2320)) -> Vector2:
	var p := Vector2(rng.randf_range(lo.x, hi.x), rng.randf_range(lo.y, hi.y))
	# a third of positions are snapped to whole / half px (UI snapping produces these)
	var k := rng.randi_range(0, 2)
	if k == 0:
		p = p.round()
	elif k == 1:
		p = (p * 2.0).round() / 2.0
	return p

func _make_model(bt: String, size, pos: Vector2, rot: float) -> Dictionary:
	var m := {"id": "m%d" % _mid, "base_type": bt}
	_mid += 1
	match bt:
		"circular":
			m["base_mm"] = int(size)
			m["base_dimensions"] = {}
		_:
			if size is Array and size.size() == 2:
				m["base_mm"] = int(size[0])
				m["base_dimensions"] = {"length": float(size[0]), "width": float(size[1])}
			else:
				# missing dimensions -> create_base_shape falls back to base_mm / base_mm*0.6
				m["base_mm"] = int(size)
				m["base_dimensions"] = {}
	m["position"] = pos
	m["rotation"] = rot
	return m

func _rand_model(rng: RandomNumberGenerator, bt: String = "", pos = null) -> Dictionary:
	if bt == "":
		bt = _pick(rng, ["circular", "circular", "oval", "rectangular"])
	var size
	match bt:
		"circular":
			size = _pick(rng, CIRC_MM)
		"oval":
			size = _pick(rng, OVAL_DIMS) if rng.randf() > 0.08 else _pick(rng, [60, 90, 120])
		_:
			size = _pick(rng, RECT_DIMS) if rng.randf() > 0.08 else _pick(rng, [100, 150])
	var p: Vector2 = pos if pos != null else _rand_pos(rng)
	var rot := 0.0 if (bt == "circular" and rng.randf() < 0.7) else _rand_rot(rng)
	return _make_model(bt, size, p, rot)

func _dir(angle: float) -> Vector2:
	return Vector2(cos(angle), sin(angle))

## Place model b along `angle` from a so that Godot's own edge-to-edge distance
## is (to float precision) gap_in inches. Secant refinement on the centre distance.
func _place_at_gap(a: Dictionary, b: Dictionary, gap_in: float, angle: float) -> void:
	var target := gap_in * PX
	var d := _dir(angle)
	# start from the circumscribed radii (never overlapping), then refine
	var c0: float = M.base_extent_px(a) + M.base_extent_px(b) + target
	var c1 := c0 - 10.0
	b["position"] = a.position + d * c0
	var f0: float = M.model_to_model_distance_px(a, b) - target
	b["position"] = a.position + d * c1
	var f1: float = M.model_to_model_distance_px(a, b) - target
	for i in 30:
		if absf(f1) < 1e-4 or absf(f1 - f0) < 1e-9:
			break
		var c2 := c1 - f1 * (c1 - c0) / (f1 - f0)
		c0 = c1
		f0 = f1
		c1 = maxf(c2, 0.0)
		b["position"] = a.position + d * c1
		f1 = M.model_to_model_distance_px(a, b) - target

func _rand_poly(rng: RandomNumberGenerator, center: Vector2, rmin: float, rmax: float, n: int, convex: bool) -> PackedVector2Array:
	var angs := []
	for i in n:
		angs.append(rng.randf_range(0.0, TAU))
	angs.sort()
	var poly := PackedVector2Array()
	var r := rng.randf_range(rmin, rmax)
	for a in angs:
		var rr: float = r if convex else rng.randf_range(rmin, rmax)
		poly.append((center + _dir(a) * rr).round())
	return poly

func _rect_poly(center: Vector2, half: Vector2, rot: float) -> PackedVector2Array:
	var poly := PackedVector2Array()
	for c in [Vector2(-half.x, -half.y), Vector2(half.x, -half.y), Vector2(half.x, half.y), Vector2(-half.x, half.y)]:
		poly.append(center + c.rotated(rot))
	return poly

func _any_poly(rng: RandomNumberGenerator, center: Vector2) -> PackedVector2Array:
	var k := rng.randi_range(0, 4)
	match k:
		0:
			return _rect_poly(center, Vector2(rng.randi_range(40, 400), rng.randi_range(40, 400)), 0.0)
		1:
			return _rect_poly(center, Vector2(rng.randi_range(40, 400), rng.randi_range(40, 400)), _rand_rot(rng))
		2:
			return _rand_poly(rng, center, 60.0, 400.0, rng.randi_range(3, 9), true)
		3:
			return _rand_poly(rng, center, 40.0, 400.0, rng.randi_range(5, 12), false)
		_:
			var real: Dictionary = _pick(rng, _real_features)
			return real.polygon
	return PackedVector2Array()

## A point near polygon `poly`: a vertex, an edge point, or a jittered/inside/outside point.
func _point_near_poly(rng: RandomNumberGenerator, poly: PackedVector2Array) -> Dictionary:
	var n := poly.size()
	var i := rng.randi_range(0, n - 1)
	var a := poly[i]
	var b := poly[(i + 1) % n]
	var kind: String = _pick(rng, ["vertex", "edge_mid", "edge_t", "edge_nudge_in", "edge_nudge_out", "random", "random"])
	var p := Vector2.ZERO
	match kind:
		"vertex":
			p = a
		"edge_mid":
			p = (a + b) * 0.5
		"edge_t":
			p = a.lerp(b, rng.randf())
		"edge_nudge_in", "edge_nudge_out":
			var e := a.lerp(b, rng.randf())
			var nrm := Vector2(-(b - a).y, (b - a).x).normalized()
			var eps: float = _pick(rng, [0.001, 0.01, 0.1, 1.0])
			p = e + nrm * eps * (1.0 if kind == "edge_nudge_in" else -1.0)
		_:
			var mn := poly[0]
			var mx := poly[0]
			for v in poly:
				mn = mn.min(v)
				mx = mx.max(v)
			p = Vector2(rng.randf_range(mn.x - 60, mx.x + 60), rng.randf_range(mn.y - 60, mx.y + 60))
	return {"kind": kind, "p": p}

func _poly_center(poly) -> Vector2:
	var s := Vector2.ZERO
	for v in poly:
		s += v
	return s / float(poly.size())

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
		return "0.0"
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
	print("[geometry-goldens] %-58s %5d cases" % [name, cases.size()])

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
	TM.terrain_features = features

# ─────────────────────────────────────────────────────────── layouts ──

func _build_synthetic_layout() -> Array:
	# Hand-made layout covering every 11e piece class / category the rules branch on.
	var f := []
	var mk = func(id: String, type: String, poly: PackedVector2Array, extra: Dictionary) -> Dictionary:
		var d := {"id": id, "type": type, "polygon": poly, "height_category": "tall", "position": _poly_center(poly),
			"size": Vector2.ZERO, "rotation": 0.0, "traits": [],
			"can_move_through": {"INFANTRY": true, "VEHICLE": false, "MONSTER": false}}
		for k in extra:
			d[k] = extra[k]
		return d
	# legacy (no piece_class) dense ruin: its own area AND a Solid feature
	f.append(mk.call("legacy_ruin", "ruins", _rect_poly(Vector2(400, 600), Vector2(120, 80), 0.0), {"traits": ["obscuring"]}))
	# area boundary + parented dense wall feature + light feature
	f.append(mk.call("area_A", "ruins", _rect_poly(Vector2(1200, 600), Vector2(200, 160), 0.0), {"piece_class": "area", "category": "dense", "height_inches": 5.0, "traits": ["difficult_ground"]}))
	f.append(mk.call("wall_A1", "ruins", _rect_poly(Vector2(1200, 560), Vector2(140, 10), 0.0), {"piece_class": "feature", "category": "dense", "height_inches": 5.0, "parent_area_id": "area_A"}))
	f.append(mk.call("low_wall_A2", "wall", _rect_poly(Vector2(1150, 680), Vector2(60, 6), 0.3), {"piece_class": "feature", "category": "dense", "height_inches": 1.5, "parent_area_id": "area_A"}))
	f.append(mk.call("light_A3", "barricade", _rect_poly(Vector2(1300, 700), Vector2(40, 8), 0.0), {"piece_class": "feature", "category": "light", "height_inches": 1.0, "parent_area_id": "area_A"}))
	# linked boundary halves (one area via link_group), slanted
	var t1 := PackedVector2Array([Vector2(700, 1100), Vector2(1000, 1000), Vector2(1000, 1200), Vector2(700, 1300)])
	var t2 := PackedVector2Array([Vector2(1000, 1000), Vector2(1300, 1100), Vector2(1300, 1300), Vector2(1000, 1200)])
	f.append(mk.call("center_L", "ruins", t1, {"piece_class": "area", "category": "light", "height_inches": 0.0, "link_group": "Center"}))
	f.append(mk.call("center_R", "ruins", t2, {"piece_class": "area", "category": "light", "height_inches": 0.0, "link_group": "Center"}))
	# exposed crater (never blocks sight), woods (dense by type), container (dense, tall)
	f.append(mk.call("crater", "crater", _rand_poly(_rng(7), Vector2(400, 1700), 80, 120, 7, true), {"height_category": "low"}))
	f.append(mk.call("woods", "woods", _rand_poly(_rng(8), Vector2(1300, 1800), 60, 160, 9, false), {"height_category": "medium", "traits": ["difficult_ground"]}))
	f.append(mk.call("container", "container", _rect_poly(Vector2(800, 2000), Vector2(100, 40), PI / 6.0), {"piece_class": "feature", "category": "dense", "height_inches": 4.0}))
	# barricade (engagement range 2" through it) + a vertex at the board origin quadrant
	f.append(mk.call("barricade_1", "barricade", _rect_poly(Vector2(800, 400), Vector2(80, 6), 0.0), {"height_category": "low"}))
	f.append(mk.call("barricade_2", "barricade", PackedVector2Array([Vector2(1500, 1500), Vector2(1600, 1450), Vector2(1604, 1458), Vector2(1504, 1508)]), {"height_category": "low"}))
	# legacy wall segments (walls arrays) on a low piece
	var lw = mk.call("walled_low", "statuary", _rect_poly(Vector2(400, 1200), Vector2(100, 100), 0.0), {"height_category": "low"})
	lw["walls"] = [
		{"id": "walled_low_w1", "start": Vector2(300, 1150), "end": Vector2(500, 1150), "type": "solid", "blocks_movement": {"INFANTRY": false, "VEHICLE": true, "MONSTER": true}, "blocks_los": true},
		{"id": "walled_low_w2", "start": Vector2(450, 1100), "end": Vector2(450, 1300), "type": "window", "blocks_movement": {"INFANTRY": false, "VEHICLE": true, "MONSTER": true}, "blocks_los": false},
	]
	f.append(lw)
	return f

# ──────────────────────────────────────────────────────────── groups ──

func g_vector2_distance() -> void:
	var s := 101
	var rng := _rng(s)
	var cases := []
	for i in 260:
		var a := _rand_pos(rng, Vector2(-50, -50), Vector2(1800, 2450))
		var b: Vector2
		if i < 60:
			b = a + _dir(rng.randf_range(-PI, PI)) * (float(_pick(rng, GAPS_IN)) * PX)
		else:
			b = _rand_pos(rng, Vector2(-50, -50), Vector2(1800, 2450))
		cases.append({"in": {"a": a, "b": b}, "out": {"distance_px": M.distance_px(a, b), "distance_inches": M.distance_inches(a, b), "distance_squared": a.distance_squared_to(b)}})
	_group("Vector2.distance_to (Measurement.distance_px/_inches)", "Measurement.gd:58,62 (core Vector2::distance_to, float32)", s, cases,
		"distance_px is computed in float32 (real_t) then widened; distance_inches = that / 40.0 in double.")

func g_polyline() -> void:
	var s := 102
	var rng := _rng(s)
	var cases := []
	for i in 220:
		var n := rng.randi_range(0, 9)
		var pts := []
		var p := _rand_pos(rng)
		for k in n:
			pts.append(p)
			p = p + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, 300.0)
		cases.append({"in": {"points": pts}, "out": {"px": M.distance_polyline_px(pts), "inches": M.distance_polyline_inches(pts)}})
	_group("Measurement.distance_polyline_px", "Measurement.gd:65,77", s, cases, "Sum of float32 Vector2.distance_to segments, accumulated in double.")

func g_base_radius() -> void:
	var s := 103
	var cases := []
	for mm in range(1, 201):
		cases.append({"in": {"base_mm": mm}, "out": {"base_radius_px": M.base_radius_px(mm), "mm_to_px": M.mm_to_px(mm), "px_to_mm": M.px_to_mm(float(mm))}})
	for x in [0.0, 0.5, 28.5, 32.9, 31.999, 40.4]:
		var mmf: float = x
		cases.append({"in": {"base_mm": mmf, "note": "float base_mm truncated by the typed int parameter"}, "out": {"base_radius_px": M.base_radius_px(mmf), "mm_to_px": M.mm_to_px(mmf), "px_to_mm": M.px_to_mm(mmf)}})
	_group("Measurement.base_radius_px / mm_to_px / px_to_mm", "Measurement.gd:13-28", s, cases, "base_radius_px(base_mm: int) truncates a float base_mm toward zero before converting.")

func g_base_extent_and_shape() -> void:
	var s := 104
	var rng := _rng(s)
	var cases := []
	for i in 240:
		var m := _rand_model(rng)
		var shape = M.create_base_shape(m)
		cases.append({"in": {"model": m}, "out": {"type": shape.get_type(), "bounds": shape.get_bounds(), "base_extent_px": M.base_extent_px(m)}})
	# unknown base_type falls back to circular
	var odd := _make_model("hexagon", 40, Vector2(100, 100), 0.0)
	var sh = M.create_base_shape(odd)
	cases.append({"in": {"model": odd}, "out": {"type": sh.get_type(), "bounds": sh.get_bounds(), "base_extent_px": M.base_extent_px(odd)}})
	_group("Measurement.create_base_shape + get_bounds + base_extent_px", "Measurement.gd:30 base_extent_px, :91 create_base_shape; bases/*.gd get_bounds", s, cases)

func g_contains_point() -> void:
	var s := 105
	var rng := _rng(s)
	var cases := []
	for bt in ["circular", "oval", "rectangular"]:
		for i in 70:
			var m := _rand_model(rng, bt)
			var shape = M.create_base_shape(m)
			var b: Rect2 = shape.get_bounds()
			var ang := rng.randf_range(-PI, PI)
			var local: Vector2
			var kind: String = _pick(rng, ["boundary", "boundary", "scaled", "random", "center"])
			match kind:
				"boundary", "scaled":
					var k := 1.0
					if kind == "scaled":
						k = _pick(rng, [0.999, 0.9999, 1.0001, 1.001, 0.5, 1.5])
					if bt == "rectangular":
						var corner_or_edge = rng.randi_range(0, 2)
						var hx := b.size.x / 2.0
						var hy := b.size.y / 2.0
						if corner_or_edge == 0:
							local = Vector2(hx * _pick(rng, [-1.0, 1.0]), hy * _pick(rng, [-1.0, 1.0])) * k
						else:
							local = Vector2(hx * k, rng.randf_range(-hy, hy)) if corner_or_edge == 1 else Vector2(rng.randf_range(-hx, hx), hy * k)
					else:
						local = Vector2(b.size.x / 2.0 * cos(ang), b.size.y / 2.0 * sin(ang)) * k
				"center":
					local = Vector2.ZERO
				_:
					local = Vector2(rng.randf_range(-b.size.x, b.size.x), rng.randf_range(-b.size.y, b.size.y))
			var world: Vector2 = shape.to_world_space(local, m.position, m.rotation)
			cases.append({"in": {"model": m, "point": world, "kind": kind}, "out": shape.contains_point(world, m.position, m.rotation)})
	_group("BaseShape.contains_point", "bases/CircularBase.gd:26, OvalBase.gd:44, RectangularBase.gd:48 contains_point", s, cases)

func g_closest_edge_point() -> void:
	var s := 106
	var rng := _rng(s)
	var cases := []
	for bt in ["circular", "oval", "rectangular"]:
		for i in 70:
			var m := _rand_model(rng, bt)
			var shape = M.create_base_shape(m)
			var p: Vector2
			var kind: String = _pick(rng, ["outside", "outside", "inside", "center", "near_center", "far"])
			match kind:
				"center":
					p = m.position
				"near_center":
					p = m.position + _dir(rng.randf_range(-PI, PI)) * 0.004
				"inside":
					p = m.position + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, 20.0)
				"far":
					p = m.position + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(400.0, 2000.0)
				_:
					p = m.position + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(20.0, 300.0)
			cases.append({"in": {"model": m, "point": p, "kind": kind}, "out": {"edge_point": shape.get_closest_edge_point(p, m.position, m.rotation), "model_edge_to_point_distance_px": M.model_edge_to_point_distance_px(m, p)}})
	_group("BaseShape.get_closest_edge_point (+ Measurement.model_edge_to_point_distance_px)", "bases/CircularBase.gd:49, OvalBase.gd:106, RectangularBase.gd:94 get_closest_edge_point; Measurement.gd:117", s, cases,
		"Oval closest point is the eccentric-angle projection atan2(y/b, x/a), NOT the true closest point; ports must copy it.")

func _pair_cases(rng: RandomNumberGenerator, per_combo: int, with_gaps: bool) -> Array:
	var out := []
	var types := ["circular", "oval", "rectangular"]
	for ta in types:
		for tb in types:
			for i in per_combo:
				var a := _rand_model(rng, ta)
				var b := _rand_model(rng, tb)
				var ang: float = rng.randf_range(-PI, PI) if rng.randf() < 0.7 else _pick(rng, [0.0, PI / 2.0, PI, -PI / 2.0, PI / 4.0])
				if with_gaps and i % 2 == 0:
					_place_at_gap(a, b, _pick(rng, GAPS_IN), ang)
				else:
					b["position"] = a.position + _dir(ang) * rng.randf_range(0.0, 600.0)
				out.append([a, b])
	return out

func g_models_overlap() -> void:
	var s := 107
	var rng := _rng(s)
	var cases := []
	for pr in _pair_cases(rng, 24, true):
		cases.append({"in": {"a": pr[0], "b": pr[1]}, "out": {"overlap_ab": M.models_overlap(pr[0], pr[1]), "overlap_ba": M.models_overlap(pr[1], pr[0])}})
	# exactly touching circles on an axis (distance == r1 + r2): strict "<" => no overlap
	for mm in [25, 32, 40, 60]:
		var a := _make_model("circular", mm, Vector2(400, 400), 0.0)
		var b := _make_model("circular", mm, Vector2(400 + M.base_radius_px(mm) * 2.0, 400), 0.0)
		cases.append({"in": {"a": a, "b": b, "kind": "touching_axis"}, "out": {"overlap_ab": M.models_overlap(a, b), "overlap_ba": M.models_overlap(b, a)}})
	_group("Measurement.models_overlap (BaseShape.overlaps_with, all 9 shape pairs)", "Measurement.gd:194; CircularBase.gd:61, OvalBase.gd:133, RectangularBase.gd:133 overlaps_with (+ :196 _get_world_corners, :213 _segment_intersects_circle, :221 _rectangles_overlap_sat)", s, cases,
		"overlaps_with is NOT symmetric for mixed shapes (different sampling); both orders are recorded.")

func g_model_distance() -> void:
	var s := 108
	var rng := _rng(s)
	var cases := []
	for pr in _pair_cases(rng, 18, true):
		var a: Dictionary = pr[0]
		var b: Dictionary = pr[1]
		cases.append({"in": {"a": a, "b": b}, "out": {"px": M.model_to_model_distance_px(a, b), "inches": M.model_to_model_distance_inches(a, b), "px_ba": M.model_to_model_distance_px(b, a)}})
	# exact circle thresholds on axis / diagonal
	for g in GAPS_IN:
		for diag in [false, true]:
			var a := _make_model("circular", 32, Vector2(300, 300), 0.0)
			var b := _make_model("circular", 40, Vector2.ZERO, 0.0)
			var cd: float = M.base_radius_px(32) + M.base_radius_px(40) + g * PX
			b["position"] = a.position + (Vector2(cd, 0) if not diag else Vector2(1, 1).normalized() * cd)
			cases.append({"in": {"a": a, "b": b, "kind": "circle_gap_%s" % str(g)}, "out": {"px": M.model_to_model_distance_px(a, b), "inches": M.model_to_model_distance_inches(a, b), "px_ba": M.model_to_model_distance_px(b, a)}})
	_group("Measurement.model_to_model_distance_px / _inches", "Measurement.gd:132,175", s, cases,
		"Iterative closest-point refinement (1 seed + up to 4 rounds, 0.1px convergence); not symmetric for non-circles.")

func g_coherency_pair() -> void:
	var s := 109
	var rng := _rng(s)
	var cases := []
	for i in 260:
		var a := _rand_model(rng, "circular" if rng.randf() < 0.7 else "")
		var b := _rand_model(rng, "circular" if rng.randf() < 0.7 else "")
		var g: float = _pick(rng, [1.9, 1.99, 2.0, 2.04, 2.049, 2.05, 2.0501, 2.051, 2.06, 2.5, 0.0, 0.5])
		_place_at_gap(a, b, g, rng.randf_range(-PI, PI))
		if rng.randf() < 0.4:
			a["elevation"] = float(_pick(rng, [0.0, 3.0, 5.0]))
			b["elevation"] = float(_pick(rng, [0.0, 4.9, 5.0, 5.05, 5.06, 8.0, 10.06]))
		cases.append({"in": {"a": a, "b": b}, "out": {"within": M.is_within_coherency(a, b), "horizontal_in": M.model_to_model_distance_inches(a, b), "vertical_in": M.model_vertical_distance_inches(a, b)}})
	_group("Measurement.is_within_coherency", "Measurement.gd:178,185", s, cases, "horizontal <= 2.05 and |elevation diff| <= 5.05 (model key 'elevation', NOT 'elevation_inches').")

func g_engagement() -> void:
	var s := 110
	var rng := _rng(s)
	var cases := []
	for i in 260:
		var a := _rand_model(rng)
		var b := _rand_model(rng)
		var g: float = _pick(rng, [0.0, 0.99, 1.0, 1.0001, 1.01, 1.99, 2.0, 2.0001, 2.01, 3.0])
		_place_at_gap(a, b, g, rng.randf_range(-PI, PI))
		if rng.randf() < 0.3:
			a["elevation"] = float(_pick(rng, [0.0, 3.0]))
			b["elevation"] = float(_pick(rng, [0.0, 5.0, 8.0, 8.0001, 9.0]))
		var er: float = _pick(rng, [-1.0, -1.0, 1.0, 2.0])
		cases.append({"in": {"a": a, "b": b, "er_inches": er, "edition": GameConstants.edition}, "out": {"in_er": M.is_in_engagement_range_shape_aware(a, b, er), "distance_px": M.model_to_model_distance_px(a, b)}})
	_group("Measurement.is_in_engagement_range_shape_aware", "Measurement.gd:362", s, cases,
		"er_inches < 0 => GameConstants.engagement_range_inches() (2.0 at edition 11). Horizontal test is distance_px > er*40 (no tolerance); vertical <= 5.0.")

func g_overlaps_wall() -> void:
	var s := 111
	var rng := _rng(s)
	var cases := []
	for bt in ["circular", "oval", "rectangular"]:
		for i in 72:
			var m := _rand_model(rng, bt)
			var shape = M.create_base_shape(m)
			var ext: float = M.base_extent_px(m)
			var kind: String = _pick(rng, ["random", "tangent", "through", "degenerate", "far", "endpoint_inside"])
			var a: Vector2
			var b: Vector2
			match kind:
				"tangent":
					var ang := rng.randf_range(-PI, PI)
					var ep: Vector2 = shape.get_closest_edge_point(m.position + _dir(ang) * 500.0, m.position, m.rotation)
					var t := Vector2(-sin(ang), cos(ang))
					var nudge: float = _pick(rng, [0.0, 0.01, -0.01, 0.5])
					a = ep + _dir(ang) * nudge - t * 200.0
					b = ep + _dir(ang) * nudge + t * 200.0
				"through":
					a = m.position + _dir(rng.randf_range(-PI, PI)) * (ext + 50.0)
					b = m.position + _dir(rng.randf_range(-PI, PI)) * (ext + 50.0)
				"degenerate":
					a = m.position + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, ext * 1.2)
					b = a
				"far":
					a = m.position + Vector2(ext + 100.0, -200.0)
					b = m.position + Vector2(ext + 100.0, 200.0)
				"endpoint_inside":
					a = m.position + _dir(rng.randf_range(-PI, PI)) * ext * 0.3
					b = a + _dir(rng.randf_range(-PI, PI)) * 10.0
				_:
					a = m.position + Vector2(rng.randf_range(-200, 200), rng.randf_range(-200, 200))
					b = m.position + Vector2(rng.randf_range(-200, 200), rng.randf_range(-200, 200))
			var wall := {"start": a, "end": b}
			cases.append({"in": {"model": m, "wall": wall, "kind": kind}, "out": M.model_overlaps_wall(m, wall)})
	_group("Measurement.model_overlaps_wall (BaseShape.overlaps_with_segment)", "Measurement.gd:267; CircularBase.gd:87, OvalBase.gd:209, RectangularBase.gd:253 overlaps_with_segment", s, cases)

func g_outside_board() -> void:
	var s := 112
	var rng := _rng(s)
	var cases := []
	var W: float = SS.get_board_width_px()
	var H: float = SS.get_board_height_px()
	for i in 260:
		var m := _rand_model(rng)
		var b: Rect2 = M.create_base_shape(m).get_bounds()
		var edge := rng.randi_range(0, 4)
		var nudge: float = _pick(rng, [0.0, 0.001, -0.001, 0.5, -0.5, 5.0, -5.0])
		var p := _rand_pos(rng)
		match edge:
			0:
				p.x = -b.position.x + nudge
			1:
				p.y = -b.position.y + nudge
			2:
				p.x = W - (b.position.x + b.size.x) + nudge
			3:
				p.y = H - (b.position.y + b.size.y) + nudge
		cases.append({"in": {"pos": p, "model": m}, "out": M.model_outside_board(p, m)})
	_group("Measurement.model_outside_board", "Measurement.gd:328", s, cases,
		"Uses the UNROTATED local AABB of the base (rotation ignored). Board %sx%s px." % [str(W), str(H)])

func g_point_to_line() -> void:
	var s := 113
	var rng := _rng(s)
	var cases := []
	for i in 260:
		var a := _rand_pos(rng)
		var b: Vector2 = a if i % 13 == 0 else a + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, 400.0)
		var kind: String = _pick(rng, ["random", "beyond_end", "before_start", "on_segment", "perp"])
		var p: Vector2
		match kind:
			"beyond_end":
				p = b + (b - a) * rng.randf_range(0.0, 1.0) + Vector2(rng.randf_range(-20, 20), rng.randf_range(-20, 20))
			"before_start":
				p = a - (b - a) * rng.randf_range(0.0, 1.0)
			"on_segment":
				p = a.lerp(b, rng.randf())
			"perp":
				var t := rng.randf()
				var nrm := Vector2(-(b - a).y, (b - a).x).normalized()
				p = a.lerp(b, t) + nrm * rng.randf_range(-100, 100)
			_:
				p = _rand_pos(rng)
		cases.append({"in": {"point": p, "a": a, "b": b, "kind": kind}, "out": M.point_to_line_distance(p, a, b)})
	_group("Measurement.point_to_line_distance", "Measurement.gd:379", s, cases)

func g_circle_wholly_in_polygon() -> void:
	var s := 114
	var rng := _rng(s)
	var cases := []
	for i in 230:
		var c := _rand_pos(rng, Vector2(300, 300), Vector2(1400, 2000))
		var poly := _any_poly(rng, c)
		var r: float = M.base_radius_px(_pick(rng, CIRC_MM))
		var center: Vector2 = c
		var kind: String = _pick(rng, ["center", "tangent", "random"])
		if kind == "tangent":
			var j := rng.randi_range(0, poly.size() - 1)
			var a := poly[j]
			var b := poly[(j + 1) % poly.size()]
			var e := a.lerp(b, rng.randf_range(0.2, 0.8))
			var nrm := Vector2(-(b - a).y, (b - a).x).normalized()
			if not Geometry2D.is_point_in_polygon(e + nrm, poly):
				nrm = -nrm
			center = e + nrm * (r + float(_pick(rng, [0.0, 0.001, -0.001, 1.0])))
		elif kind == "random":
			center = c + Vector2(rng.randf_range(-300, 300), rng.randf_range(-300, 300))
		cases.append({"in": {"center": center, "radius": r, "polygon": poly, "kind": kind}, "out": M.circle_wholly_in_polygon(center, r, poly)})
	_group("Measurement.circle_wholly_in_polygon", "Measurement.gd:394", s, cases, "Edge test is dist < radius => false, so a tangent circle counts as wholly within.")

func _zone_polys() -> Array:
	var out := []
	for t in DZD.DEPLOYMENT_TYPES:
		for z in DZD.get_zones_px(t):
			out.append({"type": t, "player": z.player, "poly": z.poly})
	return out

func g_shape_wholly_in_polygon() -> void:
	var s := 115
	var rng := _rng(s)
	var cases := []
	var zones := _zone_polys()
	for i in 220:
		var poly: PackedVector2Array
		var src := "random"
		var m: Dictionary
		if i % 2 == 0 and zones.size() > 0:
			var z: Dictionary = _pick(rng, zones)
			poly = z.poly
			src = "zone:%s:p%s" % [z.type, str(z.player)]
			var q := _point_near_poly(rng, poly)
			m = _rand_model(rng, "", q.p)
		else:
			var c := _rand_pos(rng, Vector2(300, 300), Vector2(1400, 2000))
			poly = _any_poly(rng, c)
			m = _rand_model(rng, "", c + Vector2(rng.randf_range(-200, 200), rng.randf_range(-200, 200)))
		var rot: float = m.rotation
		cases.append({"in": {"center": m.position, "model": m, "rotation": rot, "polygon": poly, "polygon_src": src}, "out": M.shape_wholly_in_polygon(m.position, m, rot, poly)})
	_group("Measurement.shape_wholly_in_polygon", "Measurement.gd:462", s, cases,
		"Circle: exact (circle_wholly_in_polygon). Oval: 16 perimeter samples. Rect: 4 corners. Uses the `rotation` argument, not model.rotation.")

func g_model_overlaps_polygon() -> void:
	var s := 116
	var rng := _rng(s)
	var cases := []
	for i in 260:
		var c := _rand_pos(rng, Vector2(300, 300), Vector2(1400, 2000))
		var poly := _any_poly(rng, c) if i % 10 != 0 else PackedVector2Array([c, c + Vector2(10, 0)])
		var q := _point_near_poly(rng, poly) if poly.size() >= 3 else {"p": c}
		var m := _rand_model(rng, "", q.p + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, 60.0))
		cases.append({"in": {"model": m, "polygon": poly}, "out": M.model_overlaps_polygon(m, poly)})
	_group("Measurement.model_overlaps_polygon", "Measurement.gd:414", s, cases)

func g_model_within_px_of_polygon() -> void:
	var s := 117
	var rng := _rng(s)
	var cases := []
	for i in 220:
		var c := _rand_pos(rng, Vector2(300, 300), Vector2(1400, 2000))
		var poly := _any_poly(rng, c)
		var q := _point_near_poly(rng, poly)
		var m := _rand_model(rng, "", q.p + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, 400.0))
		var margin: float = float(_pick(rng, [0.0, 1.0, 2.0, 3.0, 6.0, 9.0])) * PX
		cases.append({"in": {"model": m, "polygon": poly, "margin_px": margin}, "out": M.model_within_px_of_polygon(m, poly, margin)})
	_group("Measurement.model_within_px_of_polygon", "Measurement.gd:441", s, cases, "Overlap is shape-aware; the margin test uses the circular base_mm radius for every shape.")

func g_nearest_non_overlapping() -> void:
	var s := 118
	var rng := _rng(s)
	var cases := []
	for i in 200:
		var m := _rand_model(rng, "circular" if rng.randf() < 0.7 else "")
		var ideal := _rand_pos(rng)
		var occ := []
		for k in rng.randi_range(0, 6):
			occ.append(_rand_model(rng, "", ideal + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, 80.0)))
		var rings: int = _pick(rng, [48, 48, 4, 1])
		cases.append({"in": {"model": m, "ideal": ideal, "occupied": occ, "max_rings": rings}, "out": M.find_nearest_non_overlapping_position(m, ideal, occ, rings)})
	_group("Measurement.find_nearest_non_overlapping_position", "Measurement.gd:230 (+ :219 model_overlaps_any)", s, cases)

func g_segment_intersects_segment() -> void:
	var s := 119
	var rng := _rng(s)
	var cases := []
	for i in 300:
		var a := _rand_pos(rng)
		var b := _rand_pos(rng)
		var c: Vector2
		var d: Vector2
		var kind: String = _pick(rng, ["random", "random", "crossing", "t_junction", "shared_endpoint", "collinear", "parallel", "zero_a", "zero_b", "near_parallel", "origin", "touch_eps"])
		match kind:
			"crossing":
				var m := a.lerp(b, rng.randf())
				var dd := _dir(rng.randf_range(-PI, PI)) * rng.randf_range(10, 300)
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
			"parallel":
				var off := Vector2(-(b - a).y, (b - a).x).normalized() * rng.randf_range(0.0001, 50)
				c = a + off
				d = b + off
			"zero_a":
				b = a
				c = a + Vector2(-30, -10)
				d = a + Vector2(30, 10)
			"zero_b":
				c = a.lerp(b, rng.randf())
				d = c
			"near_parallel":
				c = a + Vector2(0, 5)
				d = b + Vector2(0, 5) + _dir(rng.randf_range(-PI, PI)) * 0.0005
			"origin":
				a = Vector2(-rng.randf_range(10, 300), -rng.randf_range(10, 300))
				b = -a
				c = Vector2(-rng.randf_range(10, 300), rng.randf_range(10, 300))
				d = -c
			"touch_eps":
				var e := a.lerp(b, rng.randf())
				var nrm := Vector2(-(b - a).y, (b - a).x).normalized()
				c = e + nrm * float(_pick(rng, [0.0, 1e-6, 1e-4, 1e-3]))
				d = c + nrm * rng.randf_range(10, 200)
			_:
				c = _rand_pos(rng)
				d = _rand_pos(rng)
		var r = Geometry2D.segment_intersects_segment(a, b, c, d)
		cases.append({"in": {"a": a, "b": b, "c": c, "d": d, "kind": kind}, "out": {"hit": r != null, "point": r, "truthy": true if r else false}})
	_group("Geometry2D.segment_intersects_segment", "godot 4.4.1 core/math/geometry_2d.h:178-215", s, cases,
		"Returns null or the float32 point. 'truthy' records GDScript `if result:` — a Vector2(0,0) hit is FALSY (callers that test truthiness miss hits at the board origin).")

func g_point_in_polygon() -> void:
	var s := 120
	var rng := _rng(s)
	var cases := []
	for i in 280:
		var c := _rand_pos(rng, Vector2(300, 300), Vector2(1400, 2000))
		var poly: PackedVector2Array
		if i % 40 == 0:
			poly = PackedVector2Array([c, c + Vector2(10, 0)])
		else:
			poly = _any_poly(rng, c)
		var q = _point_near_poly(rng, poly) if poly.size() >= 3 else {"kind": "degenerate_poly", "p": c}
		cases.append({"in": {"point": q.p, "polygon": poly, "kind": q.kind}, "out": Geometry2D.is_point_in_polygon(q.p, poly)})
	_group("Geometry2D.is_point_in_polygon", "godot 4.4.1 core/math/geometry_2d.h:372-407", s, cases,
		"Ray-cast to a far point (bbox max + extent*(1.221313,1.512312)); a ray hit whose point is_equal_approx the query point returns true (on-edge = inside).")

func g_segment_intersects_circle() -> void:
	var s := 121
	var rng := _rng(s)
	var cases := []
	for i in 220:
		var c := _rand_pos(rng)
		var r: float = M.base_radius_px(_pick(rng, CIRC_MM))
		var a := c + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, 3.0 * r)
		var b: Vector2
		var kind: String = _pick(rng, ["random", "tangent", "inside", "zero"])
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
			_:
				b = c + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, 3.0 * r)
		cases.append({"in": {"a": a, "b": b, "center": c, "radius": r, "kind": kind}, "out": Geometry2D.segment_intersects_circle(a, b, c, r)})
	_group("Geometry2D.segment_intersects_circle", "godot 4.4.1 core/math/geometry_2d.h:221-254", s, cases, "Returns the parametric t in [0,1] of the first hit, else -1 (float32 math).")

func g_circle_overlaps_polygon() -> void:
	var s := 122
	var rng := _rng(s)
	var cases := []
	for i in 220:
		var c := _rand_pos(rng, Vector2(300, 300), Vector2(1400, 2000))
		var poly := _any_poly(rng, c)
		var q := _point_near_poly(rng, poly)
		var r: float = M.base_radius_px(_pick(rng, CIRC_MM))
		var center: Vector2 = q.p + _dir(rng.randf_range(-PI, PI)) * (r + float(_pick(rng, [0.0, 0.01, -0.01, 5.0, -5.0, 40.0])))
		cases.append({"in": {"center": center, "radius": r, "polygon": poly}, "out": TM._circle_overlaps_polygon(center, r, poly)})
	_group("TerrainManager._circle_overlaps_polygon", "TerrainManager.gd:912", s, cases)

func g_segment_intersects_polygon() -> void:
	var s := 123
	var rng := _rng(s)
	var cases := []
	for i in 240:
		var c := _rand_pos(rng, Vector2(300, 300), Vector2(1400, 2000))
		var poly := _any_poly(rng, c)
		var a: Vector2
		var b: Vector2
		var kind: String = _pick(rng, ["random", "graze_vertex", "along_edge", "end_on_edge", "inside", "through", "origin_cross"])
		var j := rng.randi_range(0, poly.size() - 1)
		var v := poly[j]
		var w := poly[(j + 1) % poly.size()]
		match kind:
			"graze_vertex":
				a = v + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(50, 500)
				b = v + (v - a).normalized() * rng.randf_range(0, 300)
			"along_edge":
				a = v.lerp(w, rng.randf_range(-0.5, 0.3))
				b = v.lerp(w, rng.randf_range(0.7, 1.5))
			"end_on_edge":
				b = v.lerp(w, rng.randf())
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
				b = Vector2(30, 30)
				if rng.randf() < 0.5:
					b = Vector2(10, 10)
			_:
				a = _rand_pos(rng)
				b = c + Vector2(rng.randf_range(-300, 300), rng.randf_range(-300, 300))
		var dict_poly := []
		for p in poly:
			dict_poly.append({"x": p.x, "y": p.y})
		cases.append({"in": {"a": a, "b": b, "polygon": poly, "kind": kind}, "out": {
			"elos": ELOS._segment_intersects_polygon(a, b, poly),
			"elos_dict_poly": ELOS._segment_intersects_polygon(a, b, dict_poly),
			"check_line_intersects_terrain": TM.check_line_intersects_terrain(a, b, {"polygon": poly}),
			"point_in_a": ELOS._point_in_polygon(a, poly)}})
	_group("EnhancedLineOfSight._segment_intersects_polygon (+ TerrainManager.check_line_intersects_terrain)", "EnhancedLineOfSight.gd:713 (+ :737 _point_in_polygon); TerrainManager.gd:441 check_line_intersects_terrain", s, cases,
		"Both use `if segment_intersects_segment(...)` truthiness, so an edge crossing at exactly (0,0) is missed. check_line_intersects_terrain tests edges only (no endpoint-inside test).")

func g_sample_points() -> void:
	var s := 124
	var rng := _rng(s)
	var cases := []
	for i in 205:
		var a := _rand_model(rng)
		var b := _rand_model(rng)
		var gap: float = _pick(rng, [0.5, 3.0, 5.99, 6.0, 6.01, 11.99, 12.0, 12.01, 20.0, 40.0])
		# density keys on CENTRE distance in inches
		b["position"] = a.position + _dir(rng.randf_range(-PI, PI)) * gap * PX
		var sp = ELOS._generate_shape_aware_sample_points(ELOS._get_model_shape(a), a.position, a.rotation, ELOS._get_model_shape(b), b.position, b.rotation)
		cases.append({"in": {"shooter": a, "target": b}, "out": sp})
	# legacy model without base_type -> circular from base_mm
	var lm := {"id": "legacy", "base_mm": 40, "position": Vector2(500, 500)}
	var lt := {"id": "legacy_t", "base_mm": 25, "position": Vector2(700, 520)}
	cases.append({"in": {"shooter": lm, "target": lt}, "out": ELOS._generate_shape_aware_sample_points(ELOS._get_model_shape(lm), lm.position, 0.0, ELOS._get_model_shape(lt), lt.position, 0.0)})
	_group("EnhancedLineOfSight._generate_shape_aware_sample_points", "EnhancedLineOfSight.gd:222 (+ :206 _get_model_shape, :242-321 per-shape samplers, :339 _determine_sample_density_enhanced)", s, cases)

func _los_model(rng: RandomNumberGenerator, features: Array) -> Dictionary:
	var m: Dictionary
	var r := rng.randf()
	if r < 0.45 and features.size() > 0:
		var piece: Dictionary = _pick(rng, features)
		var q := _point_near_poly(rng, piece.polygon)
		m = _rand_model(rng, "", q.p + Vector2(rng.randf_range(-40, 40), rng.randf_range(-40, 40)))
	else:
		m = _rand_model(rng)
	if rng.randf() < 0.15:
		m["elevation_inches"] = float(_pick(rng, [2.9, 3.0, 6.0]))
	if rng.randf() < 0.1:
		m["keywords"] = [_pick(rng, ["AIRCRAFT", "TOWERING", "INFANTRY", "VEHICLE"])]
	return m

func _ctx_out(ctx: Dictionary) -> Dictionary:
	var e11: Dictionary = ctx.get("e11", {})
	if e11.is_empty():
		return {"wholly_within_ruins": ctx.get("wholly_within_ruins", [])}
	return {"exclude_groups": _sorted_keys(e11.exclude_groups), "exclude_feature_ids": _sorted_keys(e11.exclude_feature_ids), "ground_level": e11.ground_level}

func g_enhanced_visibility() -> void:
	var s := 125
	var rng := _rng(s)
	var cases := []
	for layout_name in ["real", "synthetic"]:
		var feats: Array = _real_features if layout_name == "real" else _synth_features
		_use_features(feats)
		var board := {"terrain_features": feats}
		for i in 115:
			var a := _los_model(rng, feats)
			var b := _los_model(rng, feats)
			if rng.randf() < 0.25:
				b["position"] = a.position + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(60, 300)
			var res: Dictionary = ELOS.check_enhanced_visibility(a, b, board)
			var sp = ELOS._generate_shape_aware_sample_points(ELOS._get_model_shape(a), a.position, a.rotation, ELOS._get_model_shape(b), b.position, b.rotation)
			var ctx: Dictionary = ELOS.build_pair_context(a, b, board, sp.shooter, a.position)
			cases.append({"in": {"layout": layout_name, "shooter": a, "target": b}, "out": {
				"has_los": res.has_los, "method": res.get("method", ""), "sight_line": res.get("sight_line", []),
				"blocking_terrain": res.get("blocking_terrain", []), "attempted": res.get("attempted_lines", []).size(),
				"context": _ctx_out(ctx)}})
	_group("EnhancedLineOfSight.check_enhanced_visibility (edition 11)", "EnhancedLineOfSight.gd:27 (+ :107 build_pair_context, :377 _check_single_line_of_sight, :496 _check_single_line_of_sight_11e, :621 _get_blocking_terrain)", s, cases,
		"board.terrain_features is the layout named by in.layout (see layouts). sight_line/attempted reflect the exact sampling order. Positions at Vector2(0,0) are treated as invalid.")

func g_single_line_11e() -> void:
	var s := 126
	var rng := _rng(s)
	var cases := []
	for layout_name in ["real", "synthetic"]:
		var feats: Array = _real_features if layout_name == "real" else _synth_features
		_use_features(feats)
		var board := {"terrain_features": feats}
		for i in 105:
			var a := _los_model(rng, feats)
			var b := _los_model(rng, feats)
			var sp = ELOS._generate_shape_aware_sample_points(ELOS._get_model_shape(a), a.position, a.rotation, ELOS._get_model_shape(b), b.position, b.rotation)
			var ctx: Dictionary = ELOS.build_pair_context(a, b, board, sp.shooter, a.position)
			var from: Vector2 = _pick(rng, sp.shooter)
			var to: Vector2 = _pick(rng, sp.target)
			var kind := "sample_pair"
			if rng.randf() < 0.5:
				# graze a terrain vertex exactly
				var piece: Dictionary = _pick(rng, feats)
				var v: Vector2 = _pick(rng, Array(piece.polygon))
				kind = "graze_vertex"
				to = v + (v - from).normalized() * rng.randf_range(0.0, 200.0)
				if rng.randf() < 0.3:
					to = v
					kind = "end_at_vertex"
			var res: Dictionary = ELOS._check_single_line_of_sight_11e(from, to, feats, ctx.e11, true)
			cases.append({"in": {"layout": layout_name, "from": from, "to": to, "kind": kind, "context": _ctx_out(ctx)}, "out": {
				"has_los": res.has_los, "blocking_terrain": res.blocking_terrain, "block_point": res.get("block_point", null), "block_id": res.get("block_id", "")}})
	_group("EnhancedLineOfSight._check_single_line_of_sight_11e (+ _resolve_block_point)", "EnhancedLineOfSight.gd:496 (+ :554 _resolve_block_point, :594 _nearest_polygon_entry)", s, cases,
		"context.exclude_groups / exclude_feature_ids / ground_level are the e11 dict inputs (group_map = layouts[*].derived.group_key).")

func g_visibility_lines_11e() -> void:
	var s := 127
	var rng := _rng(s)
	var cases := []
	for layout_name in ["real", "synthetic"]:
		var feats: Array = _real_features if layout_name == "real" else _synth_features
		_use_features(feats)
		for i in 105:
			var a := _los_model(rng, feats)
			var b := _los_model(rng, feats)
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
	_group("TerrainManager visibility 11e (_visibility_lines_11e, model_(fully_)visible_11e, _obscured_by_dense_11e, is_obscured_between, visibility_exclusions_for, pieces_model_within_of)", "TerrainManager.gd:1185 _visibility_lines_11e, :1201, :1207, :1113 _obscured_by_dense_11e, :976 is_obscured_between, :951 visibility_exclusions_for, :927 pieces_model_within_of, :1147 _sight_points, :1169 _line_blocked_11e, :876 build_area_group_map", s, cases,
		"Uses TerrainManager.terrain_features = layouts[in.layout]. Sight points: centre + 8 points at base_mm/2 radius for every base shape.")

func g_move_through_11e() -> void:
	var s := 128
	var rng := _rng(s)
	var cases := []
	var kw_sets := [["INFANTRY"], ["VEHICLE"], ["MONSTER"], ["VEHICLE", "SUPER-HEAVY WALKER"], ["MONSTER", "TOWERING"], ["BEASTS"], [], ["vehicle", "fly"]]
	for layout_name in ["real", "synthetic"]:
		var feats: Array = _real_features if layout_name == "real" else _synth_features
		_use_features(feats)
		for i in 110:
			var m := _los_model(rng, feats)
			var to: Vector2 = m.position + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, 480.0)
			var kws: Array = _pick(rng, kw_sets)
			var extra: Array = ["MOBILE"] if rng.randf() < 0.1 else []
			var with_model := rng.randf() < 0.6
			var res: Dictionary = TM.can_move_through_11e(kws, m.position, to, extra, m if with_model else {})
			var test := m.duplicate()
			test["position"] = to
			cases.append({"in": {"layout": layout_name, "model": m, "to": to, "keywords": kws, "extra_keywords": extra, "pass_model": with_model}, "out": {
				"allowed": res.allowed, "blockers": res.blockers,
				"endpoint_blocker_at_to": TM.solid_terrain_endpoint_blocker_11e(test, kws, extra),
				"model_overlaps_any_wall_at_to": M.model_overlaps_any_wall(test, kws)}})
	_group("TerrainManager.can_move_through_11e (+ solid_terrain_endpoint_blocker_11e, Measurement.model_overlaps_any_wall)", "TerrainManager.gd:1249 (+ :1275 solid_terrain_endpoint_blocker_11e, :1337 _swept_base_hits_piece); Measurement.gd:301 model_overlaps_any_wall", s, cases,
		"SettingsService.disable_vehicle_collision = false for every case.")

func g_terrain_penalties() -> void:
	var s := 129
	var rng := _rng(s)
	var cases := []
	var kw_sets := [["INFANTRY"], ["VEHICLE"], ["MONSTER"], ["MONSTER", "MOBILE"], [], ["BEASTS"]]
	for layout_name in ["real", "synthetic"]:
		var feats: Array = _real_features if layout_name == "real" else _synth_features
		_use_features(feats)
		for i in 120:
			var piece: Dictionary = _pick(rng, feats)
			var c := _poly_center(piece.polygon)
			var a: Vector2 = c + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, 400.0)
			var b: Vector2 = c + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, 400.0)
			var fly := rng.randf() < 0.25
			var kws: Array = _pick(rng, kw_sets)
			cases.append({"in": {"layout": layout_name, "from": a, "to": b, "has_fly": fly, "keywords": kws}, "out": {
				"movement_penalty_in": TM.calculate_movement_terrain_penalty(a, b, fly, kws),
				"charge_penalty_in": TM.calculate_charge_terrain_penalty(a, b, fly, kws),
				"crossing_distance_px_piece": TM._get_terrain_crossing_distance(a, b, piece.polygon),
				"piece": str(piece.id)}})
	_group("TerrainManager.calculate_movement/charge_terrain_penalty (+ _get_terrain_crossing_distance)", "TerrainManager.gd:509, :590 (+ :626 _get_terrain_crossing_distance)", s, cases)

func g_area_at_and_barricade() -> void:
	var s := 130
	var rng := _rng(s)
	var cases := []
	for layout_name in ["real", "synthetic"]:
		var feats: Array = _real_features if layout_name == "real" else _synth_features
		_use_features(feats)
		var board := {"terrain_features": feats}
		for i in 110:
			var piece: Dictionary = _pick(rng, feats)
			var q := _point_near_poly(rng, piece.polygon)
			var p: Vector2 = q.p
			var p2: Vector2 = p + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, 200.0)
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
	_group("TerrainManager.area_at / features_crossing / is_barricade_between / get_engagement_range_for_positions (+ RulesEngine._get_effective_engagement_range_rules)", "TerrainManager.gd:847 area_at, :857 features_crossing, :415 is_barricade_between, :427 get_engagement_range_for_positions; RulesEngine.gd:12455", s, cases,
		"area_at returns the FIRST piece of any class whose polygon contains the point. RulesEngine variant uses `!= null` (no origin quirk); TM variant uses truthiness.")

func g_unit_coherency() -> void:
	var s := 131
	var rng := _rng(s)
	var cases := []
	for i in 210:
		var n := rng.randi_range(1, 10)
		var bt: String = "circular" if rng.randf() < 0.8 else ""
		var models := []
		var prev := _rand_model(rng, bt)
		models.append(prev)
		var spread: float = _pick(rng, [2.0, 2.05, 2.06, 1.0, 0.0])
		for k in range(1, n):
			var anchor: Dictionary = _pick(rng, models)
			var m := _rand_model(rng, bt)
			var g := spread if rng.randf() < 0.8 else rng.randf_range(0.0, 4.0)
			_place_at_gap(anchor, m, g, rng.randf_range(-PI, PI))
			if rng.randf() < 0.05:
				m["alive"] = false
			models.append(m)
		for m in models:
			if rng.randf() < 0.03:
				m["position"] = null
		var unit := {"models": models}
		var r10: Dictionary
		GameConstants.edition = 10
		r10 = AttackSequence.check_unit_coherency(unit)
		GameConstants.edition = 11
		var r11: Dictionary = AttackSequence.check_unit_coherency(unit)
		cases.append({"in": {"models": models}, "out": {"e11": r11, "e10": r10}})
	_group("AttackSequence.check_unit_coherency", "scripts/rules/AttackSequence.gd:229", s, cases,
		"11e: each model needs >=1 neighbour within 2.05\" AND every other model within 9.05\" (model_to_model_distance_px). Horizontal only — no vertical test here.")

func _objectives_px(rng: RandomNumberGenerator) -> Array:
	var objs := []
	for o in TM.layout_objectives:
		var pos = o.get("position", [0, 0])
		objs.append({"id": str(o.get("id", "")), "position": Vector2(M.inches_to_px(float(pos[0])), M.inches_to_px(float(pos[1]))),
			"radius_mm": int(o.get("radius_mm", 40)), "zone": str(o.get("zone", "no_mans_land")), "source_pieces": o.get("source_pieces", []).duplicate()})
	# open-ground markers (no source_pieces): area_at fallback decides host areas
	for k in 6:
		objs.append({"id": "open_%d" % k, "position": _rand_pos(rng), "radius_mm": 40, "zone": "no_mans_land", "source_pieces": []})
	return objs

func g_objective_range() -> void:
	var s := 132
	var rng := _rng(s)
	var cases := []
	_use_features(_real_features)
	var objs := _objectives_px(rng)
	for i in 260:
		var o: Dictionary = _pick(rng, objs)
		var m: Dictionary
		var host: Array = MM._objective_host_areas_for_edition(o)
		if host.size() > 0 and rng.randf() < 0.5:
			var q := _point_near_poly(rng, _pick(rng, host).polygon)
			m = _rand_model(rng, "", q.p + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, 80.0))
		else:
			m = _rand_model(rng, "")
			_place_at_gap(_make_model("circular", 40, o.position, 0.0), m, _pick(rng, [2.99, 3.0, 3.01, 2.0, 5.9, 6.0, 0.0, 10.0]), rng.randf_range(-PI, PI))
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
	_group("MissionManager objective range (model_in_objective_range, model_within_inches_of_objective, model_distance_to_objective_px, model_gap_to_objective_range_px)", "MissionManager.gd:529 model_in_objective_range, :545, :588, :569 (+ :475 _objective_host_areas, :511 _model_in_objective_range, :606 _model_distance_to_polygon_px)", s, cases,
		"Uses layouts.real terrain + its objectives. Open ground: edge-to-point distance <= 3.78740157\" (3\" + 20mm marker radius).")

func g_unit_cover_11e() -> void:
	var s := 133
	var rng := _rng(s)
	var cases := []
	for layout_name in ["real", "synthetic"]:
		var feats: Array = _real_features if layout_name == "real" else _synth_features
		_use_features(feats)
		for i in 100:
			var kw: Array = _pick(rng, [["INFANTRY"], ["VEHICLE"], ["BEASTS"], ["MONSTER"]])
			var n := rng.randi_range(1, 5)
			var anchor := _los_model(rng, feats)
			var models := [anchor]
			for k in range(1, n):
				var m := _rand_model(rng, "circular")
				_place_at_gap(anchor, m, rng.randf_range(0.0, 2.0), rng.randf_range(-PI, PI))
				models.append(m)
			var unit := {"id": "U_T", "owner": 2, "meta": {"keywords": kw, "abilities": []}, "models": models, "flags": {}}
			var att := _los_model(rng, feats) if rng.randf() < 0.85 else {}
			cases.append({"in": {"layout": layout_name, "unit": unit, "attacker_model": att}, "out": TM.unit_has_cover_11e(unit, att)})
	_group("TerrainManager.unit_has_cover_11e", "TerrainManager.gd:1380", s, cases,
		"No Stealth / Ork enhancement abilities in these units, so only the geometric 13.08 qualification is exercised.")

func g_edge_point() -> void:
	var s := 134
	var rng := _rng(s)
	var cases := []
	for bt in ["circular", "oval", "rectangular"]:
		for i in 70:
			var m := _rand_model(rng, bt)
			var shape = M.create_base_shape(m)
			var reach: float = M.base_extent_px(m) * float(_pick(rng, [0.5, 1.0, 1.5, 3.0]))
			var dir := _dir(rng.randf_range(-PI, PI))
			var from: Vector2 = m.position
			var to: Vector2 = from + dir * reach
			var kind := "centre_ray"
			if rng.randf() < 0.35:
				kind = "random"
				from = m.position + Vector2(rng.randf_range(-200, 200), rng.randf_range(-200, 200))
				to = from + _dir(rng.randf_range(-PI, PI)) * rng.randf_range(0.0, 400.0)
			elif rng.randf() < 0.05:
				kind = "zero"
				to = from
			cases.append({"in": {"model": m, "from": from, "to": to, "kind": kind}, "out": shape.get_edge_point(from, to, m.position, m.rotation)})
	_group("BaseShape.get_edge_point", "CircularBase.gd:30, OvalBase.gd:54, RectangularBase.gd:55 get_edge_point (caller: TransportManager.gd:840 disembark sampling)", s, cases,
		"Shape-specific ray/edge intersection; only TransportManager uses it (centre-outward rays).")

# ─────────────────────────────────────────────────────────── entry ──

var _ran := false
var _out_path := ""

func _initialize() -> void:
	var out_path := ProjectSettings.globalize_path("res://").path_join("../web/packages/engine/test/fixtures/godot-geometry-goldens.json").simplify_path()
	var args := OS.get_cmdline_user_args()
	if args.size() > 0:
		out_path = args[0]
	_out_path = out_path

## Work runs on the first frame: in _initialize the root is not yet inside the
## tree, so absolute-path lookups the game code makes (/root/Measurement,
## /root/TerrainManager ...) would fail.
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
	DZD = load("res://scripts/data/DeploymentZoneData.gd")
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
		"synthetic": {"source": "export_geometry_goldens.gd _build_synthetic_layout", "pieces": _layout_dump(_synth_features)},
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
	TM.load_terrain_layout(REAL_LAYOUT)   # restores layout_objectives for the objective group
	g_enhanced_visibility()
	g_single_line_11e()
	g_visibility_lines_11e()
	g_move_through_11e()
	g_terrain_penalties()
	g_area_at_and_barricade()
	g_unit_coherency()
	TM.load_terrain_layout(REAL_LAYOUT)
	g_objective_range()
	g_unit_cover_11e()

	var doc := {
		"meta": {
			"generator": "40k/tools/parity/export_geometry_goldens.gd",
			"godot_version": Engine.get_version_info().string,
			"edition": 11,
			"px_per_inch": PX,
			"board_px": [SS.get_board_width_px(), SS.get_board_height_px()],
			"units": {"position": "px (40 per inch), Vector2 float32 widened to double", "rotation": "radians", "base_mm/base_dimensions": "mm", "elevation/elevation_inches": "inches"},
			"model_keys_note": "Measurement uses model.elevation; TerrainManager / EnhancedLineOfSight use model.elevation_inches.",
			"non_finite": "Infinity / -Infinity / NaN are strings; magnitudes below 1e-14 are strings \"f64:<little-endian IEEE-754 hex>\"",
			"number_encoding": "every other float is printed with 17 significant digits (glibc %.<d>lf via String.num), so JSON.parse recovers the exact double",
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
		push_error("[geometry-goldens] cannot write %s (error %d)" % [out_path, FileAccess.get_open_error()])
		quit(1)
		return
	fa.store_string(text)
	fa.close()
	var total := 0
	for k in _groups:
		total += _groups[k].count
	print("[geometry-goldens] wrote %s (%d bytes, %d groups, %d cases)" % [out_path, text.length(), _groups.size(), total])
	quit(0)
