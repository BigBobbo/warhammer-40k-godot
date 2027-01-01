import { legalModelGame } from './support/legal.ts';

// seed 62 until 1.250.0: there the made-up weights now leave Custodes on their home objective only, which rightly pays their mission cards nothing (69-0)
legalModelGame('B', 'orks', 63, false);
