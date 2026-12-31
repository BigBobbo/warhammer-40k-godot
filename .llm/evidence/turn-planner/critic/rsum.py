import json,math,statistics as S
R=[json.loads(l) for l in open('recon.jsonl')]
D={}
for f in ['s1','s2','s3','s4']:
  for l in open('../probe/'+f+'.jsonl'):
    r=json.loads(l); D.setdefault((r['me'],r['seed']),{})[r['arm']]=r
by={}
for r in R: by.setdefault((r['me'],r['seed']),{})[r['round']]=r
T=[r for r in R if not r['trivial'] and r['diff']]
f=[S.mean(r['diff']) for r in T]; v=[S.variance(r['diff'])/len(r['diff']) for r in T]
print('picked turns',len(T),'claimed mean %.2f'%S.mean(r['claimed'] for r in T),'fresh mean %.2f se %.2f'%(S.mean(f),math.sqrt(sum(v))/len(T)),'fresh>0:',sum(x>0 for x in f))
for rd in range(1,6):
  q=[r for r in T if r['round']==rd]
  if len(q)>1: print(rd,len(q),'claimed %.1f fresh %.1f'%(S.mean(r['claimed'] for r in q),S.mean(S.mean(r['diff']) for r in q)))
full={k:g for k,g in by.items() if len(g)==5}
fg=[sum(S.mean(r['diff']) if r['diff'] else 0 for r in g.values()) for g in full.values()]
cg=[sum(max(0,r['claimed']) for r in g.values()) for g in full.values()]
w=[sum(S.variance(r['diff'])/len(r['diff']) for r in g.values() if r['diff']) for g in full.values()]
rg=[D[k]['search']['margin']-D[k]['control']['margin'] for k in full if 'control' in D[k]]
print('complete games',len(full),'claimed/game %.1f'%S.mean(cg),'fresh/game %.1f'%S.mean(fg),'se(between games) %.1f'%(S.stdev(fg)/len(fg)**.5),'sim-noise se %.1f'%(math.sqrt(sum(w))/len(w)),'| raw played diff %.1f se %.1f sd %.1f'%(S.mean(rg),S.stdev(rg)/len(rg)**.5,S.stdev(rg)))
