extends RefCounted

# Ability table and effects vocabulary (checklist 1.5 "ability table (export),
# effects vocabulary (export)"): every data-valued script constant of
# UnitAbilityManager.gd (ABILITY_EFFECTS) and EffectPrimitives.gd (effect type
# names, durations, flag maps), in declaration order. These are GDScript
# constants, so this dump IS the shipped data. Plus the two lookups over
# ABILITY_EFFECTS. (web/packages/engine/src/data/abilities/)

static func _data_constants(path: String) -> Dictionary:
	var out := {}
	var skipped: Array = []
	var m: Dictionary = load(path).get_script_constant_map()
	for k in m:
		var v = m[k]
		if typeof(v) == TYPE_OBJECT:
			skipped.append(k)
			continue
		out[k] = v
	return {"constants": out, "skipped_objects": skipped}

static func export(root) -> Dictionary:
	var uam = root.get_node("UnitAbilityManager")
	var table: Dictionary = uam.ABILITY_EFFECTS
	var names: Array = table.keys()
	names.append_array(["", "No Such Ability"])
	var defs := {}
	for n in names:
		defs[n] = [uam.get_ability_effect_definition(n).get("condition", null), uam.is_ability_implemented(n)]
	return {
		"unit_ability_manager": _data_constants("res://autoloads/UnitAbilityManager.gd"),
		"effect_primitives": _data_constants("res://autoloads/EffectPrimitives.gd"),
		"implemented": uam.get_implemented_abilities(),
		"lookups": defs,
	}
