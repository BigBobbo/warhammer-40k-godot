import json,glob,numpy as np,collections
se=lambda x:np.std(x,ddof=1)/len(x)**.5
m=lambda a:np.mean(a) if a else 0
w=lambda a:np.mean([(x>0)+.5*(x==0) for x in a]) if a else 0
GG={};WW={}
for B in ['40','160']:
    D=sorted([json.loads(l) for f in glob.glob(f'../head/g{B}_?.jsonl') for l in open(f)],key=lambda d:d['id'])
    G=np.array([sum(m(t['e1'])-m(t['e0']) for t in d['turns']) for d in D]); W=np.array([sum(w(t['e1'])-w(t['e0']) for t in d['turns']) for d in D]); GG[B]=G;WW[B]=W
    cl=collections.defaultdict(list); clw=collections.defaultdict(list)
    for d,g,x in zip(D,G,W): cl[d['id']%16].append(g); clw[d['id']%16].append(x)
    cm=np.array([np.mean(v) for v in cl.values()]); cw=np.array([np.mean(v) for v in clw.values()])
    # cluster robust se of the mean
    n=len(G); K=len(cl); crse=(K/(K-1)*sum(sum(g-G.mean() for g in v)**2 for v in cl.values()))**.5/n; crw=(K/(K-1)*sum(sum(g-W.mean() for g in v)**2 for v in clw.values()))**.5/n
    print(B,'mean',G.mean(),'cluster se',crse,'cluster mean',cm.mean(),se(cm),'| win',W.mean(),crw,cw.mean(),se(cw))
    s=np.sort(G)[::-1]; print(' drop top1/2/3',[(round(s[k:].mean(),1),round(se(s[k:]),1)) for k in (1,2,3)],'trim',s[3:-3].mean())
    fin=np.array([d['final'] for d in D]); base=np.array([np.mean(d['base']) for d in D]); bw=np.array([w(d['base']) for d in D]);fw=(fin>0)+.5*(fin==0)
    print(' final-base',(fin-base).mean(),se(fin-base),'win diff',(fw-bw).mean(),se(fw-bw),'wins',(fin>0).sum(),(fin==0).sum(),'final-base-G',(fin-base-G).mean(),se(fin-base-G))
    # martingale: e0(t+1)-e1(t) where both exist; first turn e0 - base
    dd=[];d1=[]; ddr=collections.defaultdict(list)
    for d in D:
        T=d['turns']
        if T[0]['e0'] : d1.append(m(T[0]['e0'])-np.mean(d['base']))
        for a,b in zip(T,T[1:]):
            if a['e1'] and b['e0']: dd.append(m(b['e0'])-m(a['e1'])); ddr[a['r']].append(dd[-1])
        if T[-1]['e1']: ddr['last'].append(d['final']-m(T[-1]['e1']))
    print(' martingale e0(t+1)-e1(t)',np.mean(dd),se(dd),len(dd),{k:(round(np.mean(v),1),round(se(v),1),len(v)) for k,v in ddr.items()},'e0(1)-base',np.mean(d1),se(d1))
    P=collections.defaultdict(list)
    for d in D:
        for t in d['turns']: P[t['pick'].rstrip('0123456789')].append((m(t['e1'])-m(t['e0']),t['est'],m(t['e1'])-m(t['e0'])))
    print(' picks',{k:(len(v),'mean %.1f'%np.mean([x[0] for x in v]),'sum/game %.1f'%(sum(x[0] for x in v)/24),'est %.1f'%np.mean([x[1] for x in v])) for k,v in P.items()})
    # win gain consistency; pair SE in play-outs
    v=[np.var(np.array(t['e1'])-np.array(t['e0']),ddof=1)/12 for d in D for t in d['turns'] if t['e1']]; print(' scoring noise share of se: ',(sum(v)/24)**.5/24**.5)
    print(' duplicated e0 dice rows',sum(len(set(t['e0']))<=2 for d in D for t in d['turns'] if t['e0']), 'final when base win',[ (d['id'],round(b,1),f) for d,b,f in zip(D,base,fin)][:24])
    print(' winprob per game',np.round(W,2).tolist())
d=GG['160']-GG['40'];print('diff',d.mean(),se(d)); d=WW['160']-WW['40'];print('win diff',d.mean(),se(d),'pooled win',np.mean((WW['160']+WW['40'])/2),se((WW['160']+WW['40'])/2),'pooled VP',np.mean((GG['160']+GG['40'])/2))
