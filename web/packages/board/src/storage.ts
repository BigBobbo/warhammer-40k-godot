// Save storage for the browser (Phase 5.4): IndexedDB (saves kept in the
// browser) and JSON files (download / pick a file). DOM-only.

import { SAVE_FORMAT } from './setup.ts';
import type { SaveFile } from './setup.ts';

const DB = 'w40k-board';
const STORE = 'saves';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const r = fn(t.objectStore(STORE));
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
        t.oncomplete = () => db.close();
      }),
  );
}

/** Keep a save in the browser under `key` (overwrites). */
export function idbSave(key: string, save: SaveFile): Promise<IDBValidKey> {
  return tx('readwrite', (s) => s.put(save, key));
}

export function idbLoad(key: string): Promise<SaveFile | undefined> {
  return tx('readonly', (s) => s.get(key) as IDBRequest<SaveFile | undefined>);
}

export function idbDelete(key: string): Promise<undefined> {
  return tx('readwrite', (s) => s.delete(key) as IDBRequest<undefined>);
}

/** The saves kept in the browser: key, label, date, state hash, history length. */
export async function idbList(): Promise<Array<{ key: string; label: string; savedAt: string; hash: number; actions: number }>> {
  const keys = (await tx('readonly', (s) => s.getAllKeys())) as IDBValidKey[];
  const out = [];
  for (const k of keys) {
    const v = await idbLoad(String(k));
    if (v) out.push({ key: String(k), label: v.label, savedAt: v.savedAt, hash: v.hash, actions: v.history.length });
  }
  return out.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

/** Download a save as JSON. */
export function downloadSave(save: SaveFile, filename = 'w40k-save.json'): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(save)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Read a picked save file. */
export async function readSaveFile(file: Blob): Promise<SaveFile> {
  const v = JSON.parse(await file.text()) as SaveFile;
  if (v?.format !== SAVE_FORMAT) throw new Error(`not a ${SAVE_FORMAT} file`);
  return v;
}
