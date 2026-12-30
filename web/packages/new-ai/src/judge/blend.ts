// Several judges heard at once: the average of their odds (as logits), each with its own weight.
import type { World } from '../facts/world.ts';
import type { Seat } from '../position.ts';
import type { Judge } from './index.ts';

const logit = (p: number): number => { const q = Math.min(0.999, Math.max(0.001, p)); return Math.log(q / (1 - q)); };

export function createBlend(judges: readonly (readonly [Judge, number])[]): Judge {
  const sum = judges.reduce((a, [, w]) => a + w, 0);
  return {
    name: judges.map(([j, w]) => `${Math.round((w / sum) * 100)}% ${j.name}`).join(' + '),
    winChance: (world: World, seat: Seat, extra = 0): number => 1 / (1 + Math.exp(-judges.reduce((a, [j, w]) => a + w * logit(j.winChance(world, seat, extra)), 0) / sum)),
  };
}
