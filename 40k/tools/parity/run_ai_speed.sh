#!/usr/bin/env bash
# AI-speed baseline: run ONE timed AI-vs-AI game under GNU `time -v` and write
# the four files ai_speed_report.py reads (see .llm/ai-speed-baseline.md):
#   <out>/<tag>.prof.json  <tag>.time  <tag>.meta  <tag>.log
#
# Usage (from anywhere):
#   40k/tools/parity/run_ai_speed.sh <out_dir> <tag> <fixture> <seed> [extra godot user args...]
#   e.g. run_ai_speed.sh /tmp/speed timed_cvo_1001 asym_2000_predeploy 1001 --bench-time-scale=3
#
# Env:
#   GODOT_BIN     Godot binary (default: the shim's real binary, called directly
#                 so xvfb-run is not part of the measurement; --headless needs no display)
#   GODOT_PRE     extra engine args BEFORE -s (e.g. "-d --profiling" for the script profiler)
#   SPEED_LOCK    lock file so only one timed game runs at a time (default /tmp/ai_speed.lock)
#
# Defaults that are always passed: --ai-benchmark --bench-11e --bench-max-seconds=100000.
# Pass --bench-time-scale=N yourself (the runner's default is 3).
# Pure tooling: no game code is changed.
set -u
OUT="$1"; TAG="$2"; FIXTURE="$3"; SEED="$4"; shift 4
HERE="$(cd "$(dirname "$0")" && pwd)"
PROJ="$(cd "$HERE/../.." && pwd)"
GODOT_BIN="${GODOT_BIN:-$(ls /root/.cache/godot/Godot_v4.4.1-stable_linux.x86_64 2>/dev/null || command -v godot)}"
LOCK="${SPEED_LOCK:-/tmp/ai_speed.lock}"
USERDIR="${GODOT_USERDIR:-$HOME/.local/share/godot/app_userdata/40k}"
mkdir -p "$OUT" "$USERDIR/saves"

# Fixtures that do not ship in tests/saves/ (the seat-swapped asym one).
for f in "$HERE"/fixtures/*.w40ksave; do
  [ -e "$f" ] || continue
  n="$(basename "$f" .w40ksave)"
  cp "$f" "$USERDIR/saves/$n.w40ksave"
  [ -f "$HERE/fixtures/$n.meta" ] && cp "$HERE/fixtures/$n.meta" "$USERDIR/saves/$n.meta"
done

META="$OUT/$TAG.meta"
{
  echo "start $(date +%s.%N)"
  echo "load_before $(cut -d' ' -f1 /proc/loadavg)"
  echo "nproc $(nproc)"
  echo "cpu $(grep -m1 'model name' /proc/cpuinfo | cut -d: -f2- | sed 's/^ *//; s/ /_/g')"
  echo "godot_pre ${GODOT_PRE:-}"
  echo "args --bench-fixture=$FIXTURE --bench-seed=$SEED $*"
} > "$META"

exec 9>"$LOCK"
flock 9
echo "locked $(date +%s.%N) $(cut -d' ' -f1 /proc/loadavg)" >> "$META"
# shellcheck disable=SC2086
/usr/bin/time -v -o "$OUT/$TAG.time" "$GODOT_BIN" --headless ${GODOT_PRE:-} --path "$PROJ" \
  -s tools/parity/profile_ai_speed.gd -- \
  --ai-benchmark --bench-11e --bench-max-seconds=100000 \
  --bench-fixture="$FIXTURE" --bench-seed="$SEED" "$@" \
  --prof-out="$OUT/$TAG.prof.json" < /dev/null > "$OUT/$TAG.log" 2>&1
rc=$?
echo "load_after $(cut -d' ' -f1 /proc/loadavg)" >> "$META"
echo "end $(date +%s.%N)" >> "$META"
echo "rc=$rc" >> "$META"
flock -u 9
grep -h "AISpeedProf\] SUMMARY" "$OUT/$TAG.log" | tail -1
exit $rc
