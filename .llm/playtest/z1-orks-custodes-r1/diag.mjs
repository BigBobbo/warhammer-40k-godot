import { open, resume, state } from './lib.mjs';
const { ctx, page } = await open();
await resume(page);
const d = await page.evaluate(() => {
  const g = window.__game; const room = g.play?.local?.room;
  const s = g.getState();
  return { pendingWindow: g.pendingWindow(), waitingOn: room?.waitingOn?.(), handoff: g.play?.handoff, seat: g.play?.seat, windows: JSON.stringify(s.phase_state?.base?._pending_stratagem_window ?? s.phase_state?.movement?._pending_window ?? null)?.slice(0, 400), baseKeys: Object.keys(s.phase_state?.base ?? {}).filter((k) => /window|pending/.test(k)), decisions: JSON.stringify(room?.pendingDecisions?.() ?? room?.decisions ?? null)?.slice(0, 300) };
});
console.log(JSON.stringify(d, null, 1));
const s = await state(page);
for (const k of Object.keys(s.phase_state.base).filter((k) => /window|pending/.test(k))) console.log(k, JSON.stringify(s.phase_state.base[k]).slice(0, 300));
await ctx.close();
