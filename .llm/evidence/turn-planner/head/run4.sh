P=("0,4,8,12,16,20" "1,5,9,13,17,21" "2,6,10,14,18,22" "3,7,11,15,19,23")
for B in 40 160; do for k in 0 1 2 3; do node --import ./patch.mjs game4.ts --budget $B --m 12 --arms rand_short --pos ${P[$k]} --out g${B}_$k.jsonl > gl${B}_$k 2>&1 & done; wait; done
