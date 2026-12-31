import json,glob,sys,statistics as S
R=[json.loads(l) for f in glob.glob(sys.argv[1]) for l in open(f)]
by={}
for r in R: by.setdefault((r['me'],r['seed']),{})[r['arm']]=r
P={k:v for k,v in by.items() if len(v)==2}
def show(n,ks):
    d=[P[k]['search']['margin']-P[k]['control']['margin'] for k in ks]
    if len(d)<2: return
    print(f"{n}: n={len(d)} search {S.mean(P[k]['search']['margin'] for k in ks):+.1f} control {S.mean(P[k]['control']['margin'] for k in ks):+.1f} gain {S.mean(d):+.1f} se {S.stdev(d)/len(d)**.5:.1f} wins {sum(P[k]['control']['margin']>0 for k in ks)}->{sum(P[k]['search']['margin']>0 for k in ks)}", sorted(d))
show('all',sorted(P)); show('as Custodes',[k for k in sorted(P) if k[0]==1]); show('as Orks',[k for k in sorted(P) if k[0]==2])
picks={}
for v in P.values():
    for t in v['search']['log']: picks[t['pick'][:4]]=picks.get(t['pick'][:4],0)+1
print(picks,'claimed gain per game %.1f'%S.mean(sum(max(0,t['gain']) for t in v['search']['log']) for v in P.values()),'sec/game %.0f'%S.mean(v['search']['sec'] for v in P.values()), 'errors',sum(v[a]['stop']!='game_end' for v in P.values() for a in v), 'bad',sum(v['search']['bad'] for v in P.values()),'/',sum(v['search']['sims'] for v in P.values()))
