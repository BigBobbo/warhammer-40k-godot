// Replays in IndexedDB (Godot ReplayManager writes user://replays/replay_*.json; the web app keeps
// them in the browser): store `meta` (the list, read without the entries) and `data` (the whole
// replay), keyed by the replay id (the game's room id). See core/replay.ts.
import type { ReplayMeta, ReplayStore, StoredReplay } from '../core/replay.ts';

const DB = 'w40k-game-replays';
const META = 'meta';
const DATA = 'data';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
      if (!db.objectStoreNames.contains(DATA)) db.createObjectStore(DATA);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function get<T>(db: IDBDatabase, store: string, key: string): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const req = db.transaction(store).objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

export function idbReplayStore(): ReplayStore {
  let dbp: Promise<IDBDatabase> | null = null;
  const db = (): Promise<IDBDatabase> => (dbp ??= open());
  return {
    async list(): Promise<ReplayMeta[]> {
      const d = await db();
      const all = await new Promise<ReplayMeta[]>((resolve, reject) => {
        const req = d.transaction(META).objectStore(META).getAll();
        req.onsuccess = () => resolve(req.result as ReplayMeta[]);
        req.onerror = () => reject(req.error);
      });
      return all.sort((a, b) => b.createdAt - a.createdAt);
    },
    async load(id: string): Promise<StoredReplay | null> {
      return (await get<StoredReplay>(await db(), DATA, id)) ?? null;
    },
    async save(r: StoredReplay): Promise<void> {
      const d = await db();
      const tx = d.transaction([META, DATA], 'readwrite');
      tx.objectStore(META).put(r.meta, r.meta.id);
      tx.objectStore(DATA).put(r, r.meta.id);
      await done(tx);
    },
    async remove(id: string): Promise<void> {
      const d = await db();
      const tx = d.transaction([META, DATA], 'readwrite');
      tx.objectStore(META).delete(id);
      tx.objectStore(DATA).delete(id);
      await done(tx);
    },
  };
}
