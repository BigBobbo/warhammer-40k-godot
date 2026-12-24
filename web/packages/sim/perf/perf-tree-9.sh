#!/usr/bin/env bash
# W40K perf integration tree #9 (SIM): tree dbdb1ed99f7bf5b5819d721e178c97a274067a74
# = epic-bell checkpoint 12 (0b6e0b750) as merged into claude/w40k-sim d6bab8ccf
#   + Y1 38e17e9e3 (objective range over the cached host areas) + AI3 627bbd3d7 (reserves: evaluateAllObjectives
#   once per decision), cherry-picked in that order. No hand patch.
# Games: identical to claude/w40k-sim d6bab8ccf (tree-9/perf9c-*.json) after each pick, normal + W40K_OWNED_FREEZE=1.
# cp12's fix commit 0b6e0b750 (AI fight plug-in reads Godot's FightPhase view) changes orks-vs-custodes seeds 11/12
# against tree 7's baselines (cp12^ still matches tree 7): tree 9 has new baselines.
# Usage (repo root, clean checkout; run a COPY: it checks out the base): bash /tmp/perf-tree-9.sh
set -e
git fetch -q origin claude/w40k-sim claude/w40k-y1-missions-scoring claude/w40k-ai3-movement
git checkout -q --detach d6bab8ccf
G="git -c user.name=perf -c user.email=perf@local"
for c in 38e17e9e3 627bbd3d7; do $G cherry-pick "$c" >/dev/null; done
t=$(git rev-parse HEAD^{tree}); [ "$t" = dbdb1ed99f7bf5b5819d721e178c97a274067a74 ] && echo "perf tree 9 OK: $t" || { echo "TREE MISMATCH: $t"; exit 1; }
