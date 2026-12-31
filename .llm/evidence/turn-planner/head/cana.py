import json,glob,sys,numpy as np
D=[json.loads(l) for f in glob.glob(sys.argv[1]) for l in open(f)]; A=list(D[0]['arms']); FO=list(D[0]['dflt'])
G={a:np.array([[np.mean(d['arms'][a]['ev'][f])-np.mean(d['dflt'][f]) for f in FO] for d in D]) for a in A}
se=lambda x:x.std(ddof=1)/len(x)**.5
print('positions',len(D),'bad',sum(d['bad'] for d in D))
for a in A:
    g=G[a]; m=g.mean(1); n=[d['arms'][a] for d in D]
    print(f"{a:14s} mean {m.mean():+.2f} se {se(m):.2f} | "+' '.join(f'{f} {g[:,i].mean():+.1f}±{se(g[:,i]):.1f}' for i,f in enumerate(FO))+f" | own estimate {np.mean([max(0,x['est']) for x in n]):+.1f} | deviates {np.mean([x['pick']!='default' for x in n]):.0%} tried {np.mean([x['tried'] for x in n]):.0f} sims {np.mean([x['sims'] for x in n]):.0f} cpu {np.mean([x['cpu'] for x in n]):.0f} | worst {m.min():+.0f} best {m.max():+.0f}")
b=max(A,key=lambda a:G[a].mean())
for a in A:
    if a!=b: d=(G[b]-G[a]).mean(1); print(b,'minus',a,'%+.2f se %.2f'%(d.mean(),se(d)))
for k in('round','me'): print(k,{v:{a:'%+.1f'%G[a][[i for i,d in enumerate(D) if d[k]==v]].mean() for a in A} for v in sorted({d[k] for d in D})})
