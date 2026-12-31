import json,glob,sys,random
try: import numpy as np
except ImportError: sys.exit('no numpy')
G=[json.loads(l) for f in glob.glob(sys.argv[1]) for l in open(f)]
G=[g for g in G if g['root']==(sys.argv[2] if len(sys.argv)>2 else 'cus')]
print('games',len(G),'sd final margin %.1f'%np.std([g['final'][0]-g['final'][1] for g in G]))
sets={'score':['vp'],'army value':['pts'],'score+army':['vp','pts'],'score+objectives':['vp','obj'],'score+exposure':['vp','exp'],'score+army+obj':['vp','pts','obj'],'all four':['vp','pts','obj','exp']}
def cv(X,y,g,reps=20):
    ids=sorted(set(g)); r=[]
    for s in range(reps):
        random.seed(s); i2=ids[:]; random.shuffle(i2); fold={k:j%5 for j,k in enumerate(i2)}; f=np.array([fold[k] for k in g]); p=np.zeros(len(y))
        for j in range(5):
            tr=f!=j; A=np.c_[np.ones(tr.sum()),X[tr]]; b=np.linalg.lstsq(A.T@A+1e-6*np.eye(A.shape[1]),A.T@y[tr],rcond=None)[0]; p[~tr]=np.c_[np.ones((~tr).sum()),X[~tr]]@b
        r.append(1-((y-p)**2).sum()/((y-y.mean())**2).sum())
    return np.mean(r)
print('%-18s'%'held-out R2, turn of'+''.join('  R%d.%d'%(r,n) for r in (2,3,4,5) for n in (2,1)))
for name,cols in sets.items():
    out=[]
    for rd in (2,3,4,5):
        for nx in (2,1):
            R=[(g,x) for g in G for x in g['rows'] if x['round']==rd and x['next']==nx]
            if len(R)<30: out.append('  -- '); continue
            X=np.array([[(x[c][0]-x[c][1])/(400. if c in('pts','exp') else 10.) for c in cols] for g,x in R]); y=np.array([g['final'][0]-g['final'][1] for g,x in R],float)
            out.append('%5.2f'%cv(X,y,[(g['g']) for g,x in R]))
    print('%-20s'%name+' '.join(out))
