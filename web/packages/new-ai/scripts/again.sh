#!/bin/bash
# Describes the examples of earlier `farm.sh ... moves` jobs of this branch anew, after a change in how a move is described
# (scripts/moves.ts --again): the same games are played again, what the play-outs came to is kept.
#   scripts/again.sh <new job name> "<old job> <old job> ..." <the moves options of those jobs>
set -u
cd "$(dirname "$0")/.."
job=$1; olds=$2; shift 2
work=${FARM_WORK:-/tmp/new-ai-farm}/$job; mkdir -p "$work/old" "$work/new"
for o in $olds; do for t in farm/$o-*.tar; do tar -C "$work/old" -xf "$t"; done; done
ls "$work/old" | grep -oE '[0-9]{7}' | shuf --random-source=<(yes) | split -n l/$(( $(nproc) * 6 )) - "$work/part-"
one() { while read -r s; do node --no-warnings scripts/moves.ts "$1/new" "$((10#$s))" 1 --again="$1/old" "${@:3}"; done < "$2"; }
export -f one
ls "$work"/part-* | xargs -P "$(nproc)" -I{} bash -c 'one "$@"' _ "$work" {} "$@" > "$work/log.txt" 2>&1
tar -C "$work/new" -cf "farm/$job.tar" .
git add -f farm && git commit -qm "Practice games described anew: $job" && for i in 1 2 3 4; do git push -q -u origin HEAD && break; sleep $((i * 4)); done
echo "done: $job, $(ls "$work/new" | wc -l) of $(ls "$work/old" | wc -l) games"; grep -hE "THREW|Error" "$work/log.txt" | cut -c1-300 | head -5
