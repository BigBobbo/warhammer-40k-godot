// The AI plan tools' models, DOM-free (tested in node; the views are browser.ts / picker.ts):
//   PlanBrowserModel = dialogs/PlanBrowserDialog.gd (refresh, rows, selection, detail, rename,
//                      delete with a confirm, the status line), plus the web's import / export of
//                      a plan file (Godot's user://ai_plans/ is a folder the player copies files
//                      into; here the folder is localStorage, so the file moves through the browser);
//   planOptions      = MainMenu._refresh_plan_dropdowns (PM-7a): the per-AI-seat "AI Plan" picker.
import type { AiData } from '@w40k/ai/data';
import { USER_PLANS_DIR } from '@w40k/ai/plans/match';
import { deletePlan, importPlanText, listPlanEntries, planFileText, renamePlan } from '@w40k/ai/plans/store';
import type { PlanFiles, PlanListEntry } from '@w40k/ai/plans/store';

// ── the per-seat picker ───────────────────────────────────────────────

export interface PlanOption {
  /** "" = Auto, "none" = no plan, else the plan's path (MainMenu._selected_plan_value). */
  value: string;
  label: string;
}

/**
 * _refresh_plan_dropdowns for one seat: Auto, None, then every plan whose army_file is the seat's
 * army. A plan for another zone is offered but flagged "  [zone]"; an invalid one "  (invalid)".
 * A plan for another army is not offered at all (the AI would fall back to the formula on every unit).
 */
export function planOptions(entries: readonly PlanListEntry[], armyId: string, zoneId: string): PlanOption[] {
  const out: PlanOption[] = [{ value: '', label: 'Auto (best match)' }, { value: 'none', label: 'None (no plan)' }];
  for (const e of entries) {
    if (e.metadata.army_file !== armyId) continue;
    let label = e.name;
    const zone = e.metadata.deployment_zone_id;
    if (zone !== zoneId) label = `${label}  [${zone}]`;
    if (!e.metadata.valid) label = `${label}  (invalid)`;
    out.push({ value: e.path, label });
  }
  return out;
}

/** The previous selection when it is still offered, else Auto (dropdown.selected = idx if idx >= 0 else 0). */
export function keepSelection(options: readonly PlanOption[], previous: string): string {
  return options.some((o) => o.value === previous) ? previous : '';
}

// ── the AI Plans browser ──────────────────────────────────────────────

export interface BrowserRow {
  path: string;
  name: string;
  army: string;
  zone: string;
  layout: string;
  status: string;
  statusKind: 'ok' | 'warn' | 'invalid';
  source: 'yours' | 'shipped';
}

export interface BrowserDetail {
  description: string;
  /** "by <author> · <path>" (the grey line). */
  byline: string;
  errors: string[];
  warnings: string[];
}

export class PlanBrowserModel {
  readonly data: AiData;
  readonly files: PlanFiles;
  entries: PlanListEntry[] = [];
  selectedPath = '';
  status = '';
  /** The rename box's text (Godot's rename_edit): the selected user plan's name. */
  renameText = '';
  /** A delete waiting on its confirm (the ConfirmationDialog), or null. */
  pendingDelete: { path: string; text: string } | null = null;
  readonly log: (line: string) => void;

  constructor(data: AiData, files: PlanFiles, log: (line: string) => void = () => undefined) {
    this.data = data;
    this.files = files;
    this.log = log;
    this.refresh();
  }

  /** refresh(): re-list, keep the selection when it still exists, and the "N plan(s) — M of your own." status. */
  refresh(): void {
    const previously = this.selectedPath;
    this.entries = listPlanEntries(this.data, this.files);
    this.log(`PlanManager: Found ${this.entries.length} plan(s) on the search path`);
    this.selectedPath = '';
    this.renameText = '';
    if (previously !== '' && this.entryFor(previously) !== null) this.select(previously);
    this.status = `${this.entries.length} plan(s) — ${this.userPlanCount()} of your own.`;
  }

  userPlanCount(): number {
    return this.entries.filter((e) => e.source === 'user').length;
  }

  entryFor(path: string): PlanListEntry | null {
    return this.entries.find((e) => e.path === path) ?? null;
  }

  rows(): BrowserRow[] {
    return this.entries.map((e) => {
      const m = e.metadata;
      let status = 'OK';
      let statusKind: BrowserRow['statusKind'] = 'ok';
      if (!m.valid) {
        status = `${m.errors.length} problem(s)`;
        statusKind = 'invalid';
      } else if (m.warnings.length > 0) {
        status = `OK, ${m.warnings.length} note(s)`;
        statusKind = 'warn';
      }
      return { path: e.path, name: e.name, army: m.army_file, zone: m.deployment_zone_id, layout: m.terrain_layout_id !== '' ? m.terrain_layout_id : 'any', status, statusKind, source: e.source === 'user' ? 'yours' : 'shipped' };
    });
  }

  /** _on_row_selected: the detail, and rename / delete only for the player's own plans. */
  select(path: string): void {
    const entry = this.entryFor(path);
    if (entry === null) return;
    this.selectedPath = path;
    this.pendingDelete = null;
    const isUser = entry.source === 'user';
    this.renameText = isUser ? entry.name : '';
    this.status = isUser ? '' : `'${entry.name}' ships with the game — it can be used but not renamed or deleted.`;
  }

  get selected(): PlanListEntry | null {
    return this.selectedPath === '' ? null : this.entryFor(this.selectedPath);
  }

  /** rename_button / delete_button enabled. */
  canEdit(): boolean {
    return this.selected?.source === 'user';
  }

  /** _update_detail (null = "Pick a plan to see its details."). */
  detail(): BrowserDetail | null {
    const e = this.selected;
    if (e === null) return null;
    const m = e.metadata;
    return { description: m.description, byline: `${m.author !== '' ? `by ${m.author} · ` : ''}${e.path}`, errors: [...m.errors], warnings: [...m.warnings] };
  }

  /** _on_rename_pressed */
  rename(newName: string): boolean {
    if (this.selectedPath === '') {
      this.status = 'Pick a plan first.';
      return false;
    }
    const r = renamePlan(this.files, this.selectedPath, newName);
    if (!r.success) {
      this.status = r.error !== '' ? r.error : 'Rename failed.';
      return false;
    }
    this.log(`PlanManager: renamed ${this.selectedPath} -> ${r.path}`);
    this.selectedPath = r.path;
    this.refresh();
    this.status = `Renamed to '${newName.trim()}'.`;
    return true;
  }

  /** _on_delete_pressed: opens the confirm ("Delete '<name>'? This cannot be undone."). */
  askDelete(): boolean {
    if (this.selectedPath === '') {
      this.status = 'Pick a plan first.';
      return false;
    }
    const e = this.selected;
    this.pendingDelete = { path: this.selectedPath, text: `Delete '${e?.name ?? this.selectedPath}'? This cannot be undone.` };
    return true;
  }

  cancelDelete(): void {
    this.pendingDelete = null;
  }

  /** _on_delete_confirmed */
  confirmDelete(): boolean {
    const p = this.pendingDelete;
    this.pendingDelete = null;
    if (p === null) return false;
    const name = this.entryFor(p.path)?.name ?? p.path;
    if (deletePlan(this.files, p.path)) {
      this.log(`PlanManager: deleted ${p.path}`);
      this.selectedPath = '';
      this.refresh();
      this.status = `Deleted '${name}'.`;
      return true;
    }
    this.status = `Could not delete '${name}'.`;
    return false;
  }

  /** Web import: validate and save under the plan's own name (an invalid plan is refused with its problems). */
  importText(text: string, fileName = ''): boolean {
    const r = importPlanText(this.data, this.files, text);
    if (!r.success) {
      this.status = `Could not import ${fileName !== '' ? `'${fileName}'` : 'the file'}: ${r.errors.join('; ')}`;
      this.log(`PlanManager: import refused (${r.errors.join('; ')})`);
      return false;
    }
    this.log(`PlanManager: imported ${fileName} -> ${r.path}`);
    this.selectedPath = r.path;
    this.refresh();
    const name = this.selected?.name ?? r.path;
    this.status = `Imported '${name}'${r.warnings.length ? ` (${r.warnings.length} note(s))` : ''}.`;
    return true;
  }

  /** Web export: the selected plan's file name and text (a user plan's stored bytes; a shipped plan in Godot's format). */
  exportSelected(): { file: string; text: string } | null {
    const e = this.selected;
    if (e === null) {
      this.status = 'Pick a plan first.';
      return null;
    }
    const file = e.path.slice(e.path.lastIndexOf('/') + 1);
    const stored = e.source === 'user' ? this.files.read(e.path.slice(USER_PLANS_DIR.length)) : null;
    return { file, text: stored ?? planFileText(e.plan) };
  }
}
