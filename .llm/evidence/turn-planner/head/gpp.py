# Contest 6: planner in both seats v planner only in the opponent's seat.
import json,glob,numpy as np
se=lambda x:np.std(x,ddof=1)/len(x)**.5
D=[json.loads(l) for f in glob.glob('gpp_?.jsonl') for l in open(f)]; a=np.array([d['both']['m'] for d in D]); b=np.array([d['foeOnly']['m'] for d in D]); g=a-b; w=lambda x:(x>0)+.5*(x==0)
print('games',len(D),'gain %+.2f se %.2f clustered se %.2f'%(g.mean(),se(g),se([np.mean([x for x,d in zip(g,D) if d['id']%16==r]) for r in range(16)])),'win %.2f -> %.2f'%(w(b).mean(),w(a).mean()))
