#!/usr/bin/env python3
"""Parity batch: build the 2000-point Space Marines list for the SM replay games.

No shipped army list is a playable 2000-point Space Marines army
(`space_marines.json` is 500 pts, `sm11e_codex_test.json` holds one of every
datasheet at 20,000 pts). This tool picks units out of `sm11e_codex_test.json`
VERBATIM (datasheet, wargear, weapons, abilities as the 11e codex import wrote
them) and writes a Gladius Task Force list (3 DP, the army's only detachment)
of 1,980 points (plus the enhancement "Adept of the Codex" on the
warlord Captain). A unit taken twice gets the suffix _B on its id / squad_id;
nothing else is changed.

Output: 40k/tools/parity/fixtures/armies/sm11e_gladius_2000.json (not in
40k/armies/, so it does not show up in the player's army picker). The fixture
builder (build_sm_sw_fixtures.sh) copies it into user://armies/, where
ArmyListManager.load_army_list falls back to when res://armies/ lacks a list.

Usage: python3 40k/tools/parity/make_sm_army_list.py [--check]
"""
import copy
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.normpath(os.path.join(HERE, "..", "..", "armies", "sm11e_codex_test.json"))
OUT = os.path.join(HERE, "fixtures", "armies", "sm11e_gladius_2000.json")

# (source unit id, copies)
PICK = [
    ("U_CAPTAIN_A", 1),
    ("U_LIEUTENANT_A", 1),
    ("U_CHAPLAIN_A", 1),
    ("U_LIBRARIAN_A", 1),
    ("U_INTERCESSOR_SQUAD_A", 2),
    ("U_ASSAULT_INTERCESSOR_SQUAD_A", 2),
    ("U_HELLBLASTER_SQUAD_A", 1),
    ("U_TERMINATOR_SQUAD_A", 1),
    ("U_BLADEGUARD_VETERAN_SQUAD_A", 1),
    ("U_INFILTRATOR_SQUAD_A", 1),
    ("U_ELIMINATOR_SQUAD_A", 1),
    ("U_REDEMPTOR_DREADNOUGHT_A", 1),
    ("U_BALLISTUS_DREADNOUGHT_A", 1),
    ("U_REPULSOR_A", 1),
    ("U_GLADIATOR_LANCER_A", 1),
    ("U_INCEPTOR_SQUAD_A", 1),
]
EXPECTED_POINTS = 1980


def build():
    src = json.load(open(SRC, encoding="utf-8"))
    units = {}
    for uid, n in PICK:
        base = src["units"][uid]
        for i in range(n):
            u = copy.deepcopy(base)
            nid = uid if i == 0 else uid[:-1] + "B"
            u["id"] = nid
            if "squad_id" in u:
                u["squad_id"] = nid
            units[nid] = u
    # The warlord Captain takes one Gladius enhancement, so the SM enhancement
    # hooks have something to fire on (as the GW-import Space Wolves list does).
    units["U_CAPTAIN_A"]["meta"]["enhancements"] = ["Adept of the Codex"]
    pts = sum(int(u["meta"]["points"]) for u in units.values())
    if pts != EXPECTED_POINTS:
        sys.exit("points %d != %d" % (pts, EXPECTED_POINTS))
    faction = copy.deepcopy(src["faction"])
    faction["points"] = 2000
    faction["detachment"] = "Gladius Task Force"
    faction["detachments"] = ["Gladius Task Force"]
    faction["team_name"] = "Parity batch: SM Gladius 2000 (make_sm_army_list.py from sm11e_codex_test)"
    return {"faction": faction, "detachments": [{"name": "Gladius Task Force", "dp_cost": 3}], "units": units}


def main():
    data = build()
    text = json.dumps(data, indent="\t", ensure_ascii=False, sort_keys=False) + "\n"
    if "--check" in sys.argv:
        ok = os.path.exists(OUT) and open(OUT, encoding="utf-8").read() == text
        print("OK" if ok else "DIFFERS")
        sys.exit(0 if ok else 1)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    open(OUT, "w", encoding="utf-8").write(text)
    print("wrote %s: %d units, %d pts" % (OUT, len(data["units"]),
          sum(int(u["meta"]["points"]) for u in data["units"].values())))


if __name__ == "__main__":
    main()
