extends RefCounted

## Deterministic sort for the parity oracles (web-migration plan §10 decision 2d).
##
## Godot's Array.sort_custom is an introsort and NOT stable: elements the
## comparator calls equal come out in an order that depends on the algorithm,
## so a JS port (whose Array.prototype.sort is stable) picks a different one.
## sort() decorates every element with its input index and breaks comparator
## ties by that index, i.e. the result is exactly a stable sort — the same
## order JS's stable sort gives for the same comparator and input order.
##
## Use it where the elements carry no natural id to tie-break on. The input
## order must itself be deterministic (arrays built by iterating insertion-
## ordered dictionaries are). Comparators must be strict weak orders; for an
## intransitive comparator the order still depends on the sort algorithm.
##
## Usage (no class_name, so callers preload it):
##   const StableSort = preload("res://scripts/util/StableSort.gd")
##   StableSort.sort(arr, func(a, b): return a.score > b.score)

static func sort(arr: Array, less: Callable) -> void:
	var n := arr.size()
	if n < 2:
		return
	var dec: Array = []
	dec.resize(n)
	for i in n:
		dec[i] = [arr[i], i]
	dec.sort_custom(func(x, y) -> bool:
		if less.call(x[0], y[0]):
			return true
		if less.call(y[0], x[0]):
			return false
		return int(x[1]) < int(y[1]))
	for i in n:
		arr[i] = dec[i][0]
