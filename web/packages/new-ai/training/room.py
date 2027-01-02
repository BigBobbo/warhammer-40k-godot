# room.py <files>: how much win chance a move has over today's expert when it is chosen on k of the throws and scored on the others; by kind, 95% over games
import sys,json,gzip,lzma,itertools,random,math
OWN=.3
def games():
    for f in sys.argv[1:]:
        if f.endswith('.xz'): yield from (json.loads(l) for l in lzma.open(f,'rt') if l.strip())
        else: yield json.load(gzip.open(f,'rt'))
def val(v): return OWN*v[0]+(1-OWN)*v[min(1,len(v)-1)] if v else None
rnd=random.Random(1); out={}; n=0
for g in games():
    n+=1
    for d in g['decisions']:
        ms=[m for m in d['moves'] if len(m['v'])>=2]
        if len(ms)<2: continue
        t=[[val(x) for x in m['v']] for m in ms]; K=min(len(x) for x in t)
        if K<2 or len({tuple(x[:K]) for x in t})==1: continue
        today=max(range(len(ms)),key=lambda i:ms[i]['now'])
        for k in sorted({1,2,4,6,K-1}):
            if k>=K: continue
            gain=0; R=20
            for _ in range(R):
                s=set(rnd.sample(range(K),k)); rest=[j for j in range(K) if j not in s]
                tot=[sum(x[j] for j in s) for x in t]; hi=max(tot); best=[i for i,x in enumerate(tot) if x>=hi-1e-12]; b=today if today in best else best[0]
                gain+=sum(t[b][j]-t[today][j] for j in rest)/len(rest)/R
            for kind in ('all',d['type']): out.setdefault((kind,k),{}).setdefault(n,[]).append(gain)
for (kind,k),by in sorted(out.items()):
    xs=[sum(v) for v in by.values()]; c=sum(len(v) for v in by.values()); m=sum(xs)/c; se=math.sqrt(sum((sum(v)-m*len(v))**2 for v in by.values()))/c
    print(f'{kind:22s} chosen on {k} throws: {100*m:+.2f}% ({100*(m-1.96*se):+.2f} to {100*(m+1.96*se):+.2f})  {c} decisions, {len(by)} games')
