#!/bin/bash
# All the web tests, shared out over several machines: scripts/check-part.sh <name> <part, from 1> <parts>
# Each machine runs every <parts>-th test file of every package and app, and hands in what failed in farm/<name>-<part>.txt.
set -u
cd "$(dirname "$0")/.."; here=$PWD; web=$(cd ../..; pwd)
name=$1 part=$2 parts=$3; log=/tmp/$name-$part; rm -rf "$log"; mkdir -p "$log" farm
cd "$web"; all=$(ls packages/*/test/*.test.{ts,mjs} packages/*/test/**/*.test.ts packages/net/e2e/*.test.ts tools/test/*.test.mjs 2>/dev/null; find apps/*/tests -name '*.test.mjs')
all=$(echo "$all" | sort -u | awk -v p="$part" -v n="$parts" '(NR - 1) % n == p - 1')
for dir in $(echo "$all" | sed -E 's#^((packages)/[^/]+)/.*#\1#; t; s#.*#.#' | sort -u); do
  files=$(echo "$all" | if [ "$dir" = . ]; then grep -v ^packages/; else grep "^$dir/" | sed "s#^$dir/##"; fi)
  # shellcheck disable=SC2086
  (cd "$dir" && node --no-warnings --test --test-concurrency=3 --test-reporter=tap $files > "$log/$(echo "$dir" | sed 's#^[.]$#apps#' | tr / _).tap" 2>&1)
done
out=$here/farm/$name-$part.txt
{ git log -1 --format='%h %s'; echo "files: $(echo "$all" | wc -l)"; cat "$log"/*.tap | grep -E '^# (pass|fail|skipped|cancelled)' | awk '{n[$2] += $3} END {for (k in n) print k, n[k]}'
  grep -hE -A25 '^ *not ok' "$log"/*.tap; } > "$out"
head -6 "$out"; cd "$here"; git add -f farm && git commit -qm "Tests: $name part $part" && for i in 1 2 3 4; do git push -q -u origin HEAD && break; sleep $((i * 4)); done
