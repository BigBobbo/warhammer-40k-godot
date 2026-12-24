// The "AI Plans" screen (dialogs/PlanBrowserDialog.gd) over PlanBrowserModel (model.ts): the plan
// table (Plan / Army / Deployment / Terrain / Status / Where), the detail pane (description, "by
// <author> · <path>", the validator's problems in red and notes in amber), Rename / Delete (with a
// confirm) for the player's own plans only, and the web's Import / Export of a plan file.
import type { AiData } from '@w40k/ai/data';
import type { PlanFiles } from '@w40k/ai/plans/store';
import { PlanBrowserModel } from './model.ts';

const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export interface PlanBrowserOptions {
  data: AiData;
  files: PlanFiles;
  log?: (line: string) => void;
  /** Close (back to the main menu). */
  close: () => void;
}

/** Render the screen into `host` (a <section class="screen">); returns the model (tests read it through window.__game). */
export function mountPlanBrowser(host: HTMLElement, o: PlanBrowserOptions): PlanBrowserModel {
  const m = new PlanBrowserModel(o.data, o.files, o.log);
  const render = (): void => {
    const rows = m.rows();
    const d = m.detail();
    const sel = m.selected;
    host.innerHTML = `<h2>AI Plans</h2>
      <div class="plan-browser">
        <div class="plan-table-wrap"><table id="plan-table" class="plan-table">
          <thead><tr><th>Plan</th><th>Army</th><th>Deployment</th><th>Terrain</th><th>Status</th><th>Where</th></tr></thead>
          <tbody>${rows.map((r) => `<tr data-path="${esc(r.path)}" tabindex="0"${r.path === m.selectedPath ? ' class="selected" aria-selected="true"' : ''}>
            <td>${esc(r.name)}</td><td>${esc(r.army || '—')}</td><td>${esc(r.zone || '—')}</td><td>${esc(r.layout)}</td><td class="status-${r.statusKind}">${esc(r.status)}</td><td>${esc(r.source)}</td></tr>`).join('')}</tbody>
        </table></div>
        <div id="plan-detail" class="plan-detail">${d === null ? '<i>Pick a plan to see its details.</i>' : `
          <h3>${esc(sel?.name ?? '')}</h3>
          ${d.description !== '' ? `<p>${esc(d.description)}</p>` : ''}
          <p class="byline">${esc(d.byline)}</p>
          ${d.errors.map((e) => `<p class="plan-error">${esc(e)}</p>`).join('')}
          ${d.warnings.map((w) => `<p class="plan-note">${esc(w)}</p>`).join('')}`}
        </div>
        <div class="plan-actions">
          <label>Rename to: <input id="plan-rename" placeholder="New name" value="${esc(m.renameText)}"${m.canEdit() ? '' : ' disabled'}></label>
          <button id="btn-plan-rename"${m.canEdit() ? '' : ' disabled'}>Rename</button>
          <button id="btn-plan-delete" class="danger"${m.canEdit() ? '' : ' disabled'}>Delete</button>
          <button id="btn-plan-export"${sel === null ? ' disabled' : ''}>Export</button>
          <label class="button" for="plan-import-file">Import…</label><input id="plan-import-file" type="file" accept=".json,application/json" hidden>
          <button id="btn-plan-refresh">Refresh</button>
          <button id="btn-back">Close</button>
        </div>
        <p id="plan-status" class="plan-status">${esc(m.status)}</p>
      </div>
      ${m.pendingDelete !== null ? `<div class="dialog" id="plan-delete-dialog"><h2>Delete plan</h2><p>${esc(m.pendingDelete.text)}</p><button data-act="plan-delete-yes" class="danger">Delete</button> <button data-act="plan-delete-no">Cancel</button></div>` : ''}`;
    const on = (id: string, f: () => void): void => host.querySelector(`#${id}`)?.addEventListener('click', f);
    host.querySelectorAll<HTMLTableRowElement>('#plan-table tbody tr').forEach((tr) => {
      const pick = (): void => {
        m.select(tr.dataset.path ?? '');
        render();
      };
      tr.addEventListener('click', pick);
      tr.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') pick();
      });
    });
    on('btn-plan-rename', () => {
      m.rename((host.querySelector('#plan-rename') as HTMLInputElement).value);
      render();
    });
    on('btn-plan-delete', () => {
      m.askDelete();
      render();
    });
    on('btn-plan-refresh', () => {
      m.refresh();
      render();
    });
    on('btn-back', () => o.close());
    on('btn-plan-export', () => {
      const f = m.exportSelected();
      if (f === null) return render();
      const url = URL.createObjectURL(new Blob([f.text], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = f.file;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      m.status = `Exported '${f.file}'.`;
      o.log?.(`PlanManager: exported ${m.selectedPath}`);
      render();
    });
    host.querySelector('#plan-import-file')?.addEventListener('change', async (e) => {
      const input = e.target as HTMLInputElement;
      const file = input.files?.[0];
      if (file === undefined) return;
      m.importText(await file.text(), file.name);
      render();
    });
    host.querySelector('[data-act="plan-delete-yes"]')?.addEventListener('click', () => {
      m.confirmDelete();
      render();
    });
    host.querySelector('[data-act="plan-delete-no"]')?.addEventListener('click', () => {
      m.cancelDelete();
      render();
    });
  };
  render();
  return m;
}
