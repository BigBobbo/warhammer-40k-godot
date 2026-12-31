#!/usr/bin/env python3
"""Bring the tutorial checkpoint fixtures back in line with the terrain layout.

The five ``.w40ksave`` checkpoints under ``40k/data/tutorials/fixtures/`` name
their terrain layout (``take_and_hold_mirror_1``), and ``GameState`` reloads the
terrain from that layout FILE on load, ignoring the terrain baked into the save.
The layout and deployment-zone files were later re-generated flipped left to
right (the 11e layout rotation). The saves were not, so every lesson that boots
from one ran old unit positions, zones and objectives on flipped terrain: in
lesson 4 a ruin hid the Witchseekers from the attached Warboss (the "aim the
rest" step could not be finished) and in lesson 3 the Battlewagon started inside
a ruin.

This mirrors everything with a board x-coordinate (units, objectives, history,
terrain) across the board's centre line and takes the deployment zones from the
current zone file. It is idempotent: a save whose baked terrain already matches
the layout file is left alone, and anything that is neither the layout nor its
exact mirror image is an error, not a guess.

    python3 tools/sync_tutorial_fixtures_to_layout.py [--check]

``40k/tests/unit/test_tutorial_fixture_geometry.gd`` fails if the two ever drift
apart again.
"""

import json
import os
import sys

from fix_tutorial_fight_fixtures import FIXTURES, PX_PER_INCH, load_save, write_save

GODOT = os.path.normpath(os.path.join(FIXTURES, "..", "..", ".."))
BOARD_WIDTH_PX = 44 * PX_PER_INCH
NAMES = ["postdeploy", "t4_shoot", "t5_charge", "t6_fight", "t7_round2"]
TOLERANCE_PX = 1.0


def layout_polygons(layout_name):
    with open(os.path.join(GODOT, "terrain_layouts", layout_name + ".json"), encoding="utf-8") as fh:
        pieces = json.load(fh)["pieces"]
    return {p["id"]: [(x * PX_PER_INCH, y * PX_PER_INCH) for x, y in p["polygon"]] for p in pieces}


def _same_shape(a, b):
    def near(p, q):
        return abs(p[0] - q[0]) < TOLERANCE_PX and abs(p[1] - q[1]) < TOLERANCE_PX

    return len(a) == len(b) and all(any(near(p, q) for q in b) for p in a)


def orientation(save):
    """'current', 'mirrored' or 'unknown', from the terrain baked into the save."""
    current = layout_polygons(save["board"]["terrain_layout"])
    baked = {
        t["id"]: [(p["x"], p["y"]) for p in t["polygon"]["data"]]
        for t in save["board"]["terrain_features"]
    }
    if set(baked) != set(current):
        return "unknown"
    if all(_same_shape(baked[i], current[i]) for i in current):
        return "current"
    if all(_same_shape([(BOARD_WIDTH_PX - x, y) for x, y in baked[i]], current[i]) for i in current):
        return "mirrored"
    return "unknown"


def mirror(node, key=""):
    """Flip x on every point and negate every rotation, in place."""
    if isinstance(node, dict):
        if "x" in node and "y" in node:
            if key != "size":
                node["x"] = round(BOARD_WIDTH_PX - node["x"], 6)
            return
        if node.get("rotation"):
            node["rotation"] = -node["rotation"]
        for k, v in node.items():
            if k != "deployment_zones":  # inches, and taken from the zone file below
                mirror(v, k)
    elif isinstance(node, list):
        for v in node:
            mirror(v, key)


def current_zones(deployment_type):
    with open(os.path.join(GODOT, "deployment_zones", deployment_type + ".json"), encoding="utf-8") as fh:
        zones = json.load(fh)["zones"]
    return [
        {"player": float(z["player"]), "poly": [{"x": float(p["x"]), "y": float(p["y"])} for p in z["poly"]]}
        for z in zones
    ]


def main():
    check = "--check" in sys.argv[1:]
    stale = 0
    for name in NAMES:
        path = os.path.normpath(os.path.join(FIXTURES, "tutorial_%s.w40ksave" % name))
        save = load_save(path)
        side = orientation(save)
        if side == "current":
            print("%s: already matches %s" % (name, save["board"]["terrain_layout"]))
            continue
        if side == "unknown":
            raise SystemExit("%s: terrain is neither the current layout nor its mirror image" % name)
        stale += 1
        if check:
            print("%s: STALE (mirror image of the current layout)" % name)
            continue
        mirror(save)
        save["board"]["deployment_zones"] = current_zones(save["meta"]["deployment_type"])
        if orientation(save) != "current":
            raise SystemExit("%s: mirroring did not reproduce the layout" % name)
        write_save(path, save)
        print("%s: mirrored to match the layout" % name)
    return 1 if check and stale else 0


if __name__ == "__main__":
    sys.exit(main())
