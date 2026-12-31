import json,numpy as np
D=[json.loads(l) for l in open('p.jsonl')]
T=[]
for d in D:
    if not d['e1']: print(d['id'],d['me'],d['r'],'default'); continue
    a=lambda e,f:np.mean([f(x) for x in e],0)
    dm=a(d['e1'],lambda x:x['m'])-a(d['e0'],lambda x:x['m'])
    sp=a(d['e1'],lambda x:np.array(x['sp']))-a(d['e0'],lambda x:np.array(x['sp']))
    lo=a(d['e1'],lambda x:np.array(x['lost']))-a(d['e0'],lambda x:np.array(x['lost']))
    mid=a(d['e1'],lambda x:np.array(x['mid'][0]))-a(d['e0'],lambda x:np.array(x['mid'][0])) if all(x['mid'] for x in d['e0']+d['e1']) else [0]*3
    c=[a(d[e],lambda x:np.array(list(x['c0'].values())[:3])) for e in('e0','e1')]
    T.append([dm,sp[0],-sp[1],sp[2],-sp[3],lo[0],lo[1]])
    print(d['id'],'P%d r%d'%(d['me'],d['r']),d['pick'],'orders',len((d['plan'] or {}).get('ov',[])),'est %.1f gain %+.1f'%(d['est'],dm),'myPrim,-foePrim,mySec,-foeSec',np.round([sp[0],-sp[1],sp[2],-sp[3]],1),'own lost %+.0f foe lost %+.0f'%tuple(lo),'end-of-turn vp/pts/obj',np.round(mid,1),'adv,chg,still',np.round(c[0],1),np.round(c[1],1))
print(len(T),np.round(np.mean(T,0),1))
