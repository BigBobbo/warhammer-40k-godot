// Dice helpers of the Godot rules engine (checklist 2.1, rules/dice).
//
// Sources: RulesEngine.gd:549-592 (class RNGService), :9504-9525
// (roll_sustained_hits), :13001-13059 (roll_variable_characteristic), and the
// codex dice helper SWCommon.roll_dice / CustodesCommon.roll_dice (:360-375).
// Every function draws from the generator it is given, in Godot's order: the
// RNG is shared by the whole action, so one extra or missing draw shifts every
// later die (port-inventory §6 N7). Parsing of dice notation without rolling
// lives in src/weapons/parse.ts.
//
// RNGService ↔ GodotRng: RNGService.new(seed) is `new GodotRng(seed)` (or
// SeedSource.newRng / forAction / make for Godot's seed factories);
// RNGService.roll_d6(n) is rng.rollD6(n); `rng.rng.randi_range(a, b)` (call
// sites that reach through the wrapper) is rng.randiRange(a, b): same draws.
//
// ── The two D3 conventions (both kept, per call site; they draw differently) ──
// (a) ONE d6, halved: value = ((d6 - 1) / 2) + 1  ==  ceil(d6 / 2)   → d3FromD6 / rollD3FromD6
//     RulesEngine.gd:9517   roll_sustained_hits, [SUSTAINED HITS D3]
//     RulesEngine.gd:13014  roll_variable_characteristic "D3"
//     RulesEngine.gd:13051  roll_variable_characteristic "D3+N"
//     ChargePhase.gd:1343   ceili(d6 / 2.0)   (mortal wounds on a charge roll)
//     OrkCodexOther.gd:256  ceil(d6 / 2.0)    (codex, Phase 3)
//     SWCommon.gd:372, CustodesCommon.gd:368  roll_dice(n, 3): ceil(d6 * 3 / 6.0)  → rollDiceCodex (Phase 3 callers)
// (b) randi_range(1, 3): a bounded draw (may reject and redraw)          → rollD3Range
//     RulesEngine.gd:10744         resolve_conniving_runts (+1)          (Ork 10e, codex)
//     FactionAbilityManager.gd:1843, :1935  D3 rolls in faction abilities (codex)
//     StratagemManager.gd:2485 (+2), :2577  stratagem D3s
//     CommandPhase.gd:2670         Psychic Veil mortal wounds
//     ShootingPhase.gd:6751        Big Booms (unseeded in Godot: §6 N3)
// For the same seed the two conventions give different values (test/rules-kernels.test.ts "d3").
//
// Godot defects copied as-is (plan §10.3; fix after the Phase 4 freeze):
//   D-DICE-1  roll_variable_characteristic("2D6+2") / ("3D6+3") / ("2D3") does not
//             roll: the "NdN+M" and "ND3" shapes fall through to String.to_int(),
//             which skips non-digits → 262 / 363 / 23 fixed attacks. Shipped
//             armies carry "2D6+2" (2 weapons) and "3D6+3" (1 weapon) attacks.
//   D-DICE-2  "1.5"-style strings: to_int() stops at '.', so 1 (Godot semantics).

import { isValidInt, toInt } from '../compat/strings.ts';
import { intDiv } from '../compat/math.ts';
import { stripEdges, toUpper } from '../data/godot-string.ts';

/** What the Godot dice code draws from: RulesEngine.RNGService (GodotRng implements it). */
export interface DiceRng {
  rollD6(count: number): number[];
  randiRange(from: number, to: number): number;
  randi(): number;
  randf(): number;
  randfRange(from: number, to: number): number;
}

/** The one draw most rules code needs (re-rolls, variable characteristics): RNGService.roll_d6. */
export type D6Roller = Pick<DiceRng, 'rollD6'>;

/** RNGService.roll_d6(count): `count` draws of randi_range(1, 6). */
export function rollD6(rng: DiceRng, count: number): number[] {
  return rng.rollD6(count);
}

/** One d6 value mapped to a D3 the Godot way: ((d6 - 1) / 2) + 1 (int division) = ceil(d6 / 2). */
export function d3FromD6(d6: number): number {
  return intDiv(d6 - 1, 2) + 1;
}

/** D3 convention (a): one d6 draw, halved. Returns the d6 too (Godot logs it as `roll`). */
export function rollD3FromD6(rng: DiceRng): { roll: number; value: number } {
  const roll = rng.rollD6(1)[0];
  return { roll, value: d3FromD6(roll) };
}

/** D3 convention (b): randi_range(1, 3). */
export function rollD3Range(rng: DiceRng): number {
  return rng.randiRange(1, 3);
}

/**
 * SWCommon.roll_dice / CustodesCommon.roll_dice (codex helper) with an RNG:
 * a d6 per die; other sides as int(ceil(d6 * sides / 6.0)) (D3 = ceil(d6 / 2)).
 * Godot falls back to the unseeded global randi_range without an RNG (§6 N3);
 * the engine always passes one.
 */
export function rollDiceCodex(rng: DiceRng, count: number, sides = 6): number[] {
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const d6 = rng.rollD6(1)[0];
    out.push(sides === 6 ? d6 : Math.trunc(Math.ceil((d6 * sides) / 6.0)));
  }
  return out;
}

/** roll_variable_characteristic's result ({value, rolled, notation, roll}, Godot key order). */
export interface VariableRoll {
  value: number;
  rolled: boolean;
  notation: string;
  roll: number;
}

const vr = (value: number, rolled: boolean, notation: string, roll: number): VariableRoll => ({ value, rolled, notation, roll });

/**
 * RulesEngine.roll_variable_characteristic(value_str, rng) (RulesEngine.gd:13001):
 * "D3", "D6", "2D6", "ND6", "D6+N", "D3+N" or a plain integer. Statement for
 * statement, including the to_int() fallbacks. Each die is one roll_d6 draw.
 * GODOT DEFECT D-DICE-1 / GODOT DEFECT D-DICE-2 (copied; fixed behind the switch, `fix` below): an
 * unknown notation is not rolled but falls back to String.to_int(), which joins
 * every digit: "2D6+2" -> 262, "3D6+3" -> 363, "2D3" -> 23, "XD6" -> 6, "D4" -> 4.
 */
/**
 * The fixes of the copied dice defects (each on when its defect is fixed: defects.ts diceFixes(ctx)).
 * - ndm (D-DICE-1): NdK(+M) is rolled (N dice of K sides, D3 = one d6 halved, others ceil(d6 * K / 6); "2D6+2",
 *   "3D6+3", "2D3"); any other dice notation ("XD6") is refused (a warning, value 1) instead of to_int's digit join.
 * - fraction (D-DICE-2): a fractional number ("1.5", "2.5") is refused (a warning, value 1); no 11e characteristic
 *   is fractional (01.05).
 * The notations Godot already rolls ("D3", "D6", "2D6", "ND6", "D6+N", "D3+N") draw exactly as before either way.
 */
export interface DiceFixes {
  ndm?: boolean;
  fraction?: boolean;
}

export function rollVariableCharacteristic(valueStr: string, rng: D6Roller, fix: DiceFixes = {}): VariableRoll {
  if (valueStr === null || valueStr === undefined || valueStr.length === 0) return vr(1, false, '', 0);
  if (isValidInt(valueStr)) return vr(toInt(valueStr), false, '', 0);

  const upper = stripEdges(toUpper(valueStr));
  if (upper === 'D3') {
    const roll = rng.rollD6(1)[0];
    return vr(d3FromD6(roll), true, 'D3', roll);
  }
  if (upper === 'D6') {
    const roll = rng.rollD6(1)[0];
    return vr(roll, true, 'D6', roll);
  }
  if (upper === '2D6') {
    const rolls = rng.rollD6(2);
    const total = rolls[0] + rolls[1];
    return vr(total, true, '2D6', total);
  }
  // Generic NdN six-sided dice ("3D6"); bare "D6" was handled above.
  if (upper.endsWith('D6') && !upper.startsWith('D')) {
    const nPart = upper.substring(0, upper.length - 2);
    if (isValidInt(nPart) && toInt(nPart) > 0) {
      const rolls = rng.rollD6(toInt(nPart));
      let total = 0;
      for (const r of rolls) total += r;
      return vr(total, true, upper, total);
    }
  }
  if (upper.includes('+')) {
    const parts = upper.split('+');
    const dicePart = stripEdges(parts[0]);
    const bonus = parts.length > 1 && isValidInt(stripEdges(parts[1])) ? toInt(stripEdges(parts[1])) : 0;
    if (dicePart === 'D6') {
      const roll = rng.rollD6(1)[0];
      return vr(roll + bonus, true, upper, roll);
    } else if (dicePart === 'D3') {
      const roll = rng.rollD6(1)[0];
      return vr(d3FromD6(roll) + bonus, true, upper, roll);
    }
  }
  if (fix.ndm) {
    const m = /^(\d*)D(\d+)(?:\+(\d+))?$/.exec(upper);
    if (m && Number(m[2]) >= 2) {
      const n = m[1] === '' ? 1 : Number(m[1]);
      const sides = Number(m[2]);
      const bonus = m[3] === undefined ? 0 : Number(m[3]);
      let total = 0;
      for (let i = 0; i < n; i++) {
        const d6 = rng.rollD6(1)[0];
        total += sides === 6 ? d6 : sides === 3 ? d3FromD6(d6) : Math.trunc(Math.ceil((d6 * sides) / 6.0));
      }
      return vr(total + bonus, true, upper, total);
    }
    if (upper.includes('D')) {
      console.warn(`[rules] D-DICE-1: unknown dice notation "${valueStr}" counted as 1`);
      return vr(1, false, valueStr, 0);
    }
  }
  if (fix.fraction && /^-?\d+\.\d+$/.test(upper)) {
    console.warn(`[rules] D-DICE-2: fractional characteristic "${valueStr}" counted as 1`);
    return vr(1, false, valueStr, 0);
  }
  const fallback = toInt(valueStr);
  if (fallback > 0) return vr(fallback, false, '', 0);
  return vr(1, false, valueStr, 0);
}

/** get_sustained_hits_value's result: {value, is_dice} ({value: 0} alone from the scope gate). */
export interface SustainedData {
  value: number;
  is_dice?: boolean;
}

export type SustainedRollEntry = { dice: string; roll: number; result: number } | { fixed: number };

/**
 * RulesEngine.roll_sustained_hits(critical_hits, sustained_data, rng)
 * (RulesEngine.gd:9504): bonus hits per critical hit; "D3" is one d6 halved
 * (convention a), any other dice value is the d6 itself.
 */
export function rollSustainedHits(criticalHits: number, data: SustainedData, rng: D6Roller): { bonus_hits: number; rolls: SustainedRollEntry[] } {
  if (criticalHits <= 0 || data.value <= 0) return { bonus_hits: 0, rolls: [] };
  let total = 0;
  const rolls: SustainedRollEntry[] = [];
  for (let i = 0; i < criticalHits; i++) {
    let bonus = data.value;
    if (data.is_dice) {
      const roll = rng.rollD6(1)[0];
      bonus = data.value === 3 ? d3FromD6(roll) : roll;
      rolls.push({ dice: `D${data.value}`, roll, result: bonus });
    } else {
      rolls.push({ fixed: bonus });
    }
    total += bonus;
  }
  return { bonus_hits: total, rolls };
}
