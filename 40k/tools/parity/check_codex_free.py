#!/usr/bin/env python3
"""Parity: prove that no codex hook fired in a replay-bundle game.

Reads a bundle written by export_replay_bundle.gd (.json or .json.gz) and the
Godot stdout log of the same run, and reports every sign of a codex module
(Custodes / Orks / Space Marines / Space Wolves 11e codex, detachment,
enhancement, faction-ability or faction-stratagem code) doing something:

  bundle  * action types that only codex code produces (CALL_WAAAGH,
            USE_UNLEASH_THE_LIONS, ORK11E_REACTIVE_MOVE_*, ...) or whose name
            matches a codex word;
          * any stratagem id in an action payload or in
            stratagem_manager.usage_history that is not a core stratagem;
          * in every snapshot (initial, sampled, final): faction stratagems
            loaded (stratagem_manager.player_faction_stratagems), non-default
            faction_ability_manager state (waaagh, detachment cache, player
            abilities, doctrines, loot, ...), unit flags / player keys with a
            codex prefix (ork11e_, cus11e_, sm11e_, sw11e_, katah, waaagh),
            non-Core abilities or enhancements on any unit, a detachment in
            factions[p];
  log     * lines printed by the codex modules or by the RulesEngine /
            phase call sites when a codex rule applies ("Codex: Orks (11e)",
            "[WP-O6]", "OrkAbilities11e:", "[CustodesKatah]", "WAAAGH",
            "Ka'tah", "War Cry", ...), and the StratagemManager line that
            says how many faction stratagems were loaded.

Run it on a CODEX game too (the control): it must report hits there, which
shows the patterns catch the hooks (calibration).

Usage: python3 check_codex_free.py <bundle.json[.gz]> <godot.log> [--json out.json] [--expect-codex]
Exit 0 = clean (or, with --expect-codex, = hits found); 1 otherwise.
"""
import gzip
import json
import re
import sys

CODEX_ACTION_TYPES = {
    "CALL_WAAAGH", "PLANT_WAAAGH_BANNER", "USE_UNLEASH_THE_LIONS", "USE_SWIFT_AS_THE_EAGLE",
    "DECLINE_SWIFT_AS_THE_EAGLE", "ISSUE_TAKTIK", "SELECT_LOOT_OBJECTIVE", "USE_DA_KAPTIN",
    "SELECT_COMBAT_DOCTRINE", "SKIP_COMBAT_DOCTRINE", "USE_HOWLING_ONSLAUGHT",
    "ORK11E_REACTIVE_MOVE_AUTO", "ORK11E_REACTIVE_MOVE_CONFIRM", "ORK11E_REACTIVE_MOVE_REROLL",
    "ORK11E_REACTIVE_MOVE_RESET", "ORK11E_REACTIVE_MOVE_SKIP", "ORK11E_REACTIVE_MOVE_STAGE",
}
CODEX_ACTION_RE = re.compile(r"WAAAGH|KATAH|KA_TAH|ORK11E|CUS11E|SM11E|SW11E|LIONS|DOCTRINE|TAKTIK|KAPTIN|LOOT", re.I)
# Core stratagem ids: read from StratagemManager.gd (every definition whose
# "type" is "Core Stratagem", 10e and 11e lists), plus the 10e list as a fallback.
CORE_STRATAGEMS_FALLBACK = {
    "command_re_roll", "counter_offensive", "crushing_impact", "epic_challenge", "explosives",
    "fire_overwatch", "go_to_ground", "grenade", "heroic_intervention", "insane_bravery",
    "new_orders", "rapid_ingress", "smokescreen", "tank_shock",
}


def core_stratagem_ids():
    import os
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "autoloads", "StratagemManager.gd")
    ids = set(CORE_STRATAGEMS_FALLBACK)
    try:
        lines = open(path, encoding="utf-8").read().splitlines()
    except OSError:
        return ids
    for i, line in enumerate(lines):
        m = re.search(r'"id":\s*"([a-z0-9_]+)"', line)
        if m and any('"Core Stratagem"' in l for l in lines[i:i + 4]):
            ids.add(m.group(1))
    return ids


CORE_STRATAGEMS = core_stratagem_ids()
CODEX_KEY_PREFIXES = ("ork11e", "cus11e", "sm11e", "sw11e", "katah", "waaagh")
LOG_PATTERNS = [
    r"Codex: ", r"\[WP-[A-Z][0-9]", r"WP-[OCMS][0-9]+[a-z]?\b",
    r"\bOrk(ArmyRules|Abilities|Detachments|Enhancements)11e\b", r"\bOrkCodex",
    r"\[?Custodes(Katah|Codex11e|CodexShooting|CodexFight|CodexMovement|CodexOther|Abilities|Detachments|Enhancements)\]?",
    r"\bSM(Abilities|Codex|Detachments|Enhancements)[A-Za-z0-9]*:", r"\[?SW(Codex11e|Abilities11e|Detachments11e|Enhancements11e)\]?",
    r"WAAAGH", r"Waaagh!", r"Ka'tah", r"War Cry", r"riled up", r"Kult of Speed", r"Lions of the Emperor",
    r"FactionAbilityManager: .*(Waaagh|detachment detected|ability)", r"\bDA BOSS\b|\bDa Boss\b",
]
LOG_RE = re.compile("|".join("(?:%s)" % p for p in LOG_PATTERNS))
LOG_IGNORE_RE = re.compile(r"codex-free|Unknown faction name|No faction data")
# Codex code that RAN but did nothing: an eligibility scan that found no unit,
# a lazily loaded script. Counted under gate_evaluations, not as hits.
GATE_ONLY_RE = re.compile(r"— 0 eligible units for player|group script loaded \(res://")
FIXTURE_LOAD_RE = re.compile(r"SaveLoadManager: _load_game_from_path called with")
STRAT_LOADED_RE = re.compile(r"StratagemManager: Loaded (\d+) faction stratagems for player (\d+)")


def load_json(path):
    op = gzip.open if path.endswith(".gz") else open
    with op(path, "rt", encoding="utf-8") as fh:
        return json.load(fh)


def walk_strat_ids(v, out):
    if isinstance(v, dict):
        for k, x in v.items():
            if k in ("stratagem_id", "stratagem") and isinstance(x, str):
                out.add(x)
            walk_strat_ids(x, out)
    elif isinstance(v, list):
        for x in v:
            walk_strat_ids(x, out)


def is_default(v):
    if isinstance(v, dict):
        return all(is_default(x) for x in v.values())
    if isinstance(v, list):
        return len(v) == 0
    if isinstance(v, bool):
        return v is False
    if isinstance(v, (int, float)):
        return v == 0
    if isinstance(v, str):
        return v == ""
    return v is None


def check_snapshot(label, s, hits):
    sm = s.get("stratagem_manager", {})
    for seat, ids in (sm.get("player_faction_stratagems") or {}).items():
        if ids:
            hits.append("%s: %d faction stratagems loaded for P%s" % (label, len(ids), seat))
    for seat, uses in (sm.get("usage_history") or {}).items():
        for u in uses or []:
            sid = str(u.get("stratagem_id", u.get("id", "")))
            if sid and sid not in CORE_STRATAGEMS:
                hits.append("%s: P%s used non-core stratagem %s" % (label, seat, sid))
    fam = s.get("faction_ability_manager", {})
    for k, v in fam.items():
        if not is_default(v):
            hits.append("%s: faction_ability_manager.%s = %s" % (label, k, json.dumps(v)[:120]))
    for seat, f in (s.get("factions") or {}).items():
        if f.get("detachment") or f.get("detachments"):
            hits.append("%s: factions.%s has detachment %r" % (label, seat, f.get("detachment") or f.get("detachments")))
    for seat, p in (s.get("players") or {}).items():
        for k in p:
            if k.startswith(CODEX_KEY_PREFIXES):
                hits.append("%s: players.%s.%s" % (label, seat, k))
    for uid, u in (s.get("units") or {}).items():
        for k in (u.get("flags") or {}):
            if k.lower().startswith(CODEX_KEY_PREFIXES):
                hits.append("%s: units.%s.flags.%s" % (label, uid, k))
        meta = u.get("meta") or {}
        for a in meta.get("abilities", []):
            if not (isinstance(a, dict) and a.get("type") == "Core"):
                hits.append("%s: units.%s has non-Core ability %r" % (label, uid, a.get("name") if isinstance(a, dict) else a))
        if meta.get("enhancements"):
            hits.append("%s: units.%s has enhancements %s" % (label, uid, meta["enhancements"]))


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    expect_codex = "--expect-codex" in sys.argv
    out_json = None
    for a in sys.argv[1:]:
        if a.startswith("--json="):
            out_json = a.split("=", 1)[1]
    if len(args) != 2:
        sys.exit(__doc__)
    bundle = load_json(args[0])
    hits = {"actions": [], "snapshots": [], "log": []}

    types = {}
    for e in bundle.get("actions", []):
        a = e.get("action", {})
        t = str(a.get("type", ""))
        types[t] = types.get(t, 0) + 1
        if t in CODEX_ACTION_TYPES or CODEX_ACTION_RE.search(t):
            hits["actions"].append("action %d: %s" % (e.get("index", -1), t))
        ids = set()
        walk_strat_ids(a.get("payload", {}), ids)
        for sid in ids:
            if sid not in CORE_STRATAGEMS:
                hits["actions"].append("action %d: %s with stratagem %s" % (e.get("index", -1), t, sid))

    snaps = [("initial", bundle.get("initial_snapshot") or {}), ("final", bundle.get("final_snapshot") or {})]
    snaps += [("snapshot@%s" % k, v) for k, v in sorted((bundle.get("snapshots") or {}).items(), key=lambda kv: int(kv[0]))]
    for label, s in snaps:
        check_snapshot(label, s, hits["snapshots"])

    # The boot sequence loads Main's default armies (codex lists) BEFORE
    # AIBenchmarkRunner loads the fixture; only lines from the fixture load on
    # belong to the game. Hits before it are counted separately.
    strat_loaded = []
    gate_evals = {}
    pre_load_hits = 0
    started = False
    with open(args[1], encoding="utf-8", errors="replace") as fh:
        for n, line in enumerate(fh, 1):
            if not started:
                if FIXTURE_LOAD_RE.search(line):
                    started = True
                elif LOG_RE.search(line) or STRAT_LOADED_RE.search(line):
                    pre_load_hits += 1
                continue
            m = STRAT_LOADED_RE.search(line)
            if m:
                strat_loaded.append(int(m.group(1)))
                if int(m.group(1)) > 0:
                    hits["log"].append("log %d: %s" % (n, line.strip()[:160]))
                continue
            if LOG_IGNORE_RE.search(line):
                continue
            if GATE_ONLY_RE.search(line):
                key = re.sub(r"^\[[^\]]*\] \[[^\]]*\] ", "", re.sub(r"\d+", "N", line.strip()))[:120]
                gate_evals[key] = gate_evals.get(key, 0) + 1
                continue
            if LOG_RE.search(line):
                hits["log"].append("log %d: %s" % (n, line.strip()[:160]))

    if not started:
        hits["log"].append("fixture load line not found in the log")
    total = sum(len(v) for v in hits.values())
    report = {
        "bundle": args[0], "log": args[1],
        "status": bundle.get("status"), "actions": len(bundle.get("actions", [])),
        "battle_round_final": (bundle.get("final_snapshot") or {}).get("meta", {}).get("battle_round"),
        "factions": {k: v.get("name") for k, v in ((bundle.get("final_snapshot") or {}).get("factions") or {}).items()},
        "action_types": dict(sorted(types.items())),
        "fixture_load_seen_in_log": started,
        "log_hits_before_fixture_load": pre_load_hits,
        "faction_stratagems_loaded_log": strat_loaded,
        "gate_evaluations": gate_evals,
        "core_stratagem_ids": sorted(CORE_STRATAGEMS),
        "snapshots_checked": len(snaps),
        "hit_counts": {k: len(v) for k, v in hits.items()},
        "hits_sample": {k: v[:15] for k, v in hits.items()},
        "codex_free": total == 0,
    }
    print(json.dumps(report, indent=1))
    if out_json:
        with open(out_json, "w") as fh:
            json.dump(report, fh, indent=1)
            fh.write("\n")
    ok = (total > 0) if expect_codex else (total == 0)
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
