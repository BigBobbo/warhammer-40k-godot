for k in 0 1 2 3; do node --import ./patch.mjs game4.ts --root root_alt_ --rb 9101 --budget 40 --m 12 --arms rand_short --pos $(seq -s, $k 4 31) --out galt_$k.jsonl > glalt_$k 2>&1 & done; wait
for k in 0 1 2 3; do node --import ./patch.mjs game5.ts --budget 40 --m 12 --arms rand_short --pos $(seq -s, $k 4 23) --out gpp_$k.jsonl > glpp_$k 2>&1 & done; wait
