#!/usr/bin/env python3
"""Aggregate AI-speed baseline runs (see .llm/ai-speed-baseline.md).

Each run is a set of files sharing a tag in one directory, produced by
driving `profile_ai_speed.gd` under `/usr/bin/time -v`:

  <tag>.prof.json  profile_ai_speed.gd output (frame split, AI counters, digest)
  <tag>.time       GNU time -v output (wall, user, sys, max RSS)
  <tag>.meta       load average before/after, lock times, exit code
  <tag>.log        Godot stdout+stderr; with `-d --profiling` it also holds the
                   LocalDebugger's ACCUMULATED per-function script profile

Usage:
  python3 40k/tools/parity/ai_speed_report.py <runs_dir> [--prefix=timed_] [--json=out.json]
  python3 40k/tools/parity/ai_speed_report.py <runs_dir> --profile=<tag> [--top=15]

The first form prints the per-game table and medians (markdown). The second
parses one run's script profile and prints the category split and hot
functions (markdown).
"""
import json
import os
import re
import statistics
import sys


def parse_time(path):
    out = {}
    if not os.path.exists(path):
        return out
    for line in open(path):
        line = line.strip()
        if line.startswith("User time (seconds):"):
            out["user_s"] = float(line.split(":")[1])
        elif line.startswith("System time (seconds):"):
            out["sys_s"] = float(line.split(":")[1])
        elif line.startswith("Maximum resident set size (kbytes):"):
            out["max_rss_mb"] = int(line.split(":")[1]) / 1024.0
        elif line.startswith("Elapsed (wall clock) time"):
            t = line.rsplit(" ", 1)[1]
            parts = [float(p) for p in t.split(":")]
            s = 0.0
            for p in parts:
                s = s * 60 + p
            out["wall_s"] = s
        elif line.startswith("Exit status:"):
            out["exit"] = int(line.split(":")[1])
    return out


def parse_meta(path):
    out = {}
    if not os.path.exists(path):
        return out
    for line in open(path):
        parts = line.split()
        if not parts:
            continue
        if parts[0] == "load_before":
            out["load_before"] = parts[1]
        elif parts[0] == "locked":
            out["locked_at"] = float(parts[1])
            out["load_at_lock"] = parts[2]
        elif parts[0] == "load_after":
            out["load_after"] = parts[1]
        elif parts[0] == "start":
            out["start"] = float(parts[1])
        elif line.startswith("rc="):
            out["rc"] = int(line.strip()[3:])
    return out


def run_row(d, tag):
    prof = json.load(open(os.path.join(d, tag + ".prof.json")))
    tm = parse_time(os.path.join(d, tag + ".time"))
    meta = parse_meta(os.path.join(d, tag + ".meta"))
    logp = os.path.join(d, tag + ".log")
    log_bytes = os.path.getsize(logp) if os.path.exists(logp) else -1
    log_lines = sum(1 for _ in open(logp, "rb")) if os.path.exists(logp) else -1
    vp = prof.get("vp", {})
    fu = prof["frame_us"]
    fr = prof["frames"]
    perf = prof.get("perf_usec", {})
    decide = sum(v for k, v in perf.items() if k.startswith("decide_"))
    return {
        "tag": tag,
        "fixture": next((a.split("=", 1)[1] for a in prof["bench_args"] if a.startswith("--bench-fixture=")), "?"),
        "seed": next((a.split("=", 1)[1] for a in prof["bench_args"] if a.startswith("--bench-seed=")), "?"),
        "time_scale": prof.get("time_scale"),
        "status": prof["status"],
        "rounds": prof["battle_round"],
        "actions": prof["actions"],
        "ai_actions": prof["ai_action_log"],
        "ai_steps": fr["ai_step"],
        "decision_batches": prof["ai_decision_batches"],
        "vp1": vp.get("player1", {}).get("total"),
        "vp2": vp.get("player2", {}).get("total"),
        "digest": prof["action_digest"],
        "final_hash": prof["final_state_hash"],
        "proc_wall_s": tm.get("wall_s"),
        "user_s": tm.get("user_s"),
        "sys_s": tm.get("sys_s"),
        "cpu_s": (tm.get("user_s", 0) + tm.get("sys_s", 0)) if tm else None,
        "max_rss_mb": tm.get("max_rss_mb"),
        "setup_s": prof["setup_us"] / 1e6,
        "game_s": prof["game_us"] / 1e6,
        "idle_s": fu["idle"] / 1e6,
        "idle_frames": fr["idle"],
        "active_s": fu["active"] / 1e6,
        "ai_step_s": prof["ai_step_us"] / 1e6,
        "ai_frame_overhead_s": prof["ai_step_frame_overhead_us"] / 1e6,
        "snapshot_s": perf.get("snapshot", 0) / 1e6,
        "available_s": perf.get("available_actions", 0) / 1e6,
        "decide_s": decide / 1e6,
        "route_s": perf.get("route_action", 0) / 1e6,
        "objectives_s": prof.get("check_all_objectives_usec", 0) / 1e6,
        "stdout_mb": log_bytes / 1e6,
        "stdout_lines": log_lines,
        "debug_log_mb": prof.get("debug_log", {}).get("bytes", -1) / 1e6,
        "load_before": meta.get("load_at_lock", meta.get("load_before")),
        "load_after": meta.get("load_after"),
        "cpu_model": prof.get("processor_name"),
        "nproc": prof.get("processor_count"),
        "debug_build": prof.get("debug_build"),
    }


def table(rows):
    cols = [("tag", "run"), ("seed", "seed"), ("status", "status"), ("rounds", "rnd"),
            ("actions", "actions"), ("ai_steps", "AI steps"), ("decision_batches", "dec. batches"),
            ("vp1", "VP P1"), ("vp2", "VP P2"),
            ("proc_wall_s", "wall s"), ("user_s", "user s"), ("sys_s", "sys s"), ("cpu_s", "CPU s"),
            ("max_rss_mb", "max RSS MB"), ("setup_s", "setup s"), ("game_s", "game s"),
            ("idle_s", "idle s"), ("ai_step_s", "AI-step s"), ("ai_frame_overhead_s", "step-frame rest s"),
            ("active_s", "other active s"), ("load_before", "load before"), ("load_after", "load after"),
            ("digest", "action digest"), ("final_hash", "final hash")]
    out = ["| " + " | ".join(c[1] for c in cols) + " |", "|" + "---|" * len(cols)]
    for r in rows:
        cells = []
        for k, _ in cols:
            v = r.get(k)
            if isinstance(v, float):
                v = "%.1f" % v
            cells.append(str(v))
        out.append("| " + " | ".join(cells) + " |")
    return "\n".join(out)


def medians(rows, keys):
    out = {}
    for k in keys:
        vals = [r[k] for r in rows if isinstance(r.get(k), (int, float))]
        if vals:
            out[k] = statistics.median(vals)
    return out


# ---------------------------------------------------------------- profile --

AI_FILES = ("AIDecisionMaker.gd", "AIPlayer.gd", "AIAbilityAnalyzer.gd", "PlanManager.gd",
            "PlanValidator.gd", "AIGameRecord.gd", "PlanSimulator.gd")
LOG_FILES = ("DebugLogger.gd", "GameEventLog.gd", "ActionLogger.gd", "ReplayManager.gd")
BENCH_FILES = ("AIBenchmarkRunner.gd", "profile_ai_speed.gd")
UI_PAT = re.compile(r"(Main\.gd|Controller\.gd|Panel\.gd|Visual|Overlay|Dialog|Highlight|Tray\.gd|Menu|"
                    r"Tooltip|Toast|Camera|HUD|Hud|Ruler|Indicator|Preview|Display|Button|Card|Banner|"
                    r"Popup|Window|Widget|/ui/|/UI/|Label|Bar\.gd|Viewer|Screen|Tutorial|Lobby|Chat|"
                    r"Router|Bridge|godot_mcp|Spectator|Notification|Picker|Selector|Legend|Minimap)")


def category(sig):
    path = sig.split("::", 1)[0]
    base = path.rsplit("/", 1)[-1]
    if base in BENCH_FILES or "/tools/" in path:
        return "bench"
    if base in AI_FILES:
        return "ai"
    if base in LOG_FILES:
        return "logging"
    if base.startswith("AI") and UI_PAT.search(path) is None and base not in AI_FILES:
        return "ui"  # AI* panels/visuals not matched above
    if UI_PAT.search(path):
        return "ui"
    return "engine"


def parse_profile(log_path):
    lines = open(log_path, errors="replace").read().split("\n")
    starts = [i for i, l in enumerate(lines) if l.startswith("ACCUMULATED: total")]
    if not starts:
        return None, []
    i = starts[-1]
    total = float(lines[i].split(":")[-1])
    pat = re.compile(r"^(\d+):(res://.*)$")
    pat2 = re.compile(r"total: ([\d.e+-]+)/.*self: ([\d.e+-]+)/.*tcalls: (\d+)")
    rows = []
    k = i + 1
    while k < len(lines) - 1:
        m = pat.match(lines[k])
        if m:
            m2 = pat2.search(lines[k + 1])
            if m2:
                rows.append({"sig": m.group(2), "total": float(m2.group(1)),
                             "self": float(m2.group(2)), "calls": int(m2.group(3))})
                k += 2
                continue
        k += 1
    return total, rows


def short(sig):
    parts = sig.split("::")
    return "%s:%s %s" % (parts[0].replace("res://", ""), parts[1], parts[-1])


def profile_report(log_path, top):
    total, rows = parse_profile(log_path)
    if total is None:
        return "no ACCUMULATED profile in %s" % log_path
    by_sig = {r["sig"]: r for r in rows}
    out = ["Sum of self times (LocalDebugger 'ACCUMULATED: total'): %.1f s, %d functions" % (total, len(rows)), "",
           "CAVEAT: Godot 4.4's GDScript profiler does not subtract the time of script callbacks run by "
           "emit_signal() from the emitter's self time. A phase handler that emits a signal the UI listens "
           "to is charged the UI's work as its own self (e.g. ChargePhase._process_skip_charge self == "
           "ChargeController._on_charge_unit_skipped total). So the 'engine' row below includes UI work; "
           "measure the UI share with --prof-detach-ui instead.", ""]
    cats = {}
    for r in rows:
        c = category(r["sig"])
        cats[c] = cats.get(c, 0.0) + r["self"]
    out.append("| category | sum of self s | share |")
    out.append("|---|---|---|")
    for c, s in sorted(cats.items(), key=lambda x: -x[1]):
        out.append("| %s | %.1f | %.0f%% |" % (c, s, 100 * s / total))
    out.append("")

    def tot(name_part):
        best = [r for r in rows if r["sig"].endswith(name_part)]
        return max(best, key=lambda r: r["total"]) if best else None

    out.append("Inclusive totals of entry points:")
    out.append("")
    out.append("| function | total s | calls |")
    out.append("|---|---|---|")
    for name in ["AIPlayer.gd::187::_process", "::_evaluate_and_act", "::_execute_next_action",
                 "::AIDecisionMaker.decide", "::NetworkIntegration.route_action", "::BasePhase.execute_action",
                 "PhaseManager.gd::545::get_available_actions", "::create_snapshot",
                 "::_on_phase_completed", "::transition_to_phase", "::check_all_objectives",
                 "::_execute_pending_advance_move", "::_execute_reactive_action_deferred"]:
        cand = [r for r in rows if name in r["sig"]]
        if cand:
            r = max(cand, key=lambda r: r["total"])
            out.append("| `%s` | %.1f | %d |" % (short(r["sig"]), r["total"], r["calls"]))
    out.append("")

    # UI work triggered from the game: inclusive totals of UI signal handlers
    # and per-frame callbacks (entry points). Nested UI handlers would be
    # double-counted; this is an estimate.
    ui_entry = [r for r in rows if category(r["sig"]) == "ui" and re.search(
        r"::(?:\w+\.)?(_on_[^:.]*|_process|_physics_process|_draw|_notification|_input|_unhandled_input|_gui_input|_ready|<anonymous lambda>.*)$",
        r["sig"])]
    ui_entry_total = sum(r["total"] for r in ui_entry)
    out.append("UI entry points (signal handlers, _process/_draw/_ready, lambdas in UI files): "
               "sum of inclusive totals %.1f s over %d functions" % (ui_entry_total, len(ui_entry)))
    out.append("")
    out.append("| UI entry point | total s | calls |")
    out.append("|---|---|---|")
    for r in sorted(ui_entry, key=lambda r: -r["total"])[:12]:
        out.append("| `%s` | %.1f | %d |" % (short(r["sig"]), r["total"], r["calls"]))
    out.append("")

    out.append("Top %d functions by self time (all scripts):" % top)
    out.append("")
    out.append("| # | function | category | self s | total s | calls |")
    out.append("|---|---|---|---|---|---|")
    for n, r in enumerate(sorted(rows, key=lambda r: -r["self"])[:top]):
        out.append("| %d | `%s` | %s | %.2f | %.2f | %d |" % (n + 1, short(r["sig"]), category(r["sig"]),
                                                            r["self"], r["total"], r["calls"]))
    out.append("")
    ai = [r for r in rows if "AIDecisionMaker.gd" in r["sig"]]
    out.append("Top %d AIDecisionMaker functions by self time:" % top)
    out.append("")
    out.append("| # | function | self s | total s | calls |")
    out.append("|---|---|---|---|---|")
    for n, r in enumerate(sorted(ai, key=lambda r: -r["self"])[:top]):
        out.append("| %d | `%s` | %.2f | %.2f | %d |" % (n + 1, short(r["sig"]), r["self"], r["total"], r["calls"]))
    out.append("")
    out.append("Top %d AIDecisionMaker functions by inclusive time:" % top)
    out.append("")
    out.append("| # | function | total s | self s | calls |")
    out.append("|---|---|---|---|---|")
    for n, r in enumerate(sorted(ai, key=lambda r: -r["total"])[:top]):
        out.append("| %d | `%s` | %.2f | %.2f | %d |" % (n + 1, short(r["sig"]), r["total"], r["self"], r["calls"]))
    out.append("")
    ai_self = sum(r["self"] for r in ai)
    out.append("AIDecisionMaker sum of self: %.1f s (%.0f%% of profile)" % (ai_self, 100 * ai_self / total))
    return "\n".join(out)


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    d = sys.argv[1]
    prefix = "timed_"
    json_out = ""
    prof_tag = ""
    top = 15
    for a in sys.argv[2:]:
        if a.startswith("--prefix="):
            prefix = a.split("=", 1)[1]
        elif a.startswith("--json="):
            json_out = a.split("=", 1)[1]
        elif a.startswith("--profile="):
            prof_tag = a.split("=", 1)[1]
        elif a.startswith("--top="):
            top = int(a.split("=", 1)[1])
    if prof_tag:
        print(profile_report(os.path.join(d, prof_tag + ".log"), top))
        return 0
    tags = sorted(f[:-len(".prof.json")] for f in os.listdir(d)
                  if f.endswith(".prof.json") and f.startswith(prefix))
    rows = [run_row(d, t) for t in tags]
    print(table(rows))
    print()
    keys = ["proc_wall_s", "user_s", "sys_s", "cpu_s", "max_rss_mb", "setup_s", "game_s", "idle_s",
            "ai_step_s", "ai_frame_overhead_s", "active_s", "actions", "ai_steps", "decision_batches",
            "rounds", "snapshot_s", "available_s", "decide_s", "route_s", "objectives_s",
            "stdout_mb", "stdout_lines", "debug_log_mb"]
    med = medians(rows, keys)
    print("| median | " + " | ".join(keys) + " |")
    print("|---|" + "---|" * len(keys))
    print("| | " + " | ".join(("%.1f" % med[k]) if k in med else "-" for k in keys) + " |")
    if json_out:
        json.dump({"rows": rows, "medians": med}, open(json_out, "w"), indent=2)
    return 0


if __name__ == "__main__":
    sys.exit(main())
