#!/bin/bash
# The re-check of the movement and the setup model (scripts/recheck.sh) on the two other groups: the default lists and the unseen units.
#   scripts/recheck-others.sh <helper 1 to 29> [minutes]   (.llm/new-ai-general-inputs.md, "The re-checks on the other lists")
set -eu
cd "$(dirname "$0")/.."
n=$1; minutes=${2:-40}
move=+move:weights/general-movement-3.json setup=+set:weights/general-setup-1.json:2
players=blend:0.5:weights/judge-3.json+lean:weights/leanings-1.json unseen=mix:0.5:weights/general-judge-2.json
case $n in
  4|5|6|7) job=rmd-$n; set -- "$players$move$setup" "$players$setup" ;;
  9|10|13|14) job=rmu-$n; set -- "$unseen$move$setup" "$unseen$setup" --lists=exam ;;
  16|17|18|20|21) job=rsd-$n; set -- "$players$move$setup" "$players$move" ;;
  *) job=rsu-$n; set -- "$unseen$move$setup" "$unseen$move" --lists=exam ;;
esac
bash scripts/farm.sh "$job" "$minutes" match $((27600000 + 20000 * (n - 1))) "$@"
