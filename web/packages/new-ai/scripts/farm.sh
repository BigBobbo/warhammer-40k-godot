#!/bin/bash
# Practice games or matches on a machine of their own. Results are committed to the branch that is checked out and
# pushed every 20 minutes, in web/packages/new-ai/farm/.
#   scripts/farm.sh <job name> <minutes> selfplay <first seed> [selfplay options]
#   scripts/farm.sh <job name> <minutes> looks <first seed> [looks options]
#   scripts/farm.sh <job name> <minutes> moves <first seed> [moves options]
#   scripts/farm.sh <job name> <minutes> acts <first seed> --phase=shooting|fight|command [acts options]   (job name sh-.., fi-.. or co-..: training/trials.sh)
#   scripts/farm.sh <job name> <minutes> lists <first seed> [--as=<version>]         (legal games between random lists)
#   scripts/farm.sh <job name> <minutes> practice <first seed> [--exam]             (practice games between random lists)
#   scripts/farm.sh <job name> <minutes> tune <first seed> [tune options]
#   scripts/farm.sh <job name> <minutes> match <first seed> <version> <version> [--lists=mixed|exam]     (see scripts/match.ts)
# One process per core; process p uses seeds from <first seed> + p * 2000.
set -u
cd "$(dirname "$0")/.."
job=$1; minutes=$2; kind=$3; first=$4; shift 4
# a bigger nursery for short-lived objects: the same games, some 5% sooner with every core busy
# and a ceiling: without it Node puts its full clean-up off in some games until the process holds over 5 GB, of which some 0.3 to 0.7 is in use, and the machine kills it
export NODE_OPTIONS="${NODE_OPTIONS:-} --max-semi-space-size=128 --max-old-space-size=2500" # last, for the last one counts and the containers come with 8192
work=${FARM_WORK:-/tmp/new-ai-farm}/$job; mkdir -p "$work" farm; rm -f "$work/STOP"
end=$(($(date +%s) + minutes * 60)); cores=$(nproc)
run() {
  local p=$1 s=$((first + $1 * 2000)); shift
  while [ ! -f "$work/STOP" ] && [ "$(date +%s)" -lt $end ]; do
    if [ $kind = selfplay ]; then node --no-warnings scripts/selfplay.ts "$work" $s 40 --stop="$work/STOP" "$@" >> "$work/log-$p.txt" 2>&1; s=$((s + 40))
    elif [ $kind = looks ]; then node --no-warnings scripts/looks.ts "$work" $s 10 --stop="$work/STOP" "$@" >> "$work/log-$p.txt" 2>&1; s=$((s + 10))
    elif [ $kind = tune ]; then node --no-warnings scripts/tune.ts "$work/tune-$p.jsonl" $s 40 --stop="$work/STOP" "$@" >> "$work/log-$p.txt" 2>&1; s=$((s + 40))
    elif [ $kind = moves ]; then node --no-warnings scripts/moves.ts "$work" $s 5 --stop="$work/STOP" "$@" >> "$work/log-$p.txt" 2>&1; s=$((s + 5))
    elif [ $kind = acts ]; then node --no-warnings scripts/acts.ts "$work" $s 5 --stop="$work/STOP" "$@" >> "$work/log-$p.txt" 2>&1; s=$((s + 5))
    elif [ $kind = practice ]; then node --no-warnings scripts/practice.ts "$work" $s 10 --stop="$work/STOP" "$@" >> "$work/log-$p.txt" 2>&1; s=$((s + 10))
    elif [ $kind = lists ]; then node --no-warnings scripts/lists.ts any any $s 2 "$@" >> "$work/lists-$p.jsonl" 2>> "$work/log-$p.txt"; s=$((s + 2))
    else node --no-warnings scripts/match.ts "$1" "$2" $s 2 "${@:3}" >> "$work/match-$p.jsonl" 2>> "$work/log-$p.txt"; s=$((s + 2)); fi
  done
}
hand_in() {
  if [ $kind = selfplay ]; then node --no-warnings scripts/pack.ts "$work" "farm/$job-$(date +%H%M%S).pack.gz"
  elif [ $kind = looks ]; then
    touch "$work/handed.txt"; (cd "$work"; ls | grep -E 'look[.]gz$' | grep -vxFf handed.txt > new.txt)
    [ -s "$work/new.txt" ] && tar -C "$work" -cf "farm/$job-$(date +%H%M%S).tar" -T "$work/new.txt" && cat "$work/new.txt" >> "$work/handed.txt"
  elif [ $kind = practice ] || [ $kind = moves ] || [ $kind = acts ]; then
    # one game a line, packed together: three times smaller than one by one
    touch "$work/handed.txt"; (cd "$work"; ls | grep -E '^p[0-9]+[.]json[.]gz$' | grep -vxFf handed.txt > new.txt)
    [ -s "$work/new.txt" ] && (cd "$work"; while read -r f; do zcat "$f"; echo; done < new.txt | xz -9 -T1) > "farm/$job-$(date +%H%M%S).jsonl.xz" && cat "$work/new.txt" >> "$work/handed.txt"
  elif [ $kind = tune ]; then cat "$work"/tune-*.jsonl > "farm/$job.jsonl"
  elif [ $kind = lists ]; then cat "$work"/lists-*.jsonl > "farm/$job.jsonl"
  else cat "$work"/match-*.jsonl > "farm/$job.jsonl"; fi
  [ -n "${NO_PUSH:-}" ] && return
  git add -f farm && git commit -qm "Practice games: $job" && for i in 1 2 3 4; do git push -q -u origin HEAD && break; sleep $((i * 4)); done
}
pids=(); for ((p = 0; p < cores; p++)); do run $p "$@" & pids+=($!); done
while [ "$(date +%s)" -lt $end ]; do left=$((end - $(date +%s))); sleep $((left < 1200 ? left : 1200)); hand_in; done
touch "$work/STOP"; wait "${pids[@]}"; hand_in
echo "done: $job"; grep -h THREW "$work"/log-*.txt | head -5; ls -la farm
