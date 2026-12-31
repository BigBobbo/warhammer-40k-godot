while pgrep -f 'node probe2.ts --root usr' >/dev/null; do sleep 2; done
for k in 0 1 2 3; do node --import ./patch.mjs headroom.ts --n 24 --pos $(python3 -c "print(','.join(str(i) for i in range($k,32,4)))") --out h$k.jsonl > l$k 2>&1 & done; wait; echo finished
