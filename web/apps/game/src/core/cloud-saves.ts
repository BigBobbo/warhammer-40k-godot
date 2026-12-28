// Cloud saves (Godot: CloudStorage's save calls, as SaveLoadManager's desktop dual-write uses them): the relay's
// /api/saves (server/relay-server.js handleSaves), for @w40k/ui-kit's SaveLoadDialog (its hooks.cloud).
//
//   GET    /api/saves                         every save the server holds: {saves:[{save_name, metadata, created_at,
//                                             updated_at, ownership:'own'|'shared', owner_id}]}, newest first
//   GET    /api/saves/<name>?owner_id=<id>    that player's copy: {save_name, metadata, game_data, ..., owner_id}
//   PUT    /api/saves/<name>                  {metadata, game_data} -> {save_name, updated_at} (this player's copy)
//   DELETE /api/saves/<name>                  this player's copy -> {deleted:true} (another player's: 404)
//
// Every request carries Content-Type: application/json and X-Player-ID (CloudStorage._send_request); the id is the
// one the cloud armies use (core/cloud-armies.ts: localStorage w40k_player_id, the Army Builder's own key). Requests
// run one at a time in order (CloudStorage's request_queue: an upload is on the server before the list that follows
// it), each retried up to 3 times after 1.5 s / 3 s / 4.5 s on a network failure or a 502 / 503 / 504 (the server
// waking from idle), and given up after 15 s (REQUEST_TIMEOUT). game_data is the .w40ksave text as Godot's
// StateSerializer writes it (gzip + base64 at 50 KB and over: cloudGameData), so either game loads the other's saves.

import { cloudGameData, cloudSaveRows } from '@w40k/ui-kit/save-load';
import type { CloudSaveStore, SaveEntry, SaveMetadata } from '@w40k/ui-kit/save-load';

/** fetch, as this client uses it (tests pass a fake). */
export type SaveFetchFn = (
  url: string,
  init: { method: string; headers: { [k: string]: string }; body?: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** CloudStorage.MAX_TRANSPORT_RETRIES */
export const MAX_TRANSPORT_RETRIES = 3;
/** CloudStorage.RETRY_BACKOFF_BASE (1.5 s, times the attempt number) */
export const RETRY_BACKOFF_BASE_MS = 1500;
/** CloudStorage.REQUEST_TIMEOUT (15 s: covers a cold start) */
export const REQUEST_TIMEOUT_MS = 15000;
/** relay-server.js MAX_BODY_SIZE: a larger PUT is cut off (no 413), so it is refused here first. */
export const MAX_SAVE_BODY_BYTES = 2 * 1024 * 1024;

type Dict = { [k: string]: unknown };

export interface CloudSavesOptions {
  /** the retry wait (tests pass a fast one) */
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  /** CloudStorage's prints */
  log?: (line: string) => void;
}

/** The relay's save store for one player id (CloudStorage list_saves / get_shared_save / put_save / delete_save). */
export class CloudSaves implements CloudSaveStore {
  readonly base: string;
  private readonly id: () => Promise<string>;
  private readonly fetchFn: SaveFetchFn;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  private readonly logFn: (line: string) => void;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(base: string, playerId: () => Promise<string>, fetchFn: SaveFetchFn, o: CloudSavesOptions = {}) {
    this.base = base;
    this.id = playerId;
    this.fetchFn = fetchFn;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.timeoutMs = o.timeoutMs ?? REQUEST_TIMEOUT_MS;
    this.logFn = o.log ?? (() => undefined);
  }

  playerId(): Promise<string> {
    return this.id();
  }

  /** CloudStorage.list_saves -> SaveLoadManager._on_cloud_saves_list_received's rows. */
  async list(): Promise<SaveEntry[]> {
    const rows = cloudSaveRows(await this.request('list_saves', 'GET', '/api/saves'));
    this.logFn(`CloudStorage: Received ${rows.length} saves`);
    return rows;
  }

  /** CloudStorage.get_shared_save (owner_id always sent: web-deviations #2). */
  async get(name: string, ownerId: string): Promise<{ metadata: Partial<SaveMetadata>; text: string }> {
    const q = ownerId !== '' ? `?owner_id=${encodeURIComponent(ownerId)}` : '';
    const d = (await this.request('get_save', 'GET', `/api/saves/${encodeURIComponent(name)}${q}`)) as Dict;
    let md: unknown = d.metadata ?? {};
    if (typeof md === 'string') {
      try {
        md = JSON.parse(md);
      } catch {
        md = {};
      }
    }
    const raw = d.game_data;
    return { metadata: (md !== null && typeof md === 'object' ? md : {}) as Partial<SaveMetadata>, text: typeof raw === 'string' ? raw : raw === undefined || raw === null ? '' : JSON.stringify(raw) };
  }

  /** CloudStorage.put_save: {metadata, game_data} (game_data compressed as StateSerializer would at 50 KB+). */
  async put(name: string, metadata: Partial<SaveMetadata>, text: string): Promise<void> {
    // the body is made in the queue's turn (the request keeps its place: a list asked for after it sees it)
    await this.request('put_save', 'PUT', `/api/saves/${encodeURIComponent(name)}`, async () => {
      const gameData = await cloudGameData(text);
      const body = JSON.stringify({ metadata, game_data: gameData });
      const bytes = new TextEncoder().encode(body).length;
      if (gameData !== text) this.logFn(`CloudStorage: '${name}' compressed for upload ${text.length} -> ${gameData.length} chars`);
      if (bytes > MAX_SAVE_BODY_BYTES) {
        const msg = `save too large for the save server (${(bytes / 1048576).toFixed(1)} MB; the limit is 2 MB)`;
        this.logFn(`CloudStorage: put_save - ${msg}`);
        throw new Error(msg);
      }
      return body;
    });
  }

  /** CloudStorage.delete_save */
  async remove(name: string): Promise<void> {
    await this.request('delete_save', 'DELETE', `/api/saves/${encodeURIComponent(name)}`);
  }

  /** One request through the queue (CloudStorage._enqueue_request). */
  private request(op: string, method: string, path: string, body?: () => Promise<string>): Promise<unknown> {
    const run = async (): Promise<unknown> => this.send(op, method, path, body ? await body() : undefined);
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }

  /** CloudStorage._send_request + _on_request_completed: the answer's JSON, or an Error with CloudStorage's text. */
  private async send(op: string, method: string, path: string, body?: string): Promise<unknown> {
    const headers = { 'Content-Type': 'application/json', 'X-Player-ID': await this.id() };
    for (let attempt = 0; ; attempt++) {
      this.logFn(attempt > 0 ? `CloudStorage: RETRY ${attempt}/${MAX_TRANSPORT_RETRIES} ${method} ${path}` : `CloudStorage: ${method} ${path}`);
      let status = 0;
      let text = '';
      let transport = '';
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = setTimeout(() => ctl?.abort(), this.timeoutMs);
      try {
        const r = await this.fetchFn(`${this.base}${path}`, { method, headers, ...(body !== undefined ? { body } : {}), ...(ctl ? { signal: ctl.signal } : {}) });
        status = r.status;
        text = await r.text().catch(() => '');
      } catch (e) {
        transport = ctl?.signal.aborted ? `timed out after ${Math.round(this.timeoutMs / 1000)} s` : String((e as Error)?.message ?? e);
      } finally {
        clearTimeout(timer);
      }
      const gateway = status === 502 || status === 503 || status === 504;
      if ((transport !== '' || gateway) && attempt < MAX_TRANSPORT_RETRIES) {
        const delay = RETRY_BACKOFF_BASE_MS * (attempt + 1);
        this.logFn(`CloudStorage: ${op} failed (${transport !== '' ? `transport: ${transport}` : `HTTP ${status}`}) — retry ${attempt + 1}/${MAX_TRANSPORT_RETRIES} in ${(delay / 1000).toFixed(1)}s (server may be waking up)`);
        await this.sleep(delay);
        continue;
      }
      if (transport !== '') {
        const msg = `HTTP request failed (${transport})`;
        this.logFn(`CloudStorage: ${op} - ${msg}`);
        throw new Error(msg);
      }
      let data: unknown = null;
      let parsed = false;
      if (text !== '') {
        try {
          data = JSON.parse(text);
          parsed = true;
        } catch {
          /* not JSON */
        }
      }
      if (status < 200 || status >= 300) {
        const err = parsed && data !== null && typeof data === 'object' && typeof (data as Dict).error === 'string' ? String((data as Dict).error) : `Server returned ${status}`;
        this.logFn(`CloudStorage: ${op} - ${err}`);
        throw Object.assign(new Error(err), { status }); // the status rides along (a delete's 404: no copy to remove)
      }
      // a 2xx that is not the relay's JSON (e.g. a static host's index.html where no relay runs): not a save server
      if (!parsed || data === null || typeof data !== 'object') {
        const err = `Server returned ${status} without a JSON answer (no save server at ${this.base || 'this address'})`;
        this.logFn(`CloudStorage: ${op} - ${err}`);
        throw new Error(err);
      }
      return data;
    }
  }
}
