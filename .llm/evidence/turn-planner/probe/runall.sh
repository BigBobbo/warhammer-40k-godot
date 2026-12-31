for i in 1 2 3 4; do node value.ts --root usr --base ${i}000 --secs 200 --out val_$i.jsonl & done; wait
node probe2.ts --root usr --player 1 --sizes 2,4,8 --seeds 1,2,3,4,5,6 --out s1.jsonl > l1 2>&1 &
node probe2.ts --root usr --player 1 --sizes 2,4,8 --seeds 7,8,9,10,11,12 --out s2.jsonl > l2 2>&1 &
node probe2.ts --root usr --player 2 --sizes 2,4,8 --seeds 1,2,3,4,5,6 --out s3.jsonl > l3 2>&1 &
node probe2.ts --root usr --player 2 --sizes 2,4,8 --seeds 7,8,9,10,11,12 --out s4.jsonl > l4 2>&1 &
wait; echo finished
