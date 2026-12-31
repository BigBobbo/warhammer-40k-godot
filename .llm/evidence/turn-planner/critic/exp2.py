import json,glob,numpy as np
G=[json.loads(l) for f in sorted(glob.glob('val_*.jsonl')) for l in open(f)]
def ols(X,y):
    A=np.c_[np.ones(len(y)),X]; b=np.linalg.lstsq(A,y,rcond=None)[0]; e=y-A@b; V=np.linalg.inv(A.T@A)*e.var()*len(y)/(len(y)-A.shape[1]); return b[1:],np.sqrt(np.diag(V))[1:],1-e.var()/y.var()
# side s has just finished; opponent (next) about to act: does s's exposed value predict value s loses in that turn, and then the final margin?
for s in (0,1):
  for rd in (2,3,4):
    L=[];E=[];P=[];M=[];V=[];O=[];EO=[]
    for g in G:
      rows=g['rows']
      for i,x in enumerate(rows[:-1]):
        if x['round']==rd and x['next']==2-s:
          L.append(x['pts'][s]-rows[i+1]['pts'][s]);E.append(x['exp'][s]);P.append(x['pts'][s]);sg=1 if s==0 else -1;M.append(sg*((g['final'][0]-g['final'][1])-(x['vp'][0]-x['vp'][1])));O.append(sg*(x['obj'][0]-x['obj'][1]));EO.append(x['pts'][1-s])
    L,E,P,M,O,EO=map(np.array,(L,E,P,M,O,EO)); b,se,r=ols(np.c_[P,E],L.astype(float)); b2,se2,r2=ols(np.c_[P,EO,O,E],M.astype(float)); b3,se3,r3=ols(np.c_[P,EO,O,L],M.astype(float))
    print('side',s+1,'rd',rd,'n',len(L),'mean lost %.0f sd %.0f exposed share %.2f'%(L.mean(),L.std(),(E/np.maximum(P,1)).mean()),'| lost per 100 exposed %.1f se %.1f'%(b[1]*100,se[1]*100),'| VP per 100 exposed %.2f se %.2f'%(b2[3]*100,se2[3]*100),'| VP per 100 actually lost %.2f se %.2f'%(b3[3]*100,se3[3]*100))
