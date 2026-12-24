// Godot's MainMenu on Node (scripts/MainMenu.gd + ArmyListManager.gd), for the scenarios that start on the menu
// (no fixture): ScenarioRunner leaves the MainMenu scene up with GameState's default state, and the scenario reads /
// changes the menu's dropdowns, then clicks Start (MainMenu._on_start_button_pressed ->
// _initialize_game_with_config). This model keeps the dropdowns and their cascades:
//   - army_options: ArmyListManager.get_selectable_armies (bundled res://armies, the data/army_allowlist.json
//     "shown" list unless show_all_armies, never tutorial_*), name = _format_army_name, display "<name> — <pts>pts",
//     sorted by name (_sort_army_options, alphabetical); defaults recon_stomps / custodes_lions
//     (_set_default_army_selections);
//   - Force Dispositions: _refresh_disposition_options (ArmyDetachments11e allowed / declared, the engine's
//     allowedDispositionsFor / declaredDisposition) -> _on_disposition_changed -> _refresh_matchup_terrain_options;
//   - terrain_options: the matchup's official 11e layouts (derived displays: TerrainManager.get_layouts_for_matchup),
//     default the first; _on_terrain_layout_selected -> _apply_layout_deployment_default (gw-11e layouts: the
//     layout's first recommended deployment);
//   - deployment default search_and_destroy, mission 0 (take_and_hold), P1 Human, P2 AI (_setup_dropdowns).
// Start returns MainMenu's config dictionary; startState builds the game with @w40k/board/setup buildNewGame
// (Main._initialize_game_with_config) and stores that config as meta.game_config, as MainMenu does.
// The scripts reach the model as HostObjects (the harness's GDScript interpreter): `main` / tree.current_scene and
// ArmyListManager. A member the model does not keep throws UnsupportedScript (the scenario stops there).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { engineDataFromJson, ENGINE_DATA_FILES } from '@w40k/engine/engine-context';
import { allowedDispositionsFor, declaredDisposition, loadArmyListDetailed } from '@w40k/engine/data';
import { createEngineContext } from '@w40k/engine/engine-context';
import { defaultState, setupQueries } from '@w40k/engine/phases/setup';
import { buildNewGame } from '@w40k/board/setup';
import type { SetupTables } from '@w40k/board/setup';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON
type Dict = { [key: string]: any };

/** PrimaryMissionData11e.DISPOSITIONS (the disposition dropdowns' item order). */
export const DISPOSITIONS = ['take_and_hold', 'priority_assets', 'purge_the_foe', 'reconnaissance', 'disruption'] as const;
export const MISSION_OPTIONS = [
  { id: 'take_and_hold', name: 'Take and Hold' }, { id: 'supply_drop', name: 'Supply Drop' }, { id: 'purge_the_foe', name: 'Purge the Foe' },
  { id: 'linchpin', name: 'Linchpin' }, { id: 'sites_of_power', name: 'Sites of Power' }, { id: 'scorched_earth', name: 'Scorched Earth' },
  { id: 'the_ritual', name: 'The Ritual' }, { id: 'terraform', name: 'Terraform' }, { id: 'hidden_supplies', name: 'Hidden Supplies' },
];
export const DEPLOYMENT_OPTIONS = [
  { id: 'hammer_anvil', name: 'Hammer and Anvil' }, { id: 'dawn_of_war', name: 'Dawn of War' }, { id: 'search_and_destroy', name: 'Search and Destroy' },
  { id: 'sweeping_engagement', name: 'Sweeping Engagement' }, { id: 'crucible_of_battle', name: 'Crucible of Battle' }, { id: 'tipping_point', name: 'Tipping Point' },
];
const MENU_SCRIPT = 'res://scripts/MainMenu.gd';
const ARMY = 'ScrollContainer/MenuContainer/ArmySection';

export class UnsupportedMenuScript extends Error {}
const unsupported = (what: string): never => {
  throw new UnsupportedMenuScript(`MainMenu emulation: ${what}`);
};

let tablesCache: SetupTables | undefined;
/** The engine's data tables (as the app / plan-sim-start load them). */
export function setupTables(repo: string): SetupTables {
  if (tablesCache) return tablesCache;
  const gen = join(repo, 'web', 'packages', 'engine', 'src', 'data', 'generated');
  const files: Dict = {};
  for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(join(gen, f), 'utf8'));
  return (tablesCache = { ...engineDataFromJson(files as never), armyTables: JSON.parse(readFileSync(join(gen, 'army-40kdc.json'), 'utf8')) } as SetupTables);
}

/** MainMenu._format_army_name. */
export function formatArmyName(id: string): string {
  return id.split('_').filter((w) => w !== '').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

/** A Godot OptionButton: items, selected, select(i), item_selected.emit(i) (the menu's handler), get_item_text. */
class Dropdown {
  readonly __host: string;
  items: string[] = [];
  selected = 0;
  disabled = new Set<number>();
  private readonly onSelected: (i: number) => void;
  constructor(name: string, onSelected: (i: number) => void = () => {}) {
    this.__host = name;
    this.onSelected = onSelected;
  }
  getMember(n: string): unknown {
    if (n === 'selected') return this.selected;
    if (n === 'item_count') return this.items.length;
    if (n === 'item_selected') return { __host: `${this.__host}.item_selected`, getMember: (m: string) => unsupported(`${this.__host}.item_selected.${m}`), callMethod: (m: string, a: unknown[]) => (m === 'emit' ? this.onSelected(Number(a[0])) : unsupported(`${this.__host}.item_selected.${m}()`)) };
    if (n === 'visible') return true;
    return unsupported(`${this.__host}.${n}`);
  }
  setMember(n: string, v: unknown): void {
    if (n === 'selected') this.selected = Number(v);
    else unsupported(`${this.__host}.${n} =`);
  }
  callMethod(n: string, a: unknown[]): unknown {
    switch (n) {
      case 'select': this.selected = Number(a[0]); return null;
      case 'get_item_text': return this.items[Number(a[0])] ?? '';
      case 'get_selected_id': return this.selected;
      case 'is_item_disabled': return this.disabled.has(Number(a[0]));
      case 'emit_signal': if (String(a[0]) === 'item_selected') { this.onSelected(Number(a[1])); return null; } break;
    }
    return unsupported(`${this.__host}.${n}()`);
  }
}

export interface MenuConfig { [k: string]: unknown }

/** The MainMenu scene (what `main` / tree.current_scene is while no game runs). */
export class MainMenuModel {
  readonly __host = 'MainMenu';
  readonly repo: string;
  readonly tables: SetupTables;
  army_options: Array<{ id: string; name: string; display: string; points: number }> = [];
  terrain_options: Array<{ id: string; name: string }> = [];
  readonly mission_options = MISSION_OPTIONS;
  readonly deployment_options = DEPLOYMENT_OPTIONS;
  readonly player1_dropdown: Dropdown;
  readonly player2_dropdown: Dropdown;
  readonly player1_type_dropdown = new Dropdown('Player1TypeDropdown');
  readonly player2_type_dropdown = new Dropdown('Player2TypeDropdown');
  readonly p1_disposition_dropdown: Dropdown;
  readonly p2_disposition_dropdown: Dropdown;
  readonly terrain_dropdown: Dropdown;
  readonly mission_dropdown = new Dropdown('MissionDropdown');
  readonly deployment_dropdown = new Dropdown('DeploymentDropdown');
  show_all_armies = false;
  private dispositionArmy: { [p: number]: string } = { 1: '', 2: '' };
  /** Whether Start was pressed (the scene is Main from then on). */
  started: MenuConfig | null = null;

  constructor(repo: string) {
    this.repo = repo;
    this.tables = setupTables(repo);
    this.player1_dropdown = new Dropdown('Player1Dropdown', () => this.refreshDisposition(1));
    this.player2_dropdown = new Dropdown('Player2Dropdown', () => this.refreshDisposition(2));
    this.p1_disposition_dropdown = new Dropdown('P1DispositionDropdown', () => this.refreshTerrain(true));
    this.p2_disposition_dropdown = new Dropdown('P2DispositionDropdown', () => this.refreshTerrain(true));
    this.terrain_dropdown = new Dropdown('TerrainDropdown', () => this.applyLayoutDeployment());
    for (const d of [this.p1_disposition_dropdown, this.p2_disposition_dropdown]) d.items = DISPOSITIONS.map((x) => x);
    this.mission_dropdown.items = MISSION_OPTIONS.map((m) => m.name);
    this.deployment_dropdown.items = DEPLOYMENT_OPTIONS.map((m) => m.name);
    this.player1_type_dropdown.items = ['Human', 'AI'];
    this.player2_type_dropdown.items = ['Human', 'AI'];
    // MainMenu._ready: _setup_dropdowns (P1 Human, P2 AI), armies, then the defaults
    this.player1_type_dropdown.selected = 0;
    this.player2_type_dropdown.selected = 1;
    this.loadArmies();
    this.mission_dropdown.selected = 0;
    this.deployment_dropdown.selected = DEPLOYMENT_OPTIONS.findIndex((d) => d.id === 'search_and_destroy');
    this.refreshTerrain(false);
    this.setDefaultArmies();
    this.refreshDisposition(1);
    this.refreshDisposition(2);
  }

  // ── ArmyListManager ────────────────────────────────────────────────

  /** ArmyListManager.available_armies (res://armies; user:// armies of a clean install: none). */
  availableArmies(): string[] {
    const dir = join(this.repo, '40k', 'armies');
    return readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
  }

  allowlist(): string[] {
    const p = join(this.repo, '40k', 'data', 'army_allowlist.json');
    if (!existsSync(p)) return [];
    const d = JSON.parse(readFileSync(p, 'utf8')) as Dict;
    return Array.isArray(d.shown) ? d.shown.map(String) : [];
  }

  /** ArmyListManager.get_selectable_armies. */
  selectableArmies(): string[] {
    const allow = this.allowlist();
    return this.availableArmies().filter((a) => !a.startsWith('tutorial_') && (this.show_all_armies || allow.length === 0 || allow.includes(a)));
  }

  armyRaw(id: string): Dict {
    const p = join(this.repo, '40k', 'armies', `${id}.json`);
    return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as Dict) : {};
  }

  armyText(id: string): string {
    return readFileSync(join(this.repo, '40k', 'armies', `${id}.json`), 'utf8');
  }

  /** MainMenu._load_available_armies + _sort_army_options + _populate_army_dropdowns. */
  loadArmies(): void {
    this.army_options = this.selectableArmies().map((id) => {
      const points = Number(this.armyRaw(id)?.faction?.points ?? 0);
      const name = formatArmyName(id);
      return { id, name, points, display: points > 0 ? `${name} — ${points}pts` : name };
    }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const d of [this.player1_dropdown, this.player2_dropdown]) d.items = this.army_options.map((o) => o.display);
  }

  /** MainMenu._set_default_army_selections. */
  setDefaultArmies(): void {
    let p1 = 0;
    let p2 = Math.min(1, this.army_options.length - 1);
    this.army_options.forEach((o, i) => {
      if (o.id === 'recon_stomps') p1 = i;
      if (o.id === 'custodes_lions') p2 = i;
    });
    this.player1_dropdown.selected = p1;
    this.player2_dropdown.selected = p2;
  }

  // ── cascades ───────────────────────────────────────────────────────

  private disposition(p: number): string {
    const d = p === 1 ? this.p1_disposition_dropdown : this.p2_disposition_dropdown;
    return d.selected >= 0 && d.selected < DISPOSITIONS.length ? DISPOSITIONS[d.selected] : 'take_and_hold';
  }

  /** MainMenu._refresh_disposition_options. */
  refreshDisposition(p: number): void {
    const army = p === 1 ? this.player1_dropdown : this.player2_dropdown;
    const dd = p === 1 ? this.p1_disposition_dropdown : this.p2_disposition_dropdown;
    const id = army.selected >= 0 && army.selected < this.army_options.length ? this.army_options[army.selected].id : '';
    const raw = id ? this.armyRaw(id) : {};
    const names: string[] = (raw?.faction?.detachments as string[] | undefined) ?? (raw?.faction?.detachment ? [String(raw.faction.detachment)] : []);
    const allowed = names.length ? allowedDispositionsFor(this.tables.armyTables, names) : [];
    const declared = declaredDisposition(raw);
    dd.disabled = new Set(DISPOSITIONS.map((x, i) => (allowed.length && !allowed.includes(x) ? i : -1)).filter((i) => i >= 0));
    const current = this.disposition(p);
    let target = current;
    const changed = this.dispositionArmy[p] !== id;
    this.dispositionArmy[p] = id;
    if (changed && declared !== '' && (allowed.length === 0 || allowed.includes(declared))) target = declared;
    else if (allowed.length && !allowed.includes(current)) target = allowed.includes(declared) ? declared : allowed[0];
    if (target !== current) {
      const i = (DISPOSITIONS as readonly string[]).indexOf(target);
      if (i >= 0) {
        dd.selected = i;
        this.refreshTerrain(true);
      }
    }
  }

  /** MainMenu._refresh_matchup_terrain_options (derived displays: the matchup's official layouts only). */
  refreshTerrain(selectOfficial: boolean): void {
    const T = this.tables.terrainLayouts as unknown as { getLayoutsForMatchup(a: string, b: string): Dict[]; getLayoutMetadata(id: string): Dict; getAllLayoutIds(): string[] };
    const matchup = T.getLayoutsForMatchup(this.disposition(1), this.disposition(2));
    const prev = this.terrain_dropdown.selected >= 0 && this.terrain_dropdown.selected < this.terrain_options.length ? this.terrain_options[this.terrain_dropdown.selected].id : '';
    this.terrain_options = matchup.length
      ? matchup.map((m) => ({ id: String(m.id ?? ''), name: String(m.name ?? m.id ?? '') }))
      : T.getAllLayoutIds().map((id) => ({ id, name: `11e: ${String(T.getLayoutMetadata(id)?.name ?? id)}` }));
    this.terrain_dropdown.items = this.terrain_options.map((o) => o.name);
    let target = prev;
    const find = (id: string): number => Math.max(0, this.terrain_options.findIndex((o) => o.id === id));
    if (matchup.length > 0 && find(prev) === 0 && (this.terrain_options.length === 0 || this.terrain_options[0].id !== prev)) target = String(matchup[0].id ?? prev);
    this.terrain_dropdown.selected = find(target);
    void selectOfficial; // derived displays (11e): the variant default and the deployment follow on every refresh
    this.applyLayoutDeployment();
  }

  /** MainMenu._apply_layout_deployment_default. */
  applyLayoutDeployment(): void {
    const i = this.terrain_dropdown.selected;
    if (i < 0 || i >= this.terrain_options.length) return;
    const meta = (this.tables.terrainLayouts as unknown as { getLayoutMetadata(id: string): Dict }).getLayoutMetadata(this.terrain_options[i].id) ?? {};
    if (String(meta.source ?? '') !== 'gw-11e') return;
    const recs = (meta.recommended_deployments ?? []) as string[];
    if (!recs.length) return;
    const idx = DEPLOYMENT_OPTIONS.findIndex((d) => d.id === String(recs[0]));
    if (idx >= 0) this.deployment_dropdown.selected = idx;
  }

  // ── Start ──────────────────────────────────────────────────────────

  /** MainMenu._on_start_button_pressed's config (no cloud armies, no fixed secondaries). */
  config(): MenuConfig {
    const opt = <T extends { id: string }>(a: readonly T[], i: number): string => a[i]?.id ?? '';
    return {
      terrain: opt(this.terrain_options, this.terrain_dropdown.selected),
      mission: opt(MISSION_OPTIONS, this.mission_dropdown.selected),
      deployment: opt(DEPLOYMENT_OPTIONS, this.deployment_dropdown.selected),
      player1_army: opt(this.army_options, this.player1_dropdown.selected),
      player2_army: opt(this.army_options, this.player2_dropdown.selected),
      player1_type: this.player1_type_dropdown.selected === 1 ? 'AI' : 'HUMAN',
      player2_type: this.player2_type_dropdown.selected === 1 ? 'AI' : 'HUMAN',
      ai_speed: 1,
      player1_secondary_mode: 'tactical', player2_secondary_mode: 'tactical',
      player1_fixed_missions: [], player2_fixed_missions: [],
      player1_disposition: this.disposition(1), player2_disposition: this.disposition(2),
      player1_name: '', player2_name: '',
      player1_plan: '', player2_plan: '',
    };
  }

  /** Start: Main._initialize_game_with_config with this menu's config (buildNewGame), seed = the scenario's. */
  startState(seed: number): { state: Dict; config: MenuConfig; problems: string[] } {
    const c = this.config();
    const g = buildNewGame(this.tables, {
      armies: { 1: { name: String(c.player1_army), text: this.armyText(String(c.player1_army)) }, 2: { name: String(c.player2_army), text: this.armyText(String(c.player2_army)) } },
      dispositions: { 1: String(c.player1_disposition), 2: String(c.player2_disposition) },
      deployment: String(c.deployment), terrain: String(c.terrain), mission: String(c.mission), seed,
      playerTypes: { 1: c.player1_type as 'HUMAN' | 'AI', 2: c.player2_type as 'HUMAN' | 'AI' },
    });
    g.state.meta.game_config = structuredClone(c);
    g.state.meta.from_menu = true;
    this.started = c;
    return { state: g.state, config: c, problems: g.problems };
  }

  // ── HostObject (`main`, tree.current_scene) ────────────────────────

  getMember(n: string): unknown {
    switch (n) {
      case 'name': return 'MainMenu';
      case 'army_options': return this.army_options;
      case 'terrain_options': return this.terrain_options;
      case 'mission_options': return this.mission_options;
      case 'deployment_options': return this.deployment_options;
      case 'player1_dropdown': return this.player1_dropdown;
      case 'player2_dropdown': return this.player2_dropdown;
      case 'player1_type_dropdown': return this.player1_type_dropdown;
      case 'player2_type_dropdown': return this.player2_type_dropdown;
      case 'p1_disposition_dropdown': return this.p1_disposition_dropdown;
      case 'p2_disposition_dropdown': return this.p2_disposition_dropdown;
      case 'terrain_dropdown': return this.terrain_dropdown;
      case 'mission_dropdown': return this.mission_dropdown;
      case 'deployment_dropdown': return this.deployment_dropdown;
    }
    return unsupported(`main.${n}`);
  }

  callMethod(n: string, a: unknown[]): unknown {
    switch (n) {
      case 'get_script': return { __host: 'Script', getMember: (m: string) => (m === 'resource_path' ? MENU_SCRIPT : unsupported(`get_script().${m}`)) };
      case 'available_armies_ids': return this.army_options.map((o) => o.id);
      case 'get_node': case 'get_node_or_null': return this.node(String(a[0]), n === 'get_node_or_null');
      case '_load_available_armies': this.loadArmies(); return null;
      case '_populate_army_dropdowns': for (const d of [this.player1_dropdown, this.player2_dropdown]) d.items = this.army_options.map((o) => o.display); return null;
      case '_set_default_army_selections': this.setDefaultArmies(); return null;
      case '_on_player1_army_changed': this.refreshDisposition(1); return null;
      case '_on_player2_army_changed': this.refreshDisposition(2); return null;
    }
    return unsupported(`main.${n}()`);
  }

  /** The node paths the scenarios read (ScrollContainer/MenuContainer/...). */
  private node(path: string, orNull: boolean): unknown {
    const p = path.replace(/^\/root\/MainMenu\//, '');
    const map: { [k: string]: unknown } = {
      [`${ARMY}/Player1Container/Player1Dropdown`]: this.player1_dropdown,
      [`${ARMY}/Player2Container/Player2Dropdown`]: this.player2_dropdown,
      ScrollContainer: { __host: 'ScrollContainer', getMember: (m: string) => unsupported(`ScrollContainer.${m}`), callMethod: (m: string) => (m === 'ensure_control_visible' ? null : unsupported(`ScrollContainer.${m}()`)) },
      'ScrollContainer/MenuContainer/ButtonSection/StartButton': { __host: 'StartButton', getMember: (m: string) => (m === 'visible' ? true : m === 'disabled' ? false : unsupported(`StartButton.${m}`)), callMethod: (m: string) => unsupported(`StartButton.${m}()`) },
    };
    if (p in map) return map[p];
    return orNull ? null : unsupported(`main.get_node("${path}")`);
  }
}

/** ArmyListManager as the menu scripts reach it. */
export function armyListManagerHost(menu: MainMenuModel): Dict {
  return {
    __host: 'ArmyListManager',
    getMember: (n: string) => (n === 'show_all_armies' ? menu.show_all_armies : n === 'army_allowlist' ? menu.allowlist() : unsupported(`ArmyListManager.${n}`)),
    setMember: (n: string, v: unknown) => (n === 'show_all_armies' ? void (menu.show_all_armies = Boolean(v)) : unsupported(`ArmyListManager.${n} =`)),
    callMethod: (n: string, a: unknown[]) => {
      if (n === 'get_available_armies') return menu.availableArmies();
      if (n === 'get_selectable_armies') return menu.selectableArmies();
      // is_army_selectable: never tutorial_*; show_all_armies; a bundled army only when the allowlist is empty or lists it
      if (n === 'is_army_selectable') {
        const id = String(a[0]);
        if (id.startsWith('tutorial_')) return false;
        if (menu.show_all_armies) return true;
        const allow = menu.allowlist();
        return !menu.availableArmies().includes(id) || allow.length === 0 || allow.includes(id);
      }
      // load_army_list(name, player): the army dictionary (units with the player's owner), {} when it does not load
      if (n === 'load_army_list') {
        const name = String(a[0]);
        if (!menu.availableArmies().includes(name)) return {};
        const r = loadArmyListDetailed(menu.armyText(name), Number(a[1] ?? 1), { tables: menu.tables.armyTables }, name);
        return r.error ? {} : r.army;
      }
      return unsupported(`ArmyListManager.${n}()`);
    },
  };
}

/**
 * GameState while the menu is up: GameState._ready's initialize_default_state("hammer_anvil") (the engine's
 * defaultState), with the queries the menu-time scripts make (a scratch engine context over the current state).
 */
export function menuGameStateHost(menu: MainMenuModel): Dict {
  const g = { state: defaultState(menu.tables.deploymentZones as never, 'hammer_anvil') as Dict };
  const ctx = () => createEngineContext(menu.tables, { initialState: g.state });
  return {
    __host: 'GameState',
    getMember: (n: string) => (n === 'state' ? g.state : unsupported(`GameState.${n}`)),
    setMember: (n: string, v: unknown) => (n === 'state' ? void (g.state = v as Dict) : unsupported(`GameState.${n} =`)),
    callMethod: (n: string, a: unknown[]) => {
      switch (n) {
        case 'get_unit': return g.state.units?.[String(a[0])] ?? {};
        case 'unit_has_deep_strike': return setupQueries.unitHasDeepStrike(ctx(), g.state as never, String(a[0]));
        case 'get_active_player': return Number(g.state.meta?.active_player ?? 1);
      }
      return unsupported(`GameState.${n}()`);
    },
  };
}

/** GameState.is_unit_destroyed: no unit, no models, or every model dead. */
function unitDestroyed(u: Dict | undefined): boolean {
  const models = (u?.models ?? []) as Dict[];
  return u === undefined || models.length === 0 || models.every((m) => m?.alive === false);
}

/**
 * A Godot Control as the menu scripts build and walk it: children (add_child / get_children), metas (set_meta /
 * has_meta / get_meta), text / title, popup and free as no-ops. `set_script` with FormationsDeclarationDialog.gd makes
 * it that dialog: `setup(player)` builds its STRATEGIC RESERVES / DEEP STRIKE section as Godot's
 * _build_reserves_section does (FormationsDeclarationDialog.gd:464-562). Anything else a script asks of a node throws
 * UnsupportedMenuScript (the scenario stops there).
 */
export class GodotNode {
  readonly __host: string;
  readonly children: GodotNode[] = [];
  readonly metas = new Map<string, unknown>();
  text = '';
  title = '';
  script = '';
  private readonly menu: MainMenuModel | null;
  private readonly gameState: (() => Dict) | null;
  constructor(kind: string, menu: MainMenuModel | null = null, gameState: (() => Dict) | null = null) {
    this.__host = kind;
    this.menu = menu;
    this.gameState = gameState;
  }
  getMember(n: string): unknown {
    if (n === 'text') return this.text;
    if (n === 'title') return this.title;
    return unsupported(`${this.__host}.${n}`);
  }
  setMember(n: string, v: unknown): void {
    if (n === 'text') this.text = String(v);
    else if (n === 'title') this.title = String(v);
    else unsupported(`${this.__host}.${n} =`);
  }
  callMethod(n: string, a: unknown[]): unknown {
    switch (n) {
      case 'get_children': return [...this.children];
      case 'get_child_count': return this.children.length;
      case 'add_child': this.children.push(a[0] as GodotNode); return null;
      case 'set_meta': this.metas.set(String(a[0]), a[1]); return null;
      case 'has_meta': return this.metas.has(String(a[0]));
      // Object.get_meta: the default when missing (Godot logs an error and returns null without one)
      case 'get_meta': return this.metas.has(String(a[0])) ? this.metas.get(String(a[0])) : (a.length > 1 ? a[1] : null);
      case 'popup_centered': case 'popup': case 'show': case 'hide': case 'queue_free': return null;
      case 'set_script': this.script = String((a[0] as Dict | null)?.getMember?.('resource_path') ?? ''); return null;
      case 'setup':
        if (this.script === FORMATIONS_DIALOG) return this.formationsSetup(Number(a[0]));
        break;
    }
    return unsupported(`${this.__host}${this.script ? `(${this.script})` : ''}.${n}()`);
  }

  /** FormationsDeclarationDialog.setup(player) -> _build_ui: the reserves section (leader_attachments just cleared). */
  private formationsSetup(player: number): null {
    if (this.menu === null || this.gameState === null) return unsupported('FormationsDeclarationDialog without GameState');
    const state = this.gameState();
    const units = (state.units ?? {}) as Dict;
    const mine = Object.keys(units).filter((id) => Number(units[id]?.owner) === player && !unitDestroyed(units[id]));
    // the TRANSPORT EMBARKATION section also adds CheckBoxes with a unit_id meta: not modelled, so a script walking
    // the dialog would see a different tree than Godot's
    if (mine.some((id) => units[id]?.transport_data !== undefined)) return unsupported('FormationsDeclarationDialog TRANSPORT EMBARKATION section (not modelled)');
    const ctx = createEngineContext(this.menu.tables, { initialState: state });
    this.title = `Player ${player} — Declare Battle Formations`;
    const head = new GodotNode('Label');
    head.text = 'STRATEGIC RESERVES / DEEP STRIKE';
    head.metas.set('reserves_section', true);
    this.children.push(head);
    for (const id of mine) {
      const u = units[id] as Dict;
      if (u.transport_data !== undefined) continue;
      // no leader is attached yet (setup cleared leader_attachments): the combined unit is the unit alone, so
      // combined_has_ds = whole_unit_grant or all_models_have_ds = unit_has_deep_strike
      const ds = setupQueries.unitHasDeepStrike(ctx, state as never, id);
      const name = String(u.meta?.display_name ?? u.meta?.name ?? id);
      const cb = new GodotNode('CheckBox');
      cb.text = `${name} (${Math.trunc(Number(u.meta?.points ?? 0))} pts) — ${ds ? 'Deep Strike' : 'Strategic Reserves'}`;
      cb.metas.set('unit_id', id);
      cb.metas.set('unit_points', setupQueries.reservesPointsValue(ctx, state as never, u));
      cb.metas.set('attached_character_ids', []);
      cb.metas.set('reserve_type', ds ? 'deep_strike' : 'strategic_reserves');
      cb.metas.set('reserves_section', true);
      this.children.push(cb);
    }
    return null;
  }
}

const FORMATIONS_DIALOG = 'res://scripts/FormationsDeclarationDialog.gd';

/** The class names and builtins the menu scripts use to build UI: AcceptDialog / CheckBox / Label .new(), load(path). */
export function menuUiGlobals(menu: MainMenuModel, gameState: Dict): Dict {
  const state = (): Dict => gameState.getMember('state') as Dict;
  const cls = (kind: string): Dict => ({ __host: `${kind} (class)`, getMember: (m: string) => unsupported(`${kind}.${m}`), callMethod: (m: string) => (m === 'new' ? new GodotNode(kind, menu, state) : unsupported(`${kind}.${m}()`)) });
  return {
    AcceptDialog: cls('AcceptDialog'),
    CheckBox: cls('CheckBox'),
    Label: cls('Label'),
    load: (path: unknown) => ({ __host: 'Resource', getMember: (m: string) => (m === 'resource_path' ? String(path) : unsupported(`load("${String(path)}").${m}`)), callMethod: (m: string) => unsupported(`load("${String(path)}").${m}()`) }),
  };
}

/** The SceneTree the menu scripts see: current_scene = the menu, root = a Window they add dialogs to. */
export function menuTree(menu: MainMenuModel): Dict {
  const root = new GodotNode('Window');
  return { __host: 'SceneTree', getMember: (n: string) => (n === 'current_scene' ? menu : n === 'root' ? root : unsupported(`tree.${n}`)), callMethod: (n: string) => unsupported(`tree.${n}()`) };
}

/** Whether a step is MainMenu's Start (click_node on the StartButton). */
export const isStartClick = (s: Dict): boolean => s?.act === 'click_node' && /\/StartButton$/.test(String(s.node ?? '')) && /MainMenu/.test(String(s.node ?? ''));
