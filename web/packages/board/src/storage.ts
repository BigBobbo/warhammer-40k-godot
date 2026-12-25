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

// ------------------------------------------------------------------ AI test cases (AISuggestionTestCases)
//
// Godot writes a reviewed suggestion's case into user://ai_test_cases/ (<id>.w40ksave, <id>.meta, <id>.json). The
// browser keeps the same files, byte for byte, in an IndexedDB database of their own (one record per file, keyed by
// "ai_test_cases/<name>"), and the card offers them as downloads (.llm/web-deviations.md).

const CASE_DB = 'w40k-ai-test-cases';
const CASE_STORE = 'files';

export interface StoredCaseFile {
  name: string;
  text: string;
  savedAt: string;
}

function caseTx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(CASE_DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(CASE_STORE)) req.result.createObjectStore(CASE_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(CASE_STORE, mode);
        const r = fn(t.objectStore(CASE_STORE));
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
        t.oncomplete = () => db.close();
      }),
  );
}

/** Write one case file (FileAccess.open(path, WRITE).store_string): key "ai_test_cases/<name>". */
export function aiCaseWrite(path: string, text: string, savedAt = new Date().toISOString()): Promise<IDBValidKey> {
  return caseTx('readwrite', (s) => s.put({ name: path, text, savedAt } satisfies StoredCaseFile, path));
}

export function aiCaseRead(path: string): Promise<StoredCaseFile | undefined> {
  return caseTx('readonly', (s) => s.get(path) as IDBRequest<StoredCaseFile | undefined>);
}

export function aiCaseDelete(path: string): Promise<undefined> {
  return caseTx('readwrite', (s) => s.delete(path) as IDBRequest<undefined>);
}

/** DirAccess.get_files_at("user://ai_test_cases/"): the stored paths, sorted. */
export async function aiCaseList(): Promise<string[]> {
  return ((await caseTx('readonly', (s) => s.getAllKeys())) as IDBValidKey[]).map(String).sort();
}

/** Download a text file (a case's .json / .w40ksave / .meta). */
export function downloadText(name: string, text: string, type = 'application/octet-stream'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
