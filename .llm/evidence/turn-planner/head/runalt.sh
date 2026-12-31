while pgrep -f 'node --import ./patch.mjs contest.ts' >/dev/null; do sleep 2; done
for k in 0 1 2 3; do node --import ./patch.mjs contest3.ts --root root_alt_ --rb 9101 --budget 40 --m 12 --arms rand_short,obj_full --pos $(python3 -c "print(','.join(str(i) for i in range($k,32,4)))") --out a$k.jsonl > al$k 2>&1 & done; wait; echo finished
