# Contest 5: full games on other armies.
import json,glob,numpy as np
se=lambda x:np.std(x,ddof=1)/len(x)**.5; m=lambda a:np.mean(a) if a else 0; w=lambda x:(x>0)+.5*(x==0)
D=[json.loads(l) for f in glob.glob('galt_?.jsonl') for l in open(f)]; G=np.array([sum(m(t['e1'])-m(t['e0']) for t in d['turns']) for d in D]); f=np.array([d['final'] for d in D]); b=np.array([m(d['base']) for d in D])
print('games',len(D),'gain %+.2f se %.2f'%(G.mean(),se(G)),'cross-check %+.1f se %.1f'%((f-b).mean(),se(f-b)),'win %.2f -> %.2f'%(np.mean([w(np.array(d['base'])).mean() for d in D]),w(f).mean()),'worse',(G<0).sum())
