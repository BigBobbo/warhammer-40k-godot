extends "res://autoloads/RulesEngine.gd".RNGService

# Recording RNGService for export_attack_goldens_11e.gd (parity tooling only).
#
# Behaves exactly like RulesEngine.RNGService (same inner RandomNumberGenerator,
# same draw order) but appends every draw to `calls`, in order:
#   ["roll_d6", count, [values]]        RNGService.roll_d6
#   ["randi_range", from, to, value]    RNGService.randi_range
#   ["randi", value]                    RNGService.randi
#   ["randf", value]                    RNGService.randf
#   ["randf_range", from, to, value]    RNGService.randf_range
# A caller that reached past the wrapper into `.rng` would draw without being
# logged; the exporter catches that by replaying `calls` on a fresh generator
# and comparing the final PCG state (`log_complete`).
#
# Loaded at runtime with load() (after the autoloads exist): a static
# `extends` from the -s script itself fails to compile because RulesEngine.gd
# references autoload globals (Measurement, ...).

var calls: Array = []

func _init(seed_value: int = -1):
	super(seed_value)

func roll_d6(count: int) -> Array:
	var rolls = []
	for i in count:
		rolls.append(rng.randi_range(1, 6))
	calls.append(["roll_d6", count, rolls.duplicate()])
	return rolls

func randi() -> int:
	var v := rng.randi()
	calls.append(["randi", v])
	return v

func randi_range(from: int, to: int) -> int:
	var v := rng.randi_range(from, to)
	calls.append(["randi_range", from, to, v])
	return v

func randf() -> float:
	var v := rng.randf()
	calls.append(["randf", v])
	return v

func randf_range(from: float, to: float) -> float:
	var v := rng.randf_range(from, to)
	calls.append(["randf_range", from, to, v])
	return v
