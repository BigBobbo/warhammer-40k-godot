# headroom + "can a short look plus a scorer rank plans?"  All gains are scored on dice not used for choosing.
import json,glob,sys,numpy as np
D=[json.loads(l) for f in sorted(glob.glob(sys.argv[1])) for l in open(f)]; rng=np.random.default_rng(0)
print('positions',len(D),'play-outs',sum(len(v) for d in D for v in d['res'].values()),'bad',sum(d['bad'] for d in D),'sec/play-out %.2f'%(sum(d['sec'] for d in D)/sum(len(v) for d in D for v in d['res'].values())))
if not D: sys.exit()
def fam(n): return 'weights' if n[0]=='w' else 'objective' if n[:3]=='obj' else 'position' if n[:3]=='pos' else 'other'
F=[]; S={1:[],2:[],3:[]}; names=[]
for d in D:
    names.append(list(d['res'])); F.append(np.array([[x[0] for x in v] for v in d['res'].values()],float))
    for h in S: S[h].append(np.array([[x[h] if x[h] else [x[0],0,0] for x in v] for v in d['res'].values()],float))
P=len(D)
def boot(x): x=np.array(x); return f'{x.mean():+.1f} ± {x.std(ddof=1)/len(x)**.5 if len(x)>1 else 0:.1f}'
# leave-one-position-out linear scorer: final margin from [vp lead, points lead, objective lead] at the horizon
E={}
for h in S:
    E[h]=[]
    for p in range(P):
        X=np.vstack([np.c_[S[h][q].reshape(-1,3),np.ones(S[h][q].size//3)] for q in range(P) if q!=p]) if P>1 else None
        y=np.hstack([F[q].ravel() for q in range(P) if q!=p]) if P>1 else None
        w=np.linalg.lstsq(X,y,rcond=None)[0] if P>1 else np.array([1,0,0,0]); E[h].append(S[h][p]@w[:3]+w[3])
def gain(ev,p,n,keep=None,T=300,margin=0):
    N=F[p].shape[1]; g=[]; idx=[i for i,k in enumerate(names[p]) if i==0 or keep is None or fam(k) in keep]
    for _ in range(T):
        o=rng.permutation(N); a,b=o[:n],o[N//2:]; s=ev[p][np.ix_(idx,a)].mean(1); j=int(np.argmax(s)); j=j if s[j]-s[0]>margin else 0
        g.append(F[p][idx[j]][b].mean()-F[p][0][b].mean())
    return np.mean(g)
N=F[0].shape[1]
print('spread between plans, noise removed: %.1f VP'%np.mean([max(0,np.cov(f-f.mean(0)).diagonal().mean()*0+ (f-f.mean(0)).mean(1).var(ddof=1)-((f-f.mean(0)-(f-f.mean(0)).mean(1,keepdims=True)).var(ddof=1)/N))**.5 for f in F]))
print('average plan vs AI plan:',{k:boot([np.mean([F[p][i].mean()-F[p][0].mean() for i,n in enumerate(names[p]) if fam(n)==k and i]) for p in range(P)]) for k in('weights','objective','position','other')})
print('GAIN PER TURN from picking with full play-outs:',{n:boot([gain(F,p,n) for p in range(P)]) for n in(2,4,N//2)})
for k in(['weights'],['objective'],['position'],['objective','position']): print('  only',k,boot([gain(F,p,N//2,k) for p in range(P)]))
for h,l in((1,'end of my turn'),(2,'after enemy reply'),(3,'one more round')):
    print(f'pick with scorer at {l}:',{n:boot([gain(E[h],p,n) for p in range(P)]) for n in(2,4,N//2)},'| VP only there:',boot([gain([s[:,:,0] for s in S[h]],p,N//2) for p in range(P)]))
print('by round:',{r:boot([gain(F,p,N//2) for p in range(P) if D[p]['round']==r]) for r in sorted({d['round'] for d in D})}); print('by seat:',{r:boot([gain(F,p,N//2) for p in range(P) if D[p]['me']==r]) for r in(1,2) if any(d['me']==r for d in D)})
