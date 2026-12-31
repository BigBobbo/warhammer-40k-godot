while pgrep -f 'bash run5.sh' >/dev/null; do sleep 3; done
for k in 0 1 2 3; do node --import ./patch.mjs game5.ts --budget 40 --m 12 --arms rand_short --pos $(seq -s, $((24+k)) 4 47) --out gpp_$k.jsonl > glpp2_$k 2>&1 & done; wait
