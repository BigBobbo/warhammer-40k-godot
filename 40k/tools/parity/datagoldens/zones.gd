extends RefCounted

# DeploymentZoneData: every query for every deployment type with a JSON file,
# plus an unknown type (hardcoded Hammer and Anvil fallback).
# (web/packages/engine/src/data/zones/)

static func export(_root) -> Dictionary:
	var types: Array = DeploymentZoneData.DEPLOYMENT_TYPES.duplicate()
	for f in DirAccess.get_files_at("res://deployment_zones/"):
		if f.ends_with(".json") and not f.get_basename() in types:
			types.append(f.get_basename())
	types.append("no_such_deployment")
	DeploymentZoneData.clear_cache()
	var out := {}
	for t in types:
		out[t] = {
			"zones": DeploymentZoneData.get_zones(t),
			"zones_px": DeploymentZoneData.get_zones_px(t),
			"objectives": DeploymentZoneData.get_objectives(t),
			"objectives_px": DeploymentZoneData.get_objectives_px(t),
			"display_name": DeploymentZoneData.get_display_name(t),
		}
	return {"deployment_types": DeploymentZoneData.DEPLOYMENT_TYPES, "types": out}
