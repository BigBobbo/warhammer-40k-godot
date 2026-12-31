import json,glob,random,numpy as np
G=[json.loads(l) for f in sorted(glob.glob('val_*.jsonl')) for l in open(f)]
print('games',len(G),'roots',{(g['root']) for g in G},'sd',np.std([g['final'][0]-g['final'][1] for g in G]))
sets={'score':['vp'],'pts':['pts'],'obj':['obj'],'vp+pts':['vp','pts'],'vp+pts+obj':['vp','pts','obj'],'+exp':['vp','pts','obj','exp']}
def data(rd,nx,cols,sub=None):
    R=[(i,g,x) for i,g in enumerate(G) for x in g['rows'] if x['round']==rd and x['next']==nx]
    X=np.array([[(x[c][0]-x[c][1])/(400. if c in('pts','exp') else 10.) for c in cols] for _,g,x in R]); y=np.array([g['final'][0]-g['final'][1] for _,g,x in R],float)
    return X,y,np.array([x['vp'][0]-x['vp'][1] for _,g,x in R],float),np.array([g['g']%8 for _,g,x in R])
def cvp(X,y,s):
    rng=np.random.default_rng(s); f=rng.permutation(len(y))%5; p=np.zeros(len(y))
    for j in range(5):
        t=f!=j; A=np.c_[np.ones(t.sum()),X[t]]; b=np.linalg.lstsq(A,y[t],rcond=None)[0]; p[~t]=np.c_[np.ones((~t).sum()),X[~t]]@b
    return p
def r2(X,y): return np.mean([1-((y-cvp(X,y,s))**2).sum()/((y-y.mean())**2).sum() for s in range(5)])
for rd in (2,3,4):
  for nx in (2,1):
    out=[]
    for n,c in sets.items(): X,y,v,root=data(rd,nx,c); out.append(f'{n} {r2(X,y):.2f}/{r2(X,y-v):.2f}')
    print(rd,nx,len(y),'final R2 / REMAINING-margin R2:',' | '.join(out))
# bootstrap CI over games of increments at R3
rng=np.random.default_rng(1)
for rd,nx in ((3,2),(3,1),(4,2)):
  for a,b in (('score','vp+pts+obj'),('vp+pts+obj','+exp')):
    Xa,y,v,_=data(rd,nx,sets[a]); Xb,_,_,_=data(rd,nx,sets[b]); pa=np.mean([cvp(Xa,y,s) for s in range(5)],0); pb=np.mean([cvp(Xb,y,s) for s in range(5)],0); d=[]
    for _ in range(2000):
      i=rng.integers(0,len(y),len(y)); vt=((y[i]-y[i].mean())**2).sum(); d.append((((y[i]-pa[i])**2).sum()-((y[i]-pb[i])**2).sum())/vt)
    print(rd,nx,a,'->',b,'gain %.3f CI %.3f..%.3f'%(np.mean(d),*np.percentile(d,[2.5,97.5])))
# partial coef of exposure w/ se; variability; correlation exp with pts
for rd,nx in ((2,1),(3,2),(3,1),(4,2),(4,1)):
  X,y,v,_=data(rd,nx,sets['+exp']); A=np.c_[np.ones(len(y)),X]; b,*_=np.linalg.lstsq(A,y,rcond=None); e=y-A@b; V=np.linalg.inv(A.T@A)*e.var()*len(y)/(len(y)-5); print(rd,nx,'coefs vp,pts,obj,exp',b[1:].round(2),'se',np.sqrt(np.diag(V))[1:].round(2),'corr exp/pts %.2f'%np.corrcoef(X[:,1],X[:,3])[0,1],'share of own army value exposed',np.mean([x['exp'][k]/max(1,x['pts'][k]) for g in G for x in g['rows'] if x['round']==rd and x['next']==nx for k in(0,1)]).round(2))
