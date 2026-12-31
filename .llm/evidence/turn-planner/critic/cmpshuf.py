import json,statistics as S,math
def L(f): return {(r['me'],r['seed'],r['round']):r for r in map(json.loads,open(f))}
a,b=L('recon.jsonl'),L('shuf.jsonl'); K=[k for k in b if b[k]['diff'] and a[k]['diff']]
m=lambda r:S.mean(r['diff'])
A=[m(a[k]) for k in K];B=[m(b[k]) for k in K]; d=[x-y for x,y in zip(A,B)]
print('picked turns',len(K),'true deck %.2f se %.2f'%(S.mean(A),S.stdev(A)/len(A)**.5),'shuffled %.2f se %.2f'%(S.mean(B),S.stdev(B)/len(B)**.5),'loss %.2f se %.2f'%(S.mean(d),S.stdev(d)/len(d)**.5))
g={}
for k in b: g.setdefault(k[:2],[0,0,0]); g[k[:2]][0]+=m(a[k]) if a[k]['diff'] else 0; g[k[:2]][1]+=m(b[k]) if b[k]['diff'] else 0; g[k[:2]][2]+=1
G=[v for v in g.values() if v[2]==5]; print('games',len(G),'true %.1f shuffled %.1f se %.1f'%(S.mean(v[0] for v in G),S.mean(v[1] for v in G),S.stdev([v[1] for v in G])/len(G)**.5),'diff se %.1f'%(S.stdev([v[0]-v[1] for v in G])/len(G)**.5))
for rd in range(1,6):
  q=[k for k in K if k[2]==rd]; print(rd,len(q),'%.1f -> %.1f'%(S.mean(m(a[k]) for k in q),S.mean(m(b[k]) for k in q)))
