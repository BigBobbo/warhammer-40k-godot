// The New Game screen's Force Disposition per seat follows the seat's army (Z1; Godot MainMenu
// _refresh_disposition_options + ArmyDetachments11e.restrict_disposition_dropdown, 11e core rules 25.04): an army picks ONE
// Force Disposition from those its detachments give. The others are greyed out for that seat, and when the seat's army
// changes the dropdown defaults to the army's own pick (the builder export's faction.force_disposition) or, when the
// current one is not allowed, to a legal one. An army whose detachments the dataset does not know keeps every
// disposition.
import { allowedDispositions, declaredDisposition, namesFromArmy } from '@w40k/engine/data';
import type { ArmyDataTables } from '@w40k/engine/data';

type Dict = { [k: string]: unknown };

export interface DispositionChoice {
  /** The dispositions the army's detachments give ([] = unknown detachments: every disposition stays). */
  allowed: string[];
  /** The army's own pick ('' = none). */
  declared: string;
  /** Option ids to grey out. */
  disabled: string[];
  /** The disposition the dropdown should show. */
  target: string;
  /** The dropdown's tooltip ("Given by <detachments>: <dispositions>", or "Force Disposition"). */
  tooltip: string;
}

/**
 * The seat's disposition dropdown state for `army` (its JSON; null when it could not be read). `options` are the
 * dropdown's items in order, `current` its value, `armyChanged` whether the seat's army just changed.
 */
export function dispositionChoice(t: ArmyDataTables, army: Dict | null, options: ReadonlyArray<{ id: string; name: string }>, current: string, armyChanged: boolean): DispositionChoice {
  const raw = army ?? {};
  const allowed = army === null ? [] : allowedDispositions(t, raw);
  const declared = army === null ? '' : declaredDisposition(raw);
  const names = army === null ? [] : namesFromArmy(raw);
  const nameOf = (id: string): string => options.find((o) => o.id === id)?.name ?? id;
  const disabled = allowed.length === 0 ? [] : options.map((o) => o.id).filter((id) => !allowed.includes(id));
  const tooltip = allowed.length === 0 ? 'Force Disposition' : `Given by ${names.join(' + ')}: ${allowed.map(nameOf).join(', ')}`;
  let target = current;
  if (armyChanged && declared !== '' && (allowed.length === 0 || allowed.includes(declared))) target = declared;
  else if (allowed.length > 0 && !allowed.includes(current)) target = allowed.includes(declared) ? declared : allowed[0];
  return { allowed, declared, disabled, target, tooltip };
}
