// Y1's ask: one __game.getState() dump with objective control (Kommandos near their home objective).
import { writeFileSync } from 'node:fs';
import { open, resume, state, S } from './lib.mjs';
const { ctx, page } = await open();
await resume(page);
const st = await state(page);
const out = `${S}/objective-control-state.json`;
writeFileSync(out, JSON.stringify(st));
const mm = st.mission_manager ?? st.missions ?? {};
console.log('round', st.meta?.battle_round, 'phase', st.meta?.phase, 'active', st.meta?.active_player);
console.log('mission keys', Object.keys(mm).join(','));
console.log('objective_control_state', JSON.stringify(mm.objective_control_state));
const objs = st.board?.objectives ?? [];
console.log('objectives', JSON.stringify(objs.map((o) => [o.id, o.position])));
for (const [id, u] of Object.entries(st.units)) if (/KOMMANDO/i.test(id)) console.log(id, 'owner', u.owner, 'status', u.status, JSON.stringify(u.models.filter((m) => m.alive).map((m) => m.position)), 'bs', JSON.stringify(u.status_effects ?? {}), 'flags.battle_shocked', u.flags?.battle_shocked);
console.log('saved', out);
await ctx.close();
