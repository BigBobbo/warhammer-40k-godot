#!/bin/bash
# The general judge trained again on a machine of its own, on the practice games the helpers have pushed (scripts/farm.sh .. practice).
#   training/judge.sh <name of the weights, e.g. general-judge-3> <practice jobs, e.g. p3> [moments a game] [weights to compare with]
# Same nets and settings as general-judge-2. Every seventh game is the exam. Pushed to the checked-out branch in farm/. The games must have
# been played with the code that is checked out.
set -u
cd "$(dirname "$0")/.."
name=$1 kind=$2 each=${3:-30} old=${4:-weights/general-judge-2.json}
work=/tmp/new-ai-judge/$name; mkdir -p "$work" farm
python3 -c 'import torch, numpy' 2> /dev/null || python3 -m pip install -q numpy torch --index-url https://download.pytorch.org/whl/cpu || python3 -m pip install -q --break-system-packages numpy torch || { echo "no torch"; exit 1; }
git fetch -q origin 'refs/heads/claude/new-ai-games-*:refs/remotes/origin/claude/new-ai-games-*'
for b in $(git for-each-ref --format='%(refname)' 'refs/remotes/origin/claude/new-ai-games-*'); do
  for f in $(git ls-tree --name-only "$b" farm/ | grep "/$kind-.*[.]xz$"); do [ -f "$work/$(basename "$f")" ] || git show "$b:./$f" > "$work/$(basename "$f")"; done
done
ls "$work"/*.xz | xargs -P "$(nproc)" -I{} sh -c '[ -f {}.bin ] || { node --no-warnings scripts/deal.ts {}.tmp '"$each"' {} > {}.log 2>&1 && mv {}.tmp {}.bin; rm -f {}.tmp; }'
echo "$(ls "$work"/*.xz | wc -l) files of games, $(ls "$work"/*.bin | wc -l) dealt"
[ -n "${DEAL_ONLY:-}" ] && exit 0
python3 training/general.py "$work"/*.bin --members 3 --wide 0.5 --drop 0.3 --decay 0.1 --smooth 0.05 --lr 1e-3 --margin 2 --epochs 3 --threads "$(nproc)" --beside "$old" --out "farm/$name.json" > "farm/$name.txt" 2>&1
tail -12 "farm/$name.txt"
git add -f farm && git commit -qm "General judge trained: $name" && for i in 1 2 3 4; do git push -q -u origin HEAD && break; sleep $((i * 4)); done
echo "done: $name"
