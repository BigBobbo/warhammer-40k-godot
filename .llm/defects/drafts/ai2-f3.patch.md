# AI2-F3 fix, ready to apply once wave 0 lands (`web/packages/ai/src/phases/fight.ts`, decideFight)

Imports: `godotDefect` from C1's `@w40k/engine/engine/defects` (export name per wave 0), and
`pendingSavesDefender` from `../driver/gates.ts` (fight.ts already imports from `../driver/`).

```ts
  // P0-58: melee saves (AI fallback). DEFENDER CONTROL: only when the defender is an AI.
  // GODOT DEFECT (AI2-F3): the empty save_results_list applies no damage and ends the activation.
  if (actionTypes.has('APPLY_MELEE_SAVES')) {
    const isAi = fightPorts(c).isAiPlayer;
    const meleeOpponent = player === 1 ? 2 : 1;
    if (isAi !== null && !isAi(meleeOpponent)) return {};
    if (!godotDefect(c.engine, 'AI2-F3')) return { type: 'ALLOCATE_SAVES', player: pendingSavesDefender(snapshot as unknown as State) || meleeOpponent, payload: {}, _ai_description: 'AI defender rolls its melee saves (computer allocation)' };
    return { type: 'APPLY_MELEE_SAVES', payload: { save_results_list: [] }, _ai_description: 'Applying melee saves (AI fallback)' };
  }
```

The added line is the `if (!godotDefect(...))`. The defender is read from `pending_melee_save_data`, because
it is NOT `meleeOpponent` on the reachable path: there the AI defender is the active player, and the
driver passes it as `player` (measured: target owner P1 = `player`).
