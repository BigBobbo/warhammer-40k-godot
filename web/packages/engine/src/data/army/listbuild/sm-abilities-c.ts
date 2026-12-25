// SMAbilitiesC.transport_capacity_keywords (40k/scripts/codex/space_marines/SMAbilitiesC.gd:896).
import { toUpper } from '../../godot-string.ts';
import { gdStr } from '../godot.ts';

const KW_AA = 'ADEPTUS ASTARTES';

/** "SPACE MARINES" / "ADEPTUS ASTARTES" word pairs -> the ADEPTUS ASTARTES keyword. */
export function transportCapacityKeywords(words: unknown[]): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < words.length) {
    const w = toUpper(gdStr(words[i]));
    const nxt = i + 1 < words.length ? toUpper(gdStr(words[i + 1])) : '';
    if ((w === 'SPACE' && nxt === 'MARINES') || (w === 'ADEPTUS' && nxt === 'ASTARTES')) {
      if (!out.includes(KW_AA)) out.push(KW_AA);
      i += 2;
      continue;
    }
    out.push(gdStr(words[i]));
    i += 1;
  }
  return out;
}
