// Scenario edits for demos / tests (NOT rules: they break parity with the recording).

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Dict = { [key: string]: any };

/**
 * Attach `characterId` to `bodyguardId` as CharacterAttachmentManager.attach_character
 * writes it (attached_to + attachment_data.attached_characters), and put the
 * character's models next to a bodyguard model (within 1", on a free spot). No
 * leader-eligibility check: cf_g01 has no attached characters to show.
 */
export function attachForScenario(state: Dict, characterId: string, bodyguardId: string): void {
  const c = state.units?.[characterId];
  const bg = state.units?.[bodyguardId];
  if (!c || !bg) throw new Error(`attachForScenario: unknown unit ${!c ? characterId : bodyguardId}`);
  c.attached_to = bodyguardId;
  bg.attachment_data = { ...(bg.attachment_data ?? {}), attached_characters: [...((bg.attachment_data?.attached_characters ?? []) as string[]), characterId] };
  const radius = (m: Dict): number => {
    const mm = m.base_type === 'circular' || !m.base_dimensions ? Number(m.base_mm ?? 32) : Math.max(Number(m.base_dimensions.length ?? 0), Number(m.base_dimensions.width ?? 0));
    return (mm * 40) / 25.4 / 2;
  };
  const others: Array<{ x: number; y: number; r: number }> = [];
  for (const [id, u] of Object.entries(state.units as Dict)) {
    if (id === characterId) continue;
    for (const m of (u as Dict).models ?? []) if (m.alive !== false && m.position) others.push({ x: Number(m.position.x), y: Number(m.position.y), r: radius(m) });
  }
  const W = Number(state.board?.size?.width ?? 44) * 40;
  const H = Number(state.board?.size?.height ?? 60) * 40;
  const free = (x: number, y: number, r: number): boolean => x - r >= 0 && y - r >= 0 && x + r <= W && y + r <= H && others.every((o) => Math.hypot(o.x - x, o.y - y) >= o.r + r + 2);
  for (const m of c.models as Dict[]) {
    if (m.alive === false) continue;
    const r = radius(m);
    let placed = false;
    for (const a of (bg.models as Dict[]).filter((q) => q.alive !== false && q.position)) {
      for (let k = 0; k < 12 && !placed; k++) {
        const ang = (k * Math.PI) / 6;
        const d = radius(a) + r + 8; // under 1" apart: coherent
        const x = Number(a.position.x) + d * Math.cos(ang);
        const y = Number(a.position.y) + d * Math.sin(ang);
        if (free(x, y, r)) {
          m.position = { x, y };
          others.push({ x, y, r });
          placed = true;
        }
      }
      if (placed) break;
    }
    if (!placed) throw new Error(`attachForScenario: no free spot next to ${bodyguardId}`);
  }
}
