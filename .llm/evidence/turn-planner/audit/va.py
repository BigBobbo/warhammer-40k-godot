import json,numpy as np
D=[json.loads(l) for l in open('v.jsonl')]
se=lambda x:np.std(x,ddof=1)/len(x)**.5
f=lambda d,v:np.mean(np.array(d[v],float),0)
print(len(D))
for v in ['nocharge','rush','cagey','obj2','th0']:
    X=np.array([f(d,v)-f(d,'def') for d in D]); m=X[:,0]-X[:,1]; cl={}
    for d,x in zip(D,m): cl.setdefault(d['id']%16,[]).append(x)
    c=[np.mean(a) for a in cl.values()]
    print(v,'margin %+.1f se %.1f (cluster %.1f)'%(m.mean(),se(m),se(c)),'prim %+.1f sec %+.1f'%((X[:,2]-X[:,3]).mean(),(X[:,4]-X[:,5]).mean()),'P1 %+.1f P2 %+.1f'%tuple(np.mean([x for d,x in zip(D,m) if d['me']==k]) for k in(1,2)))
