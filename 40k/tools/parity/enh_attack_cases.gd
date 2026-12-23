extends RefCounted

# Attack cases on an enhancement board through the REAL attack pipeline (session AI2), shared by
# export_ork_enhancement_attack_goldens.gd and export_custodes_enhancement_attack_goldens.gd.
#
# Given the enhancement exporter's built board (bearer carrying the enhancement, list build applied,
# attached to its bodyguard where the exporter attaches it) and the bearer's group ([bodyguard,
# bearer] or [bearer]): the group's head is the actor / the target. Cases, each a board poke list
# ({op: set, path, value}) + one RulesEngine call on GameState.state with a recording RNGService:
# Targets: the first P2 unit, the first P2 CHARACTER and the first P2 MONSTER/VEHICLE (target-keyword
# conditions). Two seeds per action.
#   own_shoot@6/@25    phase SHOOTING, P1, round 1: one resolve_shoot per ranged weapon id of the
#                      head's get_unit_weapons (every model that has it), at each target 6" off and
#                      25" off (only a range bonus reaches)
#   own_fight          phase FIGHT, P1, round 1: one resolve_melee_attacks per (group component,
#                      melee weapon) at each target 0.5" off (every alive model of the component)
#   own_fight_charged  the same with charged_this_turn (+ ork11e_riled_up) on every group unit
#   enemy_shoot        phase SHOOTING, P2: the first P2 unit with a ranged weapon shoots the head (6"),
#                      then the bearer alone (attachment cleared: the bearer's own defences)
#   enemy_fight        phase FIGHT, P2: the first P2 unit with a melee weapon fights them (0.5")
#   embarked_shoot     the group embarked in the first other P1 TRANSPORT (not a WALKER): the transport
#                      shoots the first P2 unit (6"), with and without ork11e_riled_up on it
#   enemy_shoot_transport  that transport shot by the first P2 unit with a ranged weapon
# The far shot (own_shoot@<n>) sits 1.5" past the group's longest ranged weapon.
# Recorded per case: name, seed, pokes, action, the result (success, dice, diffs, log_text, every
# other key) and the RNG draws. The static codex ledgers (Magna Imperator, Auriferous Orb) are
# cleared before every case: in Godot they outlive a load and would leak from one case to the next.

const PX := 40.0
const SEEDS := 2

static func _radius_px(m: Dictionary) -> float:
	var mm := float(m.get("base_mm", 32))
	var dims = m.get("base_dimensions", null)
	if str(m.get("base_type", "circular")) != "circular" and dims is Dictionary:
		mm = maxf(float(dims.get("length", 0)), float(dims.get("width", 0)))
	return mm / 2.0 / 25.4 * PX

static func _xy(p) -> Vector2:
	if p is Vector2:
		return p
	if p is Dictionary:
		return Vector2(float(p.get("x", 0)), float(p.get("y", 0)))
	return Vector2.ZERO

static func _alive(u: Dictionary) -> Array:
	var out: Array = []
	var models: Array = u.get("models", [])
	for i in range(models.size()):
		if models[i].get("alive", true) and models[i].get("position", null) != null:
			out.append(i)
	return out

## Pokes placing `uid`'s models in a column `gap_in` inches (edge to edge) beside the head's first model.
static func _place(st: Dictionary, uid: String, head: String, gap_in: float) -> Array:
	var hu: Dictionary = st.units[head]
	var hm: Dictionary = hu.models[_alive(hu)[0]]
	var hp := _xy(hm.position)
	var u: Dictionary = st.units[uid]
	var r := _radius_px(u.models[0]) if u.models.size() > 0 else 16.0
	var dx := _radius_px(hm) + r + gap_in * PX
	var bw := float(st.board.get("size", {}).get("width", 44)) * PX
	if hp.x + dx + r > bw:
		dx = -dx
	var pokes: Array = []
	var n: int = u.models.size()
	var step := 2.0 * r + 8.0
	for i in range(n):
		var y := hp.y + (i - (n - 1) / 2.0) * step
		pokes.append({"op": "set", "path": "units.%s.models.%d.position" % [uid, i], "value": {"x": hp.x + dx, "y": y}})
		pokes.append({"op": "set", "path": "units.%s.models.%d.alive" % [uid, i], "value": true})
	return pokes

static func _apply(s: Dictionary, pokes: Array) -> void:
	for p in pokes:
		var parts: PackedStringArray = str(p.path).split(".")
		var cur = s
		for i in range(parts.size() - 1):
			var k: String = parts[i]
			cur = cur[int(k)] if cur is Array else cur[k]
		var last: String = parts[parts.size() - 1]
		if cur is Array:
			cur[int(last)] = p.value
		else:
			cur[last] = p.value

static func _meta_pokes(phase: int, active: int, rnd: int) -> Array:
	return [{"op": "set", "path": "meta.phase", "value": phase}, {"op": "set", "path": "meta.active_player", "value": active},
		{"op": "set", "path": "meta.battle_round", "value": rnd}]

static func _first_p2(st: Dictionary, weapon_type: String) -> String:
	var ids: Array = st.units.keys()
	ids.sort()
	for uid in ids:
		var u: Dictionary = st.units[uid]
		if int(u.get("owner", 0)) != 2 or _alive(u).is_empty() or u.get("embarked_in", null) != null:
			continue
		if weapon_type == "":
			return str(uid)
		for w in u.get("meta", {}).get("weapons", []):
			if str(w.get("type", "")).to_lower() == weapon_type:
				return str(uid)
	return ""

## The P2 units to attack: the first one, then the first CHARACTER and the first MONSTER/VEHICLE
## (target-keyword conditions), each once.
static func _targets(st: Dictionary) -> Array:
	var ids: Array = st.units.keys()
	ids.sort()
	var out: Array = []
	var first := _first_p2(st, "")
	if first != "":
		out.append(first)
	for want in [["CHARACTER"], ["MONSTER", "VEHICLE"]]:
		for uid in ids:
			var u: Dictionary = st.units[uid]
			if int(u.get("owner", 0)) != 2 or _alive(u).is_empty() or u.get("embarked_in", null) != null or uid in out:
				continue
			var kws: Array = u.get("meta", {}).get("keywords", []).map(func(k): return str(k).to_upper())
			if want.any(func(k): return k in kws):
				out.append(str(uid))
				break
	return out

static func cases(tree: SceneTree, rng_script, built: Dictionary, group: Array, ork: bool) -> Array:
	var gs = tree.root.get_node("GameState")
	var rules = tree.root.get_node("RulesEngine")
	var out: Array = []
	if group.is_empty() or not built.units.has(group[0]) or _alive(built.units[group[0]]).is_empty():
		return out
	var head: String = group[0]
	var e_ranged := _first_p2(built, "ranged")
	var e_melee := _first_p2(built, "melee")
	var seed := 7100
	# the far shot sits 1.5" past the group's longest ranged weapon: only a range bonus reaches it
	var max_range := 0.0
	for uid in group:
		for w in built.units[uid].get("meta", {}).get("weapons", []):
			if str(w.get("type", "")).to_lower() == "ranged":
				max_range = maxf(max_range, float(str(w.get("range", "0")).to_float()))
	var far := max_range + 1.5 if max_range > 0.0 else 25.0
	var tgs: Array = []
	for t in _targets(built):
		tgs.append([t, 6.0])
		tgs.append([t, far])
	for tg in tgs:
		var target: String = tg[0]
		var gap: float = tg[1]
		# --- own shooting (6": in range; 25": only a range bonus reaches) ---
		var pokes := _meta_pokes(8, 1, 1) + _place(built, target, head, gap)
		var s := built.duplicate(true)
		_apply(s, pokes)
		var by_w := {}
		var uw: Dictionary = rules.get_unit_weapons(head, s)
		var mkeys: Array = uw.keys()
		mkeys.sort()
		for mk in mkeys:
			for wid in uw[mk]:
				if not by_w.has(wid):
					by_w[wid] = []
				if not mk in by_w[wid]:
					by_w[wid].append(mk)
		var wids: Array = by_w.keys()
		wids.sort()
		for wid in wids:
			for _k in range(SEEDS):
				seed += 1
				out.append(_run(gs, rules, rng_script, "own_shoot@%s %s -> %s" % [str(gap), str(wid), target], s, pokes, seed,
					{"type": "SHOOT", "actor_unit_id": head, "payload": {"assignments": [{"weapon_id": wid, "target_unit_id": target, "model_ids": by_w[wid]}]}}))
		if gap != 6.0:
			continue
		# --- own fight (not charged / charged) ---
		for charged in [false, true]:
			var fp := _meta_pokes(10, 1, 1) + _place(built, target, head, 0.5)
			if charged:
				for uid in group:
					fp.append({"op": "set", "path": "units.%s.flags.charged_this_turn" % uid, "value": true})
					if ork:
						fp.append({"op": "set", "path": "units.%s.flags.ork11e_riled_up" % uid, "value": true})
			var fs := built.duplicate(true)
			_apply(fs, fp)
			for uid in group:
				var u: Dictionary = fs.units[uid]
				var models: Array = _alive(u).map(func(i): return str(i))
				var seen := {}
				for w in u.get("meta", {}).get("weapons", []):
					if str(w.get("type", "")).to_lower() != "melee":
						continue
					var wid: String = rules.generate_weapon_id(str(w.get("name", "")), "Melee")
					if seen.has(wid):
						continue
					seen[wid] = true
					for _k in range(SEEDS):
						seed += 1
						out.append(_run(gs, rules, rng_script, "%s %s %s -> %s" % ["own_fight_charged" if charged else "own_fight", uid, wid, target], fs, fp, seed,
							{"type": "FIGHT", "actor_unit_id": head, "payload": {"assignments": [{"attacker": uid, "weapon": wid, "target": target, "models": models}]}}))
	# --- attacked: the group (its head), and the bearer alone (attachment cleared: "this model" defences) ---
	var defenders: Array = [[head, []]]
	if group.size() > 1:
		var bearer: String = group[group.size() - 1]
		defenders.append([bearer, [{"op": "set", "path": "units.%s.attachment_data" % head, "value": {"attached_characters": []}},
			{"op": "set", "path": "units.%s.attached_to" % bearer, "value": null}]])
	for dd in defenders:
		var dfn: String = dd[0]
		var extra: Array = dd[1]
		if e_ranged != "":
			var ep: Array = _meta_pokes(8, 2, 1) + extra + _place(built, e_ranged, dfn, 6.0)
			var es := built.duplicate(true)
			_apply(es, ep)
			var uw: Dictionary = rules.get_unit_weapons(e_ranged, es)
			var mkeys: Array = uw.keys()
			mkeys.sort()
			var wid := ""
			var ms: Array = []
			for mk in mkeys:
				for w in uw[mk]:
					if wid == "":
						wid = str(w)
					if str(w) == wid and not mk in ms:
						ms.append(mk)
			if wid != "":
				for _k in range(SEEDS):
					seed += 1
					out.append(_run(gs, rules, rng_script, "enemy_shoot %s -> %s" % [wid, dfn], es, ep, seed,
						{"type": "SHOOT", "actor_unit_id": e_ranged, "payload": {"assignments": [{"weapon_id": wid, "target_unit_id": dfn, "model_ids": ms}]}}))
		if e_melee != "":
			var mp: Array = _meta_pokes(10, 2, 1) + extra + _place(built, e_melee, dfn, 0.5)
			var msx := built.duplicate(true)
			_apply(msx, mp)
			var u: Dictionary = msx.units[e_melee]
			for w in u.get("meta", {}).get("weapons", []):
				if str(w.get("type", "")).to_lower() != "melee":
					continue
				var wid: String = rules.generate_weapon_id(str(w.get("name", "")), "Melee")
				for _k in range(SEEDS):
					seed += 1
					out.append(_run(gs, rules, rng_script, "enemy_fight %s -> %s" % [wid, dfn], msx, mp, seed,
						{"type": "FIGHT", "actor_unit_id": e_melee, "payload": {"assignments": [{"attacker": e_melee, "weapon": wid, "target": dfn, "models": _alive(u).map(func(i): return str(i))}]}}))
				break
	# --- embarked: the group inside the first other P1 TRANSPORT (not a WALKER); the transport shoots and is shot ---
	var transport := ""
	var ids: Array = built.units.keys()
	ids.sort()
	for uid in ids:
		var t: Dictionary = built.units[uid]
		var kws: Array = t.get("meta", {}).get("keywords", []).map(func(k): return str(k).to_upper())
		if int(t.get("owner", 0)) == 1 and "TRANSPORT" in kws and not "WALKER" in kws and not uid in group and not _alive(t).is_empty():
			transport = str(uid)
			break
	var tgt0 := _first_p2(built, "")
	if transport != "" and tgt0 != "":
		var emb: Array = []
		var td: Dictionary = built.units[transport].get("transport_data", {})
		emb.append_array(td.get("embarked_units", []))
		var bp: Array = []
		for uid in group:
			bp.append({"op": "set", "path": "units.%s.embarked_in" % uid, "value": transport})
			for i in range(built.units[uid].get("models", []).size()):
				bp.append({"op": "set", "path": "units.%s.models.%d.position" % [uid, i], "value": null})
			emb.append(uid)
		var td2: Dictionary = td.duplicate(true)
		td2["embarked_units"] = emb
		bp.append({"op": "set", "path": "units.%s.transport_data" % transport, "value": td2})
		for riled in [false, true]:
			var tp: Array = _meta_pokes(8, 1, 1) + bp + _place(built, tgt0, transport, 6.0)
			if riled:
				tp.append({"op": "set", "path": "units.%s.flags.ork11e_riled_up" % transport, "value": true})
			var ts := built.duplicate(true)
			_apply(ts, tp)
			var tw: Dictionary = rules.get_unit_weapons(transport, ts)
			var by_w := {}
			var mkeys: Array = tw.keys()
			mkeys.sort()
			for mk in mkeys:
				for wid in tw[mk]:
					if not by_w.has(wid):
						by_w[wid] = []
					if not mk in by_w[wid]:
						by_w[wid].append(mk)
			var wids: Array = by_w.keys()
			wids.sort()
			for wid in wids:
				for _k in range(SEEDS):
					seed += 1
					out.append(_run(gs, rules, rng_script, "embarked_shoot%s %s %s -> %s" % [" riled" if riled else "", transport, str(wid), tgt0], ts, tp, seed,
						{"type": "SHOOT", "actor_unit_id": transport, "payload": {"assignments": [{"weapon_id": wid, "target_unit_id": tgt0, "model_ids": by_w[wid]}]}}))
		if e_ranged != "":
			var ep: Array = _meta_pokes(8, 2, 1) + bp + _place(built, e_ranged, transport, 6.0)
			var es := built.duplicate(true)
			_apply(es, ep)
			var uw: Dictionary = rules.get_unit_weapons(e_ranged, es)
			var mkeys: Array = uw.keys()
			mkeys.sort()
			var wid := ""
			var ms: Array = []
			for mk in mkeys:
				for w in uw[mk]:
					if wid == "":
						wid = str(w)
					if str(w) == wid and not mk in ms:
						ms.append(mk)
			if wid != "":
				for _k in range(SEEDS):
					seed += 1
					out.append(_run(gs, rules, rng_script, "enemy_shoot_transport %s -> %s" % [wid, transport], es, ep, seed,
						{"type": "SHOOT", "actor_unit_id": e_ranged, "payload": {"assignments": [{"weapon_id": wid, "target_unit_id": transport, "model_ids": ms}]}}))
	return out

static func _run(gs, rules, rng_script, name: String, s: Dictionary, pokes: Array, seed: int, action: Dictionary) -> Dictionary:
	gs.load_from_snapshot(s.duplicate(true))
	rules.clear_los_memo()
	# Godot keeps the per-phase codex ledgers in static vars that outlive a load (the engine keeps
	# them in state.phase_state.codex): each case starts as a fresh phase would.
	load("res://scripts/codex/custodes/CustodesDetachments.gd")._magna_used = {}
	load("res://scripts/codex/custodes/CustodesEnhancements.gd")._orb_hits = {}
	var rng = rng_script.new(seed)
	var r: Dictionary
	if str(action.type) == "SHOOT":
		r = rules.resolve_shoot(action.duplicate(true), gs.state, rng)
	else:
		r = rules.resolve_melee_attacks(action.duplicate(true), gs.state, rng)
	return {"name": name, "seed": seed, "pokes": pokes, "action": action, "result": r.duplicate(true), "rng": rng.calls.duplicate(true)}

# ---------------------------------------------------------------------------
# Conditional cases (export_*_enhancement_conditional_goldens.gd): a board set up for one
# enhancement's condition (pokes), the enhancement's offers answered the way the game's window
# does (the first offer's first target; recorded as an explicit "use" call), then one attack through
# RulesEngine. `E` is the faction's enhancement module; `ork` picks E.use (Orks) or
# E.use_rule_offer (Custodes rule offers). Each case is run on the built board and on the
# baseline board (the bearer as it was before the list build, without the enhancement), so the TS
# side can prove the enhancement changes the outcome.

## `after_kill`: a unit id whose destruction step follows the attack (the phases' Deadly Demise call:
## the attack's diffs applied, UnitAbilityManager.get_deadly_demise_value, then
## RulesEngine.resolve_deadly_demise on the same recording RNG).
static func run_conditional(tree: SceneTree, rng_script, E, ork: bool, s: Dictionary, pokes: Array, uses: Array, action: Dictionary, seed: int, use_seed: int, after_kill: String = "") -> Dictionary:
	var gs = tree.root.get_node("GameState")
	var rules = tree.root.get_node("RulesEngine")
	gs.load_from_snapshot(s.duplicate(true))
	gs.apply_state_changes(pokes.duplicate(true))
	rules.clear_los_memo()
	load("res://scripts/codex/custodes/CustodesDetachments.gd")._magna_used = {}
	load("res://scripts/codex/custodes/CustodesEnhancements.gd")._orb_hits = {}
	rules.set_test_seed(use_seed)
	var calls: Array = []
	for u in uses:
		var ctx: Dictionary = (u.ctx as Dictionary).duplicate(true)
		var offers: Array = E.window_offers(int(u.player), str(u.window), ctx.duplicate(true))
		if offers.is_empty():
			calls.append({"fn": "window_offers", "args": [int(u.player), str(u.window), ctx], "result": []})
			continue
		var o: Dictionary = offers[0]
		var t: Dictionary = o.targets[0]
		var uctx: Dictionary = ctx.duplicate(true)
		if t.has("secondary"):
			uctx["secondary_id"] = str(t.secondary.options[0].id)
		if t.has("variants"):
			uctx["variant_id"] = str(t.variants[0].id)
		var res: Dictionary
		if ork:
			res = E.use(int(u.player), str(o.stratagem_id), str(t.unit_id), uctx.duplicate(true))
		else:
			res = E.use_rule_offer(int(u.player), str(o.stratagem_id), str(t.unit_id), uctx.duplicate(true))
		calls.append({"fn": "use", "args": [int(u.player), str(o.stratagem_id), str(t.unit_id), uctx], "result": res.duplicate(true)})
	var rng = rng_script.new(seed)
	var r: Dictionary
	if str(action.type) == "SHOOT":
		r = rules.resolve_shoot(action.duplicate(true), gs.state, rng)
	else:
		r = rules.resolve_melee_attacks(action.duplicate(true), gs.state, rng)
	var out := {"calls": calls, "result": r.duplicate(true)}
	if after_kill != "" and bool(r.get("success", false)):
		gs.apply_state_changes(r.get("diffs", []).duplicate(true))
		var dd: String = tree.root.get_node("UnitAbilityManager").get_deadly_demise_value(after_kill)
		out["dd_value"] = dd
		if dd != "":
			out["deadly_demise"] = rules.resolve_deadly_demise(after_kill, dd, gs.state, rng).duplicate(true)
	out["rng"] = rng.calls.duplicate(true)
	return out

## SHOOT actions, one per ranged weapon id of `actor` (every model that has it), at `target`.
static func shoot_actions(rules, st: Dictionary, actor: String, target: String) -> Array:
	var by_w := {}
	var uw: Dictionary = rules.get_unit_weapons(actor, st)
	var mkeys: Array = uw.keys()
	mkeys.sort()
	for mk in mkeys:
		for wid in uw[mk]:
			if not by_w.has(wid):
				by_w[wid] = []
			if not mk in by_w[wid]:
				by_w[wid].append(mk)
	var wids: Array = by_w.keys()
	wids.sort()
	var out: Array = []
	for wid in wids:
		out.append({"type": "SHOOT", "actor_unit_id": actor, "payload": {"assignments": [{"weapon_id": wid, "target_unit_id": target, "model_ids": by_w[wid]}]}})
	return out

## Pokes making every ranged weapon of `uid` hit hard (AP -4, D 6, A 20): saves come down to the
## invulnerable save; a single model dies (destruction effects).
static func heavy_weapon_pokes(st: Dictionary, uid: String) -> Array:
	var out: Array = []
	var ws: Array = st.units[uid].get("meta", {}).get("weapons", [])
	for i in range(ws.size()):
		if str(ws[i].get("type", "")).to_lower() != "ranged":
			continue
		out.append({"op": "set", "path": "units.%s.meta.weapons.%d.ap" % [uid, i], "value": "-4"})
		out.append({"op": "set", "path": "units.%s.meta.weapons.%d.damage" % [uid, i], "value": "6"})
		out.append({"op": "set", "path": "units.%s.meta.weapons.%d.attacks" % [uid, i], "value": "20"})
	return out

static func embark_pokes(st: Dictionary, passengers: Array, transport: String) -> Array:
	var out: Array = []
	var td: Dictionary = st.units[transport].get("transport_data", {}).duplicate(true)
	var emb: Array = td.get("embarked_units", []).duplicate()
	for uid in passengers:
		out.append({"op": "set", "path": "units.%s.embarked_in" % uid, "value": transport})
		for i in range(st.units[uid].get("models", []).size()):
			out.append({"op": "set", "path": "units.%s.models.%d.position" % [uid, i], "value": null})
		emb.append(uid)
	td["embarked_units"] = emb
	out.append({"op": "set", "path": "units.%s.transport_data" % transport, "value": td})
	return out

static func detach_pokes(group: Array) -> Array:
	if group.size() < 2:
		return []
	return [{"op": "set", "path": "units.%s.attachment_data" % group[0], "value": {"attached_characters": []}},
		{"op": "set", "path": "units.%s.attached_to" % group[group.size() - 1], "value": null}]

static func poked(st: Dictionary, pokes: Array) -> Dictionary:
	var s := st.duplicate(true)
	_apply(s, pokes)
	return s
