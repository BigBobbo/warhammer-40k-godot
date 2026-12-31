import json,glob,math
rows=[]
for f in sorted(glob.glob('../probe/s?.jsonl')): rows+= [json.loads(l) for l in open(f)]
k={}
for r in rows: k[(r['me'],r['seed'],r['arm'])]=r
d=[];est=[];null=[];turns=0;acc=0;secs=[]
allg=[];sds=[]
for (m,s,a),r in sorted(k.items()):
  if a!='search':continue
  c=k.get((m,s,'control'))
  if not c: continue
  d.append(r['margin']-c['margin']); 
  e=sum(max(0,t['gain']) for t in r['log']); n=sum(.399*t['sdPaired']/math.sqrt(8) for t in r['log'])
  est.append(e);null.append(n);secs.append(r['sec']/len(r['log']))
  allg+=[t['gain'] for t in r['log']]; sds+=[t['sdPaired'] for t in r['log']]
  print(m,s,'delta',d[-1],'claimed %.1f null %.1f'%(e,n),'sec',r['sec'],'vp',r['vp'],[ (t['pick'],t['gain'],t['sdPaired']) for t in r['log']])
def ms(x):
  mu=sum(x)/len(x); return mu, math.sqrt(sum((i-mu)**2 for i in x)/(len(x)-1)/len(x))
print('n',len(d),'delta',ms(d),'claimed',ms(est),'null-claimed',ms(null),'core-s/turn',ms(secs))
print('unconditional fresh gain per turn',ms(allg),'mean sdPaired',ms(sds), len(allg))
