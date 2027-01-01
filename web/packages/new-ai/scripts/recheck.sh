#!/bin/bash
# Do the trained parts still help now that melee works? scripts/recheck.sh <helper 1 to 29> [minutes]   (.llm/new-ai-general-inputs.md, "The melee fault")
set -eu
cd "$(dirname "$0")/.."
n=$1; minutes=${2:-60}
judge=blend:0.5:weights/judge-3.json lean=+lean:weights/leanings-1.json move=+move:weights/general-movement-3.json setup=+set:weights/general-setup-1.json:2
now=$judge$lean$move$setup
if [ "$n" -le 10 ]; then job=rm-$n other=$judge$lean$setup
elif [ "$n" -le 20 ]; then job=rs-$n other=$judge$lean$move
elif [ "$n" -le 28 ]; then job=rj-$n other=hand$lean$move$setup
else
  job=rc-$n old=/tmp/new-ai-1.249.0
  [ -d $old ] || git worktree add -q --detach $old 271e3e01e
  # its AI is the old one; the engine and the other packages are this checkout's
  [ -e $old/web/node_modules ] || ln -s "$(cd ../..; pwd)/node_modules" $old/web/node_modules
  other=$now+code:$old/web/packages/new-ai
fi
bash scripts/farm.sh "$job" "$minutes" match $((27000000 + 20000 * (n - 1))) "$now" "$other" --lists=mixed
