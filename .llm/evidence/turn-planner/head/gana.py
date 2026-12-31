import json,glob,sys,numpy as np
se=lambda x:np.std(x,ddof=1)/len(x)**.5
R={}
for B in ['40','160']:
    D=sorted([json.loads(l) for f in glob.glob(f'g{B}_?.jsonl') for l in open(f)],key=lambda d:d['id']); R[B]=D
    m=lambda a:np.mean(a) if a else 0
    w=lambda a:np.mean([(x>0)+.5*(x==0) for x in a]) if a else 0
    G=np.array([sum(m(t['e1'])-m(t['e0']) for t in d['turns']) for d in D]); W=np.array([sum(w(t['e1'])-w(t['e0']) for t in d['turns']) for d in D])
    base=np.array([np.mean(d['base']) for d in D]); bw=np.array([w(d['base']) for d in D]); fin=np.array([d['final'] for d in D]); fw=(fin>0)+.5*(fin==0)
    print(f"== {B}: games {len(D)} bad {sum(d['bad'] for d in D)} | gain {G.mean():+.2f} se {se(G):.2f} median {np.median(G):+.1f} neg {(G<0).sum()} | win gain {W.mean():+.3f} se {se(W):.3f}")
    print(f"   cross-check: base {base.mean():+.1f} final {fin.mean():+.1f} diff {(fin-base).mean():+.1f} se {se(fin-base):.1f} | win {bw.mean():.2f} -> {fw.mean():.2f}")
    est=np.mean([sum(max(0,t['est']) for t in d['turns']) for d in D]); print('   own est',round(est,1),'sims/turn',np.mean([t['sims'] for d in D for t in d['turns']]).round(),'cpu',np.mean([t['cpu'] for d in D for t in d['turns']]).round())
    for k in ('foe','me'): print('  ',k,{v:'%+.1f±%.1f (win %+.2f)'%(G[i].mean(),se(G[i]),W[i].mean()) for v in sorted({d[k] for d in D},key=str) for i in [[j for j,d in enumerate(D) if d[k]==v]]})
    print('   round',{r:'%+.1f±%.1f'%(np.mean(x),se(x)) for r in range(1,6) for x in [[m(t['e1'])-m(t['e0']) for d in D for t in d['turns'] if t['r']==r]]})
    print('   games',np.round(G,0).astype(int).tolist()); R[B+'G']=G
if len(R['40G'])==len(R['160G']): d=R['160G']-R['40G']; print('160-40 %+.2f se %.2f'%(d.mean(),se(d)))
