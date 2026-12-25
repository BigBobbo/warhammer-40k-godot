extends SceneTree
## Phase 1 checklist item 1.1 oracle: Godot core semantics the rules and the AI
## depend on, computed by the REAL Godot 4.4.1 functions on generated inputs.
## The web engine (web/packages/engine/src/compat/) must reproduce every value.
## Inventory: .llm/port-inventory/README.md §4 (1.1, 0.C), §6 N9/N10/N12;
## .llm/port-inventory/ai.md §4.
##
## Usage (from the repo root):
##   godot --headless --path 40k --script res://tools/parity/export_compat_goldens.gd -- [out.json]
## Default output: <repo>/web/packages/engine/test/fixtures/godot-compat-goldens.json
## (commit it gzipped: gzip -9 -n <file>, read as godot-compat-goldens.json.gz)
##
## Value encoding (lossless, typed), used for inputs AND outputs:
##   int    -> JSON integer (all values stay within +-2^53)
##   float  -> "f:<16 hex digits>" = the little-endian IEEE-754 bytes of the double
##   (sort_custom rows: fields the comparator does not read are written as 0 / "")
##   String -> "s:<text>"
##   bool   -> JSON true/false;  null -> JSON null
##   Vector2 -> ["v", <float>, <float>] (components widened from float32)
##   Vector2i -> ["vi", x, y];  Array -> ["a", ...values];  Dictionary -> ["d", [key, value], ...] in keys() order
## Every group uses its own fixed RandomNumberGenerator seed, so adding or
## reordering groups never changes another group's cases.
##
## sort_custom comparators: each one mirrors a comparator the game uses (the
## `site` field cites it). "le_k" / "ge_f" are NOT used by the game: they break
## strict weak ordering on purpose to pin Godot's ERR_BAD_COMPARE guards
## (sort_custom always validates, Array::sort_custom<CallableComparator, true>).
## Expect "bad comparison function" errors on stderr from those two groups.

const DEFAULT_OUT := "../web/packages/engine/test/fixtures/godot-compat-goldens.json"

# ── encoding ──────────────────────────────────────────────────────────────

func _hx(x: float) -> String:
	return "f:" + PackedFloat64Array([x]).to_byte_array().hex_encode()

func _e(v):
	match typeof(v):
		TYPE_NIL:
			return null
		TYPE_BOOL:
			return v
		TYPE_INT:
			return v
		TYPE_FLOAT:
			return _hx(v)
		TYPE_STRING, TYPE_STRING_NAME:
			return "s:" + str(v)
		TYPE_VECTOR2:
			return ["v", _hx(v.x), _hx(v.y)]
		TYPE_VECTOR2I:
			return ["vi", v.x, v.y]
		TYPE_ARRAY:
			var out := ["a"]
			for x in v:
				out.append(_e(x))
			return out
		TYPE_DICTIONARY:
			var out := ["d"]
			for k in v.keys():
				out.append([_e(k), _e(v[k])])
			return out
	push_error("unsupported type %d" % typeof(v))
	return null

func _rng(seed_value: int) -> RandomNumberGenerator:
	var r := RandomNumberGenerator.new()
	r.seed = seed_value
	return r

# ── value pools ───────────────────────────────────────────────────────────

const SPECIAL_FLOATS := [0.0, -0.0, 0.5, -0.5, 1.5, -1.5, 2.5, -2.5, 3.5, -3.5, 0.49999999999999994, -0.49999999999999994,
	1.0, -1.0, 0.1, -0.1, 0.2, 0.3, 0.05, 0.15, 0.25, 0.35, 0.45, 0.55, 0.65, 0.75, 0.85, 0.95, 1.05, 1.15, 1.25, 1.35, 2.675,
	1.005, 0.125, 0.375, 0.0625, 9.995, 99.95, 10.0, 10.5, 11.0, 99.5, 100.0, 1000.0, 12345.678, 1e-5, 1e-7, 1e-12, 1e-15,
	1e-20, 1.0000001, 0.9999999, 4503599627370495.5, 4503599627370496.0, 9007199254740991.0, 1e15, 1e15 + 0.3, 1e16, 1e20,
	-1e20, 123456789.123, 3.14159265358979, 2.718281828459045, 40.0, 0.025, 1.0 / 3.0, 2.0 / 3.0, -2.0 / 3.0, 6.0 / 40.0,
	215.90087890625, 490.0948181152344, 0.30000001192092896, 1.399999976158142, 5.000000001, 4.999999999, 0.0001, 0.00001]
const SPECIAL_INTS := [0, 1, -1, 2, -2, 3, -3, 5, -5, 6, 7, -7, 9, 10, -10, 11, 39, 40, 41, 99, 100, -100, 101, 255, 1000,
	-999, 12345, -12345, 65536, 2147483647, -2147483648, 4294967296, 9007199254740991, -9007199254740991, 123456789012]
const STRINGS := ["", "a", "A", "b", "B", "abc", "ABC", "Abc", "abd", "ab", "abcd", "z", "Z", "_", "-", ".", "a_b", "a-b",
	"a.b", "1", "2", "10", "9", "01", "001", "1a", "a1", "a2", "a10", "a01", "A10", "unit_2", "unit_10", "unit_1",
	"Unit 2", "unit 10", "Boyz", "boyz", "Boyz 2", "Boyz 10", "Ork Boyz", "Custodian Guard", "custodian guard", "é", "E",
	"e", "Ä", "ä", "ß", "😀", "a😀", "a😁", "Ω", "ω", "日本", "~", "[", "{", "Z9", "z9", "x.5", ".5", "..a", "...", "0",
	"00", "-1", "+1", "1e3", "1.5"]
const PARSE_STRINGS := ["", "0", "12", "-7", "+3", "3.7", "-3.7", "1e3", "1E3", "1e-3", "-1.5e2", "abc", "12abc34", "--5",
	"-", "+", " 42", "42 ", "0x1F", "007", ".5", "5.", "-.5", "1,000", "1_000", "-0", "9007199254740993", "1.2.3",
	"e5", "5e", "5e+", "5e+2", "+-5", "3-4", "1-", "0.1", "0.30000000000000004", "123456789012345678901", "-12abc",
	"a-5", "inf", "nan", "  -3", "4.0", "4.", "1e400", "1e-400", "١٢"]

func _float_pool(r: RandomNumberGenerator) -> Array:
	var xs: Array = SPECIAL_FLOATS.duplicate()
	for i in 220:
		match i % 6:
			0: xs.append(r.randf_range(-1000.0, 1000.0))
			1: xs.append(snappedf(r.randf_range(-20.0, 20.0), 0.05))
			2: xs.append(float(r.randi_range(-400, 400)) / 8.0)
			3: xs.append(float(r.randi_range(-2000, 2000)) / 100.0)
			4: xs.append(r.randf_range(-1.0, 1.0) * pow(10.0, r.randi_range(-8, 15)))
			5: xs.append(float(r.randi_range(-100000, 100000)) * 0.001)
	return xs

func _int_pool(r: RandomNumberGenerator) -> Array:
	var xs: Array = SPECIAL_INTS.duplicate()
	for i in 120:
		match i % 3:
			0: xs.append(r.randi_range(-50, 50))
			1: xs.append(r.randi_range(-100000, 100000))
			2: xs.append(r.randi() * 1024 + r.randi_range(0, 1023) - 2199023255552)
	return xs

# ── sort_custom ───────────────────────────────────────────────────────────

const NAMES := ["Boyz", "boyz", "Boyz 2", "Boyz 10", "boyz 1", "Gretchin", "Nob", "nob", "Warboss", "Custodian Guard 3",
	"Custodian Guard 12", "Custodian guard 12", "Allarus", "A", "a", "B", "unit_2", "unit_10", "Unit_1", "x9", "x10", "x09"]

func _make_records(r: RandomNumberGenerator, n: int, mode: int) -> Array:
	var out := []
	var kmax := 2 if mode % 3 == 0 else (n if mode % 3 == 1 else 5)
	for i in n:
		var k: int
		match mode:
			3: k = i  # sorted
			4: k = n - i  # reversed
			5: k = 0  # all equal
			6: k = mini(i, n - i)  # organ pipe
			7: k = i % 4  # sawtooth
			_: k = r.randi_range(0, kmax)
		var f: float
		match r.randi_range(0, 4):
			0: f = float(k)
			1: f = snappedf(r.randf_range(-3.0, 3.0), 0.5)
			2: f = r.randf_range(-100.0, 100.0)
			3: f = [0.0, -0.0, 1.0, 1.0000001, 0.9995, 1.0005, 2.0][r.randi_range(0, 6)]
			_: f = float(r.randi_range(0, 3)) * 0.001
		var pos := Vector2(snappedf(r.randf_range(0.0, 1760.0), [0.5, 1.0, 40.0, 0.001][r.randi_range(0, 3)]),
			snappedf(r.randf_range(0.0, 2400.0), [0.5, 1.0, 40.0, 0.001][r.randi_range(0, 3)]))
		out.append({"id": i, "k": k, "f": f, "b": r.randi_range(0, 2) == 0, "name": NAMES[r.randi_range(0, NAMES.size() - 1)], "pos": pos})
	return out

func _comparator(name: String, c: Vector2) -> Callable:
	match name:
		"asc_k": return func(a, b): return a.k < b.k
		"desc_k": return func(a, b): return a.k > b.k
		"asc_f": return func(a, b): return a.f < b.f
		"desc_f": return func(a, b): return a.f > b.f
		"b_then_f":
			return func(a, b):
				if a.b != b.b:
					return not a.b
				return a.f < b.f
		"b_then_strid":
			return func(a, b):
				if a.b != b.b:
					return a.b
				return str(a.id) < str(b.id)
		"wounded_then_index":
			return func(a, b):
				if a.b and not b.b:
					return true
				if not a.b and b.b:
					return false
				return a.k < b.k
		"k_desc_name_asc":
			return func(a, b):
				if int(a.k) != int(b.k):
					return int(a.k) > int(b.k)
				return str(a.name) < str(b.name)
		"approx_f_then_yx":
			return func(a, b):
				if not is_equal_approx(a.f, b.f):
					return a.f < b.f
				if not is_equal_approx(a.pos.y, b.pos.y):
					return a.pos.y < b.pos.y
				return a.pos.x < b.pos.x
		"keep_then_id":
			return func(a, b):
				if absf(float(a.f) - float(b.f)) > 0.001:
					return float(a.f) < float(b.f)
				return a.id < b.id
		"b_then_natural":
			return func(a, b):
				if a.b != b.b:
					return a.b
				return str(a.name).naturalnocasecmp_to(str(b.name)) < 0
		"dist_sq_c": return func(a, b): return a.pos.distance_squared_to(c) < b.pos.distance_squared_to(c)
		"dist_c": return func(a, b): return a.pos.distance_to(c) < b.pos.distance_to(c)
		"k_then_f": return func(a, b): return a.k < b.k if a.k != b.k else a.f < b.f
		"dot_desc":
			return func(a, b):
				return a.pos.dot(c) > b.pos.dot(c)
		"le_k": return func(a, b): return a.k <= b.k
		"ge_f": return func(a, b): return a.f >= b.f
	push_error("unknown comparator " + name)
	return func(a, b): return false

# comparator -> game site it mirrors
const COMPARATORS := {
	"asc_k": "ReactiveMove11e.gd:358 (a.gap < b.gap), TutorialManager order, AIDecisionMaker.gd:19143",
	"desc_k": "SMAbilitiesA.gd:1661 (int(a.enemies) > int(b.enemies)), OrkAbilities11e.gd:1519 points",
	"asc_f": "ConsolidationMove.gd:248, RulesEngine.gd:1543, StratagemManager.gd:3069 (a.dist < b.dist)",
	"desc_f": "AIDecisionMaker.gd:4621/4901/5803/10660/21078 (a.score > b.score), MissionManager.gd:1716, ScoringPhase.gd:700",
	"b_then_f": "SecondaryMissionManager.gd:2305 (embarked, then distance)",
	"b_then_strid": "MissionManager.gd:3129 (holds_objective, then str(id))",
	"wounded_then_index": "ShootingPhase.gd:3562 (is_wounded, then model_index)",
	"k_desc_name_asc": "ReservesData.gd:80 (points desc, then name)",
	"approx_f_then_yx": "RulesEngine.gd:17442 (is_equal_approx dist, then pos.y, pos.x)",
	"keep_then_id": "CasualtyPreference.gd:746 (|keep diff| > 0.001, then index)",
	"b_then_natural": "SecondaryMissionManager.gd:2416 (in_range, then naturalnocasecmp_to)",
	"dist_sq_c": "MovementPhase.gd:6705, OrkCodexMovement.gd:1101 (distance_squared_to)",
	"dist_c": "AIDecisionMaker.gd:7839, ChargeController.gd:5689 (distance_to)",
	"k_then_f": "AIDecisionMaker.gd:20215 (a.pr < b.pr if a.pr != b.pr else a.d2 < b.d2)",
	"dot_desc": "AIDecisionMaker.gd:15529 (pa.dot(move_dir) > pb.dot(move_dir))",
	"le_k": "not in the game: non-strict comparator (ERR_BAD_COMPARE guards)",
	"ge_f": "not in the game: non-strict comparator (ERR_BAD_COMPARE guards)",
}

func _sizes(r: RandomNumberGenerator) -> Array:
	var s := [0, 1, 2, 3, 4, 5, 8, 15, 16, 17, 18, 20, 31, 32, 33, 47, 64, 65]
	for i in 2:
		s.append(r.randi_range(2, 40))
	s.append(r.randi_range(41, 160))
	s.append(700)  # organ pipe at 700 drives strict comparators into the heap-sort fallback
	return s

## Key patterns per size: every pattern for a few sizes, the tie-heavy ones for all.
func _modes(n: int) -> Array:
	if n < 16:
		return [0, 1, 5]
	if n > 200:
		return [0, 6]
	if n in [17, 33, 65] or n > 100:
		return [0, 1, 2, 3, 4, 5, 6, 7]
	return [0, 1, 2, 5]

## Fields each comparator reads; the others are exported as 0 / "" to keep the file small.
const USES_F := ["asc_f", "desc_f", "b_then_f", "approx_f_then_yx", "keep_then_id", "k_then_f", "ge_f"]
const USES_POS := ["approx_f_then_yx", "dist_sq_c", "dist_c", "dot_desc"]
const USES_NAME := ["k_desc_name_asc", "b_then_natural"]

func _sort_custom_group() -> Array:
	var cases := []
	var cidx := 0
	for cname in COMPARATORS.keys():
		cidx += 1
		var r := _rng(1000 + cidx)
		var sizes := _sizes(r)
		if cname.begins_with("le_") or cname.begins_with("ge_"):
			sizes = [0, 1, 2, 3, 5, 16, 17, 18, 33, 64, 100]
		for n in sizes:
			for mode in _modes(n):
				var recs := _make_records(r, n, mode)
				var c := Vector2(snappedf(r.randf_range(-200.0, 2000.0), 0.5), snappedf(r.randf_range(-200.0, 2600.0), 0.25))
				if cname == "dot_desc":
					c = Vector2(r.randf_range(-1.0, 1.0), r.randf_range(-1.0, 1.0)).normalized()
				var rows := []
				var uf: bool = cname in USES_F
				var up: bool = cname in USES_POS
				var un: bool = cname in USES_NAME
				for rec in recs:
					if not uf:
						rec.f = 0.0
					if not up:
						rec.pos = Vector2.ZERO
					if not un:
						rec.name = ""
					rows.append([rec.id, rec.k, _hx(rec.f) if uf else 0, rec.b, rec.name, _hx(rec.pos.x) if up else 0, _hx(rec.pos.y) if up else 0])
				var arr := recs.duplicate()
				arr.sort_custom(_comparator(cname, c))
				var order := []
				for rec in arr:
					order.append(rec.id)
				cases.append({"cmp": cname, "mode": mode, "c": [_hx(c.x), _hx(c.y)] if up else 0, "rows": rows, "order": order})
	return cases

# ── Array.sort() ──────────────────────────────────────────────────────────

func _array_sort_group() -> Array:
	var r := _rng(2001)
	var cases := []
	for t in 120:
		var n: int = [0, 1, 2, 5, 16, 17, 30, 64, 200][t % 9]
		var a := []
		for i in n:
			match t % 5:
				0: a.append(r.randi_range(-5, 5))
				1: a.append([0.0, -0.0, 1.0, -1.0, 0.5, INF, -INF, 2.0][r.randi_range(0, 7)])
				2: a.append(r.randi_range(-3, 3) if r.randi_range(0, 1) == 0 else float(r.randi_range(-3, 3)) * 0.5)
				3: a.append(STRINGS[r.randi_range(0, STRINGS.size() - 1)])
				4: a.append(r.randf_range(-1e6, 1e6) if r.randi_range(0, 3) > 0 else float(r.randi_range(-2, 2)))
		var before = _e(a)
		a.sort()
		cases.append({"in": before, "out": _e(a)})
	# sort_custom with id tie-break on plain ints / strings (CasualtyPreference by_rank style)
	return cases

# ── numbers ───────────────────────────────────────────────────────────────

func _number_group() -> Dictionary:
	var r := _rng(3001)
	var xs := _float_pool(r)
	var xs_ext: Array = xs.duplicate()
	xs_ext.append_array([INF, -INF, NAN, 9.3e18, -9.3e18, 9223372036854775807.0])
	var floats := []
	for x in xs_ext:
		var row := [_hx(x)]
		row.append(_e(round(x)))
		row.append(roundi(x) if is_finite(x) else 0)
		row.append(_e(floor(x)))
		row.append(_e(ceil(x)))
		row.append(int(x) if is_finite(x) else 0)
		row.append(_e(absf(x)))
		row.append(_e(signf(x)))
		row.append(_e(is_zero_approx(x)))
		floats.append(row)
	var steps := [0.5, 0.25, 0.1, 1.0, 0.0, -0.5, 2.0, 0.05, 1.0 / 3.0]
	var divisors := [1.0, 2.5, -3.0, 0.1, 360.0, 0.25, -0.5]
	var pairs := []
	for i in xs.size():
		var x: float = xs[i]
		var y: float = xs[(i * 7 + 3) % xs.size()]
		var w: float = [0.0, 1.0, 0.5, 0.25, 0.1, -0.5, 1.5, 0.3333333333333333][i % 8]
		var row := [_hx(x), _hx(y), _hx(w)]
		var sn := []
		for s in steps:
			sn.append(_hx(snapped(x, s)))
		row.append(sn)
		var fm := []
		var fp := []
		for d in divisors:
			fm.append(_hx(fmod(x, d)))
			fp.append(_hx(fposmod(x, d)))
		row.append(fm)
		row.append(fp)
		row.append(_hx(lerp(x, y, w)))
		row.append(_hx(lerpf(x, y, w)))
		row.append(_hx(move_toward(x, y, absf(w) * 3.0)))
		var lo := minf(x, y)
		var hi := maxf(x, y)
		row.append(_e(clamp(w * 10.0, lo, hi)))
		row.append(_e(clamp(w * 10.0, hi, lo)))  # inverted bounds: Variant clamp != CLAMP
		row.append(_hx(clampf(w * 10.0, hi, lo)))
		row.append(is_equal_approx(x, y))
		row.append(is_equal_approx(x, x + w * 1e-6))
		row.append(_hx(wrapf(x, -1.5, 2.0)))
		row.append(snappedi(x, 5) if absf(x) < 1e15 else 0)
		pairs.append(row)
	var ints := _int_pool(r)
	var ids := [1, 2, 3, -2, -7, 10, 40, 6]
	var int_rows := []
	for a in ints:
		var ai: int = a
		var row := [ai]
		var q := []
		var m := []
		var pm := []
		for b in ids:
			var bi: int = b
			q.append(ai / bi)
			m.append(ai % bi)
			pm.append(posmod(ai, bi))
		row.append(q)
		row.append(m)
		row.append(pm)
		row.append(wrapi(ai, -3, 5))
		row.append(clampi(ai, -10, 10))
		row.append(clamp(ai, 10, -10))
		row.append(absi(ai))
		row.append(signi(ai))
		row.append(snapped(ai, 5))
		row.append(snapped(ai, 3))
		row.append(_e(float(ai) / 3.0))
		row.append(_e(ai * 0.5))
		row.append(int(float(ai) * 1.5))
		int_rows.append(row)
	return {"floats": floats, "pairs": pairs, "ints": int_rows, "steps": _e(steps), "divisors": _e(divisors), "int_divisors": ids}

# ── formatting ────────────────────────────────────────────────────────────

const FLOAT_FORMATS := ["%d", "%.0f", "%.1f", "%.2f", "%.3f", "%f", "%+.1f", "%+d", "%6.2f", "%-6.1f|", "%06.1f", "%s", "%5d",
	"%.10f", "%.20f", "%+.0f", "%08.3f", "%-8.2f|", "%3.0f", "%.1f%%"]
const INT_FORMATS := ["%d", "%+d", "%5d", "%-5d|", "%05d", "%.1f", "%s", "%.0f", "%x", "%X", "%o", "%3d", "%02d", "%+05d",
	"%-+5d|", "%f"]
const STR_FORMATS := ["%s", "%5s", "%-5s|", "[%s]", "%s%%"]

func _format_group() -> Dictionary:
	var r := _rng(4001)
	var xs := _float_pool(r)
	xs.append_array([INF, -INF, NAN])
	var frows := []
	for x in xs:
		var row := [_hx(x), str(x), String.num(x)]
		for d in [0, 1, 2, 3, 4, 5, 8, 14, 20]:
			row.append(String.num(x, d))
		var fm := []
		for fmt in FLOAT_FORMATS:
			if fmt.contains("d") and not is_finite(x):
				fm.append(null)
			elif fmt.contains("d") and absf(x) > 9.0e18:
				fm.append(null)
			else:
				fm.append(fmt % x)
		row.append(fm)
		row.append(str(Vector2(x, -x * 0.5)))
		frows.append(row)
	var ints := _int_pool(r)
	var irows := []
	for a in ints:
		var row := [a, str(a), String.num_int64(a)]
		var fm := []
		for fmt in INT_FORMATS:
			fm.append(fmt % a)
		row.append(fm)
		irows.append(row)
	var srows := []
	for s in STRINGS:
		var fm := []
		for fmt in STR_FORMATS:
			fm.append(fmt % s)
		srows.append(["s:" + s, fm])
	var multi := [
		["%d/%d", [3, 7]], ["%s: %.1f\" (%d)", ["Boyz", 7.25, 3]], ["%s rolled %d (need %d+)", ["Unit", 4, 3]],
		["%.1f\"", [2.25]], ["%.1f\"", [2.35]], ["%.1f\"", [0.05]], ["%.1f\"", [-0.04]], ["%.2f", [1.005]], ["%.2f", [2.675]],
		["%s", [true]], ["%s", [null]], ["%s", [[1, 2.5, "a", true, null, Vector2(1.5, 2)]]], ["%s", [{"a": 1, 2: "b", "c": [1.0]}]],
		["%s|%s", [Vector2(0.1, 0), Vector2i(3, -4)]], ["%d%%", [50]], ["%*d", [5, 42]], ["%-*d|", [5, 42]], ["%.*f", [2, 3.14159]],
		["%c", [65]], ["%c", ["x"]], ["%s", ["tab\there \"q\" 'a' back\\slash"]], ["%s", [["tab\t", "q\"", "nl\n"]]],
		["%s", [{"k\"": "v'"}]], ["%5.1f|%-7.2f|%+d", [3.14159, -2.5, 0]], ["%v", [Vector2(1.25, -3)]], ["%.1v", [Vector2(1.25, -3)]],
	]
	var mrows := []
	for m in multi:
		mrows.append([m[0], _e(m[1]), m[0] % m[1]])
	var stringify := []
	var values := [null, true, false, 0, -5, 0.0, -0.0, 1.0, 2.5, 1e20, 1e-7, 0.1, "x", "with \"quote\"", [], {}, [1, [2, [3]]],
		{"z": 1, "a": {"b": 2.0}}, {1: "one", "1": "string one", 2.0: "two"}, Vector2(1, 2), Vector2(0.1, 0.2),
		Vector2(1e7, -1e-7), Vector2(123456.7, 0.333333), [Vector2(1, 2)], PackedStringArray(["a", "b"]), PackedInt32Array([1, 2]),
		PackedFloat32Array([0.1, 2.0])]
	for v in values:
		# Packed arrays are encoded as ["packed", <their elements as an Array>]
		var enc = _e(v) if typeof(v) < TYPE_PACKED_BYTE_ARRAY else ["packed", _e(Array(v))]
		stringify.append([enc, str(v)])
	return {"floats": frows, "float_formats": FLOAT_FORMATS, "ints": irows, "int_formats": INT_FORMATS,
		"strings": srows, "str_formats": STR_FORMATS, "multi": mrows, "stringify": stringify}

# ── string parsing and comparison ─────────────────────────────────────────

func _strings_group() -> Dictionary:
	var parse := []
	for s in PARSE_STRINGS:
		parse.append(["s:" + s, s.to_int(), _hx(s.to_float()), s.is_valid_int(), s.is_valid_float(), int(s), _hx(float(s))])
	var cmp := []
	for a in STRINGS:
		for b in STRINGS:
			cmp.append([a < b, a.nocasecmp_to(b), a.naturalnocasecmp_to(b), a.casecmp_to(b), a.naturalcasecmp_to(b)])
	return {"parse": parse, "strings": STRINGS, "cmp": cmp}

# ── Dictionary order ──────────────────────────────────────────────────────

func _dict_group() -> Array:
	var cases := []
	var d := {}
	d[2] = "a"
	d[1] = "b"
	d["10"] = "c"
	d["9"] = "d"
	d["x"] = "e"
	cases.append({"name": "insertion_mixed", "dict": _e(d)})
	d.erase(2)
	d[2] = "a2"
	cases.append({"name": "erase_reinsert_moves_to_end", "dict": _e(d)})
	d[1] = "b2"
	cases.append({"name": "overwrite_keeps_position", "dict": _e(d)})
	var e := {}
	e[1] = "int"
	e[1.0] = "float"
	e["1"] = "string"
	cases.append({"name": "int_float_string_keys", "dict": _e(e), "size": e.size(), "has_1": e.has(1), "has_1f": e.has(1.0)})
	var lit := {3: 0, "b": 0, 1: 0, "a": 0, "2": 0, "0": 0}
	cases.append({"name": "literal_order", "dict": _e(lit)})
	var parsed = JSON.parse_string('{"2": 0, "1": 0, "b": 0, "a": 0, "10": 0, "-1": 0, "01": 0}')
	cases.append({"name": "json_parse_order", "dict": _e(parsed)})
	var m := {"z": 1, "5": 2}
	m.merge({"a": 3, "5": 4, "1": 5})
	cases.append({"name": "merge_appends_new_keys", "dict": _e(m)})
	var m2 := {"z": 1, "5": 2}
	m2.merge({"a": 3, "5": 4}, true)
	cases.append({"name": "merge_overwrite", "dict": _e(m2)})
	var dup := lit.duplicate()
	dup.erase("b")
	dup["b"] = 1
	cases.append({"name": "duplicate_then_reinsert", "dict": _e(dup), "values": _e(dup.values())})
	var kills := {}
	kills["3"] = 1
	kills["_3_counted"] = true
	kills["1"] = 2
	kills["2"] = 0
	cases.append({"name": "kills_per_round_shape", "dict": _e(kills)})
	return cases

# ── Vector2 (float32) ─────────────────────────────────────────────────────

func _vector_group() -> Array:
	var r := _rng(6001)
	var rows := []
	for i in 400:
		var a := Vector2(r.randf_range(-2000.0, 2000.0), r.randf_range(-2000.0, 2000.0))
		var b := Vector2(r.randf_range(-2000.0, 2000.0), r.randf_range(-2000.0, 2000.0))
		if i % 5 == 0:
			a = Vector2(snappedf(a.x, 0.5), snappedf(a.y, 0.5))
			b = Vector2(snappedf(b.x, 40.0), snappedf(b.y, 40.0))
		var s: float = r.randf_range(-3.0, 3.0)
		var w: float = r.randf_range(0.0, 1.0)
		# inputs as doubles: Vector2(dx, dy) rounds each component to float32
		var dx := r.randf_range(-100.0, 100.0) / 3.0
		var dy := r.randf_range(-100.0, 100.0) / 7.0
		var made := Vector2(dx, dy)
		rows.append([_e(a), _e(b), _hx(s), _hx(w), _hx(dx), _hx(dy),
			_e(made), _e(a + b), _e(a - b), _e(a * s), _e(a / s), _hx(a.length()), _hx(a.length_squared()), _hx(a.distance_to(b)),
			_hx(a.distance_squared_to(b)), _e(a.normalized()), _hx(a.dot(b)), _e(a.lerp(b, w)), _e(a * b),
			_e(a.round()), _e(a.snapped(Vector2(0.5, 0.5))), _hx(a.x * s), _hx(a.distance_to(b) / 40.0)])
	return rows

## Godot core semantics do not depend on the game code, but the stamp records
## which tree produced the file ("-dirty" when 40k/ had local changes).
func _git_commit() -> String:
	var out := []
	var code := OS.execute("git", ["-C", ProjectSettings.globalize_path("res://"), "rev-parse", "HEAD"], out)
	var sha := str(out[0]).strip_edges() if code == 0 and not out.is_empty() else "unknown"
	var st := []
	if OS.execute("git", ["-C", ProjectSettings.globalize_path("res://"), "status", "--porcelain", "--", "."], st) == 0 \
			and not st.is_empty() and str(st[0]).strip_edges() != "":
		sha += "-dirty"
	return sha

func _initialize() -> void:
	var out_path := ProjectSettings.globalize_path("res://").path_join(DEFAULT_OUT).simplify_path()
	var args := OS.get_cmdline_user_args()
	if args.size() > 0:
		out_path = args[0]
	var out := {
		"meta": {
			"godot": Engine.get_version_info().string,
			"git_commit": _git_commit(),
			"debug_build": OS.is_debug_build(),
			"comparators": COMPARATORS,
			"encoding": "int=JSON int; float='f:'+LE IEEE-754 hex; String='s:'+text; Vector2=['v',x,y]; Array=['a',...]; Dictionary=['d',[k,v]...]",
		},
		"sort_custom": _sort_custom_group(),
		"array_sort": _array_sort_group(),
		"numbers": _number_group(),
		"format": _format_group(),
		"strings": _strings_group(),
		"dict_order": _dict_group(),
		"vector2": _vector_group(),
	}
	var f := FileAccess.open(out_path, FileAccess.WRITE)
	if f == null:
		push_error("cannot write " + out_path)
		quit(1)
		return
	f.store_string(JSON.stringify(out))
	f.close()
	var n := 0
	for c in out.sort_custom:
		n += c.rows.size()
	print("compat goldens: %d sort_custom cases (%d elements), %d array_sort, %d floats, %d float pairs, %d ints -> %s" % [
		out.sort_custom.size(), n, out.array_sort.size(), out.numbers.floats.size(), out.numbers.pairs.size(), out.numbers.ints.size(), out_path])
	quit(0)
