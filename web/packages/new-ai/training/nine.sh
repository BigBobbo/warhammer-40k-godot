#!/bin/bash
# A whole phase model on a machine of its own: nine nets with different settings on every lesson the helpers have pushed, joined into one weights
# file, which is pushed to the checked-out branch as farm/<job>.json. No exam games are touched.
#   training/nine.sh <job name> <lessons, e.g. cl; sh.., fi.. and co.. are those of scripts/acts.ts>
set -u
cd "$(dirname "$0")/.."
job=$1 kind=$2
work=/tmp/new-ai-trials/$job; mkdir -p "$work" farm
python3 -c 'import torch, numpy' 2> /dev/null || python3 -m pip install -q numpy torch --index-url https://download.pytorch.org/whl/cpu || python3 -m pip install -q --break-system-packages numpy torch || { echo "no torch"; exit 1; }
git fetch -q origin 'refs/heads/claude/new-ai-games-*:refs/remotes/origin/claude/new-ai-games-*'
for b in $(git for-each-ref --format='%(refname)' 'refs/remotes/origin/claude/new-ai-games-*'); do
  for f in $(git ls-tree --name-only "$b" farm/ | grep "/$kind-.*[.]xz$"); do [ -f "$work/$(basename "$f")" ] || git show "$b:./$f" > "$work/$(basename "$f")"; done
done
# the lessons of the shooting, fight and command models (scripts/acts.ts) are dealt by a script of their own
case $kind in sh*|fi*|co*) deal=deal-acts;; *) deal=deal-moves;; esac
ls "$work"/*.xz | xargs -P "$(nproc)" -I{} sh -c '[ -f {}.bin ] || { node --no-warnings scripts/'"$deal"'.ts {}.tmp {} > {}.log 2>&1 && mv {}.tmp {}.bin; }'
echo "$(ls "$work"/*.bin | wc -l) files of lessons"
rm -f "$work"/net-*.json
# the nine settings: those of the movement model, or a file of them, one net a line (training/nine-<name>.txt)
settings="${NINE:-training/nine-movement.txt}"; [ "$(grep -c . "$settings")" = 9 ] || { echo "$settings: not nine lines"; exit 1; }
xargs -P "$(nproc)" -L1 sh -c 'i=$0; python3 training/movement.py '"$work"'/*.bin --seed $i --fold $i --start "${JUDGE:-weights/general-judge-3.json}" --threads 1 --out '"$work"'/net-$i.json "$@" > '"$work"'/net-$i.log 2>&1' < "$settings"
[ "$(ls "$work"/net-?.json | wc -l)" = 9 ] || { echo "not all nine nets are there"; tail -3 "$work"/net-*.log; exit 1; }
python3 training/join.py "farm/$job.json" "$work"/net-?.json
grep -h 'decisions from' "$work/net-0.log" | tee "farm/$job.txt"
git add -f "farm/$job.json" "farm/$job.txt" && git commit -qm "Trial model: $job" && for i in 1 2 3 4; do git push -q -u origin HEAD && break; sleep $((i * 4)); done
echo "done: $job"
