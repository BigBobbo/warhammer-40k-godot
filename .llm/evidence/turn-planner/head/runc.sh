while pgrep -f 'node --import ./patch.mjs headroom.ts' >/dev/null; do sleep 2; done
for k in 0 1 2 3; do node --import ./patch.mjs contest.ts --budget 40 --m 12 --pos $(python3 -c "print(','.join(str(i) for i in range(101+$k,141,4)))") --out c$k.jsonl > cl$k 2>&1 & done; wait; echo finished
