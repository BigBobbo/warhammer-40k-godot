#!/usr/bin/env python3
"""Parity batch: turn a PREDEPLOY fixture into a PRE-FORMATIONS one (session R1).

The batch fixtures start at DEPLOYMENT with formations declared and the
attacker/defender roll-off recorded, so no recording has a FORMATIONS phase.
This tool resets exactly that: meta.phase = FORMATIONS (0), and removes
meta.formations / formations_declared / formations_p1_confirmed /
formations_p2_confirmed and every roll_off_* / attacker / defender key, so
the game replays FormationsPhase (leaders, reserves, transport embarks) and the
ROLL_OFF phase before deployment. Units, board and everything else are kept.

Usage: python3 40k/tools/parity/make_formations_fixture.py <in>_predeploy <out>_preformations
(names under 40k/tools/parity/fixtures/, without .w40ksave; the .meta is copied
with its game_state.phase set to 0). Same container format as StateSerializer.
"""
import base64
import gzip
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
FX = os.path.join(HERE, "fixtures")
DROP = ["formations", "formations_declared", "formations_p1_confirmed", "formations_p2_confirmed",
        "roll_off_choice", "roll_off_player1_roll", "roll_off_player2_roll", "roll_off_winner", "attacker", "defender"]


def main():
    src, dst = sys.argv[1], sys.argv[2]
    raw = open(os.path.join(FX, src + ".w40ksave")).read()
    d = json.loads(gzip.decompress(base64.b64decode(raw)))
    assert d["meta"]["phase"] == 1, "expected a predeploy fixture (meta.phase 1)"
    for k in DROP:
        d["meta"].pop(k, None)
    d["meta"]["phase"] = 0
    d["meta"]["active_player"] = 1
    text = json.dumps(d, separators=(",", ":"))
    out = base64.b64encode(gzip.compress(text.encode("utf-8"), 9, mtime=0)).decode("ascii")
    open(os.path.join(FX, dst + ".w40ksave"), "w").write(out)
    meta = json.load(open(os.path.join(FX, src + ".meta")))
    meta.setdefault("game_state", {})["phase"] = 0
    json.dump(meta, open(os.path.join(FX, dst + ".meta"), "w"), indent="\t")
    print("wrote %s (phase 0, dropped %s)" % (dst, [k for k in DROP]))


if __name__ == "__main__":
    main()
