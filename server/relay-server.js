const http = require('http');
const fs = require('fs');
const WebSocket = require('ws');
const path = require('path');
const zlib = require('zlib');

const PORT = parseInt(process.env.PORT || '9080', 10);
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'persistence.db');
const MAX_BODY_SIZE = 2 * 1024 * 1024; // 2MB
// Static roots (Phase 0 S3, .llm/phase0-workspace-design.md §3.1): an ordered list, the first root
// holding the requested file wins. STATIC_DIRS is a path.delimiter-separated list (":" on Linux/macOS).
// By default it is the Vite build output web/dist alone: since Phase 0 S8 every web app (the Army Builder
// at /, the Combat Calc at /calc/, Terrain Setup at /terrain/) is built there (`cd web && npm run build`),
// and the unbundled legacy tree (server/public) is gone.
// Whether a root exists is checked on every request, not once at boot (A1): a web/dist built after
// the relay started (run_scenarios.sh, `npm start` then `npm run build`) is served without a restart.
const WEB_DIST_DIR = path.resolve(__dirname, '..', 'web', 'dist');
const STATIC_DIRS = process.env.STATIC_DIRS
  ? process.env.STATIC_DIRS.split(path.delimiter).filter(Boolean).map(d => path.resolve(d))
  : [WEB_DIST_DIR];
const STATIC_OVERRIDE_DIR = process.env.STATIC_OVERRIDE_DIR ? path.resolve(process.env.STATIC_OVERRIDE_DIR) : null;

// ============================================================================
// SQLite Setup
// ============================================================================

const Database = require('better-sqlite3');
const db = new Database(DB_PATH);

// Enable WAL mode for better concurrent read performance
db.pragma('journal_mode = WAL');

// Create tables
db.exec(`
  CREATE TABLE IF NOT EXISTS players (
    id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS game_saves (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    player_id TEXT NOT NULL REFERENCES players(id),
    save_name TEXT NOT NULL,
    metadata TEXT NOT NULL,
    game_data TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(player_id, save_name)
  );

  CREATE TABLE IF NOT EXISTS army_lists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    player_id TEXT NOT NULL REFERENCES players(id),
    army_name TEXT NOT NULL,
    army_data TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(player_id, army_name)
  );

  CREATE TABLE IF NOT EXISTS game_participants (
    game_id TEXT NOT NULL,
    player_id TEXT NOT NULL,
    joined_at INTEGER NOT NULL,
    PRIMARY KEY(game_id, player_id)
  );

  -- Combat Calc: a backup on its way from one device to another (kept one hour)
  -- Combat Calc: finished games a player chose to send, to check the app's predictions against what happened
  CREATE TABLE IF NOT EXISTS calc_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    data TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS calc_transfers (
    code TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
`);

// Migrate: add game_id column to game_saves if it doesn't exist
try {
  db.prepare("SELECT game_id FROM game_saves LIMIT 1").get();
} catch (e) {
  console.log('Migrating game_saves: adding game_id column...');
  db.exec(`ALTER TABLE game_saves ADD COLUMN game_id TEXT`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_game_saves_game_id ON game_saves(game_id)`);
  console.log('Migration complete: game_id column added to game_saves');
}

console.log(`Database initialized at ${DB_PATH}`);

// Log persisted row counts at boot. If the fly.io volume ever comes up empty
// (e.g. a mount/volume problem), this line makes it obvious in the logs that the
// server started with 0 saved games — turning a confusing "my online saves
// disappeared" report into a one-line diagnosis.
try {
  const saveCount = db.prepare('SELECT COUNT(*) AS n FROM game_saves').get().n;
  const armyCount = db.prepare('SELECT COUNT(*) AS n FROM army_lists').get().n;
  console.log(`Persistence at boot: ${saveCount} saved game(s), ${armyCount} army list(s)`);
} catch (e) {
  console.error('Could not count persisted rows at boot:', e.message);
}

// Prepared statements
const stmts = {
  upsertPlayer: db.prepare(`
    INSERT INTO players (id, created_at, last_seen_at) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET last_seen_at = excluded.last_seen_at
  `),
  getPlayer: db.prepare('SELECT * FROM players WHERE id = ?'),

  listOwnSaves: db.prepare(`
    SELECT save_name, metadata, created_at, updated_at, player_id AS owner_id, 'own' AS ownership
    FROM game_saves WHERE player_id = ? ORDER BY updated_at DESC
  `),
  listSharedSaves: db.prepare(`
    SELECT gs.save_name, gs.metadata, gs.created_at, gs.updated_at, gs.player_id AS owner_id, 'shared' AS ownership
    FROM game_saves gs
    INNER JOIN game_participants gp1 ON gs.game_id = gp1.game_id AND gs.player_id = gp1.player_id
    INNER JOIN game_participants gp2 ON gs.game_id = gp2.game_id AND gp2.player_id = ?
    WHERE gs.player_id != ?
    AND gs.game_id IS NOT NULL
    ORDER BY gs.updated_at DESC
  `),
  getSave: db.prepare(`
    SELECT save_name, metadata, game_data, created_at, updated_at, player_id AS owner_id
    FROM game_saves WHERE player_id = ? AND save_name = ?
  `),
  // Shared/central saves: every save is visible to every player (see handleSaves).
  // The user has opted into a public save store, so listing and loading are not
  // scoped to the player_id that created the save.
  listAllSaves: db.prepare(`
    SELECT save_name, metadata, created_at, updated_at, player_id AS owner_id
    FROM game_saves ORDER BY updated_at DESC
  `),
  getSaveByName: db.prepare(`
    SELECT save_name, metadata, game_data, created_at, updated_at, player_id AS owner_id
    FROM game_saves WHERE save_name = ? ORDER BY updated_at DESC LIMIT 1
  `),
  getSharedSave: db.prepare(`
    SELECT gs.save_name, gs.metadata, gs.game_data, gs.created_at, gs.updated_at
    FROM game_saves gs
    INNER JOIN game_participants gp1 ON gs.game_id = gp1.game_id AND gs.player_id = gp1.player_id
    INNER JOIN game_participants gp2 ON gs.game_id = gp2.game_id AND gp2.player_id = ?
    WHERE gs.player_id = ? AND gs.save_name = ?
    AND gs.game_id IS NOT NULL
  `),
  upsertSave: db.prepare(`
    INSERT INTO game_saves (player_id, save_name, metadata, game_data, game_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(player_id, save_name) DO UPDATE SET
      metadata = excluded.metadata,
      game_data = excluded.game_data,
      game_id = excluded.game_id,
      updated_at = excluded.updated_at
  `),
  deleteSave: db.prepare('DELETE FROM game_saves WHERE player_id = ? AND save_name = ?'),

  upsertGameParticipant: db.prepare(`
    INSERT OR IGNORE INTO game_participants (game_id, player_id, joined_at)
    VALUES (?, ?, ?)
  `),

  listArmies: db.prepare(`
    SELECT army_name, created_at, updated_at
    FROM army_lists WHERE player_id = ? ORDER BY army_name ASC
  `),
  listAllArmies: db.prepare(`
    SELECT army_name, created_at, updated_at
    FROM army_lists ORDER BY army_name ASC
  `),
  getArmy: db.prepare(`
    SELECT army_name, army_data, created_at, updated_at
    FROM army_lists WHERE player_id = ? AND army_name = ?
  `),
  getArmyByName: db.prepare(`
    SELECT army_name, army_data, created_at, updated_at
    FROM army_lists WHERE army_name = ? LIMIT 1
  `),
  upsertArmy: db.prepare(`
    INSERT INTO army_lists (player_id, army_name, army_data, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(player_id, army_name) DO UPDATE SET
      army_data = excluded.army_data,
      updated_at = excluded.updated_at
  `),
  deleteArmy: db.prepare('DELETE FROM army_lists WHERE player_id = ? AND army_name = ?'),

  calcPut: db.prepare('INSERT INTO calc_transfers (code, data, created_at) VALUES (?, ?, ?)'),
  calcGet: db.prepare('SELECT data, created_at FROM calc_transfers WHERE code = ?'),
  calcPurge: db.prepare('DELETE FROM calc_transfers WHERE created_at < ?'),
  calcCount: db.prepare('SELECT COUNT(*) AS n FROM calc_transfers'),
};

// ============================================================================
// CORS Headers
// ============================================================================

function setCORSHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Player-ID');
}

function sendJSON(res, statusCode, data) {
  setCORSHeaders(res);
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

function sendError(res, statusCode, message) {
  sendJSON(res, statusCode, { error: message });
}

// ============================================================================
// Body Parser
// ============================================================================

function parseBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_SIZE) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString();
      if (!raw) {
        resolve(null);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error('Invalid JSON body'));
      }
    });

    req.on('error', reject);
  });
}

// ============================================================================
// Player Authentication (lightweight - just X-Player-ID header)
// ============================================================================

function authenticatePlayer(req, res) {
  const playerId = req.headers['x-player-id'];
  if (!playerId || playerId.length < 8) {
    sendError(res, 401, 'Missing or invalid X-Player-ID header');
    return null;
  }
  // Upsert player record
  const now = Date.now();
  stmts.upsertPlayer.run(playerId, now, now);
  return playerId;
}

// Like authenticatePlayer but never rejects the request. Returns the player id
// when a valid one is supplied (so we can label ownership), otherwise null.
// Used for read-only endpoints that are public/shared.
function optionalPlayer(req) {
  const playerId = req.headers['x-player-id'];
  if (!playerId || playerId.length < 8) return null;
  const now = Date.now();
  stmts.upsertPlayer.run(playerId, now, now);
  return playerId;
}

// ============================================================================
// Route Parsing
// ============================================================================

function parseRoute(url) {
  // Remove query string
  const path = url.split('?')[0];
  const parts = path.split('/').filter(Boolean);
  // Expected: ['api', resource, ...params]
  return parts;
}

// ============================================================================
// Static File Serving
// ============================================================================

const MIME_TYPES = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.json': 'application/json',
  '.map': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain',
  '.webmanifest': 'application/manifest+json',
};

// Text assets above this size are served gzip-compressed (the army-builder
// dataset bundle is ~7.6MB raw / ~0.8MB gzipped). Compressed buffers are
// cached in memory keyed by path+mtime.
const GZIP_TYPES = new Set(['.html', '.css', '.js', '.mjs', '.json', '.svg', '.webmanifest']);
const GZIP_MIN_SIZE = 4096;
const gzipCache = new Map(); // filePath -> { mtimeMs, buffer }

// A content-hashed build asset: /assets/<name>-<hash>.<ext> or /<app>/assets/<name>-<hash>.<ext>, the hash
// being at least 8 characters of Rolldown's base64url alphabet. Its URL changes whenever its bytes do,
// so browsers may keep it for a year without revalidating.
const HASHED_ASSET_RE = /^\/(?:[^?#]*\/)?assets\/[^/]+-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/;

/** Cache-Control for a served file (urlPath is the request path after the index.html rewrite). */
function cacheControlFor(urlPath, ext) {
  const base = urlPath.slice(urlPath.lastIndexOf('/') + 1);
  // The service worker, pages and manifests must be revalidated, or an installed app never sees an update.
  if (base === 'sw.js' || ext === '.html' || ext === '.webmanifest') return 'no-cache';
  if (HASHED_ASSET_RE.test(urlPath)) return 'public, max-age=31536000, immutable';
  if (ext === '.js' || ext === '.mjs' || ext === '.css') return 'no-cache';
  return 'public, max-age=86400';
}

/** Is p inside root (traversal guard, per root)? The root itself counts (a directory: never a file). */
function isInside(root, p) {
  return p === root || p.startsWith(root + path.sep);
}

/** fs.stat that resolves to null for anything that is not a regular file (missing root included). */
function statFile(p) {
  return new Promise((resolve) => {
    fs.stat(p, (err, stats) => resolve(!err && stats.isFile() ? stats : null));
  });
}

// Boot log: each root, whether it exists, and the mtime of its index.html, so a stale or missing build is
// visible in the relay's output. Roots are checked again on every request; this is only the boot picture.
function logStaticRoots() {
  if (STATIC_OVERRIDE_DIR) console.log(`[static] override dir (first priority, tests only): ${STATIC_OVERRIDE_DIR}`);
  console.log(`[static] roots (first match wins${process.env.STATIC_DIRS ? ', from STATIC_DIRS' : ', default'}):`);
  STATIC_DIRS.forEach((root, i) => {
    let note;
    if (!fs.existsSync(root)) note = 'MISSING (checked again on every request)';
    else {
      const idx = path.join(root, 'index.html');
      note = fs.existsSync(idx) ? `index.html mtime ${fs.statSync(idx).mtime.toISOString()}` : 'no index.html';
    }
    console.log(`[static]   ${i + 1}. ${root}  [${note}]`);
  });
  for (const root of STATIC_DIRS) {
    if (fs.existsSync(root)) continue;
    if (root === WEB_DIST_DIR) {
      console.warn(`[static] WARNING: ${root} does not exist: the web apps built by Vite are not served. ` +
        'Run `cd web && npm run build` (the relay picks the build up without a restart).');
    } else {
      console.warn(`[static] WARNING: static root ${root} does not exist (checked again on every request).`);
    }
  }
}

function sendNotFound(req, res) {
  res.writeHead(404, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-cache' });
  res.end(req.method === 'HEAD' ? undefined : 'Not found');
}

async function serveStaticFile(req, res) {
  // GET, and HEAD as GET without a body
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendError(res, 405, 'Method not allowed');
    return;
  }

  let urlPath = req.url.split('?')[0];
  if (urlPath === '/') urlPath = '/index.html';
  // Sub-apps (e.g. /calc/ — the combat calculator, /terrain/ — terrain set-up) serve their own index.html.
  if (urlPath.endsWith('/')) urlPath += 'index.html';
  if (urlPath === '/calc') { res.writeHead(301, { Location: '/calc/' }); res.end(); return; }
  if (urlPath === '/terrain') { res.writeHead(301, { Location: '/terrain/' }); res.end(); return; }
  if (urlPath === '/game') { res.writeHead(301, { Location: '/game/' }); res.end(); return; }

  // Prevent directory traversal, per root: a path that normalizes outside any root is refused.
  const candidates = STATIC_DIRS.map(root => [root, path.normalize(path.join(root, urlPath))]);
  if (candidates.some(([root, p]) => !isInside(root, p))) {
    sendError(res, 403, 'Forbidden');
    return;
  }

  // Tests only (STATIC_OVERRIDE_DIR): a file in that directory is served in place of the one in the static
  // roots, so a test can publish "a new release" on its own server without touching the files other test
  // runs are reading.
  if (STATIC_OVERRIDE_DIR) {
    const over = path.normalize(path.join(STATIC_OVERRIDE_DIR, urlPath));
    if (isInside(STATIC_OVERRIDE_DIR, over)) {
      const st = await statFile(over);
      if (st) { streamFile(req, res, over, urlPath, st); return; }
    }
  }

  // The first root holding the file wins.
  for (const [, filePath] of candidates) {
    const st = await statFile(filePath);
    if (st) { streamFile(req, res, filePath, urlPath, st); return; }
  }

  // A miss. An asset-like URL (the last segment has an extension other than .html) answers 404: the old
  // SPA fallback turned a missing hashed chunk into a MIME error, and let a service worker cache HTML
  // under a .js URL. Anything else (a route, a page) gets the builder's index.html as before.
  const lastSeg = urlPath.slice(urlPath.lastIndexOf('/') + 1);
  const missExt = path.extname(lastSeg).toLowerCase();
  if (missExt && missExt !== '.html') {
    sendNotFound(req, res);
    return;
  }
  // Fall back to index.html for SPA-style routing: the builder index.html of the first root that has one.
  for (const root of STATIC_DIRS) {
    const indexPath = path.join(root, 'index.html');
    const st = await statFile(indexPath);
    if (st) { streamFile(req, res, indexPath, '/index.html', st); return; }
  }
  sendJSON(res, 200, { service: 'w40k-relay-server', status: 'running' });
}

function streamFile(req, res, filePath, urlPath, stats) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const cacheControl = cacheControlFor(urlPath, ext);
  const acceptsGzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  const head = req.method === 'HEAD';

  if (acceptsGzip && GZIP_TYPES.has(ext) && stats && stats.size >= GZIP_MIN_SIZE) {
    const cached = gzipCache.get(filePath);
    if (cached && cached.mtimeMs === stats.mtimeMs) {
      sendGzipped(res, contentType, cacheControl, cached.buffer, head);
      return;
    }
    fs.readFile(filePath, (err, raw) => {
      if (err) {
        sendError(res, 500, 'Failed to read file');
        return;
      }
      zlib.gzip(raw, { level: 9 }, (gzErr, buffer) => {
        if (gzErr) {
          res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': cacheControl });
          res.end(head ? undefined : raw);
          return;
        }
        gzipCache.set(filePath, { mtimeMs: stats.mtimeMs, buffer });
        sendGzipped(res, contentType, cacheControl, buffer, head);
      });
    });
    return;
  }

  if (head) {
    res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': cacheControl });
    res.end();
    return;
  }

  const stream = fs.createReadStream(filePath);

  stream.on('error', () => {
    sendError(res, 500, 'Failed to read file');
  });

  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
  });
  stream.pipe(res);
}

function sendGzipped(res, contentType, cacheControl, buffer, head = false) {
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Encoding': 'gzip',
    'Cache-Control': cacheControl,
    'Vary': 'Accept-Encoding',
    'Content-Length': buffer.length,
  });
  res.end(head ? undefined : buffer);
}

// ============================================================================
// HTTP Request Handler
// ============================================================================

async function handleHTTPRequest(req, res) {
  // CORS preflight
  if (req.method === 'OPTIONS') {
    setCORSHeaders(res);
    res.writeHead(204);
    res.end();
    return;
  }

  const parts = parseRoute(req.url);

  // Non-API requests: serve static files
  if (parts[0] !== 'api') {
    serveStaticFile(req, res).catch((err) => {
      console.error('[static] error serving', req.url, err);
      if (!res.headersSent) sendError(res, 500, 'Internal server error');
      else res.end();
    });
    return;
  }

  const resource = parts[1];
  const param = parts[2] ? decodeURIComponent(parts[2]) : null;

  try {
    switch (resource) {
      case 'health':
        return handleHealth(req, res);
      case 'players':
        return handlePlayers(req, res);
      case 'saves':
        return handleSaves(req, res, param);
      case 'armies':
        return handleArmies(req, res, param);
      case 'local-armies':
        return handleLocalArmies(req, res, param);
      case 'game-player-id':
        return handleGamePlayerId(req, res);
      case 'games':
        return handleGames(req, res, param, parts[3]);
      case 'calc-transfer':
        return handleCalcTransfer(req, res, param);
      case 'calc-advise':
        return handleCalcAdvise(req, res);
      case 'calc-log':
        return handleCalcLog(req, res);
      default:
        sendError(res, 404, 'Not found');
    }
  } catch (err) {
    console.error('HTTP error:', err.message);
    sendError(res, 500, 'Internal server error');
  }
}

// ============================================================================
// API Handlers
// ============================================================================

function handleHealth(req, res) {
  sendJSON(res, 200, {
    status: 'ok',
    games: games.size,
    clients: wss.clients.size,
    uptime: process.uptime(),
  });
}

// ----------------------------------------------------------------------------
// Combat Calc: move a backup (lists, plans) from one device to another.
//   POST /api/calc-transfer          { data: <backup> } -> 201 { code, expires_in }
//   GET  /api/calc-transfer/<CODE>   -> 200 { data, created_at }
// A code is 6 characters (no 0/O/1/I/L) and lasts CALC_TRANSFER_TTL_MS (one
// hour); it can be read more than once in that time (phone and tablet).
// ----------------------------------------------------------------------------
const CALC_TRANSFER_TTL_MS = Number(process.env.CALC_TRANSFER_TTL_MS) || 60 * 60 * 1000;
const CALC_TRANSFER_MAX_ROWS = 500;
const CALC_TRANSFER_MAX_CHARS = 1500000;
const CALC_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CALC_CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;
const calcHits = new Map(); // "<ip>|<kind>" -> { n, t }: a small fixed window per client
function calcLimited(req, kind, max) {
  const ip = req.headers['fly-client-ip'] || req.socket.remoteAddress || '?';
  const now = Date.now();
  if (calcHits.size > 5000) calcHits.clear();
  const key = `${ip}|${kind}`;
  let e = calcHits.get(key);
  if (!e || now - e.t > 10 * 60 * 1000) { e = { n: 0, t: now }; calcHits.set(key, e); }
  return ++e.n > max;
}

// Combat Calc "Ask for a plan" (calc-advise.js): GET says whether it is switched on; POST { static, dynamic }
// returns { text }. Limited per client address and per day; the request itself is never logged.
const calcAdvise = require('./calc-advise');
async function handleCalcAdvise(req, res) {
  if (req.method === 'GET') return sendJSON(res, 200, calcAdvise.status());
  if (req.method !== 'POST') return sendError(res, 405, 'Method not allowed');
  if (!calcAdvise.enabled()) return sendError(res, 503, 'Plans are not switched on for this server');
  if (calcLimited(req, 'advise', 6)) return sendError(res, 429, 'Too many plans in a few minutes: wait a little');
  let body;
  try { body = await parseBody(req); } catch (err) { return sendError(res, /too large/i.test(err.message) ? 413 : 400, /too large/i.test(err.message) ? 'The plan request is too large' : 'Invalid request'); }
  const ip = req.headers['fly-client-ip'] || req.socket.remoteAddress || '?';
  const r = await calcAdvise.advise(body, String(ip));
  if (!r.ok) return sendError(res, r.status, r.error);
  return sendJSON(res, 200, { text: r.text, model: r.model, ms: r.ms, left: r.left, truncated: !!r.truncated });
}

// Combat Calc game records (web/apps/calc/src/gamelog.mjs uploadBody): a finished game's positions, scores and the
// app's predictions, sent only when the player has switched sending on. Stored as it comes, never logged.
//   GET  /api/calc-log  -> { enabled, games }
//   POST /api/calc-log  { format: 'combat-calc-gamelog', v: 1, turns: [...], final: { A, B }, ... } -> 201 { ok }
const CALC_LOG_MAX_CHARS = 200000, CALC_LOG_MAX_ROWS = 20000;
function calcLogValid(b) {
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  if (!isObj(b) || b.format !== 'combat-calc-gamelog' || b.v !== 1) return 'Not a Combat Calc game record';
  if (!Array.isArray(b.turns) || b.turns.length < 1 || b.turns.length > 12) return 'A game record has 1 to 10 turns';
  if (!isObj(b.final) || !Number.isFinite(b.final.A) || !Number.isFinite(b.final.B)) return 'The game is not finished';
  if (!b.turns.every(t => isObj(t) && Number.isInteger(t.round) && t.round >= 1 && t.round <= 5 && (t.turn === 'A' || t.turn === 'B') && Array.isArray(t.units) && t.units.length <= 80)) return 'A turn of the record is not readable';
  return null;
}
async function handleCalcLog(req, res) {
  if (req.method === 'GET') return sendJSON(res, 200, { enabled: true, games: db.prepare('SELECT COUNT(*) AS n FROM calc_logs').get().n });
  if (req.method !== 'POST') return sendError(res, 405, 'Method not allowed');
  if (calcLimited(req, 'log', 10)) return sendError(res, 429, 'Too many game records in a few minutes');
  let body;
  try { body = await parseBody(req); } catch (err) { return sendError(res, /too large/i.test(err.message) ? 413 : 400, /too large/i.test(err.message) ? 'Game record too large' : 'Invalid request'); }
  const why = calcLogValid(body);
  if (why) return sendError(res, 400, why);
  const text = JSON.stringify(body);
  if (text.length > CALC_LOG_MAX_CHARS) return sendError(res, 413, 'Game record too large');
  if (db.prepare('SELECT COUNT(*) AS n FROM calc_logs').get().n >= CALC_LOG_MAX_ROWS) return sendError(res, 503, 'The record store is full');
  db.prepare('INSERT INTO calc_logs (data, created_at) VALUES (?, ?)').run(text, Date.now());
  console.log(`[calc-log] a game record stored: ${body.turns.length} turns, ${text.length} chars`);
  return sendJSON(res, 201, { ok: true });
}

async function handleCalcTransfer(req, res, code) {
  const now = Date.now();
  stmts.calcPurge.run(now - CALC_TRANSFER_TTL_MS);
  if (req.method === 'POST' && !code) {
    if (calcLimited(req, 'put', 20)) return sendError(res, 429, 'Too many transfers: try again in a few minutes');
    let body;
    try {
      body = await parseBody(req);
    } catch (err) {
      return sendError(res, /too large/i.test(err.message) ? 413 : 400, /too large/i.test(err.message) ? 'Backup too large' : 'Invalid request');
    }
    const data = body?.data;
    if (!data || typeof data !== 'object' || data.format !== 'combat-calc-backup' || typeof data.data !== 'object') return sendError(res, 400, 'Not a Combat Calc backup');
    const text = JSON.stringify(data);
    if (text.length > CALC_TRANSFER_MAX_CHARS) return sendError(res, 413, 'Backup too large');
    if (stmts.calcCount.get().n >= CALC_TRANSFER_MAX_ROWS) return sendError(res, 503, 'Too many transfers waiting: try again later');
    let made = '';
    for (let tries = 0; tries < 5 && !made; tries++) {
      const c = Array.from(require('crypto').randomBytes(6), (b) => CALC_CODE_ALPHABET[b % CALC_CODE_ALPHABET.length]).join('');
      try { stmts.calcPut.run(c, text, now); made = c; } catch (e) { /* code taken: try another */ }
    }
    if (!made) return sendError(res, 500, 'Could not create a code');
    console.log(`[calc-transfer] stored ${text.length} chars`);
    return sendJSON(res, 201, { code: made, expires_in: Math.round(CALC_TRANSFER_TTL_MS / 1000) });
  }
  if (req.method === 'GET' && code) {
    if (calcLimited(req, 'get', 40)) return sendError(res, 429, 'Too many tries: wait a few minutes');
    const c = String(code).toUpperCase();
    if (!CALC_CODE_RE.test(c)) return sendError(res, 400, 'A code is 6 letters and digits');
    const row = stmts.calcGet.get(c);
    if (!row) return sendError(res, 404, 'No backup with this code (a code lasts one hour)');
    return sendJSON(res, 200, { data: JSON.parse(row.data), created_at: row.created_at });
  }
  sendError(res, 405, 'Method not allowed');
}

function handlePlayers(req, res) {
  if (req.method !== 'POST') {
    sendError(res, 405, 'Method not allowed');
    return;
  }

  const playerId = authenticatePlayer(req, res);
  if (!playerId) return;

  const player = stmts.getPlayer.get(playerId);
  sendJSON(res, 200, { id: player.id, created_at: player.created_at });
}

async function handleSaves(req, res, saveName) {
  // Reads are public/shared: every save is listable and loadable by anyone,
  // regardless of which player_id created it. This keeps saves usable on the
  // itch.io web build, where the browser may partition/clear the per-session
  // player_id (third-party iframe storage), which previously made saves
  // "disappear" between sessions. A player_id is still used to label ownership
  // when one is supplied. Writes (PUT/DELETE) still require a player_id.
  if (req.method === 'GET') {
    const requesterId = optionalPlayer(req);

    if (!saveName) {
      // GET /api/saves - list every save in the shared store
      const allSaves = stmts.listAllSaves.all();
      const result = allSaves.map((s) => ({
        save_name: s.save_name,
        metadata: JSON.parse(s.metadata),
        created_at: s.created_at,
        updated_at: s.updated_at,
        ownership: (requesterId && s.owner_id === requesterId) ? 'own' : 'shared',
        owner_id: s.owner_id,
      }));
      sendJSON(res, 200, { saves: result });
      return;
    }

    // GET /api/saves/:name - load a save by name.
    // If owner_id is supplied, load that player's exact copy; otherwise load
    // the most recently updated save with this name across all players.
    const urlObj = new URL(req.url, `http://${req.headers.host}`);
    const ownerId = urlObj.searchParams.get('owner_id');
    let save;
    if (ownerId) {
      save = stmts.getSave.get(ownerId, saveName);
    } else {
      save = stmts.getSaveByName.get(saveName);
    }
    if (!save) {
      sendError(res, 404, 'Save not found');
      return;
    }
    sendJSON(res, 200, {
      save_name: save.save_name,
      metadata: JSON.parse(save.metadata),
      game_data: save.game_data,
      created_at: save.created_at,
      updated_at: save.updated_at,
      owner_id: save.owner_id,
    });
    return;
  }

  // Writes require a registered player_id.
  const playerId = authenticatePlayer(req, res);
  if (!playerId) return;

  switch (req.method) {
    case 'PUT': {
      const body = await parseBody(req);
      if (!body || !body.metadata || !body.game_data) {
        sendError(res, 400, 'Missing metadata or game_data in request body');
        return;
      }
      const now = Date.now();
      const metadataStr = typeof body.metadata === 'string' ? body.metadata : JSON.stringify(body.metadata);
      // Extract game_id from metadata for the indexed column
      let gameId = null;
      try {
        const metaObj = typeof body.metadata === 'string' ? JSON.parse(body.metadata) : body.metadata;
        gameId = metaObj?.game_state?.game_id || null;
        if (gameId === '') gameId = null;
      } catch (e) {
        // Ignore parse errors, gameId stays null
      }
      stmts.upsertSave.run(playerId, saveName, metadataStr, body.game_data, gameId, now, now);
      sendJSON(res, 200, { save_name: saveName, updated_at: now });
      console.log(`Save upserted: ${saveName} for player ${playerId.substring(0, 8)}... (game_id: ${gameId || 'none'})`);
      break;
    }
    case 'DELETE': {
      const result = stmts.deleteSave.run(playerId, saveName);
      if (result.changes === 0) {
        sendError(res, 404, 'Save not found');
        return;
      }
      sendJSON(res, 200, { deleted: true });
      console.log(`Save deleted: ${saveName} for player ${playerId.substring(0, 8)}...`);
      break;
    }
    default:
      sendError(res, 405, 'Method not allowed');
  }
}

async function handleArmies(req, res, armyName) {
  // GETs are public (no player ID required)
  if (req.method === 'GET') {
    if (!armyName) {
      // GET /api/armies - always list all armies (shared across all players)
      const armies = stmts.listAllArmies.all();
      sendJSON(res, 200, { armies });
    } else {
      // GET /api/armies/:name - find by name across all players
      let army = stmts.getArmyByName.get(armyName);
      if (!army) {
        sendError(res, 404, 'Army not found');
        return;
      }
      sendJSON(res, 200, {
        army_name: army.army_name,
        army_data: JSON.parse(army.army_data),
        created_at: army.created_at,
        updated_at: army.updated_at,
      });
    }
    return;
  }

  // Writes still require a player ID
  const playerId = authenticatePlayer(req, res);
  if (!playerId) return;

  if (!armyName) {
    sendError(res, 400, 'Missing army name');
    return;
  }

  switch (req.method) {
    case 'PUT': {
      const body = await parseBody(req);
      if (!body || !body.army_data) {
        sendError(res, 400, 'Missing army_data in request body');
        return;
      }
      const now = Date.now();
      const armyDataStr = typeof body.army_data === 'string' ? body.army_data : JSON.stringify(body.army_data);
      stmts.upsertArmy.run(playerId, armyName, armyDataStr, now, now);
      sendJSON(res, 200, { army_name: armyName, updated_at: now });
      console.log(`Army upserted: ${armyName} for player ${playerId.substring(0, 8)}...`);
      break;
    }
    case 'DELETE': {
      const result = stmts.deleteArmy.run(playerId, armyName);
      if (result.changes === 0) {
        sendError(res, 404, 'Army not found');
        return;
      }
      sendJSON(res, 200, { deleted: true });
      console.log(`Army deleted: ${armyName} for player ${playerId.substring(0, 8)}...`);
      break;
    }
    default:
      sendError(res, 405, 'Method not allowed');
  }
}

// ============================================================================
// Local Army Saving (saves directly to 40k/armies/ directory)
// ============================================================================

const ARMIES_DIR = path.join(__dirname, '..', '40k', 'armies');

async function handleLocalArmies(req, res, armyName) {
  if (req.method !== 'PUT') {
    sendError(res, 405, 'Method not allowed');
    return;
  }

  if (!armyName) {
    sendError(res, 400, 'Missing army name');
    return;
  }

  const body = await parseBody(req);
  if (!body || !body.army_data) {
    sendError(res, 400, 'Missing army_data in request body');
    return;
  }

  const fileName = armyName.replace(/[^a-zA-Z0-9_-]/g, '_') + '.json';
  const filePath = path.join(ARMIES_DIR, fileName);

  // Ensure we're not writing outside the armies directory
  if (!filePath.startsWith(ARMIES_DIR)) {
    sendError(res, 400, 'Invalid army name');
    return;
  }

  try {
    const armyDataStr = typeof body.army_data === 'string' ? body.army_data : JSON.stringify(body.army_data, null, 2);
    fs.writeFileSync(filePath, armyDataStr, 'utf8');
    console.log(`Local army saved: ${fileName}`);
    sendJSON(res, 200, { army_name: armyName, file: fileName, saved: true });
  } catch (err) {
    console.error('Failed to save local army:', err.message);
    sendError(res, 500, 'Failed to save army file: ' + err.message);
  }
}

// ============================================================================
// Game Player ID (reads the Godot game's player_id.txt)
// ============================================================================

const GODOT_PLAYER_ID_PATH = path.join(
  process.env.HOME || process.env.USERPROFILE || '',
  'Library', 'Application Support', 'Godot', 'app_userdata', '40k', 'player_id.txt'
);

function handleGamePlayerId(req, res) {
  if (req.method !== 'GET') {
    sendError(res, 405, 'Method not allowed');
    return;
  }

  try {
    const playerId = fs.readFileSync(GODOT_PLAYER_ID_PATH, 'utf8').trim();
    if (playerId && playerId.length > 8) {
      sendJSON(res, 200, { player_id: playerId });
    } else {
      // No desktop id is the normal case (every browser away from a dev machine): answer 200 with player_id null, not a
      // 404 the browser reports as a console error on every page that asks (the web game asks on its first cloud save).
      // Clients treat a missing / non-string player_id as "none" and make their own id; an old relay's 404 still works.
      sendJSON(res, 200, { player_id: null, reason: 'No game player ID found' });
    }
  } catch (err) {
    sendJSON(res, 200, { player_id: null, reason: 'Game player ID file not found. Launch the game at least once first.' });
  }
}

// ============================================================================
// Game Participants
// ============================================================================

async function handleGames(req, res, gameId, subResource) {
  const playerId = authenticatePlayer(req, res);
  if (!playerId) return;

  if (!gameId) {
    sendError(res, 400, 'Missing game_id');
    return;
  }

  // POST /api/games/:game_id/join
  if (subResource === 'join' && req.method === 'POST') {
    const now = Date.now();
    stmts.upsertGameParticipant.run(gameId, playerId, now);
    sendJSON(res, 200, { game_id: gameId, joined: true });
    console.log(`Player ${playerId.substring(0, 8)}... joined game ${gameId.substring(0, 8)}...`);
    return;
  }

  sendError(res, 404, 'Not found');
}

// ============================================================================
// WebSocket Relay (unchanged logic)
// ============================================================================

// Game code generation (excludes confusable chars: 0/O, 1/I/L)
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;

function generateCode() {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  }
  return code;
}

// Game sessions: code -> { host: ws, guest: ws }
const games = new Map();

// Client to game mapping: ws -> code
const clientGames = new Map();

// Create HTTP server and WebSocket server on the same port
const server = http.createServer(handleHTTPRequest);
const wss = new WebSocket.Server({ noServer: true });

// Handle WebSocket upgrade
server.on('upgrade', (req, socket, head) => {
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req);
  });
});

wss.on('connection', (ws) => {
  console.log('Client connected');

  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch (e) {
      console.log('Invalid JSON:', data.toString());
      return;
    }

    console.log('Received:', msg.type);

    switch (msg.type) {
      case 'create':
        handleCreate(ws);
        break;
      case 'join':
        handleJoin(ws, msg.code);
        break;
      case 'relay':
        handleRelay(ws, msg.data);
        break;
      default:
        console.log('Unknown message type:', msg.type);
    }
  });

  ws.on('close', () => {
    handleDisconnect(ws);
  });

  ws.on('error', (err) => {
    console.log('WebSocket error:', err.message);
  });
});

function handleCreate(ws) {
  // Generate unique code
  let code;
  let attempts = 0;
  do {
    code = generateCode();
    attempts++;
  } while (games.has(code) && attempts < 100);

  if (attempts >= 100) {
    send(ws, { type: 'error', message: 'Could not generate game code' });
    return;
  }

  // Create game session
  games.set(code, { host: ws, guest: null });
  clientGames.set(ws, code);

  send(ws, { type: 'created', code });
  console.log(`Game created: ${code}`);
}

function handleJoin(ws, code) {
  if (!code) {
    send(ws, { type: 'error', message: 'No code provided' });
    return;
  }

  code = code.toUpperCase().trim();
  const game = games.get(code);

  if (!game) {
    send(ws, { type: 'error', message: 'Game not found' });
    return;
  }

  if (game.guest) {
    replaceDeadGuest(ws, code, game.guest);
    return;
  }

  // Join the game
  game.guest = ws;
  clientGames.set(ws, code);

  // Notify both players
  send(ws, { type: 'joined', code });
  send(game.host, { type: 'guest_joined' });

  console.log(`Player joined game: ${code}`);
}

// The guest seat is taken. Its socket may be dead without the relay knowing: a phone that slept or changed network never
// closed it, and its player, coming back, was told "Game is full" until TCP gave up. Ask that socket (a browser answers a
// ping by itself): an answer means full; silence frees the seat for the one who asks (the host's room still checks the
// player's token). Read at call time, so a test can shorten it.
function replaceDeadGuest(ws, code, old) {
  const waitMs = Number(process.env.RELAY_GUEST_PING_MS || 3000);
  const alive = () => {
    clearTimeout(timer);
    send(ws, { type: 'error', message: 'Game is full' });
  };
  const timer = setTimeout(() => {
    old.off('pong', alive);
    if (ws.readyState !== WebSocket.OPEN) return;
    const game = games.get(code);
    if (game && game.guest === old) {
      console.log(`Guest of ${code} did not answer: seat freed`);
      handleDisconnect(old);
      old.terminate();
    }
    handleJoin(ws, code);
  }, waitMs);
  old.once('pong', alive);
  try {
    old.ping();
  } catch (e) {
    console.log('ping failed:', e.message);
  }
}

function handleRelay(ws, data) {
  const code = clientGames.get(ws);
  if (!code) return;

  const game = games.get(code);
  if (!game) return;

  // Send to the other player
  const target = ws === game.host ? game.guest : game.host;
  if (target && target.readyState === WebSocket.OPEN) {
    send(target, { type: 'relay', data });
  }
}

function handleDisconnect(ws) {
  const code = clientGames.get(ws);
  if (!code) return;

  const game = games.get(code);
  if (!game) {
    clientGames.delete(ws);
    return;
  }

  // Notify the other player
  const other = ws === game.host ? game.guest : game.host;
  if (other && other.readyState === WebSocket.OPEN) {
    send(other, { type: 'opponent_disconnected' });
  }

  // If host disconnects, remove the game
  if (ws === game.host) {
    if (game.guest) {
      clientGames.delete(game.guest);
    }
    games.delete(code);
    console.log(`Game removed: ${code}`);
  } else {
    // Guest disconnected, keep game open
    game.guest = null;
  }

  clientGames.delete(ws);
  console.log('Client disconnected');
}

function send(ws, msg) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

// ============================================================================
// Start Server
// ============================================================================

server.listen(PORT, () => {
  console.log(`Relay server started on port ${PORT}`);
  console.log(`HTTP API: http://localhost:${PORT}/api/health`);
  console.log(`WebSocket: ws://localhost:${PORT}`);
  logStaticRoots();
});

// Stats logging
setInterval(() => {
  console.log(`Stats: ${wss.clients.size} clients, ${games.size} games`);
}, 60000);

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('SIGTERM received, shutting down...');
  db.close();
  server.close();
  process.exit(0);
});

process.on('SIGINT', () => {
  console.log('SIGINT received, shutting down...');
  db.close();
  server.close();
  process.exit(0);
});
