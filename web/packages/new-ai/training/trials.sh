#!/bin/bash
# Trial trainings of a phase model on a machine of their own, on the lessons the helpers have pushed. Each setting is trained ten times, each time
# without a tenth of the games, and examined on that tenth: no exam games are touched. Results are pushed to the checked-out branch in farm/.
#   training/trials.sh <job name> <lessons, e.g. st; sh.., fi.. and co.. are those of scripts/acts.ts> <name of setting> "<options of movement.py>" [<name> "<options>" ...]
set -u
cd "$(dirname "$0")/.."
job=$1; kind=$2; shift 2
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
while [ $# -ge 2 ]; do
  name=$1 options=$2; shift 2; rm -f "$work/$name"-*.pool
  seq 0 9 | xargs -P "$(nproc)" -I{} sh -c "python3 training/movement.py $work/*.bin --hold {} --fold \$((({}+3)%10)) --seed {} --start "${JUDGE:-weights/general-judge-3.json}" --threads 1 --pool $work/$name-{}.pool $options > $work/$name-{}.txt 2>&1"
  { echo "== $name: $options"; grep -h 'decisions from' "$work/$name-0.txt" | head -1; python3 training/pool.py "$work/$name"-*.pool; } | tee "farm/trial-$job-$name.txt"
  cat "$work/$name"-*.pool | xz -9 > "farm/trial-$job-$name.pool.xz"
  git add -f farm && git commit -qm "Trial trainings: $job $name" && for i in 1 2 3 4; do git push -q -u origin HEAD && break; sleep $((i * 4)); done
done
echo "done: $job"
