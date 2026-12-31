base=open('base.txt').read()
aud=r'''
// constant policies for the whole game vs the shipped AI, same dice
const parts = (s: any) => { const g = (p: number, k: string) => Number(s.players?.[String(p)]?.[k] ?? 0); return ['vp', 'primary_vp', 'secondary_vp'].flatMap((k) => [g(me, k), g(3 - me, k)]); };
const V: Record<string, any> = { def: null, nocharge: 'nc', rush: { p: { ...mul(AG, 2.5), ...mul(TH, 0.3) } }, cagey: { p: { ...mul(AG, 0.3), ...mul(TH, 3) } }, obj2: { p: mul(OB, 2) }, obj05: { p: mul(OB, 0.5) }, th0: { p: mul(TH, 0) }, th3: { p: mul(TH, 3) }, ag0: { p: mul(AG, 0.3) }, ag2: { p: mul(AG, 2.5) } };
const { runPlayoutState } = await import(W + 'sim/src/run.ts');
const vs = arg('v', 'def,nocharge').split(','); const S = Number(arg('s', '4'));
for (const id of pos) { me = 1 + (id >> 4) % 2; const root = deserialize(readFileSync(`${arg('root', 'root_new_')}${Number(arg('rb', '9009')) + id % 16}.bin`)); const row: any = { id, me };
  for (const v of vs) { let p = V[v]; if (p === 'nc') p = { ov: Object.entries<any>(root.units).filter(([, u]) => u.owner === me).flatMap(([u]) => [1, 2, 3, 4, 5].map((r) => ({ kind: 'charge', player: me, unit: u, round: r, targets: [] }))) };
    row[v] = Array.from({ length: S }, (_, i) => { const sd = 910_000_000 + id * 100 + i; pending = p; const r = runPlayoutState(sc, reshuffle(root, sd), null, sd, 0, undefined, { startPhase: false }); if (r.result.stop !== 'game_end') console.error('BAD', r.result.stop, r.result.error); return [...parts(r.state), r.result.pointsLost[me - 1], r.result.pointsLost[2 - me]]; }); }
  appendFileSync(out, JSON.stringify(row) + '\n'); }
'''
open('audit2.ts','w').write(base+aud)
