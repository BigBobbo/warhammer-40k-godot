rm -f v.jsonl p.jsonl
nice -n 10 node --import ./patch.mjs audit3.ts --shock 1 --pos 2,3,6,7,18,19,22,23 > shock.txt 2>&1
for p in 0,1,2,3,4,5,6,7 8,9,10,11,12,13,14,15 16,17,18,19,20,21,22,23 24,25,26,27,28,29,30,31; do nice -n 10 node --import ./patch.mjs audit2.ts --pos $p --s 2 --v def,nocharge,rush,cagey,obj2,th0 --out v.jsonl; done > v.log 2>&1
for p in 1,5 9,13 17,21 25,29; do nice -n 10 node --import ./patch.mjs audit3.ts --m 8 --budget 40 --pos $p --out p.jsonl; done > p.log 2>&1
