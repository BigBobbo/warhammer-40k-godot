// Unit card + datasheet (Godot: UnitStatsCardPopup.gd, DatasheetModal.gd, the
// unit stats panel). Card = name, owner, status chips, model wounds; the
// datasheet (expanded) adds the stat line, the weapon tables (with which models
// carry each weapon, RulesEngine.get_unit_weapons), abilities, keywords,
// attached characters and enhancements. Everything is read from the unit dict
// and engine queries; nothing is computed here that the engine decides.

import { vocabulary } from '@w40k/engine/effects';
import { godotDefect } from '@w40k/engine/engine';
const { FLAG_LETHAL_HITS, FLAG_PLUS_ONE_HIT, FLAG_PLUS_ONE_WOUND, FLAG_REROLL_HITS, FLAG_REROLL_WOUNDS, FLAG_SUSTAINED_HITS } = vocabulary;
import { UNIT_STATUS_NAMES } from '@w40k/engine/state';
import { cloneValue } from '@w40k/engine/core';
import { generateWeaponId, getUnitWeapons } from '@w40k/engine/data';
import { getUnitMeleeWeapons } from '@w40k/engine/weapons';
import type { LoadoutContext } from '@w40k/engine/data';
import { isUnitEngaged } from '@w40k/engine/targeting';
import { esc, isDict, mountPanel, num, unitLabel } from './model.ts';
import type { Dict, Panel, State, UiEvents, UiModel } from './model.ts';

export interface StatCell {
  key: string;
  label: string;
  value: string;
}

export interface WeaponRow {
  name: string;
  type: 'Ranged' | 'Melee';
  range: string;
  attacks: string;
  skill: string;
  strength: string;
  ap: string;
  damage: string;
  rules: string;
  /** How many alive models carry it (RulesEngine.get_unit_weapons), null when the loadout is unknown. */
  carriers: number | null;
}

export interface ModelRow {
  id: string;
  alive: boolean;
  wounds: number;
  maxWounds: number;
}

export interface UnitCardView {
  unitId: string;
  found: boolean;
  name: string;
  datasheet: string;
  owner: number;
  mine: boolean;
  status: string;
  chips: Array<{ key: string; label: string; tone: 'good' | 'bad' | 'info' }>;
  stats: StatCell[];
  invuln: string | null;
  /** The effect that grants `invuln` when it beats the datasheet's ("Waaagh!"; "effect" when unnamed), else null. */
  invulnSource: string | null;
  models: ModelRow[];
  aliveModels: number;
  woundsLeft: number;
  woundsMax: number;
  weapons: WeaponRow[];
  abilities: Array<{ name: string; type: string; description: string }>;
  keywords: string[];
  attached: Array<{ id: string; name: string }>;
  attachedTo: { id: string; name: string } | null;
  enhancements: string[];
  points: string;
  warlord: boolean;
  /** Main.show_unit_card's transport_contents_label: "Carrying:\n  • <name> (N models)" per embarked unit, "Carrying: (empty)"; null for a unit without transport_data. */
  carrying: string | null;
}

const STATS: ReadonlyArray<[string, string]> = [
  ['move', 'M'],
  ['toughness', 'T'],
  ['save', 'Sv'],
  ['wounds', 'W'],
  ['leadership', 'Ld'],
  ['objective_control', 'OC'],
];

/** Godot flag -> chip (the flags the board and the phases set; shown as-is). */
const FLAG_CHIPS: ReadonlyArray<[string, string, 'good' | 'bad' | 'info']> = [
  ['battle_shocked', 'Battle-shocked', 'bad'],
  ['advanced', 'Advanced', 'info'],
  ['fell_back', 'Fell back', 'info'],
  ['remained_stationary', 'Stationary', 'info'],
  ['has_shot', 'Has shot', 'info'],
  ['charged_this_turn', 'Charged', 'good'],
  ['fights_first', 'Fights first', 'good'],
  ['heroic_intervention', 'Heroic Intervention', 'good'],
  ['has_fought', 'Has fought', 'info'],
];

/**
 * ShootingController._refresh_shooter_status's ability tags (ShootingController.gd:1509-1531): the unit's active
 * effect flags in words ("Re-roll hit 1s", "+1 to Hit", "Lethal Hits", ...), Godot's order.
 * GODOT DEFECT Y5-UI-1 (switchable): that readout tests effect_plus_one_to_hit / effect_plus_one_to_wound, flags nothing
 * sets — EffectPrimitives' are effect_plus_one_hit / effect_plus_one_wound (EffectPrimitives.gd:196/201) — and knows
 * only the 'ones' / 'all' re-roll scopes, so Godot never shows "+1 to Hit", "+1 to Wound", "Re-roll failed …" or the
 * Orks' "Re-roll non-critical …". `faithful` (the Godot profile) shows exactly what Godot shows; the fixed profile
 * reads the engine's vocabulary in full.
 */
export function effectTags(flags: Dict, faithful = false): string[] {
  const out: string[] = [];
  const rr = (v: unknown, what: string): void => {
    if (v === 'ones') out.push(`Re-roll ${what} 1s`);
    else if (v === 'all') out.push(`Re-roll all ${what}s`);
    else if (faithful) return;
    else if (v === 'failed') out.push(`Re-roll failed ${what}s`);
    else if (v === 'non_crit') out.push(`Re-roll non-critical ${what}s`);
  };
  rr(flags[FLAG_REROLL_WOUNDS], 'wound');
  rr(flags[FLAG_REROLL_HITS], 'hit');
  if (faithful) {
    // Godot's own (never-set) keys: kept so the faithful profile is Godot's readout exactly
    if (flags.effect_plus_one_to_hit === true) out.push('+1 to Hit');
    if (flags.effect_plus_one_to_wound === true) out.push('+1 to Wound');
  } else {
    if (flags[FLAG_PLUS_ONE_HIT] === true) out.push('+1 to Hit');
    if (flags[FLAG_PLUS_ONE_WOUND] === true) out.push('+1 to Wound');
  }
  if (flags[FLAG_LETHAL_HITS] === true) out.push('Lethal Hits');
  if (flags[FLAG_SUSTAINED_HITS] === true || (!faithful && typeof flags[FLAG_SUSTAINED_HITS] === 'number' && Number(flags[FLAG_SUSTAINED_HITS]) > 0)) out.push('Sustained Hits');
  return out;
}

function weaponName(w: Dict): string {
  return String(w.name ?? '');
}

/** The models carrying each weapon (by datasheet weapon name), from RulesEngine.get_unit_weapons. */
function carriersByName(unitId: string, state: State, loadout: LoadoutContext | undefined, weapons: Dict[]): Map<string, number> | null {
  if (loadout === undefined) return null;
  // Both queries resolve the unit's loadout in place (RulesEngine._ensure_loadout_resolved):
  // they get a copy of the unit, so rendering never writes to the host's state.
  const board = (): State => ({ ...state, units: { ...state.units, [unitId]: cloneValue(state.units?.[unitId]) } });
  let ranged: { [modelId: string]: string[] };
  let melee: { [modelKey: string]: unknown[] };
  try {
    ranged = getUnitWeapons(unitId, board(), loadout);
    melee = getUnitMeleeWeapons(unitId, board(), loadout);
  } catch {
    return null;
  }
  const alive = new Set(((state.units?.[unitId]?.models ?? []) as Dict[]).filter((m) => m.alive !== false).map((m) => String(m.id)));
  const counts = new Map<string, number>();
  // RulesEngine._generate_weapon_id (with and without the type suffix, as get_weapon_profile matches).
  const idOf = (w: Dict): string[] => [generateWeaponId(weaponName(w), String(w.type ?? '')), generateWeaponId(weaponName(w))];
  for (const w of weapons) {
    let n = 0;
    if (String(w.type ?? '').toLowerCase() === 'melee') {
      // get_unit_melee_weapons: "m<index>" -> weapon names, alive models only.
      for (const list of Object.values(melee)) if (list.some((x) => String(x) === weaponName(w))) n++;
    } else {
      const ids = idOf(w);
      for (const [mid, list] of Object.entries(ranged)) if (alive.has(mid) && list.some((x) => ids.includes(x.split('__fd')[0]))) n++;
    }
    counts.set(weaponName(w) + '|' + String(w.type ?? ''), n);
  }
  return counts;
}

/**
 * Main.gd:9447-9456 (LV-3): the EFFECTIVE invulnerable save. RulesEngine uses the better of the datasheet
 * value and an effect-granted one (flags.effect_invuln: DREAD POWER, Waaagh!, Da Boss Iz Watchin' …), so the
 * card shows that one with its source (Godot's "Inv:5++ (Waaagh!)"), else the datasheet's.
 */
function effectiveInvuln(u: Dict, stats: Dict): { value: string | null; source: string | null } {
  const inv = Math.trunc(Number(stats.invuln ?? stats.invulnerable_save ?? 0)) || 0;
  const flags: Dict = isDict(u.flags) ? u.flags : {};
  const eff = Math.trunc(Number(flags.effect_invuln ?? 0)) || 0;
  if (eff > 0 && (inv === 0 || eff < inv)) {
    const src = String(flags.effect_invuln_source ?? '');
    return { value: `${eff}++`, source: src !== '' ? src : 'effect' };
  }
  return { value: inv > 0 ? `${inv}++` : null, source: null };
}

export function unitCardView(model: UiModel, unitId: string | null | undefined): UnitCardView {
  const state = model.state;
  const id = String(unitId ?? '');
  const u: Dict = state?.units?.[id] ?? {};
  const meta: Dict = isDict(u.meta) ? u.meta : {};
  const flags: Dict = isDict(u.flags) ? u.flags : {};
  const stats: Dict = isDict(meta.stats) ? meta.stats : {};
  const owner = Number(u.owner ?? 0);
  const models: ModelRow[] = ((u.models ?? []) as Dict[]).map((m) => {
    const max = Number(m.wounds ?? stats.wounds ?? 1);
    const alive = m.alive !== false;
    return { id: String(m.id ?? ''), alive, wounds: alive ? Number(m.current_wounds ?? max) : 0, maxWounds: max };
  });
  const chips: UnitCardView['chips'] = [];
  for (const [flag, label, tone] of FLAG_CHIPS) if (flags[flag] === true) chips.push({ key: flag, label, tone });
  let engaged = false;
  try {
    engaged = Object.keys(u).length > 0 && Number(u.status ?? 0) !== 0 && isUnitEngaged(id, state);
  } catch {
    engaged = flags.in_engagement === true;
  }
  if (engaged) chips.unshift({ key: 'engaged', label: 'Engaged', tone: 'bad' });
  // GODOT DEFECT Y5-UI-1: the Godot-faithful profile shows Godot's readout (no "+1 to Hit" / "+1 to Wound" ...)
  const faithful = model.ctx?.settings !== undefined ? godotDefect(model.ctx, 'Y5-UI-1') : false;
  const effects = effectTags(flags, faithful);
  if (effects.length > 0) chips.push({ key: 'effects', label: `▸ ${effects.join(', ')}`, tone: 'info' });
  if (u.embarked_in) chips.push({ key: 'embarked', label: `Embarked in ${unitLabel(state, String(u.embarked_in))}`, tone: 'info' });
  const rawWeapons = ((meta.weapons ?? []) as Dict[]).filter(isDict);
  const carriers = carriersByName(id, state, (model.ctx?.data as Dict | undefined)?.loadout as LoadoutContext | undefined, rawWeapons);
  const weapons: WeaponRow[] = rawWeapons.map((w) => {
    const melee = String(w.type ?? '').toLowerCase() === 'melee';
    return {
      name: weaponName(w),
      type: melee ? 'Melee' : 'Ranged',
      range: melee ? 'Melee' : `${num(w.range)}"`,
      attacks: String(w.attacks ?? '–'),
      skill: `${String((melee ? w.weapon_skill : w.ballistic_skill) ?? '–')}+`,
      strength: String(w.strength ?? '–'),
      ap: String(w.ap ?? '0'),
      damage: String(w.damage ?? '–'),
      rules: String(w.special_rules ?? ''),
      carriers: carriers === null ? null : (carriers.get(weaponName(w) + '|' + String(w.type ?? '')) ?? 0),
    };
  });
  const ad: Dict = isDict(u.attachment_data) ? u.attachment_data : {};
  const attached = ((ad.attached_characters ?? []) as unknown[]).map((c) => ({ id: String(c), name: unitLabel(state, String(c)) }));
  const statusIdx = Number(u.status ?? 0);
  const alive = models.filter((m) => m.alive);
  return {
    unitId: id,
    found: Object.keys(u).length > 0,
    name: unitLabel(state, id),
    datasheet: String(meta.name ?? ''),
    owner,
    mine: owner === model.viewer,
    status: UNIT_STATUS_NAMES[statusIdx] ?? String(u.status ?? ''),
    chips,
    stats: STATS.map(([key, label]) => ({ key, label, value: key === 'move' ? `${num(stats[key])}"` : key === 'save' ? `${num(stats[key])}+` : num(stats[key]) })),
    invuln: effectiveInvuln(u, stats).value,
    invulnSource: effectiveInvuln(u, stats).source,
    models,
    aliveModels: alive.length,
    woundsLeft: alive.reduce((n, m) => n + m.wounds, 0),
    woundsMax: models.reduce((n, m) => n + m.maxWounds, 0),
    weapons,
    abilities: ((meta.abilities ?? []) as Dict[]).filter(isDict).map((a) => ({ name: String(a.name ?? ''), type: String(a.type ?? ''), description: String(a.description ?? '') })),
    keywords: ((meta.keywords ?? []) as unknown[]).map(String),
    attached,
    attachedTo: u.attached_to ? { id: String(u.attached_to), name: unitLabel(state, String(u.attached_to)) } : null,
    enhancements: ((meta.enhancements ?? []) as unknown[]).map((e) => (isDict(e) ? String(e.name ?? '') : String(e))).filter((x) => x !== ''),
    points: meta.points === undefined ? '' : num(meta.points),
    warlord: meta.is_warlord === true,
    carrying: transportContents(state, u),
  };
}

/** Main._get_transport_contents_lines + show_unit_card: what a transport carries (shared with the deployment list's sub-rows). */
export function transportContentsLines(state: State, u: Dict): string[] {
  if (!isDict(u.transport_data)) return [];
  return ((u.transport_data.embarked_units ?? []) as unknown[]).flatMap((e) => {
    const eu = state.units?.[String(e)] as Dict | undefined;
    if (!isDict(eu) || Object.keys(eu).length === 0) return [];
    const n = ((eu.models ?? []) as unknown[]).length;
    return [`${String(eu.meta?.name ?? e)} (${n} ${n === 1 ? 'model' : 'models'})`];
  });
}

function transportContents(state: State, u: Dict): string | null {
  if (!isDict(u.transport_data)) return null;
  const lines = transportContentsLines(state, u);
  return lines.length > 0 ? `Carrying:\n  • ${lines.join('\n  • ')}` : 'Carrying: (empty)';
}

function weaponTable(rows: readonly WeaponRow[], type: 'Ranged' | 'Melee'): string {
  const list = rows.filter((w) => w.type === type);
  if (list.length === 0) return '';
  const skill = type === 'Melee' ? 'WS' : 'BS';
  const body = list
    .map(
      (w) => `<tr><th scope="row">${esc(w.name)}${w.carriers !== null ? ` <span class="uk-muted">×${w.carriers}</span>` : ''}${w.rules ? `<div class="uk-tiny uk-muted">${esc(w.rules)}</div>` : ''}</th><td>${esc(w.range)}</td><td>${esc(w.attacks)}</td><td>${esc(w.skill)}</td><td>${esc(w.strength)}</td><td>${esc(w.ap)}</td><td>${esc(w.damage)}</td></tr>`,
    )
    .join('');
  return `<table class="uk-table uk-weapons" data-uk-weapons="${type.toLowerCase()}"><caption>${type} weapons</caption><thead><tr><th scope="col">Weapon</th><th scope="col">Range</th><th scope="col">A</th><th scope="col">${skill}</th><th scope="col">S</th><th scope="col">AP</th><th scope="col">D</th></tr></thead><tbody>${body}</tbody></table>`;
}

export function unitCardHtml(v: UnitCardView, opts: { datasheet?: boolean } = {}): string {
  if (!v.found) return `<div class="uk-empty">${v.unitId ? `Unit ${esc(v.unitId)} not found` : 'Select a unit'}</div>`;
  const chips = v.chips.map((c) => `<span class="uk-chip uk-${c.tone}" data-uk-chip="${esc(c.key)}">${esc(c.label)}</span>`).join('');
  const pips = v.models
    .map((m) => `<span class="uk-pip${m.alive ? '' : ' uk-dead'}" title="${esc(m.id)}: ${m.wounds}/${m.maxWounds}"><span class="uk-pip-fill" style="width:${m.maxWounds > 0 ? Math.round((100 * m.wounds) / m.maxWounds) : 0}%"></span></span>`)
    .join('');
  const head = `<header class="uk-card-head uk-p${v.owner}">
<div class="uk-title"><span class="uk-name" data-uk-unit="${esc(v.unitId)}">${esc(v.name)}</span>${v.warlord ? ' <span class="uk-chip uk-info">Warlord</span>' : ''}</div>
<div class="uk-sub">${esc(v.datasheet)} · Player ${v.owner}${v.mine ? ' (you)' : ''} · ${esc(v.status)}${v.points ? ` · ${esc(v.points)} pts` : ''}</div>
</header>`;
  const life = `<div class="uk-life"><span class="uk-models">${v.aliveModels}/${v.models.length} models · ${v.woundsLeft}/${v.woundsMax} W</span><div class="uk-pips">${pips}</div></div>`;
  const stats = `<dl class="uk-stats">${v.stats.map((s) => `<div class="uk-stat" data-uk-stat="${s.key}"><dt>${esc(s.label)}</dt><dd>${esc(s.value)}</dd></div>`).join('')}${v.invuln ? `<div class="uk-stat" data-uk-stat="invuln"${v.invulnSource ? ` title="${esc(`${v.invuln} (${v.invulnSource})`)}"` : ''}><dt>Inv</dt><dd>${esc(v.invuln)}${v.invulnSource ? `<small class="uk-stat-src">${esc(v.invulnSource)}</small>` : ''}</dd></div>` : ''}</dl>`;
  const links = [
    v.attachedTo ? `<div class="uk-tiny">Attached to <a href="#" data-uk-unit="${esc(v.attachedTo.id)}">${esc(v.attachedTo.name)}</a></div>` : '',
    v.attached.length ? `<div class="uk-tiny">Leaders: ${v.attached.map((a) => `<a href="#" data-uk-unit="${esc(a.id)}">${esc(a.name)}</a>`).join(', ')}</div>` : '',
  ].join('');
  const carrying = v.carrying !== null ? `<div class="uk-tiny uk-carrying" data-uk-carrying style="white-space:pre-wrap">${esc(v.carrying)}</div>` : '';
  const toggle = `<button type="button" class="uk-btn uk-link" data-uk-toggle="uk-open">${opts.datasheet ? 'Hide datasheet' : 'Datasheet'}</button>`;
  if (!opts.datasheet) return `${head}<div class="uk-chips">${chips}</div>${life}${stats}${links}${carrying}${toggle}`;
  const abilities = v.abilities.length
    ? `<section class="uk-abilities"><h4>Abilities</h4>${v.abilities.map((a) => `<details><summary>${esc(a.name)}${a.type ? ` <span class="uk-muted uk-tiny">${esc(a.type)}</span>` : ''}</summary><p>${esc(a.description)}</p></details>`).join('')}</section>`
    : '';
  const enh = v.enhancements.length ? `<div class="uk-tiny">Enhancements: ${v.enhancements.map(esc).join(', ')}</div>` : '';
  return `${head}<div class="uk-chips">${chips}</div>${life}${stats}${links}${carrying}${toggle}
<div class="uk-datasheet">${weaponTable(v.weapons, 'Ranged')}${weaponTable(v.weapons, 'Melee')}${abilities}${enh}
<section class="uk-keywords"><h4>Keywords</h4><p>${v.keywords.map(esc).join(', ')}</p></section></div>`;
}

/** The unit card; its "Datasheet" toggle expands it in place (the datasheet modal on phones, via CSS). */
export function mountUnitCard(host: HTMLElement, model: UiModel, events: UiEvents = {}, opts: { unitId?: string } = {}): Panel {
  let datasheet = false;
  const p = mountPanel(
    host,
    'uk-unit-card',
    (m) => unitCardView(m, opts.unitId ?? m.selectedUnitId),
    (v) => ({ html: unitCardHtml(v, { datasheet }), actions: [] }),
    model,
    events,
  );
  let last = model;
  // The datasheet toggle re-renders with the expanded tables (mountPanel toggles the class first).
  p.el.addEventListener('click', (e) => {
    const t = e.target as HTMLElement | null;
    if (t?.closest?.('[data-uk-toggle="uk-open"]')) {
      datasheet = p.el.classList.contains('uk-open');
      p.update(last);
    }
  });
  return {
    el: p.el,
    update(m) {
      last = m;
      p.update(m);
    },
    destroy: p.destroy,
  };
}
