#!/bin/bash
# Perf tree 9.4 on epic-bell checkpoint 13 (ce41d8c19), as claude/w40k-sim cb59789eb (cp13 + the what-if
# default horizon), plus seven perf commits by their owners. Run from a clean worktree of the repo; it
# checks out a detached HEAD and verifies the tree hash. Exactness: bench-game --check against
# cb59789eb (both roots, plain / W40K_OWNED_FREEZE=1 / W40K_LOS_CHECK=1 W40K_ATTACH_INDEX_CHECK=1).
set -e
git fetch -q origin claude/w40k-sim claude/w40k-y1-missions-scoring claude/w40k-ai3-movement claude/w40k-ai2-charge-fight claude/w40k-c1-cleanup
git checkout -q --detach cb59789eb
G="git -c user.name=perf -c user.email=perf@local"
# Y1 objective host areas · AI3 reserves objectives once · AI3 gap switch · AI2 attachedUnitTargetId index
# · AI3 reserves candidate loop · AI3 per-model objective memo · C1 LoS pair tables by terrain content
for c in 38e17e9e3 627bbd3d7 dcae54be0 64d98c182 8f9653ea2 f8edc4704 f8173f7c2; do $G cherry-pick "$c" >/dev/null; done
t=$(git rev-parse HEAD^{tree}); [ "$t" = e43f17b3c118409bfeff4d4d898012dddf2e7ded ] && echo "perf tree 9.4 (cp13) OK: $t" || { echo "TREE MISMATCH: $t"; exit 1; }
