#!/usr/bin/env bash
# Parity replay-bundle batch runner (web migration plan §3, "replay bundles").
#
# Plays every game of batch-matrix.json headless with export_replay_bundle.gd
# (AIBenchmarkRunner drives both seats) and writes one gzip -9 -n bundle per
# game. Resumable: a game whose <out>/<id>.json.gz already exists is skipped,
# so re-running after an interruption only plays what is missing.
#
# Usage (from anywhere):
#   bash 40k/tools/parity/run_batch.sh [--out DIR] [--jobs N] [--only ID[,ID...]]
#                                      [--suffix S] [--matrix FILE] [--dry-run]
#     --out     output dir (default: <godot user dir>/parity/batch)
#     --jobs    games in parallel (default 2). Each Godot process runs under
#               `flock -s /tmp/w40k-godot.lock` (shared; exclusive holders such
#               as timing runs wait for us and we wait for them).
#     --only    play only these game ids (comma separated)
#     --suffix  write <id><suffix>.json.gz instead (e.g. --suffix=.rerun for a
#               determinism re-export of the same game)
#     --dry-run print the Godot command lines and exit
#
# Per game: <out>/<id>[suffix].json.gz (bundle), <out>/logs/<id>[suffix].log
# (full Godot output), and a status line in <out>/batch_status.tsv.
#
# Requires: godot on PATH (export PATH="$HOME/bin:$PATH": the shim adds xvfb),
# python3, flock, gzip. Pure tooling: no game code is run differently from
# AIBenchmarkRunner's own --ai-benchmark mode.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJ="$(cd "$HERE/../.." && pwd)"          # the 40k/ Godot project
MATRIX="$HERE/batch-matrix.json"
OUT=""
JOBS=2
ONLY=""
SUFFIX=""
DRY=0
PER_GAME_TIMEOUT=5400                     # seconds of wall clock per game
for a in "$@"; do
  case "$a" in
    --out=*) OUT="${a#*=}" ;;
    --jobs=*) JOBS="${a#*=}" ;;
    --only=*) ONLY="${a#*=}" ;;
    --suffix=*) SUFFIX="${a#*=}" ;;
    --matrix=*) MATRIX="${a#*=}" ;;
    --dry-run) DRY=1 ;;
    -h|--help) sed -n '2,30p' "$0"; exit 0 ;;
    *) echo "unknown argument: $a" >&2; exit 2 ;;
  esac
done
export PATH="$HOME/bin:$PATH"
command -v godot >/dev/null || { echo "godot not on PATH" >&2; exit 2; }

USERDIR="$HOME/.local/share/godot/app_userdata/40k"
case "$(uname -s)" in Darwin) USERDIR="$HOME/Library/Application Support/Godot/app_userdata/40k" ;; esac
[ -n "$OUT" ] || OUT="$USERDIR/parity/batch"
mkdir -p "$OUT/logs" "$USERDIR/saves"
STATUS="$OUT/batch_status.tsv"
[ -f "$STATUS" ] || printf 'id\tsuffix\texit\tstatus\tactions\tseconds\tfinished_at\n' > "$STATUS"

# Fixtures that do not ship in tests/saves/ are copied into user://saves/
# (AIBenchmarkRunner loads from there first). A stale copy of a shipped
# fixture in user://saves/ would be played instead of the repo one, so refuse.
for f in "$HERE"/fixtures/*.w40ksave; do
  [ -e "$f" ] || continue
  n="$(basename "$f" .w40ksave)"
  cp "$f" "$USERDIR/saves/$n.w40ksave"
  [ -f "$HERE/fixtures/$n.meta" ] && cp "$HERE/fixtures/$n.meta" "$USERDIR/saves/$n.meta"
done
for fx in $(python3 -c 'import json,sys; print(" ".join(sorted({g["fixture"] for g in json.load(open(sys.argv[1]))["games"]})))' "$MATRIX"); do
  src="$PROJ/tests/saves/$fx.w40ksave"
  dst="$USERDIR/saves/$fx.w40ksave"
  if [ -f "$src" ] && [ -f "$dst" ] && ! cmp -s "$src" "$dst"; then
    echo "STALE fixture copy: $dst differs from $src — remove it (AIBenchmarkRunner re-copies it) and re-run" >&2
    exit 2
  fi
done

# id<TAB>args per game, from the matrix.
mapfile -t ROWS < <(python3 - "$MATRIX" "$ONLY" <<'EOF'
import json, sys
m = json.load(open(sys.argv[1]))
only = set(x for x in sys.argv[2].split(",") if x)
ids = {g["id"] for g in m["games"]}
for x in only - ids:
    sys.exit("unknown game id in --only: %s" % x)
for g in m["games"]:
    if only and g["id"] not in only:
        continue
    args = ["--ai-benchmark", "--bench-fixture=" + g["fixture"], "--bench-seed=%d" % g["seed"]]
    args += m["common_bench_args"]
    args += ["--bench-dispositions=%s,%s" % tuple(g["dispositions"]), "--bench-layout=" + g["layout"]]
    print(g["id"] + "\t" + " ".join(args))
EOF
)
[ "${#ROWS[@]}" -gt 0 ] || { echo "no games selected" >&2; exit 2; }

run_game() {
  local id="$1" args="$2"
  local tag="$id$SUFFIX"
  local gz="$OUT/$tag.json.gz" raw="$OUT/$tag.json" log="$OUT/logs/$tag.log"
  local t0 rc st n
  t0=$(date +%s)
  echo "[batch] start $tag  $(date -u +%H:%M:%S)  load $(cut -d' ' -f1-3 /proc/loadavg)"
  # shellcheck disable=SC2086
  ( cd "$PROJ" && flock -s /tmp/w40k-godot.lock timeout "$PER_GAME_TIMEOUT" \
      godot --headless --path . -s tools/parity/export_replay_bundle.gd -- $args \
      --bench-out="parity/batch_results/$tag.result.json" \
      --parity-max-seconds="$PER_GAME_TIMEOUT" --parity-out="$raw" ) > "$log" 2>&1
  rc=$?
  st="missing"; n=0
  if [ -s "$raw" ]; then
    read -r st n < <(python3 -c 'import json,sys; b=json.load(open(sys.argv[1])); print(b["status"], len(b["actions"]))' "$raw" 2>/dev/null || echo "unreadable 0")
    if [ "$st" = "completed" ] || [ "$st" = "stopped" ]; then
      gzip -9 -n -c "$raw" > "$gz.tmp" && mv "$gz.tmp" "$gz" && rm -f "$raw"
    fi
  fi
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$id" "$SUFFIX" "$rc" "$st" "$n" "$(( $(date +%s) - t0 ))" "$(date -u +%FT%TZ)" >> "$STATUS"
  echo "[batch] done  $tag  exit=$rc status=$st actions=$n  $(( $(date +%s) - t0 ))s"
}

running=0
for row in "${ROWS[@]}"; do
  id="${row%%$'\t'*}"; args="${row#*$'\t'}"
  if [ -s "$OUT/$id$SUFFIX.json.gz" ]; then
    echo "[batch] skip  $id$SUFFIX (bundle exists)"
    continue
  fi
  if [ "$DRY" = 1 ]; then
    echo "cd $PROJ && flock -s /tmp/w40k-godot.lock godot --headless --path . -s tools/parity/export_replay_bundle.gd -- $args --parity-out=$OUT/$id$SUFFIX.json"
    continue
  fi
  if [ "$running" -ge "$JOBS" ]; then
    wait -n
    running=$((running - 1))
  fi
  run_game "$id" "$args" &
  running=$((running + 1))
  sleep 5   # stagger start-up (scene import / fixture copy)
done
wait
echo "[batch] all done; bundles in $OUT"
