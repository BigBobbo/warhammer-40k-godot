import { sc, play, turnKey, setMe, loadRoot, runPlayout, Cut } from './lib.ts';
const seg = (st: any, seed: number, cutPlayers: number[]) => { const k0 = turnKey(st); let cap: any = null; const r: any = runPlayout(sc, st, null, seed, 0, undefined, { trace: true, hash: true, onAction: (s: any) => { if (cutPlayers.length && turnKey(s) !== k0 && cutPlayers.includes(Number(s.meta.active_player)) && !s.meta.game_ended) { cap = structuredClone(s); throw new Cut(); } } }); return { r, cap }; };
for (const seed of [104, 105, 106, 107, 108, 109]) { const root = loadRoot(seed); const u = seg(root, seed, []).r, u2 = seg(root, seed, []).r;
  console.log(seed, 'root phase', root.meta.phase, 'uncut repeat same', u.hash === u2.hash, 'play() same', play(root, null, seed, false, false).r.vp.join('-'), u.vp.join('-'));
  let st: any = root; const tr: any[] = []; const cuts: number[] = []; let fin: any = null; while (!fin) { const x = seg(st, seed, [1]); tr.push(...x.r.trace); if (x.cap) { tr.push(null); cuts.push(tr.length); st = x.cap; } else fin = x.r; }
  const n = Math.min(tr.length, u.trace.length); let i = 0; while (i < n && (tr[i] === null || JSON.stringify(tr[i]) === JSON.stringify(u.trace[i]))) i++;
  console.log(' lens', u.trace.length, tr.length, 'cuts at', cuts.join(), 'first diff', i); for (let j = i - 1; j < i + 3; j++) { console.log('  U', JSON.stringify(u.trace[j])?.slice(0, 420)); console.log('  C', JSON.stringify(tr[j])?.slice(0, 420)); }
}
