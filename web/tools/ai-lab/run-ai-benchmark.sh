#!/bin/bash
# Node drop-in for 40k/tests/run_ai_benchmark.sh (Phase 7): same arguments, same
# environment variables, same per-game files and the same aggregated
# <stamp>_report.json/.md, played by the Node runner (web/tools/ai-lab/bench-game.ts)
# instead of a Godot boot per game.
#
# Usage:
#   bash web/tools/ai-lab/run-ai-benchmark.sh [GAMES] [FIXTURE] [P1_PROFILE] [P2_PROFILE]
#
#   GAMES       number of games (default 3)
#   FIXTURE     save fixture to start from (default mirror_custodes_2000_postdeploy),
#               or bundle:<replay bundle> to start from a recorded Godot kick-off
#   P1_PROFILE / P2_PROFILE  optional parameter-override JSON paths
#   BENCH_P1_PLAN / BENCH_P2_PLAN  optional wh40k_ai_plan JSON paths
#
# Env overrides: BENCH_DIFFICULTY (accepted, ignored as in Godot), BENCH_TIME_SCALE (3,
#   recorded only), BENCH_MAX_SECONDS (600), BENCH_SEED_BASE (1000),
#   BENCH_DATA_DIR (gzip each game record into a season directory),
#   BENCH_ARM (provenance label), BENCH_KEEP_LOGS (failed-game logs kept, default 50),
#   AI_LAB_USERDATA (default: the Godot user-data dir, so tools/ai_lab finds the files).
#
# Output: per-game JSON under <userdata>/test_results/bench/ + an aggregated
# <stamp>_report.json/md, summary printed to stdout.

set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"

GAMES="${1:-3}"
FIXTURE="${2:-mirror_custodes_2000_postdeploy}"
P1_PROFILE="${3:-}"
P2_PROFILE="${4:-}"
DIFFICULTY="${BENCH_DIFFICULTY:-1}"
TIME_SCALE="${BENCH_TIME_SCALE:-3}"
MAX_SECONDS="${BENCH_MAX_SECONDS:-600}"
SEED_BASE="${BENCH_SEED_BASE:-1000}"
BENCH_DATA_DIR="${BENCH_DATA_DIR:-}"
BENCH_ARM="${BENCH_ARM:-}"
BENCH_P1_PLAN="${BENCH_P1_PLAN:-}"
BENCH_P2_PLAN="${BENCH_P2_PLAN:-}"
BENCH_KEEP_LOGS="${BENCH_KEEP_LOGS:-50}"

if [ -n "${AI_LAB_USERDATA:-}" ]; then
    USERDATA="$AI_LAB_USERDATA"
elif [ "$(uname)" = "Darwin" ]; then
    USERDATA="$HOME/Library/Application Support/Godot/app_userdata/40k"
else
    USERDATA="$HOME/.local/share/godot/app_userdata/40k"
fi
export AI_LAB_USERDATA="$USERDATA"
BENCH_DIR="$USERDATA/test_results/bench"
mkdir -p "$BENCH_DIR"
STAMP=$(date +%Y%m%d_%H%M%S)
GIT_SHA=$(git -C "$REPO" rev-parse --short HEAD 2>/dev/null || echo unknown)
if [ -n "$(git -C "$REPO" status --porcelain 2>/dev/null)" ]; then GIT_SHA="${GIT_SHA}-dirty"; fi

echo "================================================================"
echo "AI benchmark (Node runner): $GAMES games, fixture=$FIXTURE difficulty=$DIFFICULTY"
echo "profiles: P1='${P1_PROFILE:-default}' P2='${P2_PROFILE:-default}'"
echo "plans:    P1='${BENCH_P1_PLAN:-none}' P2='${BENCH_P2_PLAN:-none}'"
echo "git: $GIT_SHA  arm: '${BENCH_ARM:-none}'"
echo "================================================================"

# M0: the fixture gate (advisory here, as in the Godot script); bundle starts are not save fixtures.
case "$FIXTURE" in
    bundle:*) ;;
    *)
        if ! python3 "$REPO/tools/ai_lab/fixture_check.py" "$FIXTURE" >/dev/null 2>&1; then
            echo "!!! FIXTURE CHECK FAILED for '$FIXTURE' — results are NOT safe to tune on:"
            python3 "$REPO/tools/ai_lab/fixture_check.py" "$FIXTURE" 2>&1 | sed 's/^/    /'
        fi ;;
esac

if [ -n "$BENCH_DATA_DIR" ]; then
    mkdir -p "$BENCH_DATA_DIR"
    echo "season records -> $BENCH_DATA_DIR"
fi
FAILED_LOG_DIR="$BENCH_DIR/failed_logs"

RESULTS=()
for i in $(seq 1 "$GAMES"); do
    SEED=$((SEED_BASE + i))
    OUT_REL="test_results/bench/${STAMP}_game_${i}.json"
    echo "--- game $i/$GAMES (seed $SEED) ---"
    ARGS=(--ai-benchmark
        "--bench-fixture=$FIXTURE" "--bench-seed=$SEED"
        "--bench-out=$OUT_REL" "--bench-difficulty=$DIFFICULTY"
        "--bench-time-scale=$TIME_SCALE" "--bench-max-seconds=$MAX_SECONDS"
        "--bench-git-sha=$GIT_SHA")
    [ -n "$P1_PROFILE" ] && ARGS+=("--bench-p1-profile=$P1_PROFILE")
    [ -n "$P2_PROFILE" ] && ARGS+=("--bench-p2-profile=$P2_PROFILE")
    [ -n "$BENCH_P1_PLAN" ] && ARGS+=("--bench-p1-plan=$BENCH_P1_PLAN")
    [ -n "$BENCH_P2_PLAN" ] && ARGS+=("--bench-p2-plan=$BENCH_P2_PLAN")
    [ -n "$BENCH_ARM" ] && ARGS+=("--bench-arm=$BENCH_ARM")

    GAME_LOG=$(mktemp "${TMPDIR:-/tmp}/aibench_${STAMP}_${i}_XXXXXX.log")
    timeout $((MAX_SECONDS + 120)) node "$HERE/bench-game.ts" "${ARGS[@]}" --verbose > "$GAME_LOG" 2>&1
    grep -E "^\[AIBench\]" "$GAME_LOG" | tail -5

    RESULT_JSON="$BENCH_DIR/${STAMP}_game_${i}.json"
    RECORD_JSON="$BENCH_DIR/${STAMP}_game_${i}.record.json"
    RESULTS+=("$RESULT_JSON")

    STATUS=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1])).get('status',''))" \
        "$RESULT_JSON" 2>/dev/null || echo "missing")

    # Keep the full log only when something went wrong.
    if [ "$STATUS" = "completed" ]; then
        rm -f "$GAME_LOG"
    else
        mkdir -p "$FAILED_LOG_DIR"
        gzip -c "$GAME_LOG" > "$FAILED_LOG_DIR/${STAMP}_game_${i}_${STATUS}.log.gz"
        rm -f "$GAME_LOG"
        echo "    kept failure log: $FAILED_LOG_DIR/${STAMP}_game_${i}_${STATUS}.log.gz"
        ls -1t "$FAILED_LOG_DIR"/*.log.gz 2>/dev/null | tail -n +$((BENCH_KEEP_LOGS + 1)) \
            | while read -r old; do rm -f "$old"; done
    fi

    if [ -n "$BENCH_DATA_DIR" ] && [ -f "$RECORD_JSON" ]; then
        gzip -c "$RECORD_JSON" > "$BENCH_DATA_DIR/${STAMP}_game_${i}.record.json.gz"
        rm -f "$RECORD_JSON"
    fi
done

node "$HERE/report.ts" "$BENCH_DIR/${STAMP}_report" "${RESULTS[@]}"

echo "================================================================"
