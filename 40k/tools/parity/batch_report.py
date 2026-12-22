#!/usr/bin/env python3
"""Coverage report for a replay-bundle batch (run_batch.sh output).

Usage:
  python3 40k/tools/parity/batch_report.py --dir=<batch out dir> \
      [--committed=web/packages/engine/test/fixtures/replay] \
      [--out=40k/tools/parity/batch-report.md] [--extra=<markdown file to append>]
      [--title=<report heading>]

Reads every <id>.json.gz in --dir (bundles named <id><suffix>.json.gz with a
suffix such as .rerun are determinism re-exports: each is compared with its
first export by compare_bundles.py and reported). Writes markdown with, per
bundle, the armies, map, seed, actions, action-type counts, stratagems used,
phases reached and rounds; and across the batch, the action types (from every
phase's validate_action), the stratagems (11e core + both detachments) and
the phases that never occurred.
"""
import glob
import gzip
import json
import os
import re
import sys
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.normpath(os.path.join(HERE, "..", ".."))
sys.path.insert(0, HERE)
from compare_bundles import compare  # noqa: E402

PHASES = ["FORMATIONS", "DEPLOYMENT", "REDEPLOYMENT", "ROLL_OFF", "SCOUT", "SCOUT_MOVES", "COMMAND",
          "MOVEMENT", "SHOOTING", "CHARGE", "FIGHT", "SCORING", "MORALE", "FIRST_TURN_ROLLOFF"]
ARMY_SHORT = {"Adeptus Custodes": "Custodes", "Orks": "Orks", "Space Marines": "SM", "Space Wolves": "SW"}


def args():
    a = {"dir": None, "committed": os.path.join(PROJ, "..", "web", "packages", "engine", "test", "fixtures", "replay"),
         "out": os.path.join(HERE, "batch-report.md"), "extra": None,
         "title": "Replay-bundle batch: coverage report", "matrix": os.path.join(HERE, "batch-matrix.json")}
    for s in sys.argv[1:]:
        k, _, v = s.lstrip("-").partition("=")
        a[k] = v
    if not a["dir"]:
        sys.exit(__doc__)
    return a


def action_universe():
    """Action types accepted by each phase's validate_action (match labels)."""
    out = {}
    for f in sorted(glob.glob(os.path.join(PROJ, "phases", "*.gd"))):
        s = open(f, encoding="utf-8").read()
        m = re.search(r"\nfunc validate_action\(.*?(?=\nfunc |\Z)", s, re.S)
        if not m:
            continue
        types = set()
        for line in m.group(0).split("\n"):
            mm = re.match(r'^\s+((?:"[A-Z][A-Z0-9_]+"\s*,\s*)*"[A-Z][A-Z0-9_]+")\s*:', line)
            if mm:
                types |= set(re.findall(r'"([A-Z0-9_]+)"', mm.group(1)))
        if types:
            out[os.path.basename(f)[:-3]] = types
    return out


def core_stratagems_11e():
    s = open(os.path.join(PROJ, "autoloads", "StratagemManager.gd"), encoding="utf-8").read()
    m = re.search(r"\nfunc _load_core_stratagems_11e\(.*?(?=\nfunc |\Z)", s, re.S)
    return re.findall(r'"id": "([a-z0-9_]+)"', m.group(0)) if m else []


def load(path):
    with gzip.open(path, "rt", encoding="utf-8") as fh:
        return json.load(fh)


def summarize(path, B):
    fs = B["final_snapshot"]
    gid = os.path.basename(path)[: -len(".json.gz")]
    action_phases = set(e["phase"] for e in B["actions"])
    phases = action_phases | set(e["phase"] for e in B["phase_events"]) | {B["initial_snapshot"]["meta"]["phase"]}
    strat = defaultdict(Counter)
    for p, lst in fs.get("stratagem_manager", {}).get("usage_history", {}).items():
        for e in lst:
            strat[p][e.get("stratagem_id", "?")] += 1
    secondaries = set()
    for p, ps in fs.get("secondary_missions", {}).get("player_state", {}).items():
        for k in ("active", "discard"):
            for c in ps.get(k, []):
                if isinstance(c, dict):
                    secondaries.add(c.get("id", "?"))
        secondaries |= set(ps.get("vp_by_mission", {}).keys())
    arm = B["armies"]
    return {
        "id": gid, "path": path, "status": B["status"],
        "p1": ARMY_SHORT.get(arm["1"]["faction"]["name"], arm["1"]["faction"]["name"]),
        "p2": ARMY_SHORT.get(arm["2"]["faction"]["name"], arm["2"]["faction"]["name"]),
        "layout": B["mission"].get("terrain_layout"), "deployment": B["mission"].get("deployment_type"),
        "primaries": B["mission"].get("primary_missions_11e", {}),
        "seed": B["seed"]["bench_seed"], "actions": len(B["actions"]),
        "types": Counter(e["action"]["type"] for e in B["actions"]),
        "rounds": B["stats"]["final_battle_round"], "phases": phases, "action_phases": action_phases, "strat": strat,
        "secondaries": secondaries,
        "vp": (arm["1"]["player"].get("vp"), arm["2"]["player"].get("vp")),
        "rng_end": B["actions"][-1]["rng_test_counter_after"] if B["actions"] else 0,
        "snapshots": len(B["snapshots"]), "gz_bytes": os.path.getsize(path),
        "game_seconds": B["stats"].get("game_seconds"), "final_hash": B["final_state_hash"],
        "git_commit": B.get("git_commit"),
        "version": B.get("version"),
        "windows": B["stats"].get("ai_window_decisions", 0),
        "windows_used": B["stats"].get("ai_window_decisions_used", 0),
        "unrecorded": B["stats"].get("actions_with_unrecorded_diffs", 0),
        "selfcheck": B["stats"].get("diff_selfcheck_failures", []),
        "big_booms": sum(1 for e in B["actions"] if e["action"].get("type") == "ASSIGN_TARGET"
                         and "supa-kannon" in str(e["action"].get("payload", {}).get("weapon_id", "")).lower()),
    }


def main():
    a = args()
    files = sorted(glob.glob(os.path.join(a["dir"], "*.json.gz")))
    firsts = [f for f in files if re.match(r"^(cf_)?g\d\d_[a-z]+_.+_\d+\.json\.gz$", os.path.basename(f))]
    reruns = [f for f in files if f not in firsts]
    committed = set(os.listdir(a["committed"])) if os.path.isdir(a["committed"]) else set()
    manifest = {}
    mpath = os.path.join(a["committed"], "MANIFEST.json")
    if os.path.exists(mpath):
        manifest = {e["file"]: e for e in json.load(open(mpath, encoding="utf-8")).get("bundles", [])}
    rows = []
    for f in firsts:
        B = load(f)
        rows.append(summarize(f, B))
        del B
    universe = action_universe()
    all_types = set().union(*universe.values())
    seen_types = Counter()
    for r in rows:
        seen_types.update(r["types"])
    core = core_stratagems_11e()
    # Faction stratagems available to each army (from the bundles' own state).
    faction_strats = {}
    seen_strats = Counter()
    for r in rows:
        for p, c in r["strat"].items():
            seen_strats.update(c)
    for f in firsts:
        B = load(f)
        pfs = B["final_snapshot"]["stratagem_manager"].get("player_faction_stratagems", {})
        for p, lst in pfs.items():
            army = ARMY_SHORT.get(B["armies"][p]["faction"]["name"], "?")
            faction_strats.setdefault(army, set()).update(lst)
        del B
        armies = set(r["p1"] for r in rows) | set(r["p2"] for r in rows)
        if set(faction_strats) >= armies and all(faction_strats.values()):
            break
    seen_phases = set().union(*(r["phases"] for r in rows)) if rows else set()
    seen_action_phases = set().union(*(r["action_phases"] for r in rows)) if rows else set()

    L = []
    w = L.append
    w("# " + a["title"])
    w("")
    w("Generated by `python3 40k/tools/parity/batch_report.py --dir=<batch dir>` from the bundles")
    w("written by `bash 40k/tools/parity/run_batch.sh` (matrix: `40k/tools/parity/batch-matrix.json`).")
    w("Every game is a full AI-vs-AI game from the predeploy fixture (deployment) to the end of")
    w("battle round 5 or game end, `--bench-11e`, both seats AI, RNG in test-seed mode.")
    w("")
    w("## Per bundle")
    w("")
    commits = sorted(set(r["git_commit"] for r in rows))
    w("Bundle format: %s. Godot commit: %s." % (", ".join(sorted(set("v%s" % r["version"] for r in rows))) or "?",
                                                ", ".join("`%s`" % c for c in commits) or "?"))
    w("")
    w("| id | P1 vs P2 | map (layout) | deployment | primaries P1 / P2 | seed | status | rounds | actions | types | VP P1-P2 | rng ctr | AI windows (used) | actions w/ unrecorded diffs | gz KB | committed |")
    w("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|")
    tot_gz = 0
    tot_committed = 0
    for r in rows:
        name = os.path.basename(r["path"])
        com = "yes" if name in committed else ("manifest only" if name in manifest else "no")
        tot_gz += r["gz_bytes"]
        if com == "yes":
            tot_committed += r["gz_bytes"]
        w("| %s | %s vs %s | %s | %s | %s / %s | %d | %s | %d | %d | %d | %s-%s | %d | %d (%d) | %d | %d | %s |" % (
            r["id"][:6] if r["id"].startswith("cf_") else r["id"][:3], r["p1"], r["p2"], r["layout"], r["deployment"],
            r["primaries"].get("1", "?"), r["primaries"].get("2", "?"), r["seed"], r["status"], r["rounds"],
            r["actions"], len(r["types"]), r["vp"][0], r["vp"][1], r["rng_end"], r["windows"], r["windows_used"],
            r["unrecorded"], r["gz_bytes"] // 1024, com))
    w("")
    w("Total: %d bundles, %d actions, %.1f MB gzip; committed %d bundles, %.2f MB; %d more generated only (sha256 in MANIFEST.json)." % (
        len(rows), sum(r["actions"] for r in rows), tot_gz / 1e6,
        sum(1 for r in rows if os.path.basename(r["path"]) in committed), tot_committed / 1e6,
        sum(1 for r in rows if not manifest.get(os.path.basename(r["path"]), {}).get("committed", True))))
    w("")
    w("AI stratagem-window decisions recorded: %d (%d used a stratagem). Diff self-check failures: %d. "
      "Big Booms (supa-kannon ASSIGN_TARGET) actions: %d." % (
        sum(r["windows"] for r in rows), sum(r["windows_used"] for r in rows),
        sum(len(r["selfcheck"]) for r in rows), sum(r["big_booms"] for r in rows)))
    w("")
    w("### Phases reached, stratagems used, secondary cards seen")
    w("")
    for r in rows:
        ph = ", ".join((PHASES[p] if 0 <= p < len(PHASES) else str(p)) + ("" if p in r["action_phases"] else " (no actions)")
                       for p in sorted(r["phases"]))
        st = "; ".join("P%s: %s" % (p, ", ".join("%s x%d" % (k, v) for k, v in sorted(c.items())))
                       for p, c in sorted(r["strat"].items()) if c) or "none"
        w("- **%s** (%s): phases %s. Stratagems: %s. Secondaries: %s." % (
            r["id"], os.path.basename(r["path"]), ph, st, ", ".join(sorted(r["secondaries"])) or "none"))
    w("")
    w("### Action-type counts per bundle")
    w("")
    for r in rows:
        w("- **%s**: %s" % (r["id"][:3], ", ".join("%s %d" % (k, v) for k, v in r["types"].most_common())))
    w("")
    w("## Across the batch")
    w("")
    w("### Action types that occurred (%d of %d validate_action types)" % (len(set(seen_types) & all_types), len(all_types)))
    w("")
    w(", ".join("%s %d" % (k, v) for k, v in seen_types.most_common()))
    extra = sorted(set(seen_types) - all_types)
    if extra:
        w("")
        w("Seen but not a validate_action label (dispatched by a phase helper): " + ", ".join(extra))
    w("")
    w("### Action types that NEVER occurred (gaps for later fixtures), by phase")
    w("")
    for ph, types in sorted(universe.items()):
        miss = sorted(types - set(seen_types))
        w("- **%s** (%d/%d seen): %s" % (ph, len(types) - len(miss), len(types), ", ".join(miss) or "none missing"))
    w("")
    w("### Stratagems")
    w("")
    w("From `stratagem_manager.usage_history` in each final snapshot (every recorded use, CP-free")
    w("uses included). `USE_COMMAND_REROLL` actions outnumber `command_re_roll_11e` uses because")
    w("free re-rolls (e.g. the Orks' Waaagh! advance re-roll) are dispatched with the same action type.")
    w("")
    w("Used (all bundles, both players): " + (", ".join("%s %d" % (k, v) for k, v in seen_strats.most_common()) or "none"))
    w("")
    w("Never used:")
    w("")
    w("- 11e core: " + (", ".join(s for s in core if s not in seen_strats) or "none"))
    for army, lst in sorted(faction_strats.items()):
        w("- %s detachment: %s" % (army, ", ".join(sorted(s for s in lst if s not in seen_strats)) or "none"))
    w("")
    w("### Phases never reached")
    w("")
    w(", ".join(PHASES[i] for i in range(len(PHASES)) if i not in seen_phases) or "none")
    w("")
    w("Entered but no action ever taken in them: " + (", ".join(
        PHASES[i] for i in sorted(seen_phases - seen_action_phases) if 0 <= i < len(PHASES)) or "none"))
    w("")
    w("FORMATIONS and ROLL_OFF come before the predeploy fixtures' starting point (formations are")
    w("declared and the attacker/defender roll-off is recorded in the fixture). SCOUT_MOVES and MORALE")
    w("are deprecated phases (PhaseManager ISS-034) that a normal game never enters.")
    w("")
    if reruns:
        w("## Self-determinism re-exports")
        w("")
        w("| game | result | detail |")
        w("|---|---|---|")
        for f in reruns:
            base = re.sub(r"\.[a-z0-9]+\.json\.gz$", ".json.gz", f)
            if base == f or not os.path.exists(base):
                continue
            r = compare(load(base), load(f))
            if r["identical"]:
                w("| %s | IDENTICAL | %d actions; every action, state + extended hash, RNG counter, diff, phase event, AI window decision and snapshot equal; final hash %s |" % (
                    os.path.basename(base)[:3], r["actions"][0], r["final_state_hash"]))
            else:
                w("| %s | DIVERGED | %s |" % (os.path.basename(base)[:3], json.dumps(r["first_divergence"], default=str)[:600].replace("|", "/")))
        w("")
    if a["extra"] and os.path.exists(a["extra"]):
        L.append(open(a["extra"], encoding="utf-8").read().rstrip("\n"))
        w("")
    with open(a["out"], "w", encoding="utf-8") as fh:
        fh.write("\n".join(L) + "\n")
    print("wrote %s (%d bundles, %d re-exports)" % (a["out"], len(rows), len(reruns)))


if __name__ == "__main__":
    main()
