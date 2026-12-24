#!/usr/bin/env bash
# W40K perf integration tree #9.3 (SIM): tree bc86c207ca044d8c9e60872b6259f193f5841bf6
# = tree 9.2 (built and checked first, below) + AI3 8f9653ea2 (reserves candidate loop: omni list per decision, grid once
#   per placement type, integer keys, cached radius), cherry-picked. Games identical to cp12 (tree-9/perf9c-*.json).
# Tree 9.2 was:
# = tree 9 (perf-tree-9.sh, built and checked first) + AI3 dcae54be0 (ai context: modelGapToObjectiveRangePx = the
#   engine missions' cached one) + AI2 64d98c182 (attachedUnitTargetId from a per-state reverse index), cherry-picked.
# Games identical to cp12 (tree-9/perf9c-*.json), normal + W40K_OWNED_FREEZE=1, with W40K_ATTACH_INDEX_CHECK=1.
# Usage (repo root, clean checkout; run a COPY): bash /tmp/perf-tree-9.3.sh
set -e
git fetch -q origin claude/w40k-sim claude/w40k-y1-missions-scoring claude/w40k-ai3-movement
git checkout -q --detach d6bab8ccf
G="git -c user.name=perf -c user.email=perf@local"
for c in 38e17e9e3 627bbd3d7; do $G cherry-pick "$c" >/dev/null; done
t=$(git rev-parse HEAD^{tree}); [ "$t" = dbdb1ed99f7bf5b5819d721e178c97a274067a74 ] && echo "perf tree 9 OK: $t" || { echo "TREE MISMATCH: $t"; exit 1; }
git fetch -q origin claude/w40k-ai3-movement claude/w40k-ai2-charge-fight
for c in dcae54be0 64d98c182; do $G cherry-pick "$c" >/dev/null; done
t=$(git rev-parse HEAD^{tree}); [ "$t" = b4264db42fc0739eb301998db0193b685396e37b ] && echo "perf tree 9.2 OK: $t" || { echo "TREE MISMATCH: $t"; exit 1; }
git fetch -q origin claude/w40k-ai3-movement
$G cherry-pick 8f9653ea2 >/dev/null
t=$(git rev-parse HEAD^{tree}); [ "$t" = bc86c207ca044d8c9e60872b6259f193f5841bf6 ] && echo "perf tree 9.3 OK: $t" || { echo "TREE MISMATCH: $t"; exit 1; }
