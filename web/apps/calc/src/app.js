// Combat calculator UI. State lives in localStorage; the dataset/importer
// come from the Army Builder modules (adapter.mjs); the dice run in a Web
// Worker (worker.mjs -> engine.mjs).
import { worthIt, pickCombo, comboBeats } from './stratpick.mjs';
import { conditionsMet, ASSUME_LEVELS } from './rules.mjs';
import {
  importArmy, attackerRows, engineWeapon, allVehicleMonster, abilitiesOf,
  defenderProfile, defenderSummary, buildDefender, DATASET_VERSION, armyData, fmtDataDate, dataNewest, ERRATA_RESULT, PRINTED_RESULT, MFM_RESULT, PRINTED_ABILITIES_ASOF,
  setAttachments, withAttachment, attachCandidates, joinCandidates, rosterUnitLabel,
  attackerRules, attackerRuleOn, buildAttacker, choiceProblem, describeConditions, unitIntel, armyIntel, coreFlags, shockFacts,
  phaseSheetInput, gameArmyToText, armyToGame, suggestAttachments, listPointsNow,
} from './adapter.mjs';
import { storeName } from './gamelists.mjs';
import { gameRows, tally, statsBy } from './gamestats.mjs';
import { matchupFor } from '@w40k/geometry/board';
import { listArmies as gameListArmies, getArmy as gameGetArmy, putArmy as gamePutArmy } from '@w40k/builder-core/api';
import { phaseSheet, ticksOf, usageLabel } from './phasesheet.mjs';
import { cribSheet, cribSheetHtml } from './cribsheet.mjs';
import { rulesStatus, unitUpdates, abilityUpdate, UPDATE, longDate } from '@w40k/data/rulesnote';
import { chargeOdds, chargeRollNeeded, CHARGE_MAX } from './engine.mjs';
import { chooseWeapons, families, decisions, adjustCount, overSidearms } from './choose.mjs';
import { CALC_VERSION } from './version.mjs';
import { DEFAULT_ATTACKER_LIST } from './default-list.mjs';
import { makeBackup, describeBackup, applyBackup, undoRestore, backupFileName, normalizeCode, CODE_RE, UNDO_KEY, LAST_KEY } from './backup.mjs';
import { initBoard, boardView, boardAction, boardChange, boardNoteInput, afterRender as boardAfterRender, boardSnapshot, boardRestore, boardShowLive, boardIsLive, boardHasPlan, boardHasLive, boardStartFromPlan, boardPlannedVp, boardLiveStatus, boardShareSnap, persistBoardNow, boardListChanged, _boardDebug, boardSharedText, boardTakeShared, setBoardFold } from './boardview.mjs';
import { packShare, unpackShare, shareTitle, SHARE_PREFIX } from './sharelink.mjs';
import { GAP_TARGETS, gapProfile, gapStats, gapSummary } from './gapfinder.mjs';
import { printSheetHtml } from './printsheet.mjs';
import { armyTricks, PRACTICE_TEXT, isPracticeText, practiceArmy } from './adapter.mjs';
import { boardContext, boardOddsIn, boardEnsurePlan, boardReview } from './boardview.mjs';
import { gameForRecord } from './review.mjs';
import { roundLabel } from './eventview.mjs';
import { pairsComplete, initMission, missionView, missionAction, missionChange, missionAfterRender, scheduleForecast, missionNewGame, missionInProgress, missionScore, missionState, missionSetSavedId, missionLoadGame, missionLoss, missionEnsurePlan, missionSetTab, gameBarHtml, trackerSheetHtml, scoreView, heroHtml, pairWipe, registerHost, branchWins, branchStats, missionNow, pairTable, moveForecasts, forecastBranches, syncWake, _missionDebug } from './missionview.mjs';
import { GAMES_KEY, MISSION_FIELDS, makeGame, checkGame, upsertGame, removeGame, sameGame, summarize, stateText, defaultName } from './games.mjs';
import { initEvent, eventCard, eventAction, eventChange, eventRoundInfo, _eventDebug } from './eventview.mjs';
import { initPacks, packSectionHtml, packAction, packInput } from './packview.mjs';
import { initBrief, briefHtml, oppSheetHtml } from './briefview.mjs';

const LS_KEY = 'w40k_calc_v1';
const TRIALS = 20000;
const app = document.getElementById('app');

// ---------------------------------------------------------------------------
// State

const state = {
  view: 'armies',            // 'game' | 'armies' | 'intel' | 'attack' | 'board' | 'mission'
  gameName: null,            // the name the game on the tracker will be saved under (typed, or given at New game)
  newGameName: '',           // Game step: the name typed for the next new game
  texts: { A: '', B: '' },
  armies: { A: null, B: null }, // parsed (not persisted)
  errors: { A: null, B: null },
  side: 'A',                 // attacking army
  phase: 'shooting',
  boardCounts: {},            // the Board's weapon counts set by hand, per matchup (app.js boardCount)
  setups: {},                // `${side}:${phase}` -> { targetKey, attackers: [], ruleOverrides: {}, defManual: {} }
  attach: { A: null, B: null }, // per army: { [characterRosterIndex]: bodyguardRosterIndex } once edited (null = as listed)
  sheet: null,               // null | 'results' | 'add' | 'attach' | 'join'
  sheetArg: null,            // {side, host} for 'attach', {side, char} for 'join'
  charge: { gap: 9, mod: 0, reroll: false }, // charge odds tool
  intelSide: null,           // army shown on the Intel tab (default: the defender; "By phase": your own army)
  intelMode: 'units',        // 'units' (datasheets) | 'phase' (what the army does, phase by phase) | 'opp' (Their army: the opponent's crib sheet)
  intelPhase: 'all',         // the phase shown in "By phase": 'all' or a phase id of phasesheet.mjs
  grid: null,                // matchup grid: {sig, side, phase, metric, cells, rows, cols, running, done, total}
  gridMetric: 'damage',      // 'damage' (% of wounds) | 'kills' | 'wipe'
  assume: { me: 'abilities', opp: 'max' }, // what the odds take as on, per side (1.215.0): 'always' | 'abilities' | 'max' (+ best stratagem)
  saved: [],                 // saved scenarios (own localStorage key)
  library: [],               // saved army lists (tournament: one per round), own localStorage key
  threats: null,             // threat view: {side, key, rows, cells, done}
  savedNote: null,
  intelQuery: '',
  result: null, busy: false, calcError: null,
  chartMode: null,           // 'models' | 'damage' | null (auto)
  selBar: null,
};

let uidSeq = 1;

// A shared link being viewed (state.viewing): nothing is written to this device's storage, so the viewer's own
// lists, plans and games stay as they were. "Keep a copy" turns it off and saves; "Close" reloads without the link.
const _setItem = Storage.prototype.setItem, _removeItem = Storage.prototype.removeItem;
const _skipped = new Set();
Storage.prototype.setItem = function (k, v) {
  if (state.viewing && this === globalThis.localStorage) { if (!_skipped.has(k)) { _skipped.add(k); console.log(`[calc] shared view: not saving ${k}`); } return; }
  return _setItem.call(this, k, v);
};
Storage.prototype.removeItem = function (k) {
  if (state.viewing && this === globalThis.localStorage) return;
  return _removeItem.call(this, k);
};

// ---- share links (sharelink.mjs): the lists, the attack set-up and the board plan, inside the link
async function makeShareLink(from) {
  const key = `${state.side}:${state.phase}`;
  const p = {
    view: from, ver: CALC_VERSION, names: { A: listLabel('A'), B: listLabel('B') },
    texts: { A: state.texts.A, B: state.texts.B }, attach: state.attach, side: state.side, phase: state.phase,
    setup: state.setups[key] ?? null, board: from === 'board' ? boardShareSnap() : null,
  };
  try {
    const url = `${location.origin}${location.pathname}${SHARE_PREFIX}${await packShare(p)}`;
    state.shareLink = { from, url, title: shareTitle(p) };
    console.log(`[calc] share link (${from}): ${url.length} characters`);
  } catch (e) {
    state.shareLink = { from, error: `Could not make a link on this browser (${e?.message ?? e}).` };
    console.warn('[calc] share link failed', e);
  }
  render();
  if (state.sheet) renderSheet();
}
function shareLinkHtml(from) {
  const s = state.shareLink;
  if (!s || s.from !== from) return '';
  if (s.error) return `<div class="warnbox" id="share-link-box" style="margin-top:8px">${esc(s.error)}</div>`;
  return `<div class="okbox" id="share-link-box" style="margin-top:8px;text-align:left">
    <div class="small"><b>🔗 ${esc(s.title)}</b><br><span class="muted">Anyone with the link sees this, read-only — no account, and it does not touch their own lists. The two lists are inside the link (${(s.url.length / 1024).toFixed(1)} KB).</span></div>
    <input class="sel" id="share-link-url" readonly value="${esc(s.url)}" style="width:100%;margin-top:6px" aria-label="Share link">
    <div class="row" style="gap:6px;margin-top:6px"><button class="btn primary grow" data-action="share-link-copy" id="share-link-copy">${s.copied ? '✓ Copied' : 'Copy link'}</button>${navigator.share ? '<button class="btn grow" data-action="share-link-send">Send…</button>' : ''}<button class="icon-btn" data-action="share-link-close" aria-label="Close">✕</button></div>
  </div>`;
}
function sharedBanner() {
  if (state.shareError) return `<div class="wrap"><div class="warnbox" id="shared-error" style="margin-top:8px;display:flex;gap:8px;align-items:center"><span class="grow">${esc(state.shareError)}</span><button class="icon-btn" data-action="shared-error-close" aria-label="Close">✕</button></div></div>`;
  const v = state.viewing;
  if (!v) return '';
  return `<div class="wrap"><div class="warnbox" id="shared-banner" style="margin-top:8px">
    <div>👁 ${v.loading ? 'Opening a shared link…' : `<b>Shared: ${esc(v.title)}</b>`}</div>
    <div class="tiny" style="margin-top:2px">Read-only: you can look around and try things, but nothing here is saved, and your own lists and plans are untouched.${v.ver && v.ver !== CALC_VERSION ? ` Made with v${esc(v.ver)}.` : ''}</div>
    ${v.loading ? '' : `<div class="row" style="gap:6px;margin-top:6px"><button class="btn primary grow" data-action="shared-keep" id="shared-keep">Keep a copy</button><button class="btn grow" data-action="shared-close" id="shared-close">Close</button></div>`}
  </div></div>`;
}
async function openShared(code) {
  try {
    const p = await unpackShare(code);
    state.viewing = { title: shareTitle(p), ver: p.ver ?? '' };
    state.texts = { A: p.texts.A, B: p.texts.B };
    state.attach = { A: p.attach?.A ?? null, B: p.attach?.B ?? null };
    state.side = p.side === 'B' ? 'B' : 'A';
    state.phase = p.phase === 'fight' ? 'fight' : 'shooting';
    if (p.setup) state.setups = { ...state.setups, [`${state.side}:${state.phase}`]: p.setup };
    for (const a of p.setup?.attackers ?? []) uidSeq = Math.max(uidSeq, (a.uid ?? 0) + 1);
    parseArmy('A'); parseArmy('B');
    if (p.board) boardRestore(p.board);
    const ready = state.armies.A && state.armies.B;
    state.view = ready && (p.view === 'board' || p.view === 'attack') ? p.view : 'armies';
    state.sheet = null;
    console.log(`[calc] opened a shared link: ${state.viewing.title} (made with v${p.ver ?? '?'})`);
  } catch (e) {
    state.viewing = null;
    state.shareError = e?.message ?? String(e);
    history.replaceState(null, '', location.pathname + location.search);
    console.warn('[calc] shared link could not be opened', e);
  }
  render();
  scheduleCalc();
}

function persist() {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify({
      view: state.view, texts: state.texts, side: state.side, phase: state.phase, setups: state.setups,
      attach: state.attach, charge: state.charge, intelSide: state.intelSide, rulesSide: state.rulesSide ?? null, boardCounts: state.boardCounts,
      intelMode: state.intelMode, intelPhase: state.intelPhase, gameName: state.gameName ?? null, lastStep: state.lastStep ?? null, playPane: state.playPane ?? 'score',
      assume: state.assume,
    }));
  } catch { /* storage full / private mode: best effort */ }
}

const LIB_KEY = 'w40k_calc_lists_v1';
function persistLibrary() {
  try { localStorage.setItem(LIB_KEY, JSON.stringify(state.library)); } catch { /* best effort */ }
}
function restoreLibrary() {
  try { state.library = JSON.parse(localStorage.getItem(LIB_KEY) ?? '[]') ?? []; } catch { state.library = []; }
}

// ---- Saved games (games.mjs): a game on the tracker kept under a name, loaded back later
function persistGames() {
  try { localStorage.setItem(GAMES_KEY, JSON.stringify(state.games)); return true; } catch (e) { console.warn('[calc] saved games: storage full', e); return false; }
}
function restoreGames() {
  try { state.games = JSON.parse(localStorage.getItem(GAMES_KEY) ?? '[]') ?? []; } catch { state.games = []; }
  if (!Array.isArray(state.games)) state.games = [];
}
function gameParts() {
  // the default objective plan and board plan are made the first time Mission / Board is opened: make them now,
  // so a game saved before then does not look changed once it is loaded back and those tabs are opened
  if (state.armies.A && state.armies.B) { missionEnsurePlan(); boardEnsurePlan(); }
  return {
    lists: { A: loadedText('A'), B: loadedText('B') }, attach: state.attach, armies: { A: state.armies.A?.faction, B: state.armies.B?.faction },
    board: boardSnapshot(listsSignature({ A: loadedText('A'), B: loadedText('B') })), mission: missionState(), event: eventRoundInfo(), app: CALC_VERSION,
  };
}
const linkedGame = () => { const id = state.mission?.savedId; return id ? state.games.find(g => g.id === id) ?? null : null; };
function gameNote(msg) { state.gameMsg = msg; console.log(`[calc] saved games: ${msg}`); }
/** A saved game is a game between two lists: the tracker stays linked to it only while they are loaded. */
const loadedText = (X) => state.loaded?.[X] ?? state.texts[X];
const sameLists = (rec) => !!rec && rec.lists.A === loadedText('A') && rec.lists.B === loadedText('B');
/**
 * Before a loaded list is replaced: a game is played between two lists, so the game on the tracker is saved
 * (when it is under way) and the tracker starts a new game for the new lists.
 */
function leaveSavedGame(why) {
  const kept = autoSave(why) ?? (missionInProgress() ? linkedGame() : null);
  if (missionInProgress()) {
    missionNewGame();
    if (kept) gameNote(`Saved “${kept.name}”: a list changed, so a new game starts on the tracker. Load it from Saved games to carry on.`);
  } else if (state.mission?.savedId) missionSetSavedId(null);
}
/** Save the game on the tracker: into the saved game it came from, or as a new one. */
/** Practice deployment: one side is the empty stand-in opponent (not a game: never saved as one). */
const practiceSide = () => (state.armies.A?.practice ? 'A' : state.armies.B?.practice ? 'B' : null);
function saveGame({ asNew = false, name = null, why = '' } = {}) {
  if (!state.armies.A || !state.armies.B || practiceSide()) return null;
  const link = linkedGame();
  const linked = asNew || !sameLists(link) ? null : link;
  const rec = makeGame({ ...gameParts(), id: linked?.id, name: name ?? (state.gameName?.trim() || linked?.name || '') });
  const { games, dropped } = upsertGame(state.games, rec);
  state.games = games;
  if (!persistGames()) { gameNote('Could not save: this device has no room left. Delete old saved games or save a backup file.'); return null; }
  missionSetSavedId(rec.id);
  state.gameName = null;
  gameNote(`${why ? `Saved (${why})` : 'Saved'}: “${rec.name}” at ${new Date(rec.saved).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.${dropped.length ? ` The oldest saved game (${dropped.map(g => `“${g.name}”`).join(', ')}) was removed to make room.` : ''}`);
  return rec;
}
/** Before the tracker is replaced: keep the game in progress (only when it changed since it was last saved). */
function autoSave(why = '') {
  if (!state.armies.A || !state.armies.B || practiceSide() || !missionInProgress()) return null;
  if (sameLists(linkedGame()) && sameGame(linkedGame(), gameParts())) return null;
  return saveGame({ why });
}
function loadGame(id) {
  let rec = state.games.find(g => g.id === id);
  if (!rec) return;
  const ok = checkGame(rec);
  if (!ok.ok) { gameNote(ok.why); return; }
  const kept = autoSave('before loading another game');
  // (the game itself may have just been saved again: load it as it is now)
  rec = state.games.find(g => g.id === id) ?? rec;
  const listsChanged = state.texts.A !== rec.lists.A || state.texts.B !== rec.lists.B || JSON.stringify(state.attach) !== JSON.stringify(rec.attach);
  state.texts = { ...rec.lists };
  state.attach = { A: rec.attach?.A ?? null, B: rec.attach?.B ?? null };
  parseArmy('A'); parseArmy('B');
  if (listsChanged) {
    for (const st of Object.values(state.setups)) { st.attackers = []; st.targetKey = null; st.defOverrides = {}; }
    state.grid = null; state.result = null;
  }
  boardRestore(rec.board);
  missionLoadGame(rec.mission, rec.id, MISSION_FIELDS);
  state.view = 'mission';
  gameNote(`Loaded “${rec.name}” (${stateText(rec)}).${kept ? ` The game that was on the tracker is saved as “${kept.name}”.` : ''}`);
}
/**
 * 📼 Review this game (1.226.0): the saved game on the tracker (loaded first unless it is already there) becomes the
 * Board's "As played" plan, with the branch map to try other decisions from any turn (boardview boardReview).
 */
function reviewGame(id) {
  const rec = state.games.find(g => g.id === id);
  if (!rec) return;
  const ok = checkGame(rec);
  if (!ok.ok) { gameNote(ok.why); return; }
  const here = state.mission?.savedId === id && sameLists(rec);
  if (!here) {
    loadGame(id);
    if (state.mission?.savedId !== id) return;
  }
  const g = state.games.find(x => x.id === id) ?? rec;
  const r = boardReview({ id, name: g.name, at: g.saved, mission: state.mission });
  if (!r.ok) { if (!here) state.view = 'mission'; gameNote(`“${g.name}” cannot be reviewed: ${r.why}`); return; }
  state.view = 'board';
  gameNote(`Reviewing “${g.name}” on the Board (“${r.name}”)${r.made ? '' : ', brought up to date'}.`);
  console.log(`[calc] review: "${g.name}" (${id}) ${here ? 'from the tracker' : 'loaded'}, plan "${r.name}"${r.notes?.length ? ` (${r.notes.length} note(s))` : ''}`);
}
const fmtSaved = (iso) => { const d = new Date(iso); return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`; };
function gameRowsHtml() {
  const cur = state.mission?.savedId;
  return state.games.map(g => {
    const s = summarize(g);
    const me = s.me, opp = me === 'A' ? 'B' : 'A';
    return `<div class="game-row${g.id === cur ? ' on' : ''}" data-game="${esc(g.id)}">
      <div class="grow"><div><b>${esc(g.name)}</b>${g.id === cur ? ' <span class="pill good">on the tracker</span>' : ''}</div>
        <div class="tiny muted">${esc(s.factions.A)} v ${esc(s.factions.B)} · ${esc(stateText(g))} · <b class="score">${s.score[me]}–${s.score[opp]}</b> VP · saved ${esc(fmtSaved(g.saved))}</div></div>
      ${(g.mission?.game?.turnsDone ?? 0) > 0 || s.over ? `<button class="btn ghost" data-action="game-review" data-id="${esc(g.id)}" aria-label="Review ${esc(g.name)}: what if you had decided differently" title="Go back over this game on the Board: branch at any turn and compare with what happened">📼 Review</button>` : ''}
      <button class="btn" data-action="game-load" data-id="${esc(g.id)}" aria-label="Load ${esc(g.name)}">Load</button>
      <button class="icon-btn" data-action="game-delete" data-id="${esc(g.id)}" aria-label="Delete ${esc(g.name)}">✕</button></div>`;
  }).join('');
}
/** The Saved games card: on the Play view (save and load) and on the Armies tab (load). */
// ---- my statistics from the saved games (gamestats.mjs): finished battles only
const dispCache = new Map();
function dispOfText(text) {
  if (!dispCache.has(text)) { let d = null; try { d = importArmy(text).roster.force_disposition ?? null; } catch { d = null; } dispCache.set(text, d); }
  return dispCache.get(text);
}
function missionOfGame(rec) {
  const me = rec.mission?.me ?? 'A', opp = me === 'A' ? 'B' : 'A', st = rec.board?.settings ?? {};
  const mine = st[`disp${me}`] ?? dispOfText(rec.lists?.[me] ?? ''), theirs = st[`disp${opp}`] ?? dispOfText(rec.lists?.[opp] ?? '');
  return mine && theirs ? matchupFor(mine, theirs)?.mine ?? null : null;
}
function statsHtml() {
  const rows = gameRows(state.games, missionOfGame);
  if (!rows.length) return '<p class="tiny muted" id="my-stats" style="margin-top:8px">📊 Your statistics appear here once a saved game has ended (“End the battle” on Play).</p>';
  const t = tally(rows);
  const pctTxt = (p) => (p == null ? '–' : `${Math.round(p * 100)}%`);
  const table = (title, key) => {
    const by = statsBy(rows, key);
    if (!by.length) return '';
    return `<div class="lab tiny muted" style="margin-top:8px">${title}</div><table class="dist" data-stats="${key}"><thead><tr><th></th><th>Games</th><th>W-L-D</th><th>Win</th><th>VP</th></tr></thead><tbody>
      ${by.map(r => `<tr><td>${esc(r.key === 'first' ? 'Going first' : r.key === 'second' ? 'Going second' : key === 'layout' ? `Layout ${r.key}` : r.key)}</td><td>${r.n}</td><td>${r.w}-${r.l}-${r.d}</td><td>${pctTxt(r.winRate)}</td><td>${Math.round(r.vpFor)}–${Math.round(r.vpAgainst)}</td></tr>`).join('')}</tbody></table>`;
  };
  return `<details class="more" id="my-stats" style="margin-top:10px"><summary>📊 My statistics: ${t.n} game${t.n === 1 ? '' : 's'}, ${t.w}-${t.l}-${t.d} (${pctTxt(t.winRate)})</summary>
    <div class="small" style="margin-top:6px">Average score <b>${Math.round(t.vpFor)}–${Math.round(t.vpAgainst)}</b> · primary ${Math.round(t.primary)} · secondary ${Math.round(t.secondary)} per game.</div>
    ${table('By opponent', 'oppFaction')}${table('By my army', 'myFaction')}${table('By mission (my primary)', 'mission')}${table('By layout', 'layout')}${table('Going first or second', 'first')}
    <div class="tiny muted" style="margin-top:6px">From your saved games whose battle was ended on the tracker; a draw counts as half a win. Kept on this device only.</div></details>`;
}

function gamesCard(where) {
  const n = state.games.length;
  const list = n ? `<div class="game-list" id="game-list-${where}">${gameRowsHtml()}</div>` : '<p class="hint" style="margin:6px 0">No saved games yet.</p>';
  const msg = state.gameMsg ? `<div class="small" id="game-msg-${where}" style="margin-top:6px">${esc(state.gameMsg)}</div>` : '';
  const linked = sameLists(linkedGame()) ? linkedGame() : null;
  const same = linked && sameGame(linked, gameParts());
  const name = state.gameName ?? linked?.name ?? defaultName({ armies: { A: state.armies.A?.faction, B: state.armies.B?.faction }, event: eventRoundInfo() });
  return `<div class="card" id="play-games"><div class="row" style="align-items:baseline;gap:8px"><div class="title">Saved games</div>
    <div class="tiny muted grow" id="game-status" title="Games are also saved when the battle ends, before New game, before another game is loaded and when a list changes.">${linked ? (same ? `Saved ${esc(fmtSaved(linked.saved))}` : 'Changes not saved yet') : 'This game is not saved yet'}</div></div>
    <div class="row" style="gap:6px;margin-top:6px">
      <input class="sel grow" data-input="game-name" id="game-name" value="${esc(name)}" maxlength="80" aria-label="Name of this game">
      <button class="btn primary" data-action="game-save" id="game-save">💾 Save</button>
    </div>
    ${linked ? '<button class="btn ghost block" style="margin-top:6px" data-action="game-save-new" id="game-save-new">Save as a new game</button>' : ''}${msg}
    ${n ? `<details class="more" data-details="games-play" ${state.openGamesPlay ? 'open' : ''} style="margin-top:8px"><summary>Load a saved game (${n})</summary>${list}</details>` : ''}
  </div>`;
}

const SAVED_KEY = 'w40k_calc_saved_v1';
function persistSaved() {
  try { localStorage.setItem(SAVED_KEY, JSON.stringify(state.saved)); } catch { /* best effort */ }
}
function restoreSaved() {
  try { state.saved = JSON.parse(localStorage.getItem(SAVED_KEY) ?? '[]') ?? []; } catch { state.saved = []; }
}
// Which lists a scenario was made with (unit keys are only valid for them).
function listsSignature(texts = state.texts) {
  const str = JSON.stringify([texts.A, texts.B, state.attach]);
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

function hashStr(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
// one army's list and attachments (a plan made with this list can be reused against another opponent)
function sideSig(X) { return hashStr(JSON.stringify([state.texts[X], state.attach[X]])); }
// "Orks – Calc Test Waaagh"
function listLabel(X) {
  const a = state.armies[X];
  return a ? `${a.faction}${a.name && a.name !== 'Army' ? ` – ${a.name}` : ''}` : '';
}

function restore() {
  try {
    const s = JSON.parse(localStorage.getItem(LS_KEY) ?? 'null');
    if (!s) return;
    Object.assign(state, {
      view: s.view ?? 'armies', texts: s.texts ?? { A: '', B: '' }, side: s.side ?? 'A',
      phase: s.phase ?? 'shooting', setups: s.setups ?? {}, attach: s.attach ?? { A: null, B: null },
      charge: s.charge ?? { gap: 9, mod: 0, reroll: false }, intelSide: s.intelSide ?? null, rulesSide: s.rulesSide ?? null,
      intelMode: ['phase', 'opp'].includes(s.intelMode) ? s.intelMode : 'units', intelPhase: s.intelPhase ?? 'all', gameName: s.gameName ?? null, lastStep: s.lastStep ?? null, playPane: s.playPane === 'table' ? 'table' : 'score',
      boardCounts: s.boardCounts ?? {},
      assume: { me: ASSUME_LEVELS.includes(s.assume?.me) ? s.assume.me : 'abilities', opp: ASSUME_LEVELS.includes(s.assume?.opp) ? s.assume.opp : 'max' },
    });
    for (const st of Object.values(state.setups)) for (const a of st.attackers ?? []) uidSeq = Math.max(uidSeq, (a.uid ?? 0) + 1);
  } catch { /* corrupt: start fresh */ }
}

const other = (s) => (s === 'A' ? 'B' : 'A');
const atkArmy = () => state.armies[state.side];
const defArmy = () => state.armies[other(state.side)];

// ---- Assumed rules (1.215.0): what the odds take as on for an attack, by whose attack it is. 'always': the rules
// that are always on (as before); 'abilities': every ability whose situation could hold (charged, stood still, on an
// objective, the target below half ...); 'max': those, the abilities used or named in play (once per battle, an
// oath's target ...) and the attacker's best stratagem for the phase (the worker tries each: choose.mjs-like).
// Default: your attacks 'abilities', the opponent's 'max' - the danger is not played down. A rule switched on or off
// by hand wins.
const ASSUME_NAMES = { always: 'Always-on rules', abilities: 'All abilities', max: 'All abilities + best stratagem' };
const meSide = () => (practiceSide() ? other(practiceSide()) : state.mission?.me ?? 'A');
let assumeCap = null;   // 'abilities' while the stratagem hints and odds run: those try each stratagem themselves
function assumeOf(army) {
  const side = armySide(army);
  if (!side) return 'always';
  const mine = side === meSide();
  const lv = (mine ? state.assume?.me : state.assume?.opp) ?? (mine ? 'abilities' : 'max');
  return assumeCap && lv === 'max' ? assumeCap : lv;
}
const assumeSig = () => `${meSide()}:${state.assume?.me ?? ''}:${state.assume?.opp ?? ''}`;
function withAssumeCap(cap, fn) { const was = assumeCap; assumeCap = cap; try { return fn(); } finally { assumeCap = was; } }
/** The stratagems the setting may give one attacker ('max'): each one it can use in the phase (every option of a
 * choice), none when a stratagem was switched on by hand; one switched off by hand is not tried. */
function assumedStrats(e, rules, ctx) {
  const strats = rules.filter(r => r.kind === 'stratagem');
  if (strats.some(r => e.ruleOverrides?.[r.id] === true)) return [];
  // the stratagem's own limits (keywords of the target, of the unit) still hold; its situation is assumed
  return strats.filter(r => e.ruleOverrides?.[r.id] !== false && conditionsMet(r.conds, { ...ctx, assume: 'max' }));
}
const stratInfo = (r) => ({ id: r.id, name: String(r.source ?? r.id).replace(/\s*\(\d+CP\)$/, ''), label: r.label ?? '', cp: r.cp ?? 1 });
/** The control: what the odds assume for your attacks and the opponent's (grid, threats, Attack tab, Board). */
function assumeHtml(id = 'assume') {
  const opts = [['always', 'Always-on'], ['abilities', 'Abilities'], ['max', '+ Stratagem']];
  return `<div class="assume-ctl" id="${id}" data-me="${esc(state.assume?.me ?? '')}" data-opp="${esc(state.assume?.opp ?? '')}">
    <div class="row" style="gap:6px;align-items:center;margin-top:4px"><span class="tiny" style="min-width:86px">Your attacks</span>${seg('assume-me', state.assume?.me, opts, 'compact')}</div>
    <div class="row" style="gap:6px;align-items:center;margin-top:4px"><span class="tiny" style="min-width:86px">Their attacks</span>${seg('assume-opp', state.assume?.opp, opts, 'compact')}</div>
    <div class="tiny muted" style="margin-top:2px">Abilities: every ability as if its condition is met (charged, on an objective, target below half…). + Stratagem: also once-per-battle abilities and the attacker's best stratagem for the phase. Yours: army ${meSide()}. A rule you switch on or off by hand wins.</div></div>`;
}
const stratNote = (r) => (r?.strat ? `with ${r.strat.name} (${r.strat.cp}CP)` : '');

// ---- Models left. One record per unit for the game on the tracker (Play: saved with it, cleared by New
// game): { [side]: { [unitKey]: { [groupKey]: { count, woundsLeftFirst } } } }. The same record is used wherever the
// unit is: the target on the Attack tab (casualties, a damaged model), an attacker (fewer models, fewer weapons),
// the matchup grids and the Board (fewer bases). Group keys are defenderProfile's `${member}:${i}`.
const PROFILE_CACHE = new WeakMap();
function profileFor(cu, army) { let p = PROFILE_CACHE.get(cu); if (!p) { p = defenderProfile(cu, army); PROFILE_CACHE.set(cu, p); } return p; }
const armySide = (army) => (army && state.armies.A === army ? 'A' : army && state.armies.B === army ? 'B' : null);
// Each loss is kept with the battle round it happened in (g.lossLog[side][unit][group][round] = { lost, wl }):
// a Board turn shows the models left by its round (Deploy: round 0, Turn N: round N); the Attack tab uses the
// tracker's battle round, or the Board turn it was opened from (state.atkRound).
const lossRound = () => state.atkRound ?? state.mission?.game?.round ?? 1;
// log: another record of models lost (a game under review, 1.226.0: kept with its board plan), not the tracker's
function lossesOf(side, unitKey, R = lossRound(), log = null) {
  const U = side && unitKey ? (log ?? state.mission?.game?.lossLog)?.[side]?.[unitKey] : null;
  if (!U) return {};
  const cu = state.armies[side]?.units.find(u => u.key === unitKey);
  if (!cu) return {};
  const out = {};
  for (const g of profileFor(cu, state.armies[side]).groups) {
    const G = U[g.key];
    if (!G) continue;
    let lost = 0, wl = null, wr = -1;
    for (const [r, e] of Object.entries(G)) {
      const rn = Number(r);
      if (rn > R) continue;
      lost += e.lost ?? 0;
      if (e.wl != null && rn > wr) { wr = rn; wl = e.wl; }
    }
    const o = {}, left = Math.max(0, g.count - lost);
    if (left < g.count) o.count = left;
    if (wl != null && wl < g.W && left > 0) o.woundsLeftFirst = wl;
    if (Object.keys(o).length) out[g.key] = o;
  }
  return out;
}
/** Each model group of a unit with how many are left: [{ key, name, count, left, W, wl, character, member }] */
function groupsLeft(side, cu, round = lossRound(), log = null) {
  const army = state.armies[side];
  if (!cu || !army) return [];
  const ovr = lossesOf(side, cu.key, round, log);
  const groups = profileFor(cu, army).groups;
  const twice = (n) => groups.filter(x => x.name === n).length > 1;
  return groups.map(g => ({ key: g.key, name: twice(g.name) && g.wargearNames?.length ? `${g.name} (${g.wargearNames.slice(0, 2).join(', ')})` : g.name, count: g.count, W: g.W, character: g.character, member: g.member, left: ovr[g.key]?.count ?? g.count, wl: ovr[g.key]?.woundsLeftFirst ?? g.W }));
}
/**
 * The order models are taken off a unit with the whole-unit stepper: plain models first (the biggest group of
 * bodyguard models), then the smaller groups (sergeants, special and heavy weapons), attached characters last.
 * A model given back goes to the last group in that order that has lost one.
 */
function lossOrder(gs) {
  return [...gs].sort((a, b) => (a.character - b.character) || (b.count - a.count) || String(a.key).localeCompare(String(b.key)));
}
/** "Models left" steppers for one unit (Attack tab attacker / target, Board panel). wounds: also the damaged model's wounds. */
function lossSteppers(side, cu, { wounds = false, round = lossRound() } = {}) {
  const rd = `data-round="${round}"`;
  const gs = groupsLeft(side, cu, round);
  const left = gs.reduce((a, g) => a + g.left, 0), total = gs.reduce((a, g) => a + g.count, 0);
  const whole = gs.length > 1 ? `<div class="weapon loss-unit" data-loss-unit="${esc(cu.key)}"><div class="grow"><div class="wname">Whole unit</div>
      <div class="wstats">Plain models go first, then sergeants and special weapons; characters last</div></div>
      <div class="stepper"><button data-action="loss-unit" data-side="${side}" data-unit="${esc(cu.key)}" data-delta="-1" ${rd} aria-label="One model fewer (plain models first)">−</button>
      <div class="val">${left}/${total}</div>
      <button data-action="loss-unit" data-side="${side}" data-unit="${esc(cu.key)}" data-delta="1" ${rd} aria-label="One model back">+</button></div></div>` : '';
  return whole + gs.map(g => `<div class="weapon" data-loss-group="${esc(g.key)}"><div class="grow"><div class="wname">${esc(g.name)}${g.character ? ' <span class="muted tiny">(character)</span>' : ''}</div>
      <div class="wstats">W${g.W} · models left</div></div>
      <div class="stepper"><button data-action="loss" data-side="${side}" data-unit="${esc(cu.key)}" data-group="${esc(g.key)}" data-field="count" data-delta="-1" ${rd} aria-label="One ${esc(g.name)} fewer">−</button>
      <div class="val">${g.left}/${g.count}</div>
      <button data-action="loss" data-side="${side}" data-unit="${esc(cu.key)}" data-group="${esc(g.key)}" data-field="count" data-delta="1" ${rd} aria-label="One ${esc(g.name)} more">+</button></div></div>
      ${wounds && g.W > 1 && g.left > 0 ? `<div class="weapon" style="border-top:0;padding-top:0"><div class="grow"><div class="wstats">Wounds left on one damaged ${esc(g.name)}</div></div>
      <div class="stepper"><button data-action="loss" data-side="${side}" data-unit="${esc(cu.key)}" data-group="${esc(g.key)}" data-field="woundsLeftFirst" data-delta="-1" ${rd} aria-label="Damage ${esc(g.name)}">−</button>
      <div class="val">${g.wl}/${g.W}</div>
      <button data-action="loss" data-side="${side}" data-unit="${esc(cu.key)}" data-group="${esc(g.key)}" data-field="woundsLeftFirst" data-delta="1" ${rd} aria-label="Heal ${esc(g.name)}">+</button></div></div>` : ''}`).join('');
}
const asOf = () => (state.atkRound != null ? `As of ${state.atkRound ? `Turn ${state.atkRound}` : 'deployment'} (the Board turn you came from).` : `As of battle round ${lossRound()} (Play).`);
const lossCount = (side, cu, round = lossRound()) => { const gs = groupsLeft(side, cu, round); return { left: gs.reduce((a, g) => a + g.left, 0), total: gs.reduce((a, g) => a + g.count, 0), damaged: gs.some(g => g.wl < g.W) }; };

function setup() {
  const key = `${state.side}:${state.phase}`;
  if (!state.setups[key]) state.setups[key] = { targetKey: null, attackers: [], ruleOverrides: {}, defManual: {} };
  const s = state.setups[key];
  s.ruleOverrides ??= {};
  s.defManual ??= {};
  s.defOverrides ??= {};   // targetKey -> { groupKey: {count, woundsLeftFirst} } (casualties / damage)
  return s;
}

function parseArmy(side) {
  const text = state.texts[side];
  state.armies[side] = null;
  state.errors[side] = null;
  if (!text.trim()) return;
  if (isPracticeText(text)) {
    // practice deployment: the other side is empty (no opponent)
    state.armies[side] = practiceArmy();
    (state.loaded ??= {})[side] = text;
    return console.log(`[calc] army ${side}: no opponent (practice deployment)`);
  }
  try {
    state.armies[side] = importArmy(text);
    (state.loaded ??= {})[side] = text;   // the list this army was read from (the box can be edited before the next Load)
    if (state.attach[side]) setAttachments(state.armies[side], state.attach[side]);
    else {
      // attachments chosen for this list before (the list itself may not say them; not for a shared link: it carries its own)
      if (state.viewing) return console.log(`[calc] army ${side}: ${state.armies[side].faction}, ${state.armies[side].units.length} units (shared)`);
      const rem = attachMemory()[listKey(text)];
      if (rem && Object.keys(rem).length) {
        setAttachments(state.armies[side], rem);
        state.attach[side] = state.armies[side].attachments;
        state.armies[side].attachRemembered = true;
        console.log(`[calc] army ${side}: attachments remembered for this list (${Object.keys(rem).length})`);
      }
    }
    console.log(`[calc] army ${side}: ${state.armies[side].faction}, ${state.armies[side].units.length} units`);
  } catch (e) {
    state.errors[side] = e.message ?? String(e);
    console.warn(`[calc] army ${side} parse failed`, e);
  }
}

// Attachments set by hand, remembered per list (the same list loaded again — pasted, from the library, from the
// game, at an event round — gets them back): { [hash of the list text]: { [characterIndex]: bodyguardIndex } }.
const ATTACH_KEY = 'w40k_calc_attach_v1';
const listKey = (text) => hashStr(String(text ?? '').replace(/\s+/g, ' ').trim());
function attachMemory() { try { return JSON.parse(localStorage.getItem(ATTACH_KEY) ?? '{}') ?? {}; } catch { return {}; } }
function rememberAttach(text, att) {
  const m = attachMemory(), k = listKey(text);
  if (att) m[k] = att; else delete m[k];
  const keys = Object.keys(m);
  if (keys.length > 200) for (const old of keys.slice(0, keys.length - 200)) delete m[old];
  try { localStorage.setItem(ATTACH_KEY, JSON.stringify(m)); } catch { /* best effort */ }
}

// Attach / detach a character (roster index) to a bodyguard (roster index, null = detach)
// in army `side`.
function applyAttach(side, charIdx, hostIdx) {
  const army = state.armies[side];
  if (!army) return;
  console.log(`[calc] army ${side}: ${rosterUnitLabel(army, charIdx)} ${hostIdx == null ? 'detached' : `attached to ${rosterUnitLabel(army, hostIdx)}`}`);
  applyAttachments(side, withAttachment(army, charIdx, hostIdx));
}

// Install a whole attachments map, keeping every setup that pointed at the
// affected units valid: a character that joins a unit stops being its own
// combat unit, so whatever targeted / attacked with it now uses the joined unit.
function applyAttachments(side, att, { edited = true } = {}) {
  const army = state.armies[side];
  if (!army) return;
  const before = { ...(army.attachments ?? {}) };
  setAttachments(army, att);
  state.attach[side] = edited ? army.attachments : null;
  rememberAttach(state.loaded?.[side] ?? state.texts[side], edited ? army.attachments : null);
  const remap = new Map();
  for (const [c, b] of Object.entries(army.attachments)) if (before[c] !== b && b != null) remap.set(`u${c}`, `u${b}`);
  const valid = new Set(army.units.map(u => u.key));
  for (const [key, st] of Object.entries(state.setups)) {
    const [atkSide] = key.split(':');
    if (atkSide === side) {
      const seen = new Set();
      st.attackers = (st.attackers ?? []).map(a => ({ ...a, unitKey: remap.get(a.unitKey) ?? a.unitKey }))
        .filter(a => valid.has(a.unitKey) && !seen.has(a.unitKey) && seen.add(a.unitKey));
    } else if (st.targetKey) {
      st.targetKey = remap.get(st.targetKey) ?? st.targetKey;
      if (!valid.has(st.targetKey)) st.targetKey = null;
    }
  }
}

// ---------------------------------------------------------------------------
// Derived data

function targetUnit() {
  const d = defArmy();
  const s = setup();
  if (!d) return null;
  return d.units.find(u => u.key === s.targetKey) ?? null;
}

function targetInfo() {
  const cu = targetUnit();
  if (!cu) return null;
  const profile = defenderProfile(cu, defArmy());
  return { cu, profile, summary: defenderSummary(profile) };
}

function enabledRules(profile, s) {
  const on = new Set();
  for (const r of profile.rules) {
    const o = s.ruleOverrides[r.id];
    if (o === true || (o == null && r.auto)) on.add(r.id);
  }
  return on;
}

// The engine defender of the target as it is set up on the Attack tab (rules on, casualties, manual modifiers).
function currentDefender(tinfo, phase = state.phase) {
  const s = setup();
  return buildDefender(tinfo.profile, enabledRules(tinfo.profile, s), phase, s.defManual, lossesOf(other(state.side), s.targetKey));
}

// Weapon choice (choose.mjs): the engine scores every legal option against this target. Remembered per
// problem (unit + rules + situation + target as set up), so a re-render costs nothing.
const choiceCache = new Map();
function chooseCached(problem) {
  const key = JSON.stringify(problem);
  let hit = choiceCache.get(key);
  if (!hit) {
    hit = chooseWeapons(problem, { context: 'always' });     // one unit, on the page: always checked with its whole attack
    if (hit.sims) console.log(`[calc] weapon choice: ${problem.attacker?.name} (${problem.phase}) - ${hit.sims} option run(s)`);
    choiceCache.set(key, hit);
    if (choiceCache.size > 400) choiceCache.delete(choiceCache.keys().next().value);
  }
  return hit;
}

/**
 * The weapon rows of an attacker entry with the number of weapons that attack.
 * A count set by hand wins; the others are chosen (the best legal weapons and
 * profiles against this target). opt.defer: do not choose here (the worker does,
 * for the grid and the unit-against-unit odds) - rows then carry the first guess.
 * Each row: count (after "models in range"), full (before it), manual, fam
 * (family of rows whose counts depend on each other, or null), note (the
 * scores behind the choice).
 */
function rowsFor(entry, tinfo, army = atkArmy(), phase = state.phase, opt = {}) {
  const cu = army?.units.find(u => u.key === entry.unitKey);
  if (!cu) return { cu: null, rows: [] };
  const body = bodyguardModels(cu);
  const inRange = entry.inRange != null ? Math.max(0, Math.min(body.total, entry.inRange)) : null;
  if (tinfo) tinfo.defender ??= currentDefender(tinfo, phase);
  const base = attackerRows(cu, phase, tinfo?.summary ?? null, { shooting: entry.mods?.shootingType ?? 'normal', cqOther: !!entry.mods?.engagedOther, targetEngaged: !!tinfo?.defender?.mods?.engagedMV });
  let problem = null, auto = null;
  if (tinfo && base.length) {
    const { rules, on } = rulesFor(entry, cu, tinfo, army, phase);
    problem = choiceProblem(cu, base, entry.mods, rules, on, phase, tinfo.defender, tinfo.summary);
    if (!opt.defer) auto = chooseCached(problem);
  }
  const fam = auto?.families ?? (problem ? families(problem) : new Map());
  // Which profile or weapon is best depends on the target: counts set by hand for rows that are a choice
  // hold for the target they were set against only (a Hunter profile set by hand would otherwise make no
  // attacks against the next target). Counts of weapons with nothing to choose stay.
  const tkey = tinfo?.cu?.key ?? null;
  const stale = entry.countsFor != null && tkey != null && entry.countsFor !== tkey;
  const manualOf = (r) => { const v = entry.counts?.[r.id]; return v == null || (stale && fam.get(r.id) != null) ? null : v; };
  // a family with one count set by hand is set by hand as a whole (its other rows: 0)
  const byHand = new Set(base.filter(r => fam.get(r.id) != null && manualOf(r) != null).map(r => fam.get(r.id)));
  // models left (the game on the tracker): the weapons of the models that are left. In a group whose models carry
  // different weapons, the plain models go first and the special weapons last: weapons every model has drop with
  // each loss, the most common loadout (e.g. 7 bolt carbines) loses the next models, and the rarer weapons (e.g.
  // 2 plasma guns) only go once those are gone.
  const gl = new Map(groupsLeft(armySide(army), cu).map(g => [g.key.replace(':', '.'), g]));
  const bodyAlive = [...gl.values()].filter(g => body.members.has(g.member)).reduce((a, g) => a + g.left, 0);
  const plainOf = new Map();          // group -> the most common weapon count short of every model
  for (const r of base) for (const p of r.parts ?? []) { const g = gl.get(p.g); if (g && p.n < g.count) plainOf.set(p.g, Math.max(plainOf.get(p.g) ?? 0, p.n)); }
  const partLeft = (p) => {
    const g = gl.get(p.g);
    if (!g || g.left >= g.count) return p.n;
    const c = g.count, lost = c - g.left, P = plainOf.get(p.g) ?? 0;
    if (p.n >= c) return g.left;                              // every model has it
    const lostPlain = Math.min(lost, P), S = c - P, rest = lost - lostPlain;
    if (p.n === P) return P - lostPlain;                      // the plain models' weapon goes first
    return S > 0 ? Math.max(0, Math.round(p.n * Math.max(0, S - rest) / S)) : 0;   // special weapons last
  };
  const leftOf = (r) => (r.parts ?? []).reduce((a, p) => a + partLeft(p), 0);
  const rows = base.map(r => {
    const f = fam.get(r.id) ?? null;
    const manual = manualOf(r);
    const chosen = f != null && byHand.has(f) ? 0 : (auto?.counts[r.id] ?? r.count);
    const full = r.blocked ? 0 : Math.min(r.max, manual ?? chosen);
    const lm = r.parts?.length ? leftOf(r) : r.max;
    // a count set by hand, or a fixed weapon, is capped by the models left that carry it; a choice the app made
    // (one of several profiles or weapons) shrinks with them
    const mine = lm >= r.max ? full : manual != null || f == null ? Math.min(full, lm) : Math.round(full * lm / Math.max(1, r.max));
    const isManual = manual != null || (f != null && byHand.has(f));
    const isBody = body.members.has(Number(String(r.id).split(':')[0]));
    // models in range: scale the bodyguard models' weapons; attached characters stay in. A count set by hand (− / +)
    // is the player's own number and is not scaled again (1.206.0: a single model the Board said could not see the
    // target was stuck at 0 - + raised the count underneath, the scaling took it back to 0)
    const count = inRange != null && isBody && !isManual ? Math.round(mine * Math.min(inRange, bodyAlive) / Math.max(1, bodyAlive)) : mine;
    // Each weapon's own range (shooting), as a hint only - the Board is an approximation, so nothing is cut: the
    // player takes a weapon out with − if it really cannot reach. entry.inRangeBy (the Board's line of sight: per
    // weapon range, the models that see the target within it - { [range]: { body, lead, leadTotal } }) or, without
    // it, the distance set on the Attack tab.
    const R = phase === 'fight' ? NaN : parseFloat(r.range);
    const rb = Number.isFinite(R) ? entry.inRangeBy?.[R] ?? null : null;
    const reach = rb ? { n: isBody ? Math.min(rb.body, bodyAlive) : rb.lead, of: isBody ? bodyAlive : rb.leadTotal, range: R }
      : !entry.inRangeBy && Number.isFinite(R) && entry.mods?.distance != null && R < entry.mods.distance ? { out: true, range: R, distance: entry.mods.distance } : null;
    return { ...r, count, full, left: lm < r.max ? lm : null, manual: isManual, fam: f, note: auto?.notes.get(r.id) ?? null, reach };
  });
  return { cu, rows, inRange, bodyTotal: body.total, bodyAlive, problem, stale };
}

/**
 * The attacking unit's strength from what the game has recorded (1.212.0): models left, and for a one-model unit
 * (a Dreadnought, a lone character) the wounds it has left - below starting strength once it has lost a wound, below
 * half-strength under half its wounds. -> { one, W, wl, start, half, damagedAt, damaged }
 * damaged: at or under its Damaged X (24.39) on its wounds left, so -1 to hit without a tap.
 */
function selfStrength(army, cu) {
  const side = armySide(army);
  const none = { one: false, W: 0, wl: 0, start: false, half: false, damagedAt: 0, damaged: false };
  if (!side || !cu) return none;
  const gs = groupsLeft(side, cu);
  const left = gs.reduce((a, g) => a + g.left, 0), total = gs.reduce((a, g) => a + g.count, 0);
  const damagedAt = coreFlags(cu).damaged || 0;
  if (total === 1 && gs.length === 1 && gs[0].W > 1) {
    const g = gs[0], wl = g.left ? g.wl : 0;
    return { one: true, W: g.W, wl, start: wl < g.W, half: wl * 2 < g.W, damagedAt, damaged: !!damagedAt && wl > 0 && wl <= damagedAt };
  }
  return { ...none, start: left < total, half: left * 2 < total, damagedAt };
}
// Models lost (or, for a one-model unit, wounds) leave this attacking unit below half strength?
function selfBelowHalfAuto(army, cu) { return selfStrength(army, cu).half; }
// ... below its starting strength?
function selfBelowStartAuto(army, cu) { return selfStrength(army, cu).start; }
/** The attacker's manual mods, with Damaged (-1 to hit) switched on when its wounds left say so. */
function modsWithDamage(mods, army, cu) {
  const m = mods ?? {};
  return !m.damaged && selfStrength(army, cu).damaged ? { ...m, damaged: true } : m;
}
// Casualties set on the target leave it below half strength?
function targetBelowHalfAuto(tinfo) {
  if (!tinfo?.profile) return false;
  const s = setup();
  const ovr = s.targetKey === tinfo.cu?.key ? lossesOf(other(state.side), s.targetKey) : {};
  const start = tinfo.profile.groups.reduce((a, g) => a + g.count, 0);
  const left = tinfo.profile.groups.reduce((a, g) => a + (ovr[g.key]?.count ?? g.count), 0);
  return left * 2 < start;
}

// The non-character part of a combat unit (what "models in range" counts).
function bodyguardModels(cu) {
  const ms = cu.members.filter(m => m.role !== 'leader');
  return { members: new Set(ms.map(m => m.index)), total: ms.reduce((a, m) => a + (m.ru.model_count ?? 1), 0) };
}

// A unit's Toughness: the highest among its non-CHARACTER models (the bodyguard's in an attached unit), else among all.
function unitToughness(groups) {
  const g = groups.filter(x => !x.character && x.T != null);
  const use = g.length ? g : groups.filter(x => x.T != null);
  return use.length ? Math.max(...use.map(x => x.T)) : null;
}

// Attacker rules (abilities, detachment rule, stratagems) for an attacker entry,
// with which ones are on given its situation chips and the current target.
function rulesFor(e, cu, tinfo, army = atkArmy(), phase = state.phase) {
  const { rules, stratText } = attackerRules(cu, army);
  const m = e.mods ?? {};
  const ctx = {
    charged: !!m.charged, stationary: !!m.stationary, halfRange: !!m.halfRange,
    targetKeywords: tinfo?.profile.keywords ?? [], attackerKeywords: cu.keywords,
    // situation chips (shown only when one of this unit's rules depends on them)
    onObjective: !!m.onObjective, doctrine: m.doctrine ?? '', targetShocked: !!m.targetShocked,
    targetBelowHalf: !!m.targetBelowHalf || targetBelowHalfAuto(tinfo), selfBelowHalf: !!m.selfBelowHalf || selfBelowHalfAuto(army, cu),
    selfBelowStart: !!m.selfBelowStart || selfBelowStartAuto(army, cu),
    ingress: !!m.ingress, distance: m.distance ?? null, phase,
    // the keywords of the leaders attached to the unit ("while a NECRONS CHARACTER model is leading this unit")
    leaders: cu.members.filter(x => x.role === 'leader').map(x => [...(x.dcUnit.keywords ?? []), ...(x.dcUnit.faction_keywords ?? [])].map(k => String(k).toUpperCase())),
    // Toughness, for the rules that ask for it ("a unit that has no models with a T of 7+", "a T greater than this unit's T")
    targetTMax: tinfo ? Math.max(...tinfo.profile.groups.map(g => g.T)) : null,
    targetT: tinfo ? unitToughness(tinfo.profile.groups) : null,
    attackerT: unitToughness(cu.members.filter(x => x.role !== 'leader').flatMap(x => (x.dcUnit.profiles ?? []).map(pr => ({ T: pr.T, character: false })))),
    // what the setting assumes for this side's attacks (null: only what holds); assumeSit: the situation is not known
    // (a default matchup, or one opened from the grid / threats): every situation a rule asks for is assumed
    assume: (() => { const lv = assumeOf(army); return lv === 'always' ? null : lv; })(), assumeSit: !!e.assumeSit,
  };
  const inPhase = rules.filter(r => r.phases.includes(phase));
  const on = new Set(inPhase.filter(r => attackerRuleOn(r, e.ruleOverrides?.[r.id], ctx)).map(r => r.id));
  // "X. Or: if C, Y" is a choice (adapter: one group, numbered options): Y REPLACES X when its condition holds - never
  // both. The option the player switched on by hand wins; else the last option whose conditions are met.
  const groups = new Map();
  for (const r of inPhase) if (r.group && on.has(r.id)) (groups.get(r.group) ?? groups.set(r.group, []).get(r.group)).push(r);
  for (const rs of groups.values()) {
    if (rs.length < 2) continue;
    const byHand = rs.filter(r => e.ruleOverrides?.[r.id] === true);
    const keep = (byHand.length ? byHand : rs).reduce((a, b) => ((b.option ?? 1) > (a.option ?? 1) ? b : a));
    for (const r of rs) if (r !== keep) on.delete(r.id);
  }
  return { rules: inPhase, on, stratText, ctx };
}

function scenario() {
  const tinfo = targetInfo();
  const s = setup();
  if (!tinfo || !s.attackers.length) return null;
  const attackers = [];
  let alts = null;
  for (const e of s.attackers) {
    const { cu, rows } = rowsFor(e, tinfo);
    if (!cu) continue;
    const { rules, on, ctx } = rulesFor(e, cu, tinfo);
    const mods = modsWithDamage(e.mods, atkArmy(), cu);
    const build = (onSet) => {
      const at = buildAttacker(cu, rows, mods, rules, onSet, state.phase);
      // the target's cover against this unit, when the Board found the attackers see it differently (13.08)
      if (state.phase === 'shooting' && e.cover != null) at.cover = !!e.cover;
      return at;
    };
    attackers.push(build(on));
    // the setting's best stratagem ('max'), for one attacking unit (several: switched on by hand, 15.01)
    if (s.attackers.length === 1 && assumeOf(atkArmy()) === 'max') {
      const cands = assumedStrats(e, rules, ctx);
      if (cands.length) alts = cands.map(r => ({ strat: stratInfo(r), attackers: [build(new Set([...on, r.id]))] }));
    }
  }
  if (!attackers.some(a => a.weapons.length)) return null;
  const defender = buildDefender(tinfo.profile, enabledRules(tinfo.profile, s), state.phase, s.defManual, lossesOf(other(state.side), s.targetKey));
  return { phase: state.phase, attackers, defender, seed: 1234567, ...(alts ? { alts } : {}) };
}

// ---------------------------------------------------------------------------
// Worker

let worker = null, workerBusy = false, reqId = 0, calcTimer = null;

function newWorker() {
  const w = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
  w.onmessage = (ev) => {
    const { id, final, result, error } = ev.data;
    if (final) workerBusy = false;
    if (id !== reqId) return;   // an answer for an older set-up: never shown as the current one
    if (error) { state.calcError = error; state.busy = false; console.error('[calc] engine error', error); }
    else { state.result = result; state.calcError = null; state.busy = !final; }
    renderResultViews();
  };
  return w;
}

function scheduleCalc() {
  clearTimeout(calcTimer);
  // The set-up changed: whatever is still being calculated is for the old one. Dim the bar
  // at once and drop that answer when it arrives, so a stale number is never read as fresh
  // (before 1.95 it could be, for the 120 ms until the new run started).
  reqId++;
  state.busy = true;
  calcTimer = setTimeout(runCalc, 120);
}

function runCalc() {
  const sc = scenario();
  reqId++;
  if (!sc) { state.result = null; state.busy = false; renderResultViews(); return; }
  if (workerBusy && worker) { worker.terminate(); worker = null; }
  worker ??= newWorker();
  workerBusy = true;
  state.busy = true;
  renderResultViews();
  worker.postMessage({ id: reqId, scenario: sc, trials: TRIALS });
}

// ---------------------------------------------------------------------------
// Rendering helpers

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (p) => (p >= 0.995 ? '>99%' : p > 0 && p < 0.005 ? '<1%' : `${Math.round(p * 100)}%`);
const fx = (n, d = 1) => (Math.round(n * 10 ** d) / 10 ** d).toFixed(d);

function seg(action, value, options, extra = '') {
  return `<div class="seg ${extra}">${options.map(([v, label]) =>
    `<button data-action="${action}" data-value="${esc(v)}" class="${String(v) === String(value) ? 'on' : ''}">${esc(label)}</button>`).join('')}</div>`;
}
function chip(action, on, label, attrs = '') {
  return `<button class="chip ${on ? 'on' : ''}" data-action="${action}" ${attrs} aria-pressed="${on ? 'true' : 'false'}">${esc(label)}</button>`;
}
function modSeg(label, scope, key, value, options) {
  return `<div class="modrow"><div class="lab">${esc(label)}</div>${seg('mod', value, options, 'compact').replaceAll('data-action="mod"', `data-action="mod" data-scope="${scope}" data-key="${key}"`)}</div>`;
}

// ---------------------------------------------------------------------------
// Views

// tablet / laptop: two panes side by side (the phone keeps one column)
const WIDE_Q = window.matchMedia('(min-width: 900px)');
const wide = () => WIDE_Q.matches;
WIDE_Q.addEventListener?.('change', () => { console.log(`[calc] layout: ${wide() ? 'two panes' : 'one column'}`); render(); });

// table mode (Play): the tracker only — the calculator and the board planner are closed
const tableMode = () => !!state.mission?.table;

// The top bar: the steps of a game, left to right. Intel and Attack are tools that open over any step (✕ goes back).
// Set-up, Forecast and Play are views of the Mission module (state.view 'mission' + its tab); Deploy is the Board.
const STEPS = [['game', 'Game'], ['armies', 'Armies'], ['setup', 'Set-up'], ['board', 'Plan'], ['forecast', 'Forecast'], ['play', 'Play']];
const STEP_LABEL = Object.fromEntries(STEPS);
const TOOLS = { rules: ['📜', 'Rules', 'your army’s rules on one crib sheet'], score: ['🏆', 'Score', 'VP and CP of both players on one page'], intel: ['🔍', 'Intel', 'datasheets, abilities and stratagems'], attack: ['🎯', 'Attack', 'shooting and fight odds'] };
const isTool = (v = state.view) => Object.hasOwn(TOOLS, v);
/** The step a view belongs to (a tool: the step it was opened over). */
function stepOf(view = state.view) {
  if (isTool(view)) return isTool(state.lastStep) ? 'armies' : stepOf(state.lastStep ?? 'armies');
  if (view === 'mission') { const t = state.mission?.table ? 'play' : state.mission?.tab; return t === 'forecast' ? 'forecast' : t === 'play' ? 'play' : 'setup'; }
  if (view === 'table') return 'play';
  return STEP_LABEL[view] ? view : 'armies';
}
/** Play is one screen (1.193.0): the live table, with the game bar and the tracker sheet - in table mode, or with no
 * layout yet, the tracker alone (the Mission module's Play tab). */
// (only once a game is on the table: ▶ Start the game on Plan makes it; before that Play is the tracker, which says how to start one)
const playOnTable = () => !tableMode() && !!state.armies.A && !!state.armies.B && boardHasPlan() && boardHasLive();
/** Go to a step (or a tool / an internal view name). */
function goStep(v) {
  if (v === 'play' && playOnTable()) v = 'table';
  if (v === 'setup' || v === 'forecast' || v === 'play') { state.view = 'mission'; missionSetTab(v === 'setup' ? 'plan' : v); }
  else state.view = v;
  if (v === 'table') missionSetTab('play');
}
// which steps are closed in table mode (the tracker only), and what the Play view says about it
const TABLE_CLOSED = ['setup', 'board', 'forecast', 'attack', 'table'];

/** Play › Table: the live table, with the game bar along the bottom of the screen. */
function tableHtml() {
  return `${boardView()}${trackerSheetHtml()}<div class="game-dock" id="game-dock">${gameBarHtml({ live: boardLiveStatus() })}</div>`;
}
let lastRenderView = null;
function render() {
  const a = state.armies.A, b = state.armies.B;
  const ready = a && b;
  const table = tableMode() && ready;
  if (table && (state.view === 'attack' || state.view === 'board' || state.view === 'table')) state.view = 'mission';
  // Play is the live table (the tracker in its sheet): the Mission module's Play tab is only the tracker alone
  if (state.view === 'mission' && state.mission?.tab === 'play' && playOnTable()) state.view = 'table';
  else if (state.view === 'table' && !playOnTable()) { state.view = 'mission'; missionSetTab('play'); }
  // Deploy shows the plans, Play › Table the live table (the same board)
  if (ready && (state.view === 'board' || state.view === 'table')) boardShowLive(state.view === 'table');
  if (!isTool()) state.lastStep = state.view;
  const step = stepOf();
  // (not disabled: a tap on a closed tab says why, on the Play view)
  const lock = (v) => (table && TABLE_CLOSED.includes(v) ? 'data-locked="1" title="Closed in table mode (Play)"' : '');
  const can = { game: true, armies: true, score: true, intel: !!(a || b), rules: !!(a || b) };
  const tabs = STEPS.map(([v, label]) => `<button class="tab ${step === v ? 'on' : ''} ${lock(v) ? 'locked' : ''}" data-action="view" data-value="${v}" id="tab-${v}" ${can[v] ?? ready ? lock(v) : 'disabled'}>${label}</button>`).join('');
  const tools = Object.entries(TOOLS).map(([v, [icon, label, what]]) => `<button class="tool-btn ${state.view === v ? 'on' : ''} ${lock(v) ? 'locked' : ''}" data-action="view" data-value="${v}" id="tool-${v}" aria-label="${label}: ${what}" title="${label}: ${what}" ${can[v] ?? ready ? lock(v) : 'disabled'}>${icon}<span class="tool-label"> ${label}</span></button>`).join('');
  const toolBar = isTool() && (state.view === 'score' ? true : state.view === 'intel' || state.view === 'rules' ? a || b : ready) ? `<div class="tool-bar" id="tool-bar"><span class="grow"><b>${TOOLS[state.view][0]} ${TOOLS[state.view][1]}</b> <span class="muted small">· over ${esc(STEP_LABEL[step])}</span></span>
      <button class="btn" data-action="tool-close" id="tool-close">✕ Back to ${esc(STEP_LABEL[step])}</button></div>` : '';
  // (the Board's army columns scroll on their own: through a re-draw of the same view they keep their place - the coach's card is in one)
  const colTops = state.view === lastRenderView ? ['.tri-l', '.tri-r'].map(q => document.querySelector(`#board-tri > ${q}`)?.scrollTop ?? 0) : [0, 0];
  lastRenderView = state.view;
  app.innerHTML = `
    <header class="top"><div class="wrap">
      <div class="brand">⚔<span class="brand-full"> Combat Calc</span><span class="ver-mini" id="app-version-mini">v${esc(CALC_VERSION)}</span></div>
      <span class="badge" id="app-version" title="App version · 40kdc dataset ${esc(DATASET_VERSION)}">v${esc(CALC_VERSION)}</span>
      <div class="tools" id="tools">${tools}</div>
      <nav class="tabs" id="steps">${tabs}</nav>
    </div></header>
    ${sharedBanner()}
    <main class="wrap">${toolBar}${state.view === 'attack' && ready ? attackView() : state.view === 'board' && ready ? boardView() : state.view === 'table' && ready ? tableHtml() : state.view === 'mission' && ready ? missionView() : state.view === 'intel' && (a || b) ? intelView() : state.view === 'rules' && (a || b) ? rulesView() : state.view === 'score' ? scoreView() : state.view === 'game' ? gameView() : armiesView()}</main>
    <div id="resultbar"></div>
    <div id="sheet"></div>`;
  ['.tri-l', '.tri-r'].forEach((q, i) => { if (colTops[i] > 0) { const col = document.querySelector(`#board-tri > ${q}`); if (col) col.scrollTop = colTops[i]; } });
  // Intel > By phase: the strip of phases is one row that scrolls sideways; keep the chosen phase in view
  const strip = document.getElementById('phase-strip'), chosen = strip?.querySelector('.chip.on');
  if (chosen) strip.scrollLeft = Math.max(0, chosen.offsetLeft - strip.offsetLeft - (strip.clientWidth - chosen.offsetWidth) / 2);
  renderResultViews();
  renderSheet();
  if (state.view === 'board' || state.view === 'table') boardAfterRender();
  if (state.view === 'mission' || state.view === 'table' || (state.view === 'intel' && a && b)) missionAfterRender();
  syncWake();
}

// ---- Intel: enemy cheat sheet

function intelSide() {
  // the datasheets are an enemy cheat sheet; "By phase" is first of all for your own army
  let side = state.intelSide ?? (state.intelMode === 'phase' ? (state.mission?.me ?? 'A') : other(state.side));
  if (!state.armies[side]) side = other(side);
  return side;
}

// ---- Intel > By phase: what the army does in each phase, with ticks for once-per-battle rules

const SHEETS = new WeakMap();      // army.units (replaced when attachments change) -> sheet
function sheetOf(army) {
  let s = SHEETS.get(army.units);
  if (!s) { s = phaseSheet(phaseSheetInput(army)); SHEETS.set(army.units, s); }
  return s;
}
const usedOnce = (side) => state.mission?.game?.once?.[side] ?? {};

/** "Scout Squad ×2, Grey Hunters" */
function sheetUnits(e) {
  if (e.all) return 'all units';
  const n = new Map();
  for (const u of e.units) { const k = u.name.replace(/ \(\d+\)$/, ''); n.set(k, (n.get(k) ?? 0) + 1); }
  return [...n].map(([k, c]) => (c > 1 ? `${k} ×${c}` : k)).join(', ');
}
function tickChips(e, side) {
  const used = usedOnce(side);
  return `<div class="chips ticks">${ticksOf(e).map(t => `<button class="chip tick ${used[t.id] ? 'on' : ''}" data-action="mission-once" data-side="${side}" data-tick="${esc(t.id)}" aria-pressed="${used[t.id] ? 'true' : 'false'}">${esc(t.label || 'Used')}</button>`).join('')}</div>`;
}
function sheetEntry(e, side) {
  const once = e.usage?.per === 'battle';
  const tags = `${e.kind === 'army' ? `<span class="tag">${e.armyRule ? 'army rule' : e.key.startsWith('det:') ? 'detachment rule' : 'army'}</span>` : e.kind === 'core' ? '<span class="tag">core</span>' : ''}${e.usage ? `<span class="tag ${once ? 'auto' : ''}">${esc(usageLabel(e.usage))}</span>` : ''}`;
  if (e.kind === 'stratagem') {
    return `<div class="ability sheet-entry" data-entry="${esc(e.key)}"><b>${esc(e.name)}</b> <span class="muted tiny">${e.cp}CP · ${esc(e.turn || '')} · ${esc(e.phaseText)} · ${esc(e.detachment || '')}</span>${tags}
      <div class="muted">${e.missing ? 'No 11th edition text in the rules data.' : `<b>When:</b> ${esc(e.when)}<br><b>Target:</b> ${esc(e.target)}<br><b>Effect:</b> ${esc(e.effect)}`}</div>${once ? tickChips(e, side) : ''}</div>`;
  }
  const units = sheetUnits(e);
  const ruling = abilityUpdate(e.key.replace(/^(army|ab|det):/, ''));
  return `<div class="ability sheet-entry" data-entry="${esc(e.key)}"><b>${esc(e.name)}</b> ${tags}${units ? ` <span class="muted tiny">${esc(units)}</span>` : ''}
    <div class="muted ruletext">${esc(e.raw)}</div>${ruling ? `<div class="tiny update-note" data-ruling="${esc(e.key)}"><b>${esc(UPDATE.short)}</b> (${esc(UPDATE.used)}): ${esc(ruling)}</div>` : ''}${e.by === 'data' ? '<div class="tiny muted">The rule’s words do not name a phase: this one comes from the rules data (provisional).</div>' : ''}${once ? tickChips(e, side) : ''}</div>`;
}
function phaseSheetHtml(side) {
  const army = state.armies[side];
  const sheet = sheetOf(army);
  const used = usedOnce(side);
  const shown = sheet.phases.some(p => p.id === state.intelPhase) ? state.intelPhase : 'all';
  const ticks = sheet.once.flatMap(e => ticksOf(e));
  const left = ticks.filter(t => !used[t.id]).length;
  const strip = `<div class="chips" id="phase-strip">${[{ id: 'all', short: 'All', n: sheet.count }, ...sheet.phases.map(p => ({ id: p.id, short: p.short, n: p.entries.length }))].map(p =>
    `<button class="chip nocheck ${p.id === shown ? 'on' : ''}" data-action="intel-phase" data-value="${p.id}" aria-pressed="${p.id === shown}" ${p.n ? '' : 'disabled'}>${esc(p.short)} <span class="muted">${p.n}</span></button>`).join('')}</div>`;
  const card = (p) => {
    const rules = p.entries.filter(e => e.kind !== 'stratagem'), strats = p.entries.filter(e => e.kind === 'stratagem');
    if (!p.entries.length) return '';
    return `<div class="card phase-card" data-phase="${p.id}" style="margin-top:10px"><div class="title">${esc(p.name)} <span class="muted small">· ${p.entries.length}</span></div>
      ${p.hint ? `<div class="muted tiny">${esc(p.hint)}</div>` : ''}
      ${rules.map(e => sheetEntry(e, side)).join('')}
      ${strats.length ? `<details class="more" ${shown === 'all' ? '' : 'open'}><summary>Stratagems (${strats.length})</summary>${strats.map(e => sheetEntry(e, side)).join('')}</details>` : ''}</div>`;
  };
  return `<section class="section" id="phase-sheet"><div class="card">
      <div class="title">${esc(army.faction)}, phase by phase</div>
      <div class="muted small">${sheet.count} rules of this list: army and detachment rules, abilities, core abilities and stratagems, by the phase they are used in. The phase is read from each rule’s own words.</div>
      ${sheet.once.length ? `<div class="modrow" id="once-card" style="margin-top:10px"><div class="lab">Once per battle · <b id="once-left">${left} of ${ticks.length}</b> left · tap when used</div>
        ${sheet.once.map(e => `<div class="once-row" data-entry="${esc(e.key)}"><b>${esc(e.name)}</b>${tickChips(e, side)}</div>`).join('')}
        ${left < ticks.length ? `<button class="btn ghost" data-action="mission-once-reset" data-side="${side}" id="once-reset">New battle: clear the ticks</button>` : ''}</div>` : ''}
    </div></section>
    <section class="section">${strip}${sheet.phases.filter(p => shown === 'all' || p.id === shown).map(card).join('')}</section>`;
}

// ---- Printable game-day sheet (printsheet.mjs): you = the Play tracker's side (A by default)
function printData() {
  const me = state.mission?.me ?? 'A', opp = other(me);
  const mine = state.armies[me], theirs = state.armies[opp];
  const bc = boardContext(), label = roundLabel();
  const sheet = sheetOf(mine), used = new Set();
  return {
    esc, title: label ? `${label}: ${theirs.faction}` : `Game day: ${mine.faction} vs ${theirs.faction}`,
    me: { label: listLabel(me) }, them: { label: listLabel(opp) },
    setting: [bc.layout ? `Layout ${['A', 'B', 'C'][bc.layout.variant - 1] ?? '?'}` : '', bc.deployment?.name ?? '', bc.missions?.[me] ? `you play ${bc.missions[me]}` : '', bc.missions?.[opp] ? `they play ${bc.missions[opp]}` : ''].filter(Boolean).join(' · '),
    theirUnits: theirs.units.map(cu => unitIntel(cu, theirs)),
    tricks: armyTricks(theirs),
    theirStrats: armyIntel(theirs).stratagems.map(s => ({ name: s.name, cp: s.cp, phase: s.phase, turn: s.turn })),
    // each rule once: in the first phase it is used in
    myPhases: sheet.phases.map(ph => ({ name: ph.name, entries: ph.entries.filter(e => !used.has(e.key) && used.add(e.key)).map(e => ({ name: e.name, kind: e.kind, cp: e.cp, once: e.usage?.per === 'battle', units: sheetUnits(e) })) })),
  };
}
function printSheet() {
  return `<div class="row no-print"><h3 class="grow">Game-day sheet</h3><button class="btn primary" data-action="print-go" id="print-go">🖨 Print / save as PDF</button><button class="icon-btn" data-action="close-sheet" aria-label="Close">✕</button></div>
    <div class="tiny muted no-print" style="margin-bottom:8px">For the table on paper. Names, costs, phases and the app's own numbers only — no rule text. Your side: army ${state.mission?.me ?? 'A'} (Play).</div>
    <div class="ps-preview" id="print-preview">${printSheetHtml(printData())}</div>`;
}

function intelView() {
  const side = intelSide();
  const army = state.armies[side];
  const ai = armyIntel(army);
  const byPhase = new Map();
  for (const st of ai.stratagems) {
    const key = /shooting|fight/i.test(st.phase) ? st.phase : 'Other phases';
    if (!byPhase.has(key)) byPhase.set(key, []);
    byPhase.get(key).push(st);
  }
  const stratHtml = [...byPhase.entries()].map(([ph, list]) => `<div class="lab" style="margin-top:8px">${esc(ph)}</div>${list.map(st =>
    `<div class="ability"><b>${esc(st.name)}</b> <span class="muted tiny">${st.cp}CP · ${esc(st.turn)}${st.role === 'defend' ? ' · defensive' : st.role === 'attack' ? ' · offensive' : ''}</span>
      <div class="muted">${st.missing ? 'No 11e text in the dataset.' : `<b>When:</b> ${esc(st.when)}<br><b>Effect:</b> ${esc(st.effect)}`}</div></div>`).join('')}`).join('');
  const both = !!(state.armies.A && state.armies.B);
  // Their army: the opponent's crib sheet (needs both lists)
  if (state.intelMode === 'opp' && both) {
    return `<section class="section" id="intel-mode">${seg('intel-mode', 'opp', [['units', 'Datasheets'], ['phase', 'By phase'], ['opp', 'Their army']])}</section>
      <section class="section"><div id="opp-host">${oppSheetHtml()}</div></section>`;
  }
  const phaseMode = state.intelMode === 'phase';
  const rs = state.roundStart;
  const started = rs ? `<div class="okbox" id="round-started" style="display:flex;gap:8px;align-items:flex-start;margin-bottom:8px"><div class="grow small">
      <b>Round ${rs.round} started</b> against <b>${esc(rs.opp)}</b> (army B) on <b>Layout ${esc(rs.layout)}</b>${rs.deployment && rs.deployment !== '?' ? ` · ${esc(rs.deployment)}` : ''}.
      ${rs.mine ? `You play <b>${esc(rs.mine)}</b>, they play <b>${esc(rs.theirs ?? '?')}</b>. ` : ''}The Board is set to this layout and the Play tracker starts a new game.
      <div class="row" style="gap:6px;margin-top:6px"><button class="btn" data-action="view" data-value="board">Plan →</button><button class="btn" data-action="view" data-value="play">Play →</button></div></div>
      <button class="icon-btn" data-action="round-started-ok" aria-label="Dismiss">✕</button></div>` : '';
  return `${started}<section class="section" id="intel-mode">${seg('intel-mode', phaseMode ? 'phase' : 'units', [['units', 'Datasheets'], ['phase', 'By phase'], ...(both ? [['opp', 'Their army']] : [])])}</section>
    ${tableMode() ? '<p class="hint" id="intel-table-note">Table mode: datasheets, abilities and stratagems only.</p>' : state.armies.A && state.armies.B && !phaseMode ? `<section class="section"><div id="brief-host">${briefHtml()}</div><button class="btn ghost block" style="margin-top:6px" data-action="open-print" id="open-print">🖨 Game-day sheet (print / PDF)</button></section>` : ''}
    <section class="section">
      ${state.armies.A && state.armies.B ? seg('intel-side', side, [['A', `A · ${state.armies.A.faction}`], ['B', `B · ${state.armies.B.faction}`]]) : ''}
    </section>
    ${phaseMode ? phaseSheetHtml(side) : `<section class="section"><div class="card">
      <div class="title">${esc(ai.faction)}</div>
      <div class="muted small">${esc(ai.detachments.join(', ') || 'No detachment found')} · ${army.units.length} units</div>
      ${ai.armyRules.length ? `<details class="more" id="intel-army-rule"><summary>Army rule${ai.armyRules.length > 1 ? 's' : ''}: ${esc(ai.armyRules.map(d => d.name).join(', '))}</summary>${ai.armyRules.map(d =>
        `<div class="ability"><b>${esc(d.name)}</b><div class="muted ruletext">${esc(d.text)}</div></div>`).join('')}</details>` : ''}
      ${ai.detachmentRules.length ? `<details class="more"><summary>Detachment rule${ai.detachmentRules.length > 1 ? 's' : ''}</summary>${ai.detachmentRules.map(d =>
        `<div class="ability"><b>${esc(d.name)}</b><div class="muted">${esc(d.text)}</div></div>`).join('')}</details>` : ''}
      <details class="more"><summary>Stratagems (${ai.stratagems.length})</summary>${stratHtml || '<div class="muted small">None found for these detachments.</div>'}</details>
    </div></section>
    <section class="section"><h2>Units</h2>
      <input class="sel" type="search" data-input="intel-search" placeholder="Search units, keywords, abilities…" value="${esc(state.intelQuery)}" aria-label="Search units">
      <div id="intel-list" class="intel-grid">${intelList(side)}</div>
    </section>`}`;
}

// ---- 📜 Rules (1.203.0): the army's rules on one crib sheet (cribsheet.mjs) - your own army first
function rulesSide() {
  let side = state.rulesSide ?? (state.mission?.me ?? 'A');
  if (!state.armies[side]) side = other(side);
  return side;
}
function rulesView() {
  const side = rulesSide(), army = state.armies[side];
  const ai = armyIntel(army);
  const units = army.units.map(cu => { const it = unitIntel(cu, army); return { name: it.name, models: it.models, stats: it.stats, fnp: it.fnp, abilities: it.abilities, weapons: it.weapons, wahapedia: it.wahapedia }; });
  const c = cribSheet({ ...ai, units });
  console.log(`[calc] rules crib sheet: army ${side} (${ai.faction}): ${c.army.reduce((n, r) => n + r.blocks.length, 0)} army-rule choices, ${c.detachment.length} detachment rules, ${c.enhancements.length} enhancements, ${c.strats.reduce((n, p) => n + p.list.length, 0)} detachment + ${c.core.length} core stratagems, ${c.units.length} units`);
  const me = state.mission?.me ?? 'A';
  const sideLab = (X) => `${X} · ${state.armies[X].faction}${X === me ? ' (me)' : ''}`;
  return `<section class="section" id="rules-head">
      ${state.armies.A && state.armies.B ? seg('rules-side', side, [['A', sideLab('A')], ['B', sideLab('B')]]) : ''}
      <div class="crib-title" style="margin-top:8px"><b>${esc(ai.faction)}</b> <span class="muted small">· ${esc(ai.detachments.join(', ') || 'No detachment found')} · ${army.units.length} units</span></div>
    </section>
    <section class="section">${cribSheetHtml(c, esc)}</section>`;
}

function intelList(side) {
  const army = state.armies[side];
  const q = state.intelQuery.trim().toLowerCase();
  const cards = [];
  const { prov, pts } = armyData(army);
  for (const cu of army.units) {
    const it = unitIntel(cu, army);
    const stamps = [...new Map(prov.units.filter(u => u.unit === cu.key).map(u => [`${u.label}|${u.date}`, u])).values()];
    const off = pts.mismatches.filter(m => m.unit === cu.key);
    const hay = [it.name, ...it.keywords, ...it.abilities.map(a => `${a.name} ${a.text}`), ...it.weapons.map(w => w.label)].join(' ').toLowerCase();
    if (q && !hay.includes(q)) continue;
    const line = (p) => `<tr><td>${esc(p.member === p.name ? p.name : `${p.name}`)}</td><td>${p.M}"</td><td>${p.T}</td><td>${p.Sv}+${p.InSv ? `/${p.InSv}++` : ''}</td><td>${p.W}</td><td>${p.Ld}+</td><td>${p.OC}</td></tr>`;
    const tags = (list, cls = '') => list.map(t => `<span class="tag ${cls}">${esc(t)}</span>`).join('');
    cards.push(`<details class="card intel-unit" style="margin-top:10px"><summary class="row" style="list-style:none;cursor:pointer;min-height:40px">
        <div class="grow"><div class="title">${esc(it.name)}</div><div class="muted tiny">${it.models} models${it.points ? ` · ${it.points} pts` : ''}${it.fnp ? ` · FNP ${it.fnp}+` : ''}</div></div><span class="muted">▾</span></summary>
      <table class="dist" style="margin-top:6px"><thead><tr><th>Model</th><th>M</th><th>T</th><th>Sv</th><th>W</th><th>Ld</th><th>OC</th></tr></thead><tbody>${it.stats.map(line).join('')}</tbody></table>
      ${it.defensive.length ? `<div class="modrow" style="margin-top:8px"><div class="lab">Defences</div>${tags(it.defensive.map(d => `${d.label} · ${d.source}${d.auto ? '' : ' (situational)'}`))}</div>` : ''}
      ${it.offensive.length ? `<div class="modrow" style="margin-top:8px"><div class="lab">Attack buffs</div>${tags(it.offensive.map(o => `${o.label} · ${o.source}${o.when ? ` (${o.when})` : ''}`))}</div>` : ''}
      <div class="modrow" style="margin-top:8px"><div class="lab">Weapons</div>${it.weapons.map(w =>
        `<div class="ability"><b>${w.count}× ${esc(w.label)}</b> <span class="wstats">${esc(w.range)} · ${esc(w.stats)}</span><div>${tags(w.tags)}</div></div>`).join('') || '<div class="muted small">None</div>'}</div>
      <details class="more"><summary>Abilities (${it.abilities.length})</summary>${it.abilities.map(a =>
        `<div class="ability"><b>${esc(a.name)}</b> <span class="muted tiny">${esc(a.member)}</span><div class="muted">${esc(a.text)}</div></div>`).join('')}</details>
      <div class="tiny muted" style="margin:6px 0">${esc(it.keywords.join(', '))}</div>
      <div class="tiny muted" data-stamp="${esc(cu.key)}">Rules data: ${stamps.map(u => `${esc(u.label)}, ${fmtDataDate(u.date)}${u.note ? ` (${esc(u.note)})` : ''}`).join(' · ')}.${off.length ? ` <span class="tag warn">⚠ ${off.map(m => `${esc(m.name)}: ${m.list} pts in your list, ${orList(m.data)} in the data`).join('; ')} — check this datasheet</span>` : ''}</div>
      ${updateNoteHtml(cu)}
      ${state.armies.A && state.armies.B && !tableMode() ? `<div class="row" style="gap:6px">
        <button class="btn grow" data-action="target-this" data-side="${side}" data-key="${esc(cu.key)}">Attack this unit →</button>
        <button class="btn grow" data-action="open-threats" data-side="${side}" data-key="${esc(cu.key)}">⚠ Biggest threats</button></div>` : ''}
    </details>`);
  }
  return cards.join('') || '<p class="hint">No units match.</p>';
}

function attachOverview(side, army) {
  const chars = army.roster.units.map((ru, i) => i).filter(i => joinCandidates({ ...army, attachments: {} }, i).length);
  if (!chars.length) return '';
  const edited = state.attach[side] != null;
  const n = Object.keys(army.attachments ?? {}).length;
  const listSays = Object.keys(army.defaultAttachments ?? {}).length > 0;
  // a list that does not say who leads which unit: open, with the question asked
  const ask = !n && !listSays;
  const canSuggest = Object.keys(suggestAttachments(army)).length > n;
  return `<details class="more" id="attach-${side}" ${edited || ask ? 'open' : ''}><summary>${ask ? '⚠ ' : ''}Attached characters · ${n} of ${chars.length} attached${edited ? ' (edited)' : ''}</summary>
    ${ask ? `<div class="warnbox" id="attach-ask-${side}" style="margin-top:6px">This list does not say which characters lead which units. Pick them below, or let the app suggest (you can change any of them).</div>` : ''}
    ${canSuggest ? `<button class="btn ${ask ? 'primary' : 'ghost'}" style="margin-top:6px" data-action="attach-suggest" data-side="${side}" id="attach-suggest-${side}">✨ Suggest${n ? ' for the others' : ''}</button>` : ''}
    ${edited ? `<div class="tiny muted" style="margin-top:4px" id="attach-remembered-${side}">Remembered for this list: loading it again (pasted, from the library, the game or an event round) keeps these.</div>` : ''}
    ${chars.map(ci => {
      const cur = army.attachments?.[ci];
      const opts = joinCandidates({ ...army, attachments: { ...army.attachments, [ci]: undefined } }, ci);
      return `<div class="modrow" style="margin:8px 0"><div class="lab">${esc(rosterUnitLabel(army, ci))}</div>
        <select class="sel" data-input="attach" data-side="${side}" data-char="${ci}">
          <option value="">Not attached</option>
          ${opts.map(o => `<option value="${o.index}" ${o.index === cur ? 'selected' : ''}>${esc(o.name)}${o.eligible ? '' : ' (not on Leader list)'}</option>`).join('')}
        </select></div>`;
    }).join('')}
    ${edited ? `<button class="btn ghost" data-action="reset-attach" data-side="${side}">${listSays ? 'Reset to the list’s attachments' : 'Clear them (the list says none)'}</button>` : ''}
  </details>`;
}

// ---- Step 1, Game: carry on with the game on the tracker, load a saved one, or start a new one
function gameStatusText() {
  const a = state.armies.A, b = state.armies.B;
  if (!a && !b) return 'Nothing loaded';
  if (!a || !b) return `Army ${a ? 'A' : 'B'} loaded · Army ${a ? 'B' : 'A'} not yet`;
  if (practiceSide()) return 'Practice deployment · no opponent (not kept as a saved game: save the deployment on the Board)';
  const linked = sameLists(linkedGame()) ? linkedGame() : null;
  const saved = linked ? (sameGame(linked, gameParts()) ? `saved ${fmtSaved(linked.saved)}` : 'changes not saved yet') : 'not saved yet';
  return `${missionInProgress() ? `Round ${state.mission?.game?.round ?? 1}` : 'Not started'} · ${saved}`;
}
function gameView() {
  const a = state.armies.A, b = state.armies.B, ready = a && b;
  const n = state.games.length;
  const msg = state.gameMsg ? `<div class="small" id="game-msg-game" style="margin-top:8px">${esc(state.gameMsg)}</div>` : '';
  const linked = ready && sameLists(linkedGame()) ? linkedGame() : null;
  const name = state.gameName ?? linked?.name ?? (ready ? defaultName({ armies: { A: a.faction, B: b.faction }, event: eventRoundInfo() }) : '');
  const practice = practiceSide();
  const next = practice ? ['board', 'Carry on practising: Plan →'] : ready ? (missionInProgress() ? ['play', 'Carry on: Play →'] : ['setup', 'Next: Set-up →']) : ['armies', 'Next: load the armies →'];
  const current = a || b ? `<section class="section" id="game-current"><h2>Current game</h2><div class="card">
      <div class="row" style="align-items:baseline;gap:8px"><div class="title grow ellipsis">${a ? esc(a.faction) : '<span class="muted">Army A: –</span>'} <span class="muted">v</span> ${b ? esc(b.faction) : '<span class="muted">Army B: –</span>'}</div></div>
      <div class="tiny muted" id="game-current-status">${esc(gameStatusText())}</div>
      ${ready && !practice ? `<div class="row" style="gap:6px;margin-top:8px">
        <input class="sel grow" data-input="game-name" id="game-cur-name" value="${esc(name)}" maxlength="80" aria-label="Name of this game">
        <button class="btn primary" data-action="game-save" id="game-cur-save">💾 Save</button></div>` : ''}
      <button class="btn block" style="margin-top:8px" data-action="view" data-value="${next[0]}" id="game-continue">${next[1]}</button>
    </div></section>` : '';
  const fresh = `<section class="section" id="game-new"><h2>Start a new game</h2><div class="card">
      <p class="small muted" style="margin:0 0 8px">${practice ? 'Ends the practice (your saved deployments are kept) and clears the list.' : ready ? 'Saves the current game first, then clears both lists, the board plans and the tracker. Load it back from Saved games any time.' : a || b ? 'Clears what is loaded now. Only one army is loaded, so it cannot be kept as a saved game.' : 'Name it now or later; it is saved under this name.'}</p>
      <div class="row" style="gap:6px">
        <input class="sel grow" data-input="new-game-name" id="new-game-name" value="${esc(state.newGameName ?? '')}" maxlength="80" placeholder="Name (optional), e.g. Club night v Dave" aria-label="Name of the new game">
        <button class="btn primary" data-action="game-new" id="game-new-btn">＋ New game</button></div>
    </div></section>`;
  const list = `<section class="section" id="game-saved"><h2>Saved games (${n})</h2><div class="card">
      ${n ? `<div class="game-list" id="game-list-game">${gameRowsHtml()}</div>` : '<p class="hint" style="margin:0">No saved games yet. A game is saved when you press Save, when the battle ends, and before a new game or another saved game replaces it.</p>'}
      ${statsHtml()}</div></section>`;
  return `${msg}<div class="lay2"><div class="col">${current}${fresh}</div><div class="col">${list}</div></div>${backupCard()}`;
}
/** New game: keep the game that is loaded (when both lists are), then clear the lists, the board plans and the tracker. */
function startNewGame() {
  const a = state.armies.A, b = state.armies.B;
  let kept = null;
  if (practiceSide()) { /* a practice is not a game: nothing to keep (saved deployments stay in the Board's library) */ }
  else if (a && b) {
    const link = sameLists(linkedGame()) ? linkedGame() : null;
    kept = link && sameGame(link, gameParts()) ? link : saveGame({ why: 'before a new game' });
    if (!kept) return;   // could not save (no room): nothing is cleared
  } else if ((a || b || state.texts.A.trim() || state.texts.B.trim()) && !window.confirm('Only one army is loaded, so it cannot be kept as a saved game. Clear it anyway?')) return;
  missionNewGame();
  for (const X of ['A', 'B']) { state.texts[X] = ''; state.attach[X] = null; state.armies[X] = null; state.errors[X] = null; }
  state.loaded = {};
  state.setups = {}; state.grid = null; state.result = null; state.sheet = null;
  state.gameName = state.newGameName?.trim() || null;
  state.newGameName = '';
  gameNote(`${kept ? `Saved “${kept.name}”. ` : ''}New game${state.gameName ? ` “${state.gameName}”` : ''} started: load both armies.`);
  state.view = 'armies';
}

function armiesView() {
  const panel = (side) => {
    const army = state.armies[side];
    const err = state.errors[side];
    const mine = state.armies[other(side)];
    // practice deployment: this side is the empty stand-in opponent
    if (army?.practice) return `<section class="section"><h2>Army ${side}</h2><div class="card" id="practice-card-${side}">
      <div class="title">🎯 No opponent: practice deployment</div>
      <p class="small muted" style="margin:6px 0 8px">Practise deploying ${mine ? `<b>${esc(mine.faction)}</b>` : 'your army'} on any layout and mission, whoever you will face: pick the opponent's Force Disposition and the layout on Plan. Save a deployment there by name, then load it in a real game on that layout (and the other way round).</p>
      <div class="row" style="gap:6px"><button class="btn primary grow" data-action="view" data-value="board" id="practice-go-${side}">Plan →</button>
        <button class="btn ghost" data-action="clear" data-side="${side}" id="practice-end-${side}">End practice</button></div>
      <div class="tiny muted" style="margin-top:6px">Facing someone now? End practice and load their list here: your saved deployments are offered on the Board.</div>
    </div></section>`;
    const practiceBtn = !army && mine && !mine.practice && !state.texts[side].trim() ? `<button class="btn block" style="margin-top:8px" data-action="practice-start" data-side="${side}" id="practice-start-${side}" title="No opponent list: open the Board with your army only, to practise and save deployments for any layout">🎯 No opponent: practise deploying ${esc(mine.faction)}</button>` : '';
    return `<section class="section"><h2>Army ${side}</h2><div class="card">
      ${army ? `<div class="row"><div class="grow"><div class="title ellipsis">${esc(army.faction)}</div>
        <div class="muted small">${army.units.length} units · ${esc(army.name)}</div></div></div>` : ''}
      <textarea class="list" data-input="text" data-side="${side}" placeholder="Paste a list exported from the GW app, New Recruit, ListForge…" spellcheck="false">${esc(state.texts[side])}</textarea>
      <div class="row" style="margin-top:8px">
        <button class="btn primary grow" data-action="parse" data-side="${side}">Load army ${side}</button>
        <button class="btn" data-action="open-library" data-side="${side}" aria-label="List library for army ${side}">📚${state.library.length ? ` ${state.library.length}` : ''}</button>
        <button class="btn ghost" data-action="clear" data-side="${side}">Clear</button>
      </div>
      ${practiceBtn}
      ${side === 'A' && state.texts.A !== DEFAULT_ATTACKER_LIST ? `<button class="btn ghost" id="load-default-A" data-action="load-default" data-side="A" style="width:100%;margin-top:6px">↺ Default list</button>` : ''}
      ${err ? `<div class="warnbox err">${esc(err)}</div>` : ''}
      ${army ? dataStampHtml(side, army) : ''}
      ${army ? attachOverview(side, army) : ''}
      ${army ? `<details class="more"><summary>${army.units.length} units${army.warnings.length ? ` · ${army.warnings.length} import notes` : ''}</summary>
        ${army.units.map(u => `<div class="ability"><b>${esc(u.name)}</b> <span class="muted">· ${u.models} models</span></div>`).join('')}
        ${army.warnings.map(w => `<div class="tiny muted">• ${esc(w)}</div>`).join('')}
      </details>` : ''}
      ${army ? `<button class="btn ghost block" style="margin-top:6px" data-action="open-gaps" data-side="${side}" id="gaps-${side}">🔍 What is this list missing?</button>` : ''}
    </div></section>`;
  };
  const ready = state.armies.A && state.armies.B;
  const one = !ready && (state.armies.A || state.armies.B);
  return `<div class="lay2"><div class="col">${panel('A')}</div><div class="col">${panel('B')}</div></div>
    ${practiceSide() ? `<button class="btn primary block" data-action="view" data-value="board" id="armies-next">Practise: Plan →</button>`
    : `<button class="btn primary block" data-action="view" data-value="setup" id="armies-next" ${ready ? '' : 'disabled'}>${ready ? 'Next: Set-up →' : one ? 'Load the opponent’s list to start a game (or practise with no opponent)' : 'Load both armies to start'}</button>`}
    ${eventCard()}
    <p class="hint" id="armies-games-hint">Saved games and backups are on <button class="linkbtn" data-action="view" data-value="game" id="armies-to-game">Game</button>.</p>
    <p class="hint" id="data-footer">Lists stay on this device. Works offline once loaded. App version ${esc(CALC_VERSION)} · 11th edition rules · rules data: 40kdc ${esc(DATASET_VERSION)} with codex datasheets${ERRATA_RESULT.points || ERRATA_RESULT.weapons ? ` and the points and weapon profiles of ${esc(ERRATA_RESULT.from)}` : ''}, newest ${fmtDataDate(dataNewest())}; <span id="data-points">points: Games Workshop Munitorum Field Manual ${esc(MFM_RESULT.version ?? '')} of ${fmtDataDate(MFM_RESULT.date)}, for ${MFM_RESULT.units} datasheets</span>; <span id="data-printed">stat lines, abilities, weapon profiles, detachment rules and stratagems as printed: Wahapedia export of ${fmtDataDate(PRINTED_ABILITIES_ASOF)}, for ${PRINTED_RESULT.units} datasheets</span>. Rules changed after the date shown for an army are not in the numbers.
      <br><span id="data-credit">Powered by <a href="https://40kdc.alpacasoft.dev" target="_blank" rel="noopener">40kdc-data</a> (Alpaca Software and the 40kdc community, CC BY 4.0).</span></p>
    ${rulesLineHtml()}`;
}

// ---- rules in force: what the rules were checked against, the next rules change, what is not in the numbers
function rulesLineHtml(today = new Date()) {
  const s = rulesStatus(today);
  const src = s.sources.length > 1 ? `${s.sources.slice(0, -1).join(', ')} and ${s.sources[s.sources.length - 1]}` : s.sources[0];
  const next = `${s.next.what}, the week beginning ${longDate(s.next.weekOf)} (${s.next.source})`;
  return `<div class="hint" id="rules-line" data-due="${s.next.due ? 1 : 0}"><b>Rules in force.</b> Checked on ${fmtDataDate(s.checked)} against ${esc(src)}. The rules data is the newest release (40kdc ${esc(s.newest.version)}, ${fmtDataDate(s.newest.date)}).
    ${esc(UPDATE.label)} (${esc(UPDATE.used)}): ${s.changes.missing} of its ${s.changes.total} weapon changes are not in the numbers; the datasheets they change say which.
    ${s.next.due && s.next.pointsIn ? `<div class="warnbox" id="rules-due" data-points-in="1">⚠ ${esc(s.next.what[0].toUpperCase() + s.next.what.slice(1))} came out on ${longDate(s.next.pointsIn.published)}: its points are in the app (${esc(s.next.pointsIn.label)}). Its rules changes (errata, FAQs, datasheet changes) were not checked against the app: check those against the update.</div>`
      : s.next.due ? `<div class="warnbox" id="rules-due">⚠ A rules change was due: ${esc(next)}. The rules in this app were checked before it: look for an app update before you rely on points and weapon profiles.</div>`
      : `<br><span id="rules-next">Next rules change: ${esc(next)}.</span>`}</div>`;
}
/** "Nov 2026 update (UKTC events use it): Combi-weapon: S5 and AP-1 — not in the numbers here." for the datasheets of a unit */
function updateNoteHtml(cu) {
  const rows = cu.members.flatMap(m => unitUpdates(m.dcUnit.name).map(c => ({ ...c, unit: m.dcUnit.name })));
  if (!rows.length) return '';
  return `<div class="tiny update-note" data-update="${esc(cu.key)}">${rows.map(c => `${c.inData ? '✓' : '⚠'} <b>${esc(UPDATE.short)}</b> (${esc(UPDATE.used)}): ${cu.members.length > 1 ? `${esc(c.unit)}, ` : ''}${esc(c.weapon)}: ${esc(c.change)} — ${c.inData ? 'already in the numbers here' : '<b>not in the numbers here</b>'}.`).join('<br>')}</div>`;
}

// ---- how current the rules data behind an army is (adapter.mjs armyData)
const orList = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}` : String(xs[0]));
function dataStampHtml(side, army) {
  const { prov, pts } = armyData(army);
  const n = prov.units.length;
  const groups = prov.groups.map(g => `${prov.groups.length > 1 ? `${g.count} ` : ''}${esc(g.label)}, ${fmtDataDate(g.date)}${g.note ? ` (${esc(g.note)})` : ''}`).join(' · ');
  const bad = pts.mismatches;
  const points = !pts.checked ? '<div class="muted">Points: the list gives no points to check.</div>'
    : !bad.length ? `<div class="ok" id="points-${side}">✓ Points: ${pts.checked === n ? `all ${n}` : `${pts.checked} of ${n}`} datasheets cost what the rules data says${pts.checked === n ? '' : ' (the others cannot be checked)'}.</div>`
      : `<div class="warn" id="points-${side}">⚠ Points: ${bad.length} of ${pts.checked} datasheets cost something else in your list than in the rules data —
          ${bad.map(m => `<b>${esc(m.name)}</b> ${m.list} (data ${orList(m.data)})`).join(', ')}.
          Points change when the rules change, so these datasheets may be out of date (or the list was written by hand): check them against your codex before you trust their numbers.${(() => { const r = listPointsNow(army); return ` <span id="points-now-${side}">With today’s points the list costs <b>${r.now}</b>${r.limit ? ` of ${r.limit}` : ''} (listed ${r.listed})${r.over ? ` — <b>over the limit by ${r.now - r.limit}</b>` : ''}.</span>`; })()}</div>`;
  const changed = army.units.flatMap(cu => cu.members.flatMap(m => unitUpdates(m.dcUnit.name).filter(c => !c.inData).map(c => `${m.dcUnit.name} (${c.weapon}: ${c.change})`)));
  const upd = changed.length ? `<div class="tiny" id="update-${side}" style="color:var(--warn-ink);margin-top:4px">⚠ ${esc(UPDATE.short)} (${esc(UPDATE.used)}), not in the numbers: ${esc([...new Set(changed)].join('; '))}.</div>` : '';
  const mfm = army.units.reduce((c, cu) => c + cu.members.filter(m => m.dcUnit.mfm).length, 0);
  const pointsFrom = mfm ? `<div id="points-source-${side}"><b>Points:</b> Games Workshop Munitorum Field Manual ${esc(MFM_RESULT.version)}, ${fmtDataDate(MFM_RESULT.date)}${mfm < n ? ` — ${mfm} of ${n} datasheets (the others: the rules data’s own points)` : ''}.</div>` : '';
  return `<div class="small datastamp" id="data-${side}" style="margin-top:8px"><div><b>Rules data:</b> ${groups}${prov.groups.length === 1 && n > 1 ? ` — all ${n} datasheets` : ''}.</div>${pointsFrom}${points}${upd}</div>`;
}

// ---- backup / restore / move to another device (backup.mjs)
function backupCard() {
  let last = null, undo = false;
  try { last = localStorage.getItem(LAST_KEY); undo = !!localStorage.getItem(UNDO_KEY); } catch { /* private mode */ }
  const t = state.transfer;
  return `<details class="more card" style="margin-top:12px" data-details="backup" ${state.openBackup ? 'open' : ''} id="backup-card"><summary>Backup and other devices</summary>
    <p class="small muted" style="margin:6px 0">Lists, plans and games are kept on this device only. Save a backup file to keep a copy, or send everything to your tablet or phone with a code.${last ? ` Last backup: ${esc(new Date(last).toLocaleString())}.` : ' No backup made yet.'}${state.persisted === true ? ' The browser has agreed to keep this data.' : ''}</p>
    <div class="row" style="gap:6px;flex-wrap:wrap">
      <button class="btn grow" data-action="backup-save">⬇ Save a backup file</button>
      <label class="btn grow" style="cursor:pointer;display:flex;align-items:center;justify-content:center">⬆ Restore from a file<input type="file" accept="application/json,.json" data-input="backup-file" hidden></label>
    </div>
    <button class="btn block" style="margin-top:8px" data-action="backup-send">📲 Send to another device (gives a code)</button>
    <div class="row" style="gap:6px;margin-top:8px"><input class="sel grow" id="backup-code" autocapitalize="characters" autocomplete="off" spellcheck="false" maxlength="8" placeholder="Code from the other device" aria-label="Transfer code">
      <button class="btn" data-action="backup-receive">Get</button></div>
    ${t ? `<div class="warnbox" id="backup-code-out">Code: <b style="font-size:22px;letter-spacing:.14em">${esc(t.code)}</b><br>On the other device: Armies → Backup and other devices → type the code → Get. It works for ${Math.round(t.ttl / 60)} minutes.</div>` : ''}
    ${state.backupMsg ? `<div class="small" id="backup-msg" style="margin-top:6px">${esc(state.backupMsg)}</div>` : ''}
    ${undo ? '<button class="btn ghost" style="margin-top:8px" data-action="backup-undo">↩ Undo the last restore</button>' : ''}
    <div class="tiny muted" style="margin-top:6px">Table photos are not part of a backup. Restoring replaces what is on this device; the previous data is kept for one undo.</div>
  </details>`;
}
function backupNote(msg) {
  state.backupMsg = msg;
  state.openBackup = true;
  console.log(`[calc] backup: ${msg}`);
  if (state.view === 'armies' || state.view === 'game') render();
}
function currentBackup() {
  persist();
  return makeBackup(localStorage, { version: CALC_VERSION });
}
async function saveBackupFile() {
  const b = currentBackup();
  const info = describeBackup(b);
  if (!info.ok) return backupNote('Nothing to back up yet: load a list first.');
  const name = backupFileName();
  const blob = new Blob([JSON.stringify(b)], { type: 'application/json' });
  try {
    const file = new File([blob], name, { type: 'application/json' });
    // phones / tablets: the share sheet (Drive, Files, Quick Share to the tablet, e-mail)
    if (navigator.canShare?.({ files: [file] }) && /Android|iPhone|iPad/i.test(navigator.userAgent)) {
      await navigator.share({ files: [file], title: 'Combat Calc backup' });
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }
    try { localStorage.setItem(LAST_KEY, new Date().toISOString()); } catch { /* best effort */ }
    backupNote(`Backup saved as ${name}: ${info.summary}.`);
  } catch (err) {
    if (err?.name !== 'AbortError') backupNote(`Could not save the backup (${err?.message ?? err}).`);
  }
}
function restoreBackup(b, from) {
  const info = describeBackup(b);
  if (!info.ok) return backupNote(info.why);
  const when = info.exported ? new Date(info.exported).toLocaleString() : 'an unknown date';
  if (!window.confirm(`Replace everything on this device with the backup ${from} (made ${when})?\n\nIt holds: ${info.summary}.\n\nWhat is on this device now is kept for one undo.`)) return backupNote('Restore cancelled: nothing was changed.');
  try {
    applyBackup(localStorage, b);
    console.log(`[calc] backup restored ${from}: ${info.summary}`);
    location.reload();
  } catch (err) { backupNote(`Could not restore (${err?.message ?? err}).`); }
}
async function sendBackup() {
  const b = currentBackup();
  if (!describeBackup(b).ok) return backupNote('Nothing to send yet: load a list first.');
  backupNote('Sending…');
  try {
    const res = await fetch('/api/calc-transfer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: b }) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) return backupNote(`Could not send (${j.error ?? res.status}). A backup file works without a connection.`);
    state.transfer = { code: j.code, ttl: j.expires_in };
    backupNote(`Ready: ${describeBackup(b).summary}.`);
  } catch { backupNote('No connection to the server. Save a backup file instead and move the file.'); }
}
async function receiveBackup() {
  const code = normalizeCode(document.getElementById('backup-code')?.value);
  if (!CODE_RE.test(code)) return backupNote('A code is 6 letters and digits (no 0, O, 1, I or L).');
  backupNote('Looking for the backup…');
  try {
    const res = await fetch(`/api/calc-transfer/${code}`);
    const j = await res.json().catch(() => ({}));
    if (!res.ok) return backupNote(j.error ?? `Could not get the backup (${res.status}).`);
    restoreBackup(j.data, `with code ${code}`);
  } catch { backupNote('No connection to the server.'); }
}

function attackView() {
  const s = setup();
  const atk = atkArmy(), def = defArmy();
  const tinfo = targetInfo();
  return `<div class="lay2 attack"><div class="col">
    ${state.atkRound != null ? `<div class="warnbox" id="atk-round" style="display:flex;gap:8px;align-items:center"><span class="grow">Models left as of <b>${state.atkRound ? `Turn ${state.atkRound}` : 'deployment'}</b> on the Board.</span><button class="btn ghost" data-action="atk-round-now">Use now (round ${state.mission?.game?.round ?? 1})</button></div>` : ''}
    <section class="section">
      ${seg('phase', state.phase, [['shooting', 'Shooting'], ['fight', 'Fight']])}
      <div class="card matchup" style="margin-top:10px">
        <div class="side"><div class="lbl">Attacker · ${state.side}</div><div class="nm">${esc(atk.faction)}</div></div>
        <button class="icon-btn" data-action="swap" aria-label="Swap attacker and defender">⇄</button>
        <div class="side right"><div class="lbl">Defender · ${other(state.side)}</div><div class="nm">${esc(def.faction)}</div></div>
      </div>
      <div class="row" style="margin-top:8px;gap:6px">
        <button class="btn ghost grow" data-action="open-charge">🎲 Charge</button>
        <button class="btn ghost grow" data-action="open-chain">⚡ Turn</button>
        <button class="btn ghost grow" data-action="open-grid">📊 Grid</button>
        <button class="btn ghost grow" data-action="open-saved">💾 Saved${state.saved.length ? ` (${state.saved.length})` : ''}</button>
      </div>
    </section>
    <section class="section"><h2>Target</h2>${targetCard(tinfo, s)}</section>
    <section class="section"><h2>Attacking units${s.attackers.length > 1 ? ' · resolved in order' : ''}</h2>
      ${s.attackers.map((e, i) => attackerCard(e, i, tinfo)).join('')}
      <button class="btn block" style="margin-top:10px" data-action="open-add">＋ Add attacking unit</button>
    </section></div>
    ${wide() ? '<aside class="col pane" id="attack-pane" aria-label="Result"></aside>' : ''}</div>`;
}

// Who is attached to this combat unit, with detach / attach / join controls.
function attachRow(side, cu) {
  if (!cu) return '';
  const chars = cu.members.filter(m => m.role === 'leader');
  const parts = chars.map(m => `<button class="chip on" data-action="detach" data-side="${side}" data-char="${m.index}" aria-label="Detach ${esc(m.dcUnit.name)}">${esc(m.dcUnit.name)} · ${m.attachRole === 'support' ? 'Support' : 'Leader'} ✕</button>`);
  if (cu.canHost) parts.push(`<button class="chip" data-action="open-attach" data-side="${side}" data-host="${cu.index}">＋ Attach character</button>`);
  if (cu.canJoin) parts.push(`<button class="chip" data-action="open-join" data-side="${side}" data-char="${cu.index}">＋ Join a unit</button>`);
  if (!parts.length) return '';
  return `<div class="modrow" style="margin-top:10px"><div class="lab">${chars.length ? 'Attached characters (tap ✕ to detach)' : 'Attached characters'}</div><div class="chips">${parts.join('')}</div></div>`;
}

function targetCard(tinfo, s) {
  const def = defArmy();
  const options = def.units.map(u => `<option value="${esc(u.key)}" ${u.key === s.targetKey ? 'selected' : ''}>${esc(u.name)} (${u.models})</option>`).join('');
  let body = '';
  if (tinfo) {
    const { profile } = tinfo;
    // stat line reflects the rules/modifiers switched on (e.g. a Storm Shield 4++)
    const ovr = lossesOf(other(state.side), s.targetKey);
    const built = buildDefender(profile, enabledRules(profile, s), state.phase, s.defManual, ovr);
    const summary = defenderSummary({ ...profile, groups: built.groups.map(g => ({ ...g, InSv: g.InSv || (built.mods.invuln ?? 0) })) });
    const st = (v, l) => `<div class="stat"><b>${esc(v)}</b><span>${l}</span></div>`;
    const inv = summary.InSv ? `${summary.InSv}+` : '–';
    // FNP on the stat line = what the bodyguard models have; a character's own FNP is listed with it
    const bodyG = built.groups.filter(g => !g.character);
    const fnp = Math.min(...(bodyG.length ? bodyG : built.groups).map(g => g.fnp || 7), built.mods.fnp || 7);
    body += `<div class="stats">${st(summary.T, 'T')}${st(`${summary.Sv}+`, 'Sv')}${st(inv, 'InSv')}${st(summary.W, 'W')}${st(summary.models, 'Models')}${fnp < 7 ? st(`${fnp}+`, 'FNP') : ''}</div>`;
    const groups = built.groups.filter(g => g.character);
    if (groups.length) body += `<div class="tiny muted" style="margin-top:6px">Characters: ${groups.map(g => `${esc(g.name)} (T${g.T} W${g.W} ${g.Sv}+${g.InSv ? `/${g.InSv}++` : ''}${g.fnp ? `, FNP ${g.fnp}+` : ''})`).join(', ')} — allocated last unless Precision.</div>`;
    const lc = lossCount(other(state.side), tinfo.cu);
    const nDamaged = lc.left < lc.total || lc.damaged;
    body += `<details class="more" data-details="casualties" id="target-losses" ${state.openCasualties || nDamaged ? 'open' : ''}><summary>Models left & damage${nDamaged ? ` · ${lc.left}/${lc.total}` : ''}</summary>
      ${lossSteppers(other(state.side), tinfo.cu, { wounds: true })}
      <div class="tiny muted" style="margin-top:4px">${asOf()} Kept for this game: the same models are gone when this unit attacks, and on the Board turns from that round on.</div>
      ${nDamaged ? `<button class="btn ghost" data-action="loss-reset" data-side="${other(state.side)}" data-unit="${esc(tinfo.cu.key)}">Back to full strength</button>` : ''}
    </details>`;
    body += attachRow(other(state.side), tinfo.cu);
    const rules = profile.rules;
    const on = enabledRules(profile, s);
    if (rules.length) {
      body += `<div class="modrow" style="margin-top:10px"><div class="lab">Defensive rules & stratagems (tap to toggle)</div><div class="chips">
        ${rules.map(r => {
          const applies = r.phases.includes(state.phase);
          const whose = tinfo.cu.members.length > 1 && r.groupKeys ? `${r.member} only` : null;
          const src = r.source === r.label ? null : r.source;
          return chip('rule', on.has(r.id), [r.label, src, whose].filter(Boolean).join(' · '), `data-id="${esc(r.id)}" title="${esc(r.text)}"`).replace('class="chip', `class="chip${applies ? '' : ' dim'}`);
        }).join('')}</div>
        <div class="rule-note">Always-active rules start on; activated / conditional ones and stratagems start off. Greyed = not this phase.</div></div>`;
    }
    const m = s.defManual;
    body += `<details class="more"><summary>Defender modifiers${Object.values(m).some(v => v) ? ' · set' : ''}</summary><div class="modgrid">
      ${state.phase === 'shooting' ? `<div class="modrow"><div class="lab">Benefit of cover (BS worsened by 1)</div><div class="chips">${chip('defmod-toggle', !!m.cover, 'In cover', 'data-key="cover"')}</div></div>` : ''}
      ${state.phase === 'shooting' && (profile.keywords ?? []).some(k => /^(MONSTER|VEHICLE)$/i.test(k)) ? `<div class="modrow"><div class="lab">Engaged Monster / Vehicle (17.03): −1 to hit for shooting at it, no Blast</div><div class="chips">${chip('defmod-toggle', !!m.engaged, 'Engaged in melee', 'data-key="engaged"')}</div></div>` : ''}
      ${modSeg('Hit rolls against it', 'def', 'hitMod', m.hitMod ?? 0, [[-1, '−1'], [0, '0'], [1, '+1']])}
      ${modSeg('Wound rolls against it', 'def', 'woundMod', m.woundMod ?? 0, [[-1, '−1'], [0, '0'], [1, '+1']])}
      ${modSeg('Save roll modifier (armour and invulnerable, 05.04)', 'def', 'saveMod', m.saveMod ?? 0, [[-1, '−1'], [0, '0'], [1, '+1']])}
      ${modSeg('Incoming AP worsened by', 'def', 'apReduce', m.apReduce ?? 0, [[0, '0'], [1, '1'], [2, '2']])}
      ${modSeg('Damage reduction', 'def', 'damageReduction', m.damageReduction ?? 0, [[0, 'None'], [1, '−1 D'], ['half', 'Halve']])}
      ${modSeg('Invulnerable save', 'def', 'invuln', m.invuln ?? 0, [[0, 'None'], [6, '6+'], [5, '5+'], [4, '4+'], [3, '3+']])}
      ${modSeg('Feel No Pain', 'def', 'fnp', m.fnp ?? 0, [[0, 'None'], [6, '6+'], [5, '5+'], [4, '4+'], [3, '3+']])}
      ${modSeg('Feel No Pain vs mortal wounds', 'def', 'fnpMortal', m.fnpMortal ?? 0, [[0, 'None'], [6, '6+'], [5, '5+'], [4, '4+']])}
    </div></details>
    ${(() => {
      const txt = (profile.stratText ?? []).filter(st => /any/i.test(st.phase) || st.phase.toLowerCase().includes(state.phase));
      return txt.length ? `<details class="more"><summary>Other defensive stratagems — set by hand (${txt.length})</summary>${txt.map(st =>
        `<div class="ability"><b>${esc(st.name)}</b> <span class="muted tiny">${st.cp}CP · ${esc(st.detachment)}</span><div class="muted">${st.missing ? 'No 11e text in the dataset.' : esc(`${st.when} — ${st.effect}`)}</div></div>`).join('')}</details>` : '';
    })()}
    <details class="more"><summary>Target abilities</summary>${abilitiesOf(tinfo.cu).map(a =>
      `<div class="ability"><b>${esc(a.name)}</b> <span class="muted tiny">${esc(a.member)}</span><div class="muted">${esc(a.text)}</div></div>`).join('') || '<div class="muted small">None listed.</div>'}</details>`;
  }
  return `<div class="card">
    <select class="sel" data-input="target" aria-label="Target unit"><option value="">Choose a target unit…</option>${options}</select>
    ${body}</div>`;
}

// How a weapon row that is a choice (several profiles, one melee weapon per model, sidearm or main weapon)
// got its count: chosen by the app (with what it was compared on) or set by hand.
function choiceTag(r) {
  if (r.fam == null || r.blocked) return '';
  if (r.manual) return '<span class="tag byhand">set by hand</span>';
  return r.full > 0 ? '<span class="tag auto" title="Chosen by the app: the best legal option against this target, with this unit\'s rules and situation">✓ auto: best here</span>' : '';
}
function choiceWhy(r) {
  const n = r.note;
  if (r.fam == null || r.blocked || r.manual || !n) return '';
  if (!n.sim) return r.full > 0 ? '' : '<div class="tiny muted choice-why">Not used: another option is at least as good in every way</div>';
  const haz = n.hazard > 0.005 ? `, after ${fx(n.hazard)} of your own expected from Hazardous` : '';
  return `<div class="tiny muted choice-why">${r.full > 0 ? 'Used' : 'Not used'}: about ${fx(n.net)} wounds here if all ${r.max > 1 ? `${r.max} ` : ''}attack with it${haz}</div>`;
}

// Under the weapons of an attacker: what "auto" means (once, when the unit has a choice), the way back to
// it after a change by hand, and a warning for a set-up the rules do not allow.
function choiceFoot(e, rows, problem) {
  const hasChoice = rows.some(r => r.fam != null);
  const byHand = rows.some(r => r.manual);
  const both = problem && overSidearms(problem, Object.fromEntries(rows.map(r => [r.id, r.full])));
  if (!hasChoice && !byHand) return '';
  const inContext = rows.some(r => r.note?.inContext && !r.manual);
  return `<div class="choice-foot tiny muted">${hasChoice ? 'Where a model must choose (one profile of a weapon, one melee weapon, its close-quarters weapons or its other weapons) the app uses the option that removes the most wounds from this target. Change a count to choose yourself.' : ''}
    ${inContext ? ' <span class="choice-ctx">This unit is likely to destroy the target, so the choice was checked with all its attacks together: damage that is not needed does not count.</span>' : ''}
    ${byHand ? ` <button class="linkish" data-action="count-auto" data-uid="${e.uid}">↺ Let the app choose again</button>` : ''}
    ${both ? '<div class="warn" style="color:var(--warn-ink)">⚠ A model shoots its close-quarters weapons or its other ranged weapons, not both (24.07).</div>' : ''}</div>`;
}

// 15.01: "Each player cannot use the same stratagem more than once in the same phase" and "cannot target the
// same unit with more than one stratagem in the same phase". The options of one stratagem share a key.
const stratKey = (r) => r.group ?? String(r.id).replace(/:alt\d+$/, '');
const defStratKey = (id) => String(id).split(':').slice(0, 2).join(':');

function attackerCard(e, i, tinfo) {
  const { cu, rows, problem } = rowsFor(e, tinfo);
  if (!cu) return '';
  const m = e.mods ?? {};
  const shooting = state.phase === 'shooting';
  const hasIndirect = rows.some(r => r.kw.indirect);
  const weapons = rows.length ? rows.map(r => {
    const unsupported = r.unsupported.length ? r.unsupported.map(t => `<span class="tag warn" title="Not modelled by the calculator">${esc(t)} ⚠</span>`).join('') : '';
    // an ability limited to other targets is shown struck through (24.01)
    const tags = r.tags.filter(t => !r.unsupported.includes(t)).map(t => (r.tagsOff?.includes(t)
      ? `<span class="tag off" title="Does not apply against this target (24.01)">${esc(t)}</span>` : `<span class="tag">${esc(t)}</span>`)).join('');
    return `<div class="weapon ${r.count ? '' : 'off'}" data-row="${esc(r.id)}"${r.fam != null ? ` data-fam="${esc(r.fam)}"` : ''}>
      <div class="grow"><div class="wname">${esc(r.label)}</div>
        <div class="wstats">${esc(r.range)} · ${esc(r.stats)}</div>
        ${r.reach ? (() => { const none = r.reach.out || r.reach.n === 0, warn = none && r.count > 0; return `<div class="tiny ${warn ? '' : 'muted'}" data-reach${warn ? ' data-reach-warn' : ''} style="${warn ? 'color:var(--warn-ink)' : ''}">${r.reach.out ? `The target is ${r.reach.distance}" away: out of range?` : `${r.reach.n}/${r.reach.of} model${r.reach.of === 1 ? '' : 's'} see the target within ${r.reach.range}"`}${warn ? ' · use − if it cannot reach (the Board is approximate)' : ''}</div>`; })() : ''}
        <div>${tags}${unsupported}${r.blocked ? `<span class="tag warn">${esc(r.blocked)}</span>` : ''}${choiceTag(r)}</div>${choiceWhy(r)}</div>
      <div class="stepper">
        <button data-action="count" data-uid="${e.uid}" data-row="${esc(r.id)}" data-delta="-1" aria-label="Fewer">−</button>
        <div class="val">${r.count}/${r.left ?? r.max}</div>
        <button data-action="count" data-uid="${e.uid}" data-row="${esc(r.id)}" data-delta="1" aria-label="More">+</button>
      </div></div>`;
  }).join('') : `<div class="muted small">No ${shooting ? 'ranged' : 'melee'} weapons.</div>`;
  const { inRange, bodyTotal, bodyAlive } = rowsFor(e, tinfo);
  const lc = lossCount(state.side, cu);
  // a one-model unit (a Dreadnought, a lone character): its wounds left (1.212.0) - below starting strength, below
  // half-strength and Damaged follow from them
  const ss = selfStrength(atkArmy(), cu), hurt = lc.left < lc.total || (ss.one && ss.start);
  const lossSum = ss.one ? `Wounds left${ss.start ? ` · ${ss.wl}/${ss.W}${ss.half ? ' · below half' : ' · below starting strength'}` : ''}` : `Models left${lc.left < lc.total ? ` · ${lc.left}/${lc.total}` : ''}`;
  const lossRow = `<details class="more" data-details="atk-losses" id="atk-losses-${e.uid}" ${hurt ? 'open' : ''}><summary>${lossSum}</summary>
      ${lossSteppers(state.side, cu, { wounds: ss.one })}
      ${ss.one ? `<div class="tiny muted" data-strength="${ss.half ? 'half' : ss.start ? 'start' : 'full'}" style="margin-top:4px">Below starting strength once it has lost a wound; below half-strength under ${Math.ceil(ss.W / 2)} wounds left${ss.damagedAt ? `; Damaged (−1 to hit) at ${ss.damagedAt} or fewer` : ''}. Rules that depend on them switch on by themselves.</div>` : ''}
      <div class="tiny muted" style="margin-top:4px">${asOf()} Kept for this game: the weapons of the models left. Plain models go first, special weapons last. The same models are gone when this unit is the target, and on the Board turns from that round on.</div>
      ${hurt ? `<button class="btn ghost" data-action="loss-reset" data-side="${state.side}" data-unit="${esc(cu.key)}">Back to full strength</button>` : ''}</details>`;
  const coverRow = state.phase === 'shooting' && e.cover != null ? `<div class="tiny muted" data-atk-cover="${e.cover ? 1 : 0}" style="margin-top:4px">From the Board: the target ${e.cover ? '<b>has</b>' : 'has <b>no</b>'} benefit of cover against this unit (the attackers see it differently, 13.08).</div>` : '';
  // a single model too once the Board has set it (0/1: it cannot see the target) - the way to put it back in range
  const rangeRow = (bodyTotal > 1 || inRange != null) && bodyAlive > 0 ? `<div class="weapon" style="border-top:1px solid var(--line);margin-top:4px">
      <div class="grow"><div class="wname">Models in range</div><div class="wstats">${state.phase === 'fight' ? 'Bodyguard models that can fight' : 'Bodyguard models with line of sight / range'}; attached characters stay in</div></div>
      <div class="stepper"><button data-action="inrange" ${`data-uid="${e.uid}"`} data-delta="-1" aria-label="Fewer models in range">−</button>
      <div class="val">${Math.min(inRange ?? bodyAlive, bodyAlive)}/${bodyAlive}</div>
      <button data-action="inrange" ${`data-uid="${e.uid}"`} data-delta="1" aria-label="More models in range">+</button></div></div>` : '';
  // situation chips: only the ones this unit's rules actually depend on
  const needs = { onObjective: false, targetShocked: false, targetBelowHalf: false, selfBelowHalf: false, selfBelowStart: false, ingress: false, within: false, doctrines: new Set() };
  for (const r of rulesFor(e, cu, tinfo).rules) {
    const c = r.conds ?? {};
    if (c.onObjective) needs.onObjective = true;
    if (c.targetShocked) needs.targetShocked = true;
    if (c.targetBelowHalf || c.targetNotBelowHalf) needs.targetBelowHalf = true;
    if (c.selfBelowHalf) needs.selfBelowHalf = true;
    if (c.selfBelowStart) needs.selfBelowStart = true;
    if (c.ingress) needs.ingress = true;
    if (c.within) needs.within = true;
    if (c.doctrine) needs.doctrines.add(c.doctrine);
  }
  const autoHalf = targetBelowHalfAuto(tinfo);
  const situation = [
    needs.onObjective && chip('amod-toggle', !!m.onObjective, 'On an objective', `data-uid="${e.uid}" data-key="onObjective"`),
    ...[...needs.doctrines].map(d => chip('doctrine', m.doctrine === d, `${d[0].toUpperCase()}${d.slice(1)} doctrine active`, `data-uid="${e.uid}" data-value="${esc(d)}"`)),
    needs.targetBelowHalf && chip('amod-toggle', !!m.targetBelowHalf || autoHalf, `Target below half strength${autoHalf ? ' (casualties)' : ''}`, `data-uid="${e.uid}" data-key="targetBelowHalf"`),
    needs.targetShocked && chip('amod-toggle', !!m.targetShocked, 'Target battle-shocked', `data-uid="${e.uid}" data-key="targetShocked"`),
    needs.selfBelowStart && (() => { const auto = selfBelowStartAuto(atkArmy(), cu); return chip('amod-toggle', !!m.selfBelowStart || auto, `This unit below starting strength${auto ? ` (${ss.one ? 'wounds' : 'models'} left)` : ''}`, `data-uid="${e.uid}" data-key="selfBelowStart"`); })(),
    needs.selfBelowHalf && (() => { const auto = selfBelowHalfAuto(atkArmy(), cu); return chip('amod-toggle', !!m.selfBelowHalf || auto, `This unit below half strength${auto ? ` (${ss.one ? 'wounds' : 'models'} left)` : ''}`, `data-uid="${e.uid}" data-key="selfBelowHalf"`); })(),
    needs.ingress && chip('amod-toggle', !!m.ingress, 'Arrived from reserves this turn', `data-uid="${e.uid}" data-key="ingress"`),
  ].filter(Boolean).join('');
  const distRow = needs.within ? `<div class="weapon" style="border-top:0;padding-top:4px"><div class="grow"><div class="wname">Distance to target</div><div class="wstats">for "within X\"" abilities</div></div>
      <div class="stepper"><button data-action="distance" data-uid="${e.uid}" data-delta="-1" aria-label="Closer">−</button><div class="val">${m.distance != null ? `${m.distance}"` : '–'}</div><button data-action="distance" data-uid="${e.uid}" data-delta="1" aria-label="Further">+</button></div></div>` : '';
  const flags = coreFlags(cu);
  const shootType = m.shootingType ?? 'normal';
  const hasHeavy = rows.some(r => r.kw.heavy);
  const sit = [
    shooting && chip('amod-toggle', !!m.halfRange, 'Half range', `data-uid="${e.uid}" data-key="halfRange"`),
    chip('amod-toggle', !!m.charged, 'Charged', `data-uid="${e.uid}" data-key="charged"`),
    shooting && shootType === 'normal' && chip('amod-toggle', !!m.stationary, 'Stationary', `data-uid="${e.uid}" data-key="stationary"`),
    // 24.16 Heavy: +1 to hit when unengaged, not set up this turn and no model moved more than 3"
    shooting && shootType === 'normal' && hasHeavy && !m.stationary && chip('amod-toggle', !!m.heavyOk, 'Moved 3" or less (Heavy: +1 to hit)', `data-uid="${e.uid}" data-key="heavyOk" title="Heavy (24.16): +1 to hit when this unit is unengaged, was not set up this turn, and no model moved more than 3 inches."`),
    // 24.39 Damaged X: -1 to hit at X wounds or fewer
    flags.damaged && chip('amod-toggle', !!m.damaged || ss.damaged, `Damaged (${flags.damaged} wounds or fewer left): −1 to hit${ss.damaged ? ' (wounds left)' : ''}`, `data-uid="${e.uid}" data-key="damaged"`),
    shooting && chip('amod-toggle', !!m.overwatch, 'Snap shooting', `data-uid="${e.uid}" data-key="overwatch"`),
    // 22.05: from a terrain section 3"+ high (or TOWERING within 12") at models on ground level
    shooting && chip('amod-toggle', !!m.plunging, 'Plunging fire (+1 BS)', `data-uid="${e.uid}" data-key="plunging" title="Plunging Fire: this unit shoots from a terrain section 3 inches or more high (or is TOWERING within 12 inches) at a unit with models on ground level. BS improves by 1."`),
    shooting && hasIndirect && chip('amod-toggle', !!m.indirect, 'Indirect (not visible)', `data-uid="${e.uid}" data-key="indirect"`),
    // 10.07: an unmodified 1-5 fails; 1-3 only when the unit remained stationary AND the target is visible to a friendly unit
    shooting && hasIndirect && m.indirect && chip('amod-toggle', !!m.spotted, `A friendly unit sees the target${m.stationary ? '' : ' (counts when Stationary)'}`, `data-uid="${e.uid}" data-key="spotted" title="Indirect shooting (10.07): an unmodified hit roll of 1-5 fails. Only when this unit remained stationary this turn and the target is visible to one or more friendly units does an unmodified hit roll of 1-3 fail instead."`),
  ].filter(Boolean).join('');
  const nMods = ['hitMod', 'woundMod', 'apMod', 'damageMod', 'attacksMod', 'bsMod'].filter(k => m[k]).length +
    ['lethal', 'dev', 'twin', 'ignoresCover', 'precision', 'rerollOneHit', 'rerollOneWound', 'rerollOneDamage', 'rerollDamage', 'ignoreHitMods', 'ignoreWoundMods'].filter(k => m[k]).length + (m.sustained ? 1 : 0) +
    (m.rerollHits && m.rerollHits !== 'none' ? 1 : 0) + (m.rerollWounds && m.rerollWounds !== 'none' ? 1 : 0) +
    ((m.critHit ?? 6) !== 6 ? 1 : 0) + ((m.critWound ?? 6) !== 6 ? 1 : 0);
  const sc = `data-uid="${e.uid}"`;
  const ms = (label, key, val, opts) => modSeg(label, 'atk', key, val, opts).replaceAll('data-scope="atk"', `data-scope="atk" ${sc}`);
  const abil = abilitiesOf(cu);
  const { rules, on, stratText } = rulesFor(e, cu, tinfo);
  const ruleChip = (r) => {
    const cond = describeConditions(r.conds);
    const label = [r.label, r.source, r.scope === 'model' && cu.members.length > 1 ? `${r.memberName} only` : null,
      r.notCarried ? 'wargear not in the list' : r.bearerOnly ? 'the bearer only' : null].filter(Boolean).join(' · ');
    // a rule the calculator reads in part (another option, an [ANTI-X] it cannot give the unit): say so on the chip
    const part = r.partial && !r.group ? ' <span class="tiny muted" data-partial title="The rule does more than the calculator counts: read its text.">(in part)</span>' : '';
    return chip('arule', on.has(r.id), label, `${sc} data-id="${esc(r.id)}" title="${esc(r.text)}"`)
      .replace('</button>', `${part}${cond && !on.has(r.id) ? ` <span class="tiny muted">(${esc(cond)})</span>` : ''}</button>`);
  };
  const abilRules = rules.filter(r => r.kind !== 'stratagem');
  const stratRules = rules.filter(r => r.kind === 'stratagem');
  const stratTextInPhase = stratText.filter(st => st.phase && (/any/i.test(st.phase) || st.phase.toLowerCase().includes(state.phase)));
  const rulesBlock = (abilRules.length || stratRules.length || stratTextInPhase.length) ? `
    ${e.assumeSit && assumeOf(atkArmy()) !== 'always' ? `<div class="rule-note" data-assume-sit style="margin-top:10px">As in the grid: every ability counts as if its condition is met (charged, on an objective…). <button class="linkish small" data-action="assume-sit-off" data-uid="${e.uid}">Use the situation chips instead</button></div>` : ''}
    ${abilRules.length ? `<div class="modrow" style="margin-top:10px"><div class="lab">Abilities & detachment rule (auto when their condition is met — tap to override)</div><div class="chips">${abilRules.map(ruleChip).join('')}</div></div>` : ''}
    ${stratRules.length ? `<div class="modrow" style="margin-top:10px"><div class="lab">Stratagems (tap to use)${assumeOf(atkArmy()) === 'max' && !stratRules.some(r => on.has(r.id)) ? `<span class="tiny muted" data-assumed-strat>${assumedStratText()}</span>` : ''}</div><div class="chips">${stratRules.map(ruleChip).join('')}</div>
      <div class="rule-note${new Set(stratRules.filter(r => on.has(r.id)).map(stratKey)).size > 1 ? ' warn' : ''}" data-strat-note>One stratagem on a unit in a phase, and each stratagem once in a phase (15.01).${new Set(stratRules.filter(r => on.has(r.id)).map(stratKey)).size > 1 ? ' ⚠ More than one is on for this unit.' : ''}</div></div>` : ''}
    ${stratTextInPhase.length ? `<details class="more"><summary>Other stratagems — set by hand (${stratTextInPhase.length})</summary>${stratTextInPhase.map(st =>
      `<div class="ability"><b>${esc(st.name)}</b> <span class="muted tiny">${st.cp}CP · ${esc(st.detachment)}</span><div class="muted">${st.missing ? 'No 11e text in the dataset.' : esc(`${st.when} — ${st.effect}`)}</div></div>`).join('')}</details>` : ''}` : '';
  return `<div class="card" data-attacker="${e.uid}">
    <div class="attacker-head"><div class="num">${i + 1}</div>
      <div class="grow"><div class="title ellipsis">${esc(cu.name)}</div><div class="muted tiny">${(() => { const lc = lossCount(state.side, cu); return lc.left < lc.total ? `<b>${lc.left}</b> of ${lc.total} models left` : `${cu.models} models`; })()}</div></div>
      ${i > 0 ? `<button class="icon-btn" data-action="move-up" ${sc} aria-label="Resolve earlier">↑</button>` : ''}
      <button class="icon-btn" data-action="remove" ${sc} aria-label="Remove">✕</button></div>
    ${attachRow(state.side, cu)}
    ${shooting ? `<div class="modrow" style="margin-top:6px"><div class="lab tiny muted">This unit ${shootType === 'assault' ? 'advanced: only Assault weapons shoot (10.05)' : shootType === 'cq' ? 'is engaged: close-quarters weapons only, Monsters and Vehicles excepted (10.06)' : 'did not advance and is not engaged'}</div>
      ${seg('shooting-type', shootType, [['normal', 'Normal'], ['assault', 'Advanced'], ['cq', 'Engaged']], `compact" data-uid="${e.uid}`)}</div>` : ''}
    ${shooting && shootType === 'cq' && rows.some(r => r.vm) ? `<div class="modrow" style="margin-top:6px" data-cq-target><div class="lab tiny muted">Monster / Vehicle shooting while engaged (10.06): −1 to hit, except with its close-quarters weapons at a unit it is engaged with; no Blast at that unit. It shoots at</div>
      ${seg('cq-target', m.engagedOther ? 'other' : 'own', [['own', 'the unit it is engaged with'], ['other', 'another unit']], `compact" data-uid="${e.uid}`)}</div>` : ''}
    <div style="margin-top:6px">${weapons}</div>
    ${choiceFoot(e, rows, problem)}
    ${rangeRow}${coverRow}
    ${lossRow}
    <div class="chips" style="margin-top:8px">${sit}</div>
    ${situation || distRow ? `<div class="modrow" style="margin-top:8px"><div class="lab">Situation (switches matching abilities on)</div><div class="chips">${situation}</div>${distRow}</div>` : ''}
    ${rulesBlock}
    <details class="more" ${e.openMods ? 'open' : ''} data-details="mods" ${sc}><summary>Manual modifiers &amp; re-rolls${nMods ? ` · ${nMods} set` : ''}</summary><div class="modgrid">
      ${ms('Hit roll', 'hitMod', m.hitMod ?? 0, [[-1, '−1'], [0, '0'], [1, '+1']])}
      ${ms('Wound roll', 'woundMod', m.woundMod ?? 0, [[-1, '−1'], [0, '0'], [1, '+1']])}
      ${ms('Re-roll hits', 'rerollHits', m.rerollHits ?? 'none', [['none', 'None'], ['ones', '1s'], ['fail', 'Fails'], ['noncrit', 'Fish 6s']])}
      ${ms('Re-roll wounds', 'rerollWounds', m.rerollWounds ?? 'none', [['none', 'None'], ['ones', '1s'], ['fail', 'Fails'], ['noncrit', 'Fish 6s']])}
      ${ms('Critical hits on', 'critHit', m.critHit ?? 6, [[6, '6'], [5, '5+'], [4, '4+']])}
      ${ms('Critical wounds on', 'critWound', m.critWound ?? 6, [[6, '6'], [5, '5+'], [4, '4+']])}
      ${ms('AP improved by', 'apMod', m.apMod ?? 0, [[0, '0'], [1, '+1'], [2, '+2']])}
      ${ms('Damage', 'damageMod', m.damageMod ?? 0, [[-1, '−1'], [0, '0'], [1, '+1'], [2, '+2']])}
      ${ms('Attacks per weapon', 'attacksMod', m.attacksMod ?? 0, [[0, '0'], [1, '+1'], [2, '+2']])}
      ${ms('Strength', 'strengthMod', m.strengthMod ?? 0, [[0, '0'], [1, '+1'], [2, '+2']])}
      ${ms('Sustained Hits', 'sustained', m.sustained ?? 0, [[0, 'None'], [1, '1'], [2, '2']])}
      <div class="modrow"><div class="lab">Grant weapon abilities</div><div class="chips">
        ${chip('amod-toggle', !!m.lethal, 'Lethal Hits', `${sc} data-key="lethal"`)}
        ${chip('amod-toggle', !!m.dev, 'Devastating Wounds', `${sc} data-key="dev"`)}
        ${chip('amod-toggle', !!m.twin, 'Twin-linked', `${sc} data-key="twin"`)}
        ${shooting ? chip('amod-toggle', !!m.ignoresCover, 'Ignores Cover', `${sc} data-key="ignoresCover"`) : ''}
        ${chip('amod-toggle', !!m.precision, 'Precision', `${sc} data-key="precision"`)}
      </div></div>
      <div class="modrow"><div class="lab">Single-die re-rolls & other</div><div class="chips">
        ${chip('amod-toggle', !!m.rerollOneHit, 'Re-roll one hit (Command Re-roll)', `${sc} data-key="rerollOneHit"`)}
        ${chip('amod-toggle', !!m.rerollOneWound, 'Re-roll one wound', `${sc} data-key="rerollOneWound"`)}
        ${chip('amod-toggle', !!m.rerollOneDamage, 'Re-roll one damage roll', `${sc} data-key="rerollOneDamage"`)}
        ${chip('amod-toggle', !!m.rerollDamage, 'Re-roll damage rolls', `${sc} data-key="rerollDamage"`)}
        ${chip('amod-toggle', !!m.ignoreHitMods, 'Ignore hit modifiers', `${sc} data-key="ignoreHitMods"`)}
        ${chip('amod-toggle', !!m.ignoreWoundMods, 'Ignore wound modifiers', `${sc} data-key="ignoreWoundMods"`)}
      </div></div>
    </div></details>
    ${abil.length ? `<details class="more"><summary>Unit abilities (${abil.length})</summary>${abil.map(a =>
      `<div class="ability"><b>${esc(a.name)}</b> <span class="muted tiny">${esc(a.member)}</span><div class="muted">${esc(a.text)}</div></div>`).join('')}</details>` : ''}
  </div>`;
}

// ---- result bar + results sheet

/** The Attack tab's stratagem line when the setting assumes the best one (the worker's pick, once it is back). */
function assumedStratText() {
  const r = state.result;
  return ` · the setting assumes the best one${r?.strat ? `: <b>${esc(r.strat.name)}</b>` : setup().attackers.length > 1 ? ' (one attacking unit only)' : r && !state.busy ? ': none adds to this attack' : '…'}`;
}
function renderResultViews() {
  for (const el of document.querySelectorAll('[data-assumed-strat]')) el.innerHTML = assumedStratText();
  const bar = document.getElementById('resultbar');
  if (!bar) return;
  const r = state.result;
  const show = state.view === 'attack' && state.armies.A && state.armies.B;
  if (!show) { bar.innerHTML = ''; return; }
  let inner;
  if (state.calcError) inner = `<div class="err small grow">Calculation failed — see console.</div>`;
  else if (!r) inner = `<div class="muted small grow">${targetUnit() ? 'Add an attacking unit with weapons selected.' : 'Choose a target and add attackers.'}</div>`;
  else {
    inner = `<div class="kpis">
      <div class="kpi"><b>${fx(r.meanKills)}</b><span>avg kills / ${r.totalModels}</span></div>
      <div class="kpi"><b>${pct(r.pWipe)}</b><span>unit destroyed</span></div>
      <div class="kpi"><b>${fx(r.meanWounds)}</b><span>avg damage</span></div>
    </div>`;
  }
  // wide screens: the full result sits beside the set-up instead of a bar + sheet
  const pane = document.getElementById('attack-pane');
  if (pane) {
    bar.innerHTML = '';
    pane.className = `col pane ${state.busy ? 'busy' : ''}`;
    pane.innerHTML = r && !state.calcError ? resultsSheet() : `<div class="card">${inner}</div>`;
    if (r) wireChart();
    return;
  }
  bar.innerHTML = `<div class="resultbar ${state.busy ? 'busy' : ''}"><div class="wrap">${inner}
    <button class="btn primary" data-action="open-results" ${r ? '' : 'disabled'}>Details</button></div></div>`;
  if (state.sheet === 'results') renderSheet();
}

function renderSheet() {
  const host = document.getElementById('sheet');
  if (!host) return;
  // the page behind a sheet stays put: a scroll in the sheet (the matchup grid) does not move it
  document.documentElement.classList.toggle('sheet-open', !!state.sheet);
  if (!state.sheet) { host.innerHTML = ''; return; }
  const content = state.sheet === 'add' ? addSheet()
    : state.sheet === 'charge' ? chargeSheet()
    : state.sheet === 'chain' ? chainSheet()
    : state.sheet === 'grid' ? gridSheet()
    : state.sheet === 'library' ? librarySheet()
    : state.sheet === 'threats' ? threatsSheet()
    : state.sheet === 'saved' ? savedSheet()
    : state.sheet === 'gaps' ? gapsSheet()
    : state.sheet === 'print' ? printSheet()
    : state.sheet === 'attach' ? attachSheet()
      : state.sheet === 'join' ? joinSheet() : resultsSheet();
  host.innerHTML = `<div class="sheet-backdrop" data-action="close-sheet"></div>
    <div class="sheet" role="dialog" aria-modal="true"><div class="grab"></div><div class="wrap">${content}</div></div>`;
  if (state.sheet === 'results') wireChart();
}

// ---- Matchup grid: every attacking unit against every enemy unit

// Default matchup (always-on rules only) between any two armies, in any phase.
function defaultScenarioFor(atkArmyObj, defArmyObj, atkCu, defCu, phase, manual = {}, { full = false, atkMods = null } = {}) {
  const profile = defenderProfile(defCu, defArmyObj);
  // (full: the target at full strength, whatever it has lost - the unit-vs-unit odds, which the Board scales itself)
  const defender = buildDefender(profile, enabledRules(profile, { ruleOverrides: {} }), phase, manual, full ? {} : lossesOf(armySide(defArmyObj), defCu.key));
  return scenarioVs(atkArmyObj, atkCu, { cu: defCu, profile, summary: defenderSummary(profile), defender }, phase, null, atkMods);
}
/** Default matchup of one unit against a target already built (tinfo: { cu, profile, summary, defender }). */
function scenarioVs(atkArmyObj, atkCu, tinfo, phase, ruleOverrides = null, atkMods = null) {
  const entry = { unitKey: atkCu.key, counts: {}, mods: {}, assumeSit: true, ...(ruleOverrides ? { ruleOverrides } : {}) };
  // the weapon choice is left to the worker (choose.mjs resolveScenario): hundreds of matchups, none on the page's thread
  const { rows, problem } = rowsFor(entry, tinfo, atkArmyObj, phase, { defer: true });
  if (!rows.some(r => r.usable !== false && r.max > 0)) return null;
  const { rules, on, ctx } = rulesFor(entry, atkCu, tinfo, atkArmyObj, phase);
  const mods = modsWithDamage(atkMods, atkArmyObj, atkCu);
  const choice = problem && decisions(problem).length ? { groups: problem.groups, rows: problem.rows, shooting: problem.shooting, target: problem.target } : null;
  const build = (onSet) => { const a = buildAttacker(atkCu, rows, mods, rules, onSet, phase); if (choice) a.choice = choice; return a; };
  const attacker = build(on);
  if (!choice && !attacker.weapons.length) return null;
  const sc = { phase, attackers: [attacker], defender: tinfo.defender, seed: 99 };
  // the setting's best stratagem ('max'): the worker tries each and keeps the one that does most (worker.mjs)
  if (assumeOf(atkArmyObj) === 'max') {
    const alts = assumedStrats(entry, rules, ctx).map(r => ({ strat: stratInfo(r), attackers: [build(new Set([...on, r.id]))] }));
    if (alts.length) sc.alts = alts;
  }
  return sc;
}
// Unit-vs-unit odds for the Mission tab's board plans: P(target destroyed)
// when one unit shoots / fights another, default rules, a quick batch run.
let pairWorker = null, pairReq = 0;
function pairOdds(jobs) {
  return new Promise((resolve) => {
    const items = [];
    for (const j of jobs) {
      const A = state.armies[j.atkSide], D = state.armies[other(j.atkSide)];
      const ac = A?.units.find(u => u.key === j.atkKey), dc = D?.units.find(u => u.key === j.defKey);
      // (j.cover: the target has the benefit of cover, 13.08 - the Board uses it for a unit that stands in cover)
      // j.atk: the attacker's situation - 'heavy' (it stood still: [HEAVY] +1 to hit, 24.16) or 'half' (the target
      // within half range: [RAPID FIRE], [MELTA]); only worked out for a unit that has such weapons
      let sc = null;
      if (ac && dc) {
        const need = j.atk === 'heavy' ? (r) => r.kw?.heavy : j.atk === 'half' ? (r) => r.kw?.rapidFire || r.kw?.melta : null;
        if (!need || attackerRows(ac, 'shooting', null).some(need)) sc = defaultScenarioFor(A, D, ac, dc, j.phase, j.cover ? { cover: true } : {}, { full: true, atkMods: j.atk === 'heavy' ? { stationary: true } : j.atk === 'half' ? { halfRange: true } : null });
      }
      if (sc) items.push({ key: j.key, scenario: sc });
    }
    const res = {};
    const id = ++pairReq;
    if (!items.length) { resolve(res); return; }
    pairWorker ??= new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
    pairWorker.onmessage = (ev) => {
      if (ev.data.id !== id) return;
      if (ev.data.done) { console.log(`[calc] unit-vs-unit odds: ${Object.keys(res).length} pairs`); resolve(res); } else if (ev.data.result) res[ev.data.key] = ev.data.result;
    };
    pairWorker.postMessage({ id, batch: items, trials: 400 });
  });
}

/**
 * What a stratagem adds to a default matchup (the Board's "Your turn"): for each job { key, atkSide, atkKey, defKey,
 * phase } the matchup as it is, then once more with each stratagem the attacker can use in that phase switched on.
 * -> Promise<{ [key]: { base: { pWipe, meanWounds }, strats: [{ id, name, cp, pWipe, meanWounds, label }] } }>
 * (a stratagem whose effect the calculator does not read - no rule parsed from its text - is not in the list)
 */
let stratWorker = null, stratReq = 0;
function stratOdds(jobs) {
  return new Promise((resolve) => {
    const items = [], meta = {};
    for (const j of jobs) {
      const A = state.armies[j.atkSide], D = state.armies[other(j.atkSide)];
      const ac = A?.units.find(u => u.key === j.atkKey), dc = D?.units.find(u => u.key === j.defKey);
      if (!ac || !dc) continue;
      const profile = defenderProfile(dc, D);
      const tinfo = { cu: dc, profile, summary: defenderSummary(profile), defender: buildDefender(profile, enabledRules(profile, { ruleOverrides: {} }), j.phase, {}, lossesOf(armySide(D), dc.key)) };
      // (each stratagem is tried here: the setting's own pick stays out of the base)
      const base = withAssumeCap('abilities', () => scenarioVs(A, ac, tinfo, j.phase));
      if (!base) continue;
      const strats = attackerRules(ac, A).rules.filter(r => r.kind === 'stratagem' && r.phases.includes(j.phase) && (r.option ?? 1) === 1);
      meta[j.key] = { base: null, strats: [] };
      items.push({ key: `${j.key}#`, scenario: base });
      for (const r of strats) {
        const sc = withAssumeCap('abilities', () => scenarioVs(A, ac, tinfo, j.phase, { [r.id]: true }));
        if (!sc) continue;
        meta[j.key].strats.push({ id: r.id, name: String(r.source ?? r.id).replace(/\s*\(\d+CP\)$/, ''), cp: r.cp ?? 1, label: r.label ?? '' });
        items.push({ key: `${j.key}#${r.id}`, scenario: sc });
      }
    }
    const id = ++stratReq;
    if (!items.length) { resolve({}); return; }
    stratWorker ??= new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
    const got = {};
    stratWorker.onmessage = (ev) => {
      if (ev.data.id !== id) return;
      if (ev.data.result) got[ev.data.key] = ev.data.result;
      if (!ev.data.done) return;
      for (const [k, m] of Object.entries(meta)) {
        const b = got[`${k}#`];
        m.base = b ? { pWipe: b.pWipe ?? 0, meanWounds: b.meanWounds ?? 0, totalWounds: b.totalWounds ?? 0 } : null;
        m.strats = m.strats.map(x => ({ ...x, pWipe: got[`${k}#${x.id}`]?.pWipe ?? null, meanWounds: got[`${k}#${x.id}`]?.meanWounds ?? null })).filter(x => x.pWipe != null);
      }
      console.log(`[calc] stratagems in the odds: ${items.length} matchups for ${Object.keys(meta).length} attacks`);
      resolve(meta);
    };
    stratWorker.postMessage({ id, batch: items, trials: 600 });
  });
}

// ---- The Board's matchup card (1.x): the Attack tab's answer for one attacker -> one target, without leaving
// the Board. The Attack tab is set up exactly as "Shoot → / Fight → / Shoot, charge and fight →" would set it
// (openAttack + openChain: the measured gap, half range, cover and the models that can see, this attacker's
// own rules and modifiers kept), but on a copy: nothing is saved and the Attack tab is left as it was.
// spec: { side, attacker, target, distance, halfRange, cover, inRange, chargeGap, round }
const atkList = (spec) => spec.attackers ?? [spec];
/** One Attack-tab attacker entry for a Board attacker (a: one of spec.attackers), on a copy of `old` if there is one. */
function boardEntry(spec, a, ph, old) {
  const entry = { ...(old ?? { uid: -1, unitKey: a.attacker }), counts: { ...(old?.counts ?? {}) }, mods: { ...(old?.mods ?? {}), distance: a.distance, halfRange: a.halfRange } };
  const bc = state.boardCounts[boardCountKey(spec.side, ph, a.attacker, spec.target)];
  if (bc?.auto) { entry.counts = {}; delete entry.countsFor; } else if (bc?.counts) { entry.counts = { ...bc.counts }; entry.countsFor = spec.target; }
  // rules, stratagems and situation set on the Board for this matchup, over the Attack tab's
  entry.ruleOverrides = { ...(old?.ruleOverrides ?? {}), ...(bc?.rules ?? {}) };
  if (bc?.mods) entry.mods = { ...entry.mods, ...bc.mods };
  if (ph === 'shooting' && a.cover !== undefined) { entry.inRange = a.inRange ?? null; entry.inRangeBy = a.reach ?? null; }
  return entry;
}
/** The target's cover on the Attack tab for these attackers: one setting when they agree, else each attacker's own (13.08). */
function boardCover(list) {
  const known = list.filter(a => a.cover !== undefined);
  if (!known.length) return { all: undefined, each: null };
  const same = known.every(a => !!a.cover === !!known[0].cover);
  return same ? { all: !!known[0].cover, each: null } : { all: false, each: Object.fromEntries(known.map(a => [a.attacker, !!a.cover])) };
}
function withBoardSetup(spec, phase, fn) {
  const keys = [`${spec.side}:shooting`, `${spec.side}:fight`];
  const saved = { side: state.side, phase: state.phase, atkRound: state.atkRound, chain: state.chain, setups: keys.map(k => [k, state.setups[k]]) };
  const list = atkList(spec), charger = list.find(a => a.attacker === (spec.charger ?? spec.attacker)) ?? list[0];
  try {
    state.atkRound = spec.round ?? null;
    state.side = spec.side;
    for (const ph of ['shooting', 'fight']) {
      const k = `${spec.side}:${ph}`, prev = state.setups[k];
      const entries = list.map(a => boardEntry(spec, a, ph, prev?.attackers?.find(e => e.unitKey === a.attacker)));
      const st = { ruleOverrides: {}, defManual: {}, defOverrides: {}, ...(prev ?? {}), targetKey: spec.target, attackers: entries };
      const bd = state.boardCounts[boardDefKey(spec.side, ph, spec.target)];
      st.ruleOverrides = { ...(st.ruleOverrides ?? {}), ...(bd?.drules ?? {}) };
      if (ph === 'shooting') {
        const cv = boardCover(list);
        if (cv.all !== undefined) st.defManual = { ...st.defManual, cover: cv.all };
        for (const e of entries) { if (cv.each && e.unitKey in cv.each) e.cover = cv.each[e.unitKey]; else delete e.cover; }
      }
      state.setups[k] = st;
    }
    state.chain = { mod: 0, reroll: false, ...(state.chain ?? {}), chargerKey: charger.attacker, gap: charger.chargeGap ?? charger.distance };
    state.phase = phase;
    return fn();
  } finally {
    state.side = saved.side; state.phase = saved.phase; state.atkRound = saved.atkRound; state.chain = saved.chain;
    for (const [k, v] of saved.setups) { if (v === undefined) delete state.setups[k]; else state.setups[k] = v; }
  }
}
// The Board's weapon counts set by hand (− n + on the matchup card), per attacker, target and phase:
// { counts, auto } - auto: back to the app's choice. Taken into the Attack tab by "details →".
const boardCountKey = (side, phase, attacker, target) => `${side}:${phase}:${attacker}>${target}`;
// (and the target's rules set on the Board: { drules }, under its own key)
const boardDefKey = (side, phase, target) => `${side}:${phase}:*>${target}`;
/** The weapons of the matchup as the Board shows them, per phase and attacking unit:
 * [{ phase, attacker, name, set, rows: [{ id, label, range, count, max, manual, reach, blocked }] }] */
const weaponsMemo = new Map();
function boardWeapons(spec) {
  const key = matchupKey(spec);
  if (weaponsMemo.has(key)) return weaponsMemo.get(key);
  const out = [];
  for (const ph of ['shooting', 'fight']) {
    const list = atkList(spec).filter(a => (ph === 'fight' ? a.melee : a.ranged));
    if (!list.length) continue;
    const per = withBoardSetup(spec, ph, () => {
      const t = targetInfo();
      return t ? setup().attackers.filter(e => list.some(a => a.attacker === e.unitKey)).map(e => ({ e, rows: rowsFor(e, t).rows, name: atkArmy()?.units.find(u => u.key === e.unitKey)?.name ?? e.unitKey })) : [];
    });
    for (const { e, rows, name } of per) {
      const bc = state.boardCounts[boardCountKey(spec.side, ph, e.unitKey, spec.target)];
      out.push({ phase: ph, attacker: e.unitKey, name, set: !!bc?.counts && !bc.auto,
        rows: rows.map(r => ({ id: r.id, label: r.label, range: r.range, count: r.count, max: r.left ?? r.max, manual: r.manual, reach: r.reach, blocked: r.blocked || null })) });
    }
  }
  weaponsMemo.set(key, out);
  if (weaponsMemo.size > 40) weaponsMemo.delete(weaponsMemo.keys().next().value);
  return out;
}
/** − n + on the Board: one weapon's count, for this attacker and target only (the Attack tab is not changed). */
function boardCount(spec, phase, rowId, delta, attacker = spec.attacker) {
  const k = boardCountKey(spec.side, phase, attacker, spec.target);
  let ok = false;
  withBoardSetup(spec, phase, () => {
    const e = setup().attackers.find(x => x.unitKey === attacker);
    ok = !!e && applyCount(e, targetInfo(), rowId, delta);
    if (ok) { const { auto, ...rest } = state.boardCounts[k] ?? {}; state.boardCounts[k] = { ...rest, counts: { ...e.counts } }; }
  });
  if (ok) { persist(); console.log(`[calc] board weapon count: ${k} ${rowId} ${delta > 0 ? '+' : ''}${delta} -> ${JSON.stringify(state.boardCounts[k].counts)}`); }
  return ok;
}
function boardCountsAuto(spec, phase, attacker = spec.attacker) {
  const k = boardCountKey(spec.side, phase, attacker, spec.target);
  const { counts, ...rest } = state.boardCounts[k] ?? {};
  state.boardCounts[k] = { ...rest, auto: true };
  persist();
  console.log(`[calc] board weapon counts back to the app's choice: ${k}`);
}
// ---- Rules & stratagems on the Board's matchup card: each attacker's abilities, stratagems and situation for the
// phase, and the target's rules - the Attack tab's chips, kept for this matchup (state.boardCounts, as the counts).
const SIT_LABEL = {
  stationary: 'Remained stationary', plunging: 'Plunging fire (+1 BS)', onObjective: 'On an objective', targetShocked: 'Target battle-shocked',
  targetBelowHalf: 'Target below half strength', selfBelowHalf: 'This unit below half strength', selfBelowStart: 'This unit below starting strength', ingress: 'Arrived from reserves this turn',
};
const rulesMemo = new Map();
/** -> [{ phase, attackers: [{ attacker, name, sit: [{ key, label, on, auto }], abil: [rule], strats: [rule] }], def: { name, rules: [rule] } }]
 *  rule: { id, label, on, cond, text, cp } */
function boardRules(spec) {
  const key = matchupKey(spec);
  if (rulesMemo.has(key)) return rulesMemo.get(key);
  const out = [];
  for (const ph of ['shooting', 'fight']) {
    const list = atkList(spec).filter(a => (ph === 'fight' ? a.melee : a.ranged));
    if (!list.length) continue;
    out.push(withBoardSetup(spec, ph, () => {
      const t = targetInfo(), s = setup();
      if (!t) return null;
      const attackers = s.attackers.filter(e => list.some(a => a.attacker === e.unitKey)).map((e) => {
        const cu = atkArmy()?.units.find(u => u.key === e.unitKey);
        if (!cu) return null;
        const { rules, on } = rulesFor(e, cu, t);
        const m = e.mods ?? {};
        const item = (r) => ({ id: r.id, label: [r.label, r.source && r.source !== r.label ? r.source : null, r.scope === 'model' && cu.members.length > 1 ? `${r.memberName} only` : null].filter(Boolean).join(' · '),
          on: on.has(r.id), cond: on.has(r.id) ? '' : describeConditions(r.conds) ?? '', text: r.text ?? '', cp: r.cp ?? null });
        // situation: what this unit's rules (or its weapons) depend on
        const need = new Set(), doctrines = new Set();
        for (const r of rules) { const c = r.conds ?? {}; for (const k of ['onObjective', 'targetShocked', 'selfBelowHalf', 'selfBelowStart', 'ingress', 'stationary']) if (c[k]) need.add(k); if (c.targetBelowHalf || c.targetNotBelowHalf) need.add('targetBelowHalf'); if (c.doctrine) doctrines.add(c.doctrine); }
        if (ph === 'shooting') { need.add('stationary'); need.add('plunging'); }
        const autoOf = { targetBelowHalf: targetBelowHalfAuto(t), selfBelowHalf: selfBelowHalfAuto(atkArmy(), cu), selfBelowStart: selfBelowStartAuto(atkArmy(), cu) };
        const sit = [...need].map(k => ({ key: k, label: SIT_LABEL[k] ?? k, on: !!m[k] || !!autoOf[k], auto: !!autoOf[k] }))
          // combat doctrines (one at a time): the Attack tab's doctrine chips
          .concat([...doctrines].map(d => ({ key: `doctrine:${d}`, label: `${d[0].toUpperCase()}${d.slice(1)} doctrine active`, on: m.doctrine === d, auto: false })));
        return { attacker: e.unitKey, name: cu.name, sit, abil: rules.filter(r => r.kind !== 'stratagem').map(item), strats: rules.filter(r => r.kind === 'stratagem').map(item) };
      }).filter(Boolean);
      const don = enabledRules(t.profile, s);
      const def = { name: t.cu.name, rules: t.profile.rules.filter(r => r.phases.includes(ph)).map(r => ({ id: r.id, label: [r.label, r.source === r.label ? null : r.source].filter(Boolean).join(' · '), on: don.has(r.id), cond: '', text: r.text ?? '', cp: r.cp ?? null, strat: r.kind === 'stratagem' })) };
      return { phase: ph, attackers, def };
    }));
  }
  const res = out.filter(Boolean);
  rulesMemo.set(key, res);
  if (rulesMemo.size > 40) rulesMemo.delete(rulesMemo.keys().next().value);
  return res;
}
/** Board: one of an attacker's rules / stratagems on or off, for this matchup. */
function boardRuleToggle(spec, phase, attacker, id) {
  let ok = false;
  withBoardSetup(spec, phase, () => {
    const e = setup().attackers.find(x => x.unitKey === attacker);
    ok = !!e && toggleAttackerRule(e, id);
    // every attacker's overrides are kept: a stratagem switched on for one unit goes off on the others (15.01)
    if (ok) for (const o of setup().attackers) { const k = boardCountKey(spec.side, phase, o.unitKey, spec.target); state.boardCounts[k] = { ...(state.boardCounts[k] ?? {}), rules: { ...(o.ruleOverrides ?? {}) } }; }
  });
  if (ok) { persist(); console.log(`[calc] board rule: ${attacker} ${phase} ${id} toggled (vs ${spec.target})`); }
  return ok;
}
/** Board: a situation chip (stood still, on an objective, ...) for one attacker in this matchup. */
function boardSitToggle(spec, phase, attacker, key) {
  const k = boardCountKey(spec.side, phase, attacker, spec.target);
  const doc = key.startsWith('doctrine:') ? key.slice(9) : null;
  const cur = withBoardSetup(spec, phase, () => { const e = setup().attackers.find(x => x.unitKey === attacker); return doc ? e?.mods?.doctrine ?? '' : !!e?.mods?.[key]; });
  const rec = state.boardCounts[k] ?? {};
  const val = doc ? (cur === doc ? '' : doc) : !cur;
  state.boardCounts[k] = { ...rec, mods: { ...(rec.mods ?? {}), [doc ? 'doctrine' : key]: val } };
  persist();
  console.log(`[calc] board situation: ${attacker} ${phase} ${doc ? 'doctrine' : key} -> ${JSON.stringify(val)}`);
  return true;
}
/** Board: one of the target's rules / stratagems on or off, for this matchup. */
function boardDefRuleToggle(spec, phase, id) {
  let ok = false;
  withBoardSetup(spec, phase, () => {
    const s = setup();
    ok = toggleDefRule(s, targetInfo(), id);
    if (ok) { const k = boardDefKey(spec.side, phase, spec.target); state.boardCounts[k] = { drules: { ...s.ruleOverrides } }; }
  });
  if (ok) { persist(); console.log(`[calc] board target rule: ${spec.target} ${phase} ${id} toggled`); }
  return ok;
}
/** The stratagem that adds most to this matchup, per phase: each attacker's stratagems not on yet, one at a time,
 * against the attack as it is set up (worker batch). With several attackers, also the best one on each unit
 * together (one stratagem per unit, each stratagem once a phase - 15.01).
 * -> Promise<[{ phase, attacker, unit, name, id, label, cp, base, with, combo?: [{ attacker, unit, name, id, cp }] }]> */
let coachWorker = null, coachReq = 0, coachBusy = false;
/** The coach's plan for a table (coach.mjs), worked out in a worker: -> Promise<plan (plain data) | { error }>. A newer request drops the one before. */
function coachRun(c) {
  if (typeof Worker === 'undefined') return import('./coach.mjs').then(m => (m ? m.plainPlan(m.coachPlan(c)) : { error: 'a newer version of the app replaced this one: reload' })).catch(err => ({ error: String(err?.message ?? err) }));
  if (coachWorker && coachBusy) { coachWorker.terminate(); coachWorker = null; }
  try { coachWorker ??= new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' }); } catch (err) { return Promise.resolve({ error: String(err?.message ?? err) }); }
  const id = ++coachReq;
  coachBusy = true;
  return new Promise((resolve) => {
    coachWorker.onmessage = (ev) => { if (ev.data.id !== id) return; coachBusy = false; resolve(ev.data.coach ?? { error: ev.data.error ?? 'no answer' }); };
    coachWorker.onerror = (ev) => { coachBusy = false; coachWorker = null; resolve({ error: String(ev?.message ?? 'the worker failed') }); };
    coachWorker.postMessage({ id, coach: c });
  });
}
let hintWorker = null, hintReq = 0, hintBusy = false;
function hintBatch(items, id) {
  if (hintWorker && hintBusy) { hintWorker.terminate(); hintWorker = null; }
  hintWorker ??= new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
  hintBusy = true;
  return new Promise((resolve) => {
    const got = {};
    hintWorker.onmessage = (ev) => {
      if (ev.data.id !== id) return;
      if (ev.data.result) got[ev.data.key] = ev.data.result;
      if (ev.data.done) { hintBusy = false; resolve(got); }
    };
    hintWorker.postMessage({ id, batch: items, trials: 2000 });
  });
}
async function boardStratHints(spec) {
  const items = [], meta = {};
  // the setting already gives this side its best stratagem ('max'): the odds have it, nothing to hint
  if (assumeOf(state.armies[spec.side]) === 'max') { console.log(`[calc] board stratagem hints: none - army ${spec.side}'s best stratagem is assumed`); return []; }
  for (const ph of ['shooting', 'fight']) {
    if (!(ph === 'fight' ? spec.melee : spec.ranged)) continue;
    withBoardSetup(spec, ph, () => {
      const t = targetInfo(), s = setup();
      const base = t ? scenario() : null;
      if (!base) return;
      items.push({ key: `${ph}|`, scenario: base });
      for (const e of s.attackers) {
        const cu = atkArmy()?.units.find(u => u.key === e.unitKey);
        if (!cu) continue;
        const { rules, on } = rulesFor(e, cu, t);
        for (const r of rules.filter(x => x.kind === 'stratagem' && !on.has(x.id) && (x.option ?? 1) === 1)) {
          const saved = e.ruleOverrides;
          e.ruleOverrides = { ...(saved ?? {}), [r.id]: true };
          const sc = scenario();
          e.ruleOverrides = saved;
          if (!sc) continue;
          const k = `${ph}|${e.unitKey}|${r.id}`;
          meta[k] = { phase: ph, attacker: e.unitKey, unit: cu.name, id: r.id, skey: stratKey(r), name: String(r.source ?? r.id).replace(/\s*\(\d+CP\)$/, ''), label: r.label ?? '', cp: r.cp ?? 1 };
          items.push({ key: k, scenario: sc });
        }
      }
    });
  }
  const id = ++hintReq;
  if (!items.length) return [];
  const got = await hintBatch(items, id);
  if (id !== hintReq) return [];
  const best = [], combos = [];
  for (const ph of ['shooting', 'fight']) {
    const b = got[`${ph}|`];
    if (!b) continue;
    let top = null;
    const perUnit = new Map();   // every stratagem that helps at all, per attacking unit (for the combination)
    for (const [k, m] of Object.entries(meta)) {
      const r = got[k];
      if (m.phase !== ph || !r) continue;
      const w = worthIt(b, r);
      if (w.score > 0) perUnit.set(m.attacker, [...(perUnit.get(m.attacker) ?? []), { ...m, score: w.score }]);
      if (w.ok && (!top || w.score > top.score)) top = { ...m, score: w.score, base: { pWipe: b.pWipe, meanWounds: b.meanWounds }, with: { pWipe: r.pWipe, meanWounds: r.meanWounds } };
    }
    if (top) best.push(top);
    // several attackers: each one's best, a different stratagem on each unit
    // the unit whose best helps most picks first; a unit whose best is taken takes its next best (each stratagem once)
    const pick = pickCombo([...perUnit.values()]);
    if (pick.length > 1) combos.push({ phase: ph, pick, base: b });
  }
  if (combos.length) {
    const citems = [];
    for (const c of combos) {
      withBoardSetup(spec, c.phase, () => {
        for (const x of c.pick) { const e = setup().attackers.find(a => a.unitKey === x.attacker); if (e) e.ruleOverrides = { ...(e.ruleOverrides ?? {}), [x.id]: true }; }
        const sc = targetInfo() ? scenario() : null;
        if (sc) citems.push({ key: `combo|${c.phase}`, scenario: sc });
      });
    }
    const cid = ++hintReq;
    const cgot = citems.length ? await hintBatch(citems, cid) : {};
    if (cid !== hintReq) return [];
    for (const c of combos) {
      const r = cgot[`combo|${c.phase}`];
      if (!r) continue;
      // only when together beats the best one alone
      const w = comboBeats(c.base, r, best.find(x => x.phase === c.phase)?.score ?? null);
      if (!w) continue;
      best.push({ phase: c.phase, combo: c.pick.map(x => ({ attacker: x.attacker, unit: x.unit, name: x.name, id: x.id, cp: x.cp })), cp: c.pick.reduce((a, x) => a + x.cp, 0), score: w.score,
        base: { pWipe: c.base.pWipe, meanWounds: c.base.meanWounds }, with: { pWipe: r.pWipe, meanWounds: r.meanWounds } });
    }
  }
  console.log(`[calc] board stratagem hints: ${Object.keys(meta).length} stratagem runs${combos.length ? ` + ${combos.length} combination(s)` : ''}: ${best.map(x => `${x.phase} ${x.combo ? x.combo.map(c => `${c.name} on ${c.unit}`).join(' + ') : `${x.name} on ${x.unit}`} ${Math.round(x.base.pWipe * 100)}% -> ${Math.round(x.with.pWipe * 100)}%`).join('; ') || 'none worth it'}`);
  return best;
}
/** What decides the matchup's odds besides the spec: the lists, models left, the attackers' Attack-tab settings. */
function matchupKey(spec) {
  const log = state.mission?.game?.lossLog;
  const st = (ph) => { const s = state.setups[`${spec.side}:${ph}`]; return s ? [s.ruleOverrides, s.defManual] : null; };
  const ch = state.chain ? [state.chain.mod, state.chain.reroll, state.chain.back, state.chain.overwatch] : null;
  const per = atkList(spec).map(a => [a.attacker, log?.[spec.side]?.[a.attacker] ?? null,
    ...['shooting', 'fight'].map(ph => [(state.setups[`${spec.side}:${ph}`]?.attackers ?? []).find(e => e.unitKey === a.attacker) ?? null, state.boardCounts[boardCountKey(spec.side, ph, a.attacker, spec.target)] ?? null])]);
  const defs = ['shooting', 'fight'].map(ph => state.boardCounts[boardDefKey(spec.side, ph, spec.target)] ?? null);
  return JSON.stringify([spec, listsSignature(), log?.[other(spec.side)]?.[spec.target] ?? null, per, st('shooting'), st('fight'), ch, defs, assumeSig()]);
}
let matchWorker = null, matchReq = 0, matchBusy = false;
/** -> Promise<{ shoot, fight, chain }>: each the worker's result, or null when that attack has nothing to make it. */
function boardMatchup(spec) {
  const t0 = performance.now();
  let shoot = null, fight = null, chain = null;
  try {
    if (spec.ranged) shoot = withBoardSetup(spec, 'shooting', () => scenario());
    if (spec.melee) {
      fight = withBoardSetup(spec, 'fight', () => scenario());
      chain = withBoardSetup(spec, 'shooting', () => chainInputs());
    }
  } catch (err) { console.error('[calc] board matchup set-up failed', err); }
  const id = ++matchReq;
  if (matchWorker && matchBusy) { matchWorker.terminate(); matchWorker = null; }
  matchWorker ??= new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
  const batch = [shoot ? { key: 'shoot', scenario: shoot } : null, fight ? { key: 'fight', scenario: fight } : null].filter(Boolean);
  const out = { shoot: null, fight: null, chain: null };
  let left = (batch.length ? 1 : 0) + (chain ? 1 : 0);
  if (!left) return Promise.resolve(out);
  matchBusy = true;
  return new Promise((resolve) => {
    const finish = () => {
      if (--left > 0) return;
      matchBusy = false;
      console.log(`[calc] board matchup ${spec.attacker} -> ${spec.target} at ${spec.distance}": shoot ${out.shoot ? `${out.shoot.meanKills.toFixed(2)} kills, ${pct(out.shoot.pWipe)}` : '-'} · fight ${out.fight ? `${out.fight.meanKills.toFixed(2)} kills, ${pct(out.fight.pWipe)}` : '-'} · chain ${out.chain ? `${out.chain.meanKills.toFixed(2)} kills, ${pct(out.chain.pWipe)}, charge ${pct(out.chain.pChargeGivenSurvive)}` : '-'} (${Math.round(performance.now() - t0)} ms)`);
      resolve(out);
    };
    matchWorker.onmessage = (ev) => {
      if (ev.data.id !== id) return;
      if (ev.data.chain) {
        if (ev.data.error) console.error('[calc] board matchup chain error', ev.data.error);
        out.chain = ev.data.result ?? null;
        finish();
      } else if (ev.data.done) finish();
      else if (ev.data.error) console.error('[calc] board matchup error', ev.data.key, ev.data.error);
      else if (ev.data.result) out[ev.data.key] = ev.data.result;
    };
    if (batch.length) matchWorker.postMessage({ id, batch, trials: 4000 });
    if (chain) matchWorker.postMessage({ id, chain, trials: 6000 });
  });
}

/** An attacker's rule or stratagem on / off (the Attack tab's chips and the Board's), in the current set-up. */
function toggleAttackerRule(e, id) {
  const tinfo = targetInfo();
  const cu = atkArmy()?.units.find(u => u.key === e.unitKey);
  if (!cu) return false;
  const { rules, on } = rulesFor(e, cu, tinfo);
  e.ruleOverrides ??= {};
  const turnOn = !on.has(id);
  e.ruleOverrides[id] = turnOn;
  // choice rules ("X, or Y"): picking one option switches the others off
  const r = rules.find(x => x.id === id);
  if (turnOn && r?.group) for (const sib of rules) if (sib.group === r.group && sib.id !== id) e.ruleOverrides[sib.id] = false;
  if (turnOn && r?.kind === 'stratagem') {
    // 15.01: one stratagem on a unit in a phase ...
    const key = stratKey(r);
    for (const sib of rules) if (sib.kind === 'stratagem' && stratKey(sib) !== key && on.has(sib.id)) e.ruleOverrides[sib.id] = false;
    // ... and the same stratagem once in a phase: off on the other attacking units
    for (const o of setup().attackers) {
      if (o === e) continue;
      for (const [rid, v] of Object.entries(o.ruleOverrides ?? {})) if (v === true && String(rid).replace(/:alt\d+$/, '') === key) o.ruleOverrides[rid] = false;
    }
  }
  return true;
}
/** One of the target's rules or stratagems on / off, in set-up s. */
function toggleDefRule(s, tinfo, id) {
  const r = tinfo?.profile.rules.find(x => x.id === id);
  if (!r) return false;
  const enabled = enabledRules(tinfo.profile, s);
  const on = enabled.has(r.id);
  s.ruleOverrides[r.id] = !on;
  // 15.01: one stratagem on the target in a phase (the effects of one stratagem go together)
  if (!on && r.kind === 'stratagem') for (const x of tinfo.profile.rules) if (x.kind === 'stratagem' && defStratKey(x.id) !== defStratKey(r.id) && enabled.has(x.id)) s.ruleOverrides[x.id] = false;
  return true;
}
/** One weapon row's count up or down by hand (the Attack tab's and the Board's − n +). -> false: nothing to change. */
function applyCount(e, tinfo, rowId, delta) {
  const { rows, problem, stale } = rowsFor(e, tinfo);
  const row = rows.find(r => r.id === rowId);
  if (!row || row.blocked) return false;
  e.counts ??= {};
  // − / + step from the count on screen (after models in range), so the first tap moves it by one
  const base = (r) => (r.manual ? r.full : r.count);
  if (problem && row.fam != null) {
    // rows of one family share weapons or models (profiles of one weapon, the melee weapons of one model):
    // from the first change by hand the whole family is set by hand, and a count that goes up takes from the others
    if (stale) for (const r of rows) if (r.fam != null) delete e.counts[r.id];   // set for another target
    e.countsFor = tinfo?.cu?.key ?? null;
    const cur = Object.fromEntries(rows.map(r => [r.id, base(r)]));
    Object.assign(e.counts, adjustCount(problem, cur, row.id, delta));
  } else e.counts[row.id] = Math.max(0, Math.min(row.max, base(row) + delta));
  return true;
}

function defaultScenario(atkCu, defCu) {
  return defaultScenarioFor(atkArmy(), defArmy(), atkCu, defCu, state.phase);
}

let gridWorker = null;
function startGrid() {
  const sig = `${listsSignature()}|${state.side}|${state.phase}|${assumeSig()}`;
  if (state.grid?.sig === sig && (state.grid.running || state.grid.done)) return;
  gridWorker?.terminate();
  const atk = atkArmy().units, def = defArmy().units;
  const batch = [];
  const rows = [];
  for (const a of atk) {
    let any = false;
    for (const d of def) {
      const sc = defaultScenario(a, d);
      if (sc) { batch.push({ key: `${a.key}|${d.key}`, scenario: sc }); any = true; }
    }
    if (any) rows.push({ key: a.key, name: a.name, points: a.points });
  }
  state.grid = { sig, side: state.side, phase: state.phase, cells: {}, rows, cols: def.map(d => ({ key: d.key, name: d.name })), running: true, done: false, total: batch.length };
  const id = Date.now();
  gridWorker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
  gridWorker.onmessage = (ev) => {
    const msg = ev.data;
    if (msg.id !== id || !state.grid || state.grid.sig !== sig) return;
    if (msg.done) { state.grid.running = false; state.grid.done = true; console.log(`[calc] grid done: ${state.grid.total} matchups`); }
    else state.grid.cells[msg.key] = msg.result ?? { error: msg.error };
    if (state.sheet === 'grid') updateGrid();
  };
  gridWorker.postMessage({ id, batch, trials: 2000 });
}

// ---- List gap-finder (gapfinder.mjs): the whole list against eight fixed reference targets
let gapWorker = null, gapFrame = 0;
function runGaps(side) {
  const army = state.armies[side];
  if (!army) return;
  const sig = `${side}|${listsSignature()}`;
  if (state.gaps?.sig === sig) return;
  gapWorker?.terminate();
  const batch = [];
  for (const t of GAP_TARGETS) for (const phase of ['shooting', 'fight']) {
    const profile = gapProfile(t, phase);
    const tinfo = { cu: { key: `gap:${t.id}`, name: t.name, keywords: profile.keywords, members: [] }, profile, summary: defenderSummary(profile), defender: buildDefender(profile, new Set(), phase, {}, {}) };
    for (const cu of army.units) {
      const sc = scenarioVs(army, cu, tinfo, phase);
      if (sc) batch.push({ key: `${cu.key}|${t.id}|${phase}`, scenario: sc });
    }
  }
  state.gaps = { sig, side, cells: {}, total: batch.length, running: true, done: false };
  const id = Date.now();
  gapWorker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
  gapWorker.onmessage = (ev) => {
    const msg = ev.data, g = state.gaps;
    if (msg.id !== id || !g || g.sig !== sig) return;
    if (msg.done) { g.running = false; g.done = true; console.log(`[calc] gap-finder done: army ${side}, ${g.total} matchups`); }
    else g.cells[msg.key] = msg.result ?? { error: msg.error };
    if (state.sheet === 'gaps' && !gapFrame) gapFrame = requestAnimationFrame(() => { gapFrame = 0; const h = document.getElementById('gaps-host'); if (h) h.innerHTML = gapsBody(); });
  };
  gapWorker.postMessage({ id, batch, trials: 1000 });
  console.log(`[calc] gap-finder: army ${side}, ${batch.length} matchups`);
}
function gapsBody() {
  const g = state.gaps, army = g && state.armies[g.side];
  if (!army) return '';
  const name = (k) => army.units.find(u => u.key === k)?.name ?? k;
  const cells = Object.entries(g.cells).filter(([, r]) => r && !r.error).map(([k, r]) => {
    const [unit, target, phase] = k.split('|');
    return { unit, name: name(unit), target, phase, frac: r.meanWounds / Math.max(1, r.totalWounds) };
  });
  const sum = gapSummary(cells);
  const n = (v) => (v >= 10 ? v.toFixed(0) : v.toFixed(1));
  const badge = { gap: ['Gap', '#c0392b'], thin: ['Thin', '#b7791f'], ok: ['Covered', '#2f855a'] };
  const short = (s) => (s.length > 26 ? `${s.slice(0, 25)}…` : s);
  return `<div class="tiny muted" id="gaps-progress">${g.done ? `${g.total} matchups · 1,000 rolls each` : `Calculating ${Object.keys(g.cells).length}/${g.total}…`}</div>
    <table class="gap-table" id="gaps-table" style="width:100%;margin-top:6px;border-collapse:collapse;font-size:14px">
      <thead><tr class="tiny muted"><th style="text-align:left">Per turn</th><th>Shoot</th><th>Fight</th><th>Total</th><th></th></tr></thead>
      <tbody>${sum.map((s) => { const [lab, col] = badge[s.level]; return `<tr data-gap-row="${s.id}" style="border-top:1px solid var(--line)"><td style="padding:5px 0">${esc(s.name)}${s.weakest && g.done ? ' <span class="tiny" style="color:#c0392b">weakest</span>' : ''}</td><td style="text-align:center${s.meleeOnly ? ';color:#b7791f;font-weight:700' : ''}" ${s.meleeOnly ? 'title="Your shooting removes under half of one: mostly a melee answer"' : ''}>${n(s.shoot)}</td><td style="text-align:center">${n(s.fight)}</td><td style="text-align:center"><b>${n(s.total)}</b></td><td style="text-align:right;color:${col};font-weight:700" class="tiny">${lab}</td></tr>`; }).join('')}</tbody></table>
    <div class="lab tiny muted" style="margin-top:10px">Each target</div>
    ${sum.map((s, i) => {
      const t = GAP_TARGETS[i], [lab, col] = badge[s.level];
      return `<div class="card gap-row" data-gap="${s.id}" data-level="${s.level}" style="margin-top:6px;padding:8px;border-left:4px solid ${col}">
        <div class="row" style="gap:6px;align-items:baseline"><b class="grow">${esc(s.name)}${s.weakest && g.done ? ' <span class="tiny" style="color:#c0392b">· weakest</span>' : ''}</b><span class="tiny" style="color:${col};font-weight:700">${lab}</span></div>
        <div class="tiny muted">${esc(gapStats(t))} · like ${esc(t.like)}</div>
        <div class="small" style="margin-top:2px">A turn removes <b>${n(s.total)}</b> of these: shooting ${n(s.shoot)} · fight ${n(s.fight)}</div>
        ${s.meleeOnly && s.total >= 1 ? '<div class="tiny" style="color:#b7791f">Mostly in melee: your shooting removes under half of one — you have to get there first.</div>' : ''}
        ${s.best.length ? `<div class="tiny" style="margin-top:2px">Best: ${s.best.map(b => `${esc(short(b.name))} ${Math.round(b.frac * 100)}% (${b.phase === 'fight' ? 'fight' : 'shoot'})`).join(' · ')}</div>` : '<div class="tiny bad">Nothing in the list hurts it.</div>'}
      </div>`;
    }).join('')}`;
}
function gapsSheet() {
  const g = state.gaps, army = g && state.armies[g.side];
  return `<div class="row"><h3 class="grow">What is ${esc(army ? listLabel(g.side) : 'this list')} missing?</h3><button class="icon-btn" data-action="close-sheet" aria-label="Close">✕</button></div>
    <div class="tiny muted">The whole list against eight reference targets (stat lines from 11th edition datasheets, no special rules), as if every unit could reach it: how many of each it removes in one shooting phase plus your best three units in one fight phase, on average. Each unit counts at most one target. <b>Gap</b>: not even one a turn; <b>Thin</b>: under two.</div>
    <div id="gaps-host">${gapsBody()}</div>`;
}

function gridValue(c, row) {
  if (!c || c.error) return null;
  if (state.gridMetric === 'points') return { v: c.meanPoints, frac: c.meanPoints / Math.max(1, c.totalPoints), text: fx(c.meanPoints, 0) };
  if (state.gridMetric === 'eff') {
    const v = row?.points ? (100 * c.meanPoints) / row.points : 0;
    return { v, frac: Math.min(1, v / 100), text: fx(v, 0) }; // shade: 100 pts removed per 100 spent = darkest
  }
  if (state.gridMetric === 'kills') return { v: c.meanKills, frac: c.meanKills / Math.max(1, c.totalModels), text: fx(c.meanKills) };
  if (state.gridMetric === 'wipe') return { v: c.pWipe, frac: c.pWipe, text: pct(c.pWipe) };
  const f = c.meanWounds / Math.max(1, c.totalWounds);
  return { v: f, frac: f, text: pct(f) };
}

// sequential blue ramp (dataviz reference palette), light -> dark
const RAMP = ['#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5', '#256abf', '#184f95'];
function rampColor(frac) {
  const i = Math.max(0, Math.min(RAMP.length - 1, Math.floor(frac * RAMP.length)));
  return { bg: RAMP[i], ink: i >= 3 ? '#ffffff' : '#0b0b0b' };
}

function gridTable() {
  const g = state.grid;
  if (!g) return '';
  const short = (n) => (n.length > 18 ? `${n.slice(0, 17)}…` : n);
  const colName = (n) => (n.length > 26 ? `${n.slice(0, 25)}…` : n); // headers wrap
  const head = `<tr><th class="corner">${state.phase === 'fight' ? 'Fight' : 'Shooting'}</th>${g.cols.map(c => `<th title="${esc(c.name)}">${esc(colName(c.name))}</th>`).join('')}</tr>`;
  const body = g.rows.map(r => `<tr><th title="${esc(r.name)}">${esc(short(r.name))}</th>${g.cols.map(c => {
    const cell = g.cells[`${r.key}|${c.key}`];
    const val = gridValue(cell, r);
    if (!val) return `<td class="empty">${cell?.error ? '!' : g.running ? '…' : '–'}</td>`;
    const col = rampColor(val.frac);
    return `<td><button class="cell" data-action="grid-pick" data-atk="${esc(r.key)}" data-def="${esc(c.key)}"${cell.strat ? ` data-strat="${esc(cell.strat.id)}"` : ''} style="background:${col.bg};color:${col.ink}" title="${esc(`${r.name} → ${c.name}${cell.strat ? ` · ${stratNote(cell)}` : ''}`)}">${esc(val.text)}${cell.strat ? '<sup class="strat-mark">S</sup>' : ''}</button></td>`;
  }).join('')}</tr>`).join('');
  return `<table class="grid"><thead>${head}</thead><tbody>${body}</tbody></table>`;
}

function updateGrid() {
  const host = document.getElementById('grid-host');
  const prog = document.getElementById('grid-progress');
  if (host) host.innerHTML = gridTable();
  if (prog && state.grid) prog.textContent = state.grid.done ? `${state.grid.total} matchups · 2,000 rolls each` : `Calculating ${Object.keys(state.grid.cells).length}/${state.grid.total}…`;
}

function gridSheet() {
  const g = state.grid;
  return `<div class="row"><h3 class="grow">Matchup grid</h3><button class="icon-btn" data-action="close-sheet" aria-label="Close">✕</button></div>
    <div class="muted small" style="margin-bottom:8px">${esc(atkArmy().faction)} (rows) attacking ${esc(defArmy().faction)} (columns), ${atkArmy() && armySide(atkArmy()) === meSide() ? 'your' : 'their'} attacks: <b id="grid-assumed">${esc(ASSUME_NAMES[assumeOf(atkArmy())] ?? '')}</b>${assumeOf(atkArmy()) === 'max' ? ' (<sup>S</sup>: with their best stratagem — tap the cell to see which)' : ''}. Tap a cell to open that matchup in the calculator.</div>
    <details class="more" id="grid-assume-more"${state.assumeOpen ? ' open' : ''} style="margin-bottom:6px"><summary>Change what is assumed</summary>${assumeHtml('assume-grid')}</details>
    <div id="grid-phase" style="margin-bottom:6px">${seg('grid-phase', state.phase, [['shooting', 'Shooting'], ['fight', 'Fight']])}</div>
    ${seg('grid-metric', state.gridMetric, [['damage', '% W'], ['kills', 'Kills'], ['wipe', 'Wipe'], ['points', 'Pts'], ['eff', 'Pts/100']], 'compact')}
    <div class="tiny muted" style="margin-top:4px">${{ damage: '% of the unit’s wounds removed', kills: 'average models destroyed', wipe: 'chance the unit is destroyed', points: 'average points of models destroyed', eff: 'points destroyed per 100 points of the attacking unit' }[state.gridMetric] ?? ''}</div>
    <div class="grid-wrap" id="grid-host">${gridTable()}</div>
    <div class="tiny muted" id="grid-progress">${g?.done ? `${g.total} matchups · 2,000 rolls each` : `Calculating ${Object.keys(g?.cells ?? {}).length}/${g?.total ?? 0}…`}</div>`;
}

// ---- List library (tournament mode: keep every opponent's list on the phone)

// what a saved list costs with today's points (after a points update): cached per list text
const libPtsCache = new Map();
function libPoints(text) {
  if (!libPtsCache.has(text)) {
    let r = null;
    try { r = listPointsNow(importArmy(text)); } catch { r = null; }
    libPtsCache.set(text, r);
  }
  return libPtsCache.get(text);
}
function libPointsHtml(l) {
  const r = libPoints(l.text);
  if (!r) return '';
  const lim = r.limit ? ` of ${r.limit}` : '';
  if (!r.changed.length) return `<div class="tiny ok" data-lib-points>✓ Points current: ${r.now}${lim}</div>`;
  return `<details class="tiny" data-lib-points><summary style="color:var(--warn-ink)">⚠ ${r.changed.length} unit${r.changed.length === 1 ? '' : 's'} cost${r.changed.length === 1 ? 's' : ''} something else now: ${r.listed} → <b>${r.now}</b>${lim}${r.over ? ` — <b>over the limit by ${r.now - r.limit}</b>` : ''}</summary>
    ${r.changed.map(c => `<div>${esc(c.name)}: ${c.list} → <b>${c.now}</b></div>`).join('')}${r.unknown ? `<div class="muted">${r.unknown} unit${r.unknown === 1 ? '' : 's'} the rules data cannot price (kept at the listed price).</div>` : ''}</details>`;
}

function librarySheet() {
  const side = state.sheetArg?.side ?? 'A';
  const army = state.armies[side];
  const defName = army ? `${army.faction}${army.name && army.name !== 'Army' ? ` – ${army.name}` : ''}` : '';
  return `<div class="row"><h3 class="grow">List library</h3><button class="icon-btn" data-action="close-sheet" aria-label="Close">✕</button></div>
    <p class="hint">Save each opponent's list before the event (e.g. "R3 – Necrons"), then load it into A or B in one tap. Stored on this phone.</p>
    ${army ? `<div class="row" style="gap:6px"><input class="sel grow" data-input="lib-name" value="${esc(defName)}" aria-label="List name">
      <button class="btn primary" data-action="lib-save" data-side="${side}">Save army ${side}</button></div>` : `<p class="hint">Load a list into army ${side} to save it here.</p>`}
    <div class="section">${state.library.length ? state.library.map((l, i) => `<div class="pick" style="cursor:default">
        <div class="grow"><div class="title">${esc(l.name)}</div><div class="muted tiny">${esc(l.faction ?? '')} · ${new Date(l.savedAt).toLocaleDateString()}</div>${libPointsHtml(l)}</div>
        <button class="btn" data-action="lib-load" data-i="${i}" data-side="A">→ A</button>
        <button class="btn" data-action="lib-load" data-i="${i}" data-side="B">→ B</button>
        <button class="icon-btn" data-action="lib-delete" data-i="${i}" aria-label="Delete ${esc(l.name)}">🗑</button></div>`).join('') : '<p class="hint">No saved lists yet.</p>'}</div>
    ${packSectionHtml()}
    ${gameSection(side, army)}`;
}

// ---- Lists in the game: the game's shared army store on this server (the Army Builder's "Save to cloud" and the
// game write there). Load one into A or B; send army A or B there so the game can play it. gamelists.mjs.
const SENT_KEY = 'w40k_calc_sent_v1';   // names this device has sent to the game (it may replace those)
const sentNames = () => { try { return JSON.parse(localStorage.getItem(SENT_KEY) ?? '[]') ?? []; } catch { return []; } };
function gameSection(side, army) {
  const g = state.gameLists ?? {};
  const rows = (g.items ?? []).map((a, i) => `<div class="pick" style="cursor:default" data-game-list="${esc(a.army_name)}">
      <div class="grow"><div class="title">${esc(a.army_name)}</div><div class="muted tiny">saved ${new Date(a.updated_at).toLocaleDateString()}</div></div>
      <button class="btn" data-action="store-load" data-i="${i}" data-side="A">→ A</button>
      <button class="btn" data-action="store-load" data-i="${i}" data-side="B">→ B</button></div>`).join('');
  const list = g.busy ? '<p class="hint" id="game-busy">Loading the game’s lists…</p>'
    : g.error ? `<div class="warnbox" id="game-error">${esc(g.error)}</div>`
      : g.items ? (rows || '<p class="hint">No lists in the game yet.</p>') : '';
  const sendName = g.sendName ?? storeName(army ? (army.name && army.name !== 'Army' ? army.name : army.faction) : '');
  const send = army ? `<div class="section" id="game-send">
      <div class="lab tiny muted">Send army ${side} to the game</div>
      <div class="row" style="gap:6px"><input class="sel grow" data-input="store-send-name" value="${esc(sendName)}" aria-label="Name in the game" maxlength="60">
        <button class="btn primary" data-action="store-send" data-side="${side}">⇪ Send</button></div>
      <div class="tiny muted" style="margin-top:4px">The game lists it under its armies. Anyone who uses the game can see and load the lists there. Attached characters are chosen in the game.</div>
      ${g.sendMsg ? `<div class="${g.sendOk ? 'ok' : 'warnbox'} small" id="game-send-msg" style="margin-top:6px">${esc(g.sendMsg)}</div>` : ''}</div>` : '';
  return `<h3 style="margin-top:16px">Lists in the game</h3>
    <p class="hint">The army lists saved in the game (and from its Army Builder) on this server.</p>
    ${g.items || g.busy ? '' : '<button class="btn" data-action="store-lists" id="game-lists-btn">🎮 Show the game’s lists</button>'}
    <div class="section" id="game-lists">${list}</div>${send}`;
}
async function fetchGameLists() {
  state.gameLists = { ...(state.gameLists ?? {}), busy: true, error: null };
  renderSheet();
  try {
    const items = await gameListArmies();
    state.gameLists = { ...state.gameLists, busy: false, items: items.slice().sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0)) };
    console.log(`[calc] game lists: ${items.length}`);
  } catch (e) {
    state.gameLists = { ...state.gameLists, busy: false, error: `Could not reach the game’s lists (${e.message}). They need a connection to this server.` };
    console.log('[calc] game lists failed:', e.message);
  }
  if (state.sheet === 'library') renderSheet();
}
async function loadGameList(side, name) {
  state.gameLists = { ...(state.gameLists ?? {}), busy: true, error: null };
  renderSheet();
  try {
    const res = await gameGetArmy(name);
    const data = typeof res.army_data === 'string' ? JSON.parse(res.army_data) : res.army_data;
    const best = gameArmyToText(data, name);
    state.gameLists = { ...state.gameLists, busy: false };
    loadListInto(side, best.text);
    state.sheet = null;
    console.log(`[calc] game list "${name}" loaded into ${side} (${best.how}, ${best.recognised}/${best.units} units, points ${best.pointsOk}/${best.checked})`);
    changed();
  } catch (e) {
    state.gameLists = { ...state.gameLists, busy: false, error: `Could not load “${name}”: ${e.message}` };
    console.log('[calc] game list load failed:', e.message);
    renderSheet();
  }
}
async function sendToGame(side) {
  const army = state.armies[side];
  if (!army) return;
  const name = storeName(app.querySelector('input[data-input="store-send-name"]')?.value);
  const g = state.gameLists = { ...(state.gameLists ?? {}), sendName: name, sendMsg: null };
  try {
    const items = await gameListArmies();
    g.items = items.slice().sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0));
    const mine = sentNames();
    if (items.some(a => a.army_name === name) && !mine.includes(name)) {
      g.sendOk = false;
      g.sendMsg = `A list called “${name}” is already in the game (saved by someone else, or from the Army Builder). Pick another name.`;
      return renderSheet();
    }
    if (mine.includes(name) && items.some(a => a.army_name === name) && !confirm(`Replace “${name}” in the game with army ${side}?`)) return;
    const { game, warnings } = armyToGame(army);
    if (!game) throw new Error('this army has no faction');
    await gamePutArmy(name, game);
    try { localStorage.setItem(SENT_KEY, JSON.stringify([...new Set([name, ...mine])].slice(0, 200))); } catch { /* best effort */ }
    g.items = (await gameListArmies()).slice().sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0));
    g.sendOk = true;
    g.sendMsg = `Sent: the game lists army ${side} as “${name}” (${Object.keys(game.units).length} units)${warnings.length ? `. ${warnings.length} note(s): ${warnings.slice(0, 3).join('; ')}` : ''}.`;
    console.log(`[calc] army ${side} sent to the game as "${name}" (${Object.keys(game.units).length} units, ${warnings.length} notes)`);
  } catch (e) {
    g.sendOk = false;
    g.sendMsg = `Not sent: ${e.message}.`;
    console.log('[calc] send to the game failed:', e.message);
  }
  if (state.sheet === 'library') renderSheet();
}

// Load a list into army `side`, dropping setups that referred to the old list's units.
function loadListInto(side, text) {
  if (state.armies[side] && text !== loadedText(side)) leaveSavedGame('a list was changed');
  if (text !== loadedText(side)) { boardListChanged(side); missionLoss({ side, clearSide: true }); }
  state.texts[side] = text;
  state.attach[side] = null;
  parseArmy(side);
  for (const [key, st] of Object.entries(state.setups)) {
    if (key.startsWith(`${side}:`)) st.attackers = [];
    else { st.targetKey = null; st.defOverrides = {}; }
  }
  state.grid = null;
}

// ---- Threat view: which enemy units hurt this unit most (default matchups, both phases)

let threatWorker = null;
function startThreats(side, key) {
  const mine = state.armies[side], theirs = state.armies[other(side)];
  const cu = mine?.units.find(u => u.key === key);
  if (!cu || !theirs) return;
  threatWorker?.terminate();
  const batch = [];
  for (const a of theirs.units) {
    for (const phase of ['shooting', 'fight']) {
      const sc = defaultScenarioFor(theirs, mine, a, cu, phase);
      if (sc) batch.push({ key: `${a.key}|${phase}`, scenario: sc });
    }
  }
  state.threats = { side, key, name: cu.name, enemy: theirs.faction, units: theirs.units.map(u => ({ key: u.key, name: u.name, points: u.points })), cells: {}, done: false, total: batch.length };
  const id = Date.now();
  threatWorker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
  threatWorker.onmessage = (ev) => {
    const msg = ev.data;
    if (msg.id !== id || !state.threats) return;
    if (msg.done) { state.threats.done = true; console.log(`[calc] threats to ${cu.name}: ${batch.length} matchups`); }
    else state.threats.cells[msg.key] = msg.result ?? { error: msg.error };
    if (state.sheet === 'threats') renderSheet();
  };
  threatWorker.postMessage({ id, batch, trials: 2000 });
}

function threatsSheet() {
  const t = state.threats;
  if (!t) return '';
  const frac = (c) => (c && !c.error ? c.meanWounds / Math.max(1, c.totalWounds) : null);
  const rows = t.units.map(u => {
    const sh = t.cells[`${u.key}|shooting`], fi = t.cells[`${u.key}|fight`];
    return { ...u, sh, fi, best: Math.max(frac(sh) ?? -1, frac(fi) ?? -1) };
  }).filter(r => r.best >= 0).sort((a, b) => b.best - a.best);
  const cell = (c, unitKey, phase) => {
    const f = frac(c);
    if (f == null) return `<td class="muted">–</td>`;
    const col = rampColor(f);
    return `<td><button class="cell" data-action="threat-pick" data-atk="${esc(unitKey)}" data-phase="${phase}"${c.strat ? ` data-strat="${esc(c.strat.id)}" title="${esc(stratNote(c))}"` : ''} style="background:${col.bg};color:${col.ink}">${pct(f)}${c.strat ? '<sup class="strat-mark">S</sup>' : ''}</button></td>`;
  };
  return `<div class="row"><h3 class="grow">Biggest threats to ${esc(t.name)}</h3><button class="icon-btn" data-action="close-sheet" aria-label="Close">✕</button></div>
    <div class="muted small" style="margin-bottom:8px">Each ${esc(t.enemy)} unit attacking it on its own: % of its wounds removed, assuming <b id="threats-assumed">${esc(ASSUME_NAMES[assumeOf(state.armies[other(t.side)])] ?? '')}</b>${assumeOf(state.armies[other(t.side)]) === 'max' ? ' (<sup>S</sup>: with a stratagem)' : ''}. Tap a cell to open that matchup.</div>
    <details class="more" id="threats-assume-more"${state.assumeOpen ? ' open' : ''} style="margin-bottom:6px"><summary>Change what is assumed</summary>${assumeHtml('assume-threats')}</details>
    <div class="grid-wrap"><table class="grid threats"><thead><tr><th class="corner">Enemy unit</th><th>Shooting</th><th>Fight</th></tr></thead>
      <tbody>${rows.map(r => `<tr><th title="${esc(r.name)}">${esc(r.name.length > 22 ? `${r.name.slice(0, 21)}…` : r.name)}</th>${cell(r.sh, r.key, 'shooting')}${cell(r.fi, r.key, 'fight')}</tr>`).join('')}</tbody></table></div>
    <div class="tiny muted" id="threat-progress">${t.done ? `${t.total} matchups · 2,000 rolls each` : `Calculating ${Object.keys(t.cells).length}/${t.total}…`}</div>`;
}

// ---- Saved scenarios

function savedSheet() {
  const s = setup();
  const t = targetUnit();
  const names = s.attackers.map(e => atkArmy()?.units.find(u => u.key === e.unitKey)?.name).filter(Boolean);
  const defName = names.length && t ? `${names.join(' + ')} → ${t.name} (${state.phase})` : '';
  const sig = listsSignature();
  return `<div class="row"><h3 class="grow">Saved scenarios</h3><button class="icon-btn" data-action="close-sheet" aria-label="Close">✕</button></div>
    ${defName ? `<button class="btn ghost" style="width:100%;margin-bottom:8px" data-action="share-link" data-from="attack" id="share-attack">🔗 Share this set-up as a link</button>${shareLinkHtml('attack')}` : ''}
    ${defName ? `<div class="row" style="gap:6px"><input class="sel grow" data-input="save-name" value="${esc(defName)}" aria-label="Scenario name">
      <button class="btn primary" data-action="save-scenario">Save</button></div>` : '<p class="hint">Set a target and attackers to save this setup.</p>'}
    ${state.savedNote ? `<div class="warnbox">${esc(state.savedNote)}</div>` : ''}
    <div class="section">${state.saved.length ? state.saved.map((sv, i) => `<div class="pick" style="cursor:default">
        <div class="grow"><div class="title">${esc(sv.name)}</div>
          <div class="muted tiny">${sv.summary ? `${fx(sv.summary.meanKills)} avg kills · ${pct(sv.summary.pWipe)} wipe · ` : ''}${new Date(sv.savedAt).toLocaleDateString()}${sv.sig !== sig ? ' · made with other lists' : ''}</div></div>
        <button class="btn" data-action="load-scenario" data-i="${i}">Load</button>
        <button class="icon-btn" data-action="delete-scenario" data-i="${i}" aria-label="Delete ${esc(sv.name)}">🗑</button></div>`).join('') : '<p class="hint">No saved scenarios yet.</p>'}</div>`;
}

// ---- Turn chain: this side's shooting into the target, then one unit charges it and fights

// a scenario for another phase / setup than the one on screen (the builders read state.phase + setup())
function scenarioFor(phase, tempSetup = null) {
  const savedPhase = state.phase, key = `${state.side}:${phase}`, savedSetup = state.setups[key];
  state.phase = phase;
  if (tempSetup) state.setups[key] = tempSetup;
  try { return scenario(); } finally {
    state.phase = savedPhase;
    if (tempSetup) { if (savedSetup) state.setups[key] = savedSetup; else delete state.setups[key]; }
  }
}

function chainChargers() {
  return (atkArmy()?.units ?? []).filter(cu => attackerRows(cu, 'fight', null).length > 0);
}

function chainInputs() {
  const shootKey = `${state.side}:shooting`;
  const ss = state.setups[shootKey] ?? { targetKey: null, attackers: [] };
  const c = state.chain;
  const targetKey = ss.targetKey ?? setup().targetKey;
  if (!targetKey || !c?.chargerKey) return null;
  const fightKey = `${state.side}:fight`;
  const fs = state.setups[fightKey] ?? {};
  const prev = (fs.attackers ?? []).find(e => e.unitKey === c.chargerKey);
  const entry = { ...(prev ?? { uid: -1, unitKey: c.chargerKey, counts: {} }), mods: { ...(prev?.mods ?? {}), charged: true } };
  const fightSetup = {
    targetKey, attackers: [entry], ruleOverrides: fs.ruleOverrides ?? {}, defManual: { ...(fs.defManual ?? {}) },
    defOverrides: ss.defOverrides ?? {},
  };
  const shoot = ss.targetKey === targetKey && ss.attackers?.length ? scenarioFor('shooting', { ...ss, ruleOverrides: ss.ruleOverrides ?? {}, defManual: ss.defManual ?? {}, defOverrides: ss.defOverrides ?? {} }) : null;
  const fight = scenarioFor('fight', fightSetup);
  if (!fight) return null;
  // what the turn costs the charging unit: the target fights back (always, unless switched off), the
  // enemy may Fire Overwatch at it (1CP, its choice), and a destroyed target may have Deadly Demise
  const tgtCu = defArmy()?.units.find(u => u.key === targetKey), chCu = atkArmy()?.units.find(u => u.key === c.chargerKey);
  let back = null, overwatch = null, demise = null;
  if (tgtCu && chCu) {
    if (c.back !== false) back = defaultScenarioFor(defArmy(), atkArmy(), tgtCu, chCu, 'fight');
    // 15.08: "TARGET: One friendly unengaged unit (excluding TITANIC units)" - a TITANIC target fires no Overwatch
    if (c.overwatch && !(tgtCu.keywords ?? []).some(k => /^TITANIC$/i.test(k))) {
      overwatch = defaultScenarioFor(defArmy(), atkArmy(), tgtCu, chCu, 'shooting');
      if (overwatch) overwatch.attackers[0].mods = { ...overwatch.attackers[0].mods, overwatch: true };     // snap shooting (15.09)
      // Fire Overwatch is the unit's stratagem for the phase: no other assumed on it (15.01)
      if (overwatch) delete overwatch.alts;
    }
    demise = coreFlags(tgtCu).deadlyDemise;
  }
  return { shoot, fight, back, overwatch, demise: back || overwatch ? demise : null, charge: { gap: c.gap, mod: c.mod, reroll: c.reroll }, seed: 4242 };
}

let chainWorker = null, chainReq = 0;
function runChain() {
  const inp = chainInputs();
  chainReq++;
  state.chainResult = null;
  if (!inp) { state.chainBusy = false; return; }
  if (chainWorker && state.chainBusy) { chainWorker.terminate(); chainWorker = null; }
  if (!chainWorker) {
    chainWorker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
    chainWorker.onmessage = (ev) => {
      if (ev.data.id !== chainReq) return;
      state.chainBusy = false;
      if (ev.data.error) console.error('[calc] chain error', ev.data.error);
      state.chainResult = ev.data.result ?? null;
      console.log(`[calc] turn chain: shoot ${state.chainResult?.meanShoot?.toFixed(2)} + fight ${state.chainResult?.meanFight?.toFixed(2)}, charge ${state.chainResult?.pChargeGivenSurvive?.toFixed(3)}, destroyed ${state.chainResult?.pWipe?.toFixed(3)}`);
      if (state.sheet === 'chain') renderSheet();
    };
  }
  state.chainBusy = true;
  chainWorker.postMessage({ id: chainReq, chain: inp, trials: 20000 });
}

function openChain(opts = {}) {
  const ss = state.setups[`${state.side}:shooting`];
  const chargers = chainChargers();
  const prefer = opts.chargerKey ?? state.chain?.chargerKey;
  const fromShoot = (ss?.attackers ?? []).map(e => e.unitKey).find(k => chargers.some(cu => cu.key === k));
  const chargerKey = chargers.some(cu => cu.key === prefer) ? prefer : (fromShoot ?? chargers[0]?.key ?? null);
  const entry = (ss?.attackers ?? []).find(e => e.unitKey === chargerKey);
  state.chain = { mod: 0, reroll: false, ...(state.chain ?? {}), chargerKey, gap: opts.gap ?? entry?.mods?.distance ?? state.chain?.gap ?? 6 };
  state.sheet = 'chain';
  runChain();
  renderSheet();
}

function chainSheet() {
  const c = state.chain ?? {};
  const r = state.chainResult;
  const ss = state.setups[`${state.side}:shooting`];
  const tgt = defArmy()?.units.find(u => u.key === (ss?.targetKey ?? setup().targetKey));
  const shooters = (ss?.targetKey === tgt?.key ? ss?.attackers ?? [] : []).map(e => atkArmy()?.units.find(u => u.key === e.unitKey)?.name).filter(Boolean);
  const chargers = chainChargers();
  const need = chargeRollNeeded(c.gap ?? 0);
  let body;
  if (!tgt) body = '<p class="hint">Pick a target on the Attack tab (Shooting) first.</p>';
  else if (!chargers.length) body = '<p class="hint">No unit in this army has melee weapons.</p>';
  else if (!r) body = `<p class="muted small">${state.chainBusy ? 'Simulating…' : 'Nothing to simulate.'}</p>`;
  else {
    const d = { mode: 'models', exact: r.kills, atLeast: r.killsAtLeast, full: r.totalModels };
    let last = d.exact.length - 1;
    while (last > 0 && d.exact[last] < 0.0005) last--;
    const dd = { ...d, exact: d.exact.slice(0, last + 1), atLeast: d.atLeast.slice(0, last + 1) };
    body = `<div class="hero">
        <div class="cell"><b id="chain-total">${fx(r.meanKills)}</b><span>avg models destroyed this turn of ${r.totalModels}</span></div>
        <div class="cell"><b id="chain-wipe">${pct(r.pWipe)}</b><span>chance it is destroyed this turn</span></div>
        <div class="cell"><b id="chain-charge">${pct(r.pChargeGivenSurvive)}</b><span id="chain-need">${need > CHARGE_MAX ? `more than ${CHARGE_MAX}": cannot be charged` : `charge lands (${need}+ on 2D6${c.mod ? `, ${fmtMod(c.mod)}` : ''}${c.reroll ? ', re-roll' : ''})`}</span></div>
      </div>
      <div class="pipeline" style="margin-top:8px">
        <div><b>${fx(r.meanShoot)}</b><span>Shooting kills</span></div>
        <div><b>${pct(r.pWipeShoot)}</b><span>Destroyed by shooting</span></div>
        <div><b>${fx(r.meanFight)}</b><span>Fight kills (avg over all turns)</span></div>
        <div><b>${fx(r.meanKills)}</b><span>Total</span></div>
      </div>
      ${chainOwnHtml(r, c, tgt)}
      ${shockHtml('the target is', shockOdds(tgt, { alive: r.totalModels, lostAtLeast: r.killsAtLeast, pWipe: r.pWipe }), 'chain-shock-target')}
      <div class="section"><h2>Chance of exactly N models destroyed this turn</h2><div class="chart">${chartSvg(dd)}</div></div>
      <table class="dist"><thead><tr><th>Models</th><th>Exactly</th><th>At least</th></tr></thead><tbody>
      ${dd.exact.map((p, k) => ({ k, p, ge: dd.atLeast[k] })).filter(x => x.p >= 0.005 || (x.ge >= 0.005 && x.ge < 0.995)).map(x => `<tr><td>${x.k}</td><td>${pct(x.p)}</td><td>${pct(x.ge)}</td></tr>`).join('')}</tbody></table>`;
  }
  return `<div class="row"><h3 class="grow">⚡ Shoot → Charge → Fight</h3><button class="icon-btn" data-action="close-sheet" aria-label="Close">✕</button></div>
    <div class="small">Target: <b>${esc(tgt?.name ?? '—')}</b> · Shooting: <b>${shooters.length ? shooters.map(esc).join(', ') : 'none'}</b></div>
    <div class="tiny muted">Shooting uses the units, weapons and rules set on the Attack tab (Shooting). The charger's fight uses its Fight setup, with "charged this turn" on.</div>
    ${chargers.length ? `<div class="modrow" style="margin-top:8px"><div class="lab">Charging unit</div>
      <select class="sel" data-input="chain-charger" aria-label="Charging unit">${chargers.map(cu => `<option value="${esc(cu.key)}" ${cu.key === c.chargerKey ? 'selected' : ''}>${esc(cu.name)}</option>`).join('')}</select></div>
    <div class="weapon" style="border-top:0"><div class="grow"><div class="wname">Charge distance</div><div class="wstats">closest bases after shooting, in inches</div></div>
      <div class="stepper"><button data-action="chain-gap" data-delta="-0.5" aria-label="Shorter">−</button><div class="val" id="chain-gap">${c.gap}"</div><button data-action="chain-gap" data-delta="0.5" aria-label="Longer">+</button></div></div>
    <div class="modrow"><div class="lab">Charge roll modifiers, added up</div>${seg('chain-mod', c.mod ?? 0, CHARGE_MODS, 'compact')}</div>
    <div class="chips" style="margin-top:6px">${chip('chain-reroll', !!c.reroll, 'Re-roll the charge')}</div>
    <div class="modrow" style="margin-top:8px"><div class="lab">What the enemy does</div><div class="chips">
      ${chip('chain-back', c.back !== false, 'The target fights back')}
      ${(tgt?.keywords ?? []).some(k => /^TITANIC$/i.test(k))
        ? '<span class="tiny muted" id="chain-no-overwatch">A TITANIC unit cannot fire Overwatch (15.08).</span>'
        : chip('chain-overwatch', !!c.overwatch, 'It fires Overwatch at the charging unit (1CP)')}</div></div>` : ''}
    <div style="margin-top:10px">${body}</div>
    <p class="hint">Casualties and a damaged model carry from the shooting into the fight; a unit destroyed by shooting can't be charged. The enemy's attacks use its default weapons and always-on rules against your unit at full strength. Overwatch (15.08) comes at the end of your Movement phase, before your shooting; your unit fights first because it charged (12.04).</p>`;
}

// The other side of the exchange: what the turn costs the charging unit.
function chainOwnHtml(r, c, tgt) {
  const o = r.own;
  if (!o) return '';
  const ch = atkArmy()?.units.find(u => u.key === c.chargerKey);
  const dd = coreFlags(tgt).deadlyDemise;
  const parts = [
    c.overwatch ? `<div><b id="chain-own-ow">${fx(o.meanOverwatch)}</b><span>Overwatch</span></div>` : '',
    c.back !== false ? `<div><b id="chain-own-back">${fx(o.meanBack)}</b><span>Fight back</span></div>` : '',
    dd ? `<div><b id="chain-own-dd">${fx(o.meanDemise, 2)}</b><span>Deadly Demise ${esc(dd)}</span></div>` : '',
    `<div><b>${fx(o.meanLost)}</b><span>Total</span></div>`,
  ].filter(Boolean).join('');
  const sh = ch ? shockOdds(ch, { alive: o.totalModels, lostAtLeast: o.lostAtLeast, pWipe: o.pWipe }) : null;
  return `<div class="section" id="chain-own"><h2>What it costs ${esc(ch?.name ?? 'your unit')}</h2>
    <div class="hero" style="grid-template-columns:1fr 1fr">
      <div class="cell"><b id="chain-own-lost">${fx(o.meanLost)}</b><span>avg models lost of ${o.totalModels}</span></div>
      <div class="cell"><b id="chain-own-wipe">${pct(o.pWipe)}</b><span>chance it is destroyed</span></div>
    </div>
    <div class="pipeline" style="margin-top:8px">${parts}</div>
    ${o.pStoppedByOverwatch > 0.005 ? `<div class="tiny muted">Overwatch destroys it before it charges ${pct(o.pStoppedByOverwatch)} of the time.</div>` : ''}
    ${o.meanPoints > 0 && r.meanPoints > 0 ? `<div class="small" id="chain-trade" style="margin-top:6px">Points: you destroy <b>${fx(r.meanPoints, 0)}</b> and lose <b>${fx(o.meanPoints, 0)}</b> on average.</div>` : ''}
    ${shockHtml('your unit is', sh, 'chain-shock-own')}
    ${coreFlags(tgt).fightsFirst ? '<div class="tiny muted">The target has Fights First. In your turn your charging unit is still selected first (12.04).</div>' : ''}
  </div>`;
}

/** Charge-roll modifiers add up (02.02.01: only hit and wound rolls are limited to ±1). */
const CHARGE_MODS = [[-2, '−2'], [-1, '−1'], [0, '0'], [1, '+1'], [2, '+2']];
const fmtMod = (m) => `${m > 0 ? '+' : '−'}${Math.abs(m)}`;

function chargeSheet() {
  const c = state.charge;
  const need = chargeRollNeeded(c.gap);
  const p = chargeOdds(need, { mod: c.mod, reroll: c.reroll });
  const rows = [];
  for (let g = 3; g <= CHARGE_MAX; g++) {
    const n = chargeRollNeeded(g);
    rows.push(`<tr ${Math.abs(g - c.gap) < 0.01 ? 'style="font-weight:700"' : ''}><td>${g}"</td><td>${n}+</td><td>${pct(chargeOdds(n, { mod: c.mod }))}</td><td>${pct(chargeOdds(n, { mod: c.mod, reroll: true }))}</td></tr>`);
  }
  rows.push(`<tr ${c.gap > CHARGE_MAX ? 'style="font-weight:700"' : ''}><td>over ${CHARGE_MAX}"</td><td>—</td><td colspan="2">cannot be charged</td></tr>`);
  return `<div class="row"><h3 class="grow">Charge odds</h3><button class="icon-btn" data-action="close-sheet" aria-label="Close">✕</button></div>
    <div class="weapon" style="border-top:0"><div class="grow"><div class="wname">Gap to the nearest target</div><div class="wstats">base to base, in inches</div></div>
      <div class="stepper"><button data-action="charge-gap" data-delta="-0.5" aria-label="Shorter">−</button><div class="val">${c.gap}"</div><button data-action="charge-gap" data-delta="0.5" aria-label="Longer">+</button></div></div>
    <div class="modrow"><div class="lab">Charge roll modifiers, added up</div>${seg('charge-mod', c.mod, CHARGE_MODS, 'compact')}</div>
    <div class="chips" style="margin-top:8px">${chip('charge-reroll', c.reroll, 'Re-roll the charge (e.g. Command Re-roll)')}</div>
    <div class="hero" style="grid-template-columns:1fr 1fr;margin-top:12px">
      <div class="cell"><b id="charge-need">${need > CHARGE_MAX ? '—' : `${need}+`}</b><span>${need > CHARGE_MAX ? `more than ${CHARGE_MAX}": cannot be charged` : 'needed on 2D6: the gap, rounded up'}</span></div>
      <div class="cell"><b id="charge-p">${pct(p)}</b><span>chance to make it</span></div>
    </div>
    <div class="section"><h2>Quick reference${c.mod ? ` · ${fmtMod(c.mod)} to the roll` : ''}</h2>
      <table class="dist"><thead><tr><th>Gap</th><th>Needs</th><th>Chance</th><th>With re-roll</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>
    <p class="hint" id="charge-rule">11th edition (11.04): the charge roll is the maximum distance, and the target must be within that distance — and within ${CHARGE_MAX}" — before the unit moves. A roll that would only bring the unit to within 2" is not enough. Modifiers to the charge roll add up (the ±1 limit is for hit and wound rolls); the roll cannot be more than 12. A FLY unit that takes to the skies to move over models or terrain has −2" (21.03).</p>`;
}

function attachSheet() {
  const { side, host } = state.sheetArg ?? {};
  const army = state.armies[side];
  if (!army) return '';
  const cands = attachCandidates(army, host);
  const note = (c) => [
    c.role === 'support' ? 'Support' : 'Leader',
    c.eligible ? null : 'not on its Leader list',
    c.attachedTo != null ? `now with ${rosterUnitLabel(army, c.attachedTo)}` : null,
    c.replaces != null ? `replaces ${rosterUnitLabel(army, c.replaces)}` : null,
  ].filter(Boolean).join(' · ');
  return `<div class="row"><h3 class="grow">Attach to ${esc(rosterUnitLabel(army, host))}</h3><button class="icon-btn" data-action="close-sheet" aria-label="Close">✕</button></div>
    <p class="hint">One Leader and one Support per unit (11e). Characters that can't normally join this unit are listed last.</p>
    ${cands.map(c => `<button class="pick ${c.eligible ? '' : 'used'}" data-action="attach" data-side="${side}" data-char="${c.index}" data-host="${host}">
      <div class="grow"><div class="title">${esc(c.name)}</div><div class="muted tiny">${esc(note(c))}</div></div><span>＋</span></button>`).join('') ||
      '<div class="muted small">This army has no characters that can be attached.</div>'}`;
}

function joinSheet() {
  const { side, char } = state.sheetArg ?? {};
  const army = state.armies[side];
  if (!army) return '';
  const cands = joinCandidates(army, char);
  return `<div class="row"><h3 class="grow">${esc(rosterUnitLabel(army, char))} joins…</h3><button class="icon-btn" data-action="close-sheet" aria-label="Close">✕</button></div>
    ${cands.map(c => `<button class="pick ${c.eligible ? '' : 'used'}" data-action="attach" data-side="${side}" data-char="${char}" data-host="${c.index}">
      <div class="grow"><div class="title">${esc(c.name)}</div><div class="muted tiny">${[c.eligible ? 'on its Leader list' : 'not on its Leader list', c.replaces != null ? `replaces ${rosterUnitLabel(army, c.replaces)}` : null].filter(Boolean).map(esc).join(' · ')}</div></div><span>＋</span></button>`).join('') ||
      '<div class="muted small">No units to join.</div>'}`;
}

function addSheet() {
  const s = setup();
  const used = new Set(s.attackers.map(a => a.unitKey));
  const units = atkArmy().units;
  return `<div class="row"><h3 class="grow">Add attacking unit</h3><button class="icon-btn" data-action="close-sheet" aria-label="Close">✕</button></div>
    ${units.map(u => {
      const rows = attackerRows(u, state.phase, null);
      const n = rows.length;
      return `<button class="pick ${used.has(u.key) ? 'used' : ''}" data-action="add" data-key="${esc(u.key)}" ${n ? '' : 'disabled'}>
        <div class="grow"><div class="title">${esc(u.name)}</div><div class="muted tiny">${u.models} models · ${n ? `${n} ${state.phase === 'shooting' ? 'ranged' : 'melee'} profiles` : `no ${state.phase === 'shooting' ? 'ranged' : 'melee'} weapons`}${used.has(u.key) ? ' · already added' : ''}</div></div>
        <span>＋</span></button>`;
    }).join('')}`;
}

function chartData(r) {
  const mode = state.chartMode ?? (r.totalModels <= 1 ? 'damage' : 'models');
  const exact = mode === 'models' ? r.kills : r.wounds;
  const atLeast = mode === 'models' ? r.killsAtLeast : r.woundsAtLeast;
  // trim the long empty tail on damage charts
  let last = exact.length - 1;
  while (last > 0 && exact[last] < 0.0005) last--;
  return { mode, exact: exact.slice(0, last + 1), atLeast: atLeast.slice(0, last + 1), full: exact.length - 1 };
}

function chartSvg(d) {
  const n = d.exact.length;
  const W = 340, H = 150, padL = 30, padB = 22, padT = 16;
  const plotW = W - padL - 4, plotH = H - padB - padT;
  const slot = plotW / n;
  const bw = Math.max(2, Math.min(24, slot - 2));
  const maxP = Math.max(...d.exact, 0.01);
  const top = Math.min(1, Math.ceil(maxP * 10) / 10);
  const y = (p) => padT + plotH - (p / top) * plotH;
  const ticks = [0, top / 2, top];
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Probability of each outcome">`;
  for (const t of ticks) svg += `<line class="axis" x1="${padL}" x2="${W - 4}" y1="${y(t)}" y2="${y(t)}" opacity="${t === 0 ? 1 : 0.5}"/><text class="tick" x="${padL - 4}" y="${y(t) + 4}" text-anchor="end">${Math.round(t * 100)}%</text>`;
  const labelEvery = Math.ceil(n / 12);
  const peak = d.exact.indexOf(maxP);
  d.exact.forEach((p, k) => {
    const cx = padL + slot * k + slot / 2;
    const h = Math.max(0, y(0) - y(p));
    const x = cx - bw / 2;
    const r = Math.min(4, bw / 2, h);
    const yTop = y(0) - h;
    // 4px rounded data-end, square at the baseline
    const path = h <= 0 ? '' : `M${x},${y(0)} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + bw - r} Q${x + bw},${yTop} ${x + bw},${yTop + r} V${y(0)} Z`;
    svg += `<path class="bar ${state.selBar === k ? 'sel' : ''}" d="${path}"/>`;
    svg += `<rect class="hit" data-bar="${k}" x="${padL + slot * k}" y="${padT}" width="${slot}" height="${plotH + padB}"/>`;
    if (k % labelEvery === 0 || k === n - 1) svg += `<text class="tick" x="${cx}" y="${H - 6}" text-anchor="middle">${k}</text>`;
    if (k === peak && p > 0) svg += `<text class="lbl" x="${cx}" y="${yTop - 4}" text-anchor="middle">${Math.round(p * 100)}%</text>`;
  });
  return svg + '</svg>';
}

/**
 * Battle-shock after an attack. A unit at or below half strength (01.02.01: half its starting models,
 * leaders counted; a single model: half its wounds) takes a battle-shock roll in its player's next
 * Command phase (08.03): 2D6 against its best Leadership (01.06). Failed: OC "-", its player cannot use
 * stratagems on it, it cannot start actions, and it can only fall back by Desperate Escape (01.07, 09.07).
 * dist: { alive: models now, lostAtLeast, pWipe } or for one model { wounds: wounds now, woundsAtLeast, pWipe }
 * -> { pHalf: at or below half and not destroyed, pFail, pShocked, ld } or null
 */
function shockOdds(cu, dist) {
  if (!cu) return null;
  const f = shockFacts(cu);
  let pHalf;
  if (f.single) {
    if (!dist.woundsAtLeast) return null;
    const need = Math.max(0, (dist.wounds ?? f.single) - Math.floor(f.single / 2));
    pHalf = need <= 0 ? 1 : (dist.woundsAtLeast[need] ?? 0);
  } else {
    const need = Math.max(0, dist.alive - Math.floor(f.start / 2));
    pHalf = need <= 0 ? 1 : (dist.lostAtLeast[need] ?? 0);
  }
  const pTest = Math.max(0, pHalf - (dist.pWipe ?? 0));
  const pFail = 1 - chargeOdds(f.ld);          // P(2D6 < Ld)
  return { pHalf: pTest, pFail, pShocked: pTest * pFail, ld: f.ld };
}
function shockHtml(who, sh, id) {
  if (!sh || sh.pHalf < 0.005) return '';
  return `<div class="shock small" id="${id}"><b>Battle-shock:</b> ${who} at or below half strength, and still on the table, <b>${pct(sh.pHalf)}</b> of the time. In its next Command phase it then tests on Ld ${sh.ld}+ and fails ${pct(sh.pFail)} of the time: <b>battle-shocked ${pct(sh.pShocked)}</b>.
    <span class="tiny muted">A battle-shocked unit has OC “–”, cannot be the target of its player's stratagems, cannot start actions and can only fall back by Desperate Escape.</span></div>`;
}

/**
 * How the attack usually goes, not just its average: the most that is reached 9 times in 10, half the time and
 * 1 time in 10 (from the "at least" distribution), for models destroyed and for damage.
 */
export function spreadLevels(atLeast, levels = [0.9, 0.5, 0.1]) {
  return levels.map(p => { let k = 0; for (let i = 0; i < atLeast.length; i++) if (atLeast[i] >= p - 1e-9) k = i; return k; });
}
function spreadHtml(r) {
  if (!r.killsAtLeast?.length || !r.woundsAtLeast?.length) return '';
  const [k90, k50, k10] = spreadLevels(r.killsAtLeast), [w90, w50, w10] = spreadLevels(r.woundsAtLeast);
  const row = (label, a, b, c, unit) => `<tr><td>${label}</td><td><b>${a}</b>+</td><td><b>${b}</b>+</td><td><b>${c}</b>+</td></tr>`;
  return `<table class="dist" id="res-spread" style="margin-top:8px"><thead><tr><th>At least…</th><th>9 in 10</th><th>1 in 2</th><th>1 in 10</th></tr></thead><tbody>
    ${row('Models destroyed', k90, k50, k10)}${row('Damage', w90, w50, w10)}</tbody></table>
    <div class="tiny muted">9 in 10: what you can count on; 1 in 10: a good roll. The average alone hides how swingy an attack is.</div>`;
}

function resultsSheet() {
  const r = state.result;
  if (!r) return '<div class="muted">No result yet.</div>';
  const d = chartData(r);
  const what = d.mode === 'models' ? 'models destroyed' : 'damage dealt';
  // only the informative rows: skip the certain head (">99%" at least, ~0 exactly) and the empty tail
  const rows = d.exact.map((p, k) => ({ k, p, ge: d.atLeast[k] })).filter(x => x.p >= 0.005 || (x.ge >= 0.005 && x.ge < 0.995));
  const sc = scenario();
  const unsupported = new Set();
  const s = setup();
  const tinfo = targetInfo();
  for (const e of s.attackers) for (const row of rowsFor(e, tinfo).rows) if (row.count) for (const t of row.unsupported) unsupported.add(`${row.label}: ${t}`);
  const st = r.steps;
  return `<div class="row"><h3 class="grow">${esc(targetUnit()?.name ?? '')}</h3><button class="icon-btn" data-action="close-sheet" aria-label="Close">✕</button></div>
    <div class="hero">
      <div class="cell"><b>${fx(r.meanKills)}</b><span>avg models destroyed of ${r.totalModels}</span></div>
      <div class="cell"><b>${pct(r.pWipe)}</b><span>chance unit destroyed</span></div>
      <div class="cell"><b>${fx(r.meanWounds)}</b><span>avg damage of ${r.totalWounds} W</span></div>
    </div>
    ${spreadHtml(r)}
    <div class="tiny muted" id="result-assumed" style="margin-top:6px" data-level="${assumeOf(atkArmy())}"${r.strat ? ` data-strat="${esc(r.strat.id)}"` : ''}>Assumed for ${atkArmy() && armySide(atkArmy()) === meSide() ? 'your' : 'their'} attacks: <b>${esc(ASSUME_NAMES[assumeOf(atkArmy())] ?? '')}</b>${r.strat ? ` · stratagem: <b>${esc(r.strat.name)}</b> (${r.strat.cp}CP)${r.strat.label ? ` — ${esc(r.strat.label)}` : ''}` : assumeOf(atkArmy()) === 'max' ? ' · no stratagem adds to this attack' : ''}</div>
    <details class="more" id="result-assume-more"${state.assumeOpen ? ' open' : ''}><summary>Change what is assumed</summary>${assumeHtml('assume-results')}</details>
    ${r.totalPoints ? (() => {
      const atkPts = s.attackers.reduce((a, e) => a + (atkArmy()?.units.find(u => u.key === e.unitKey)?.points ?? 0), 0);
      return `<div class="hero" style="grid-template-columns:1fr 1fr;margin-top:8px">
        <div class="cell"><b id="pts-removed">${fx(r.meanPoints, 0)}</b><span>avg points destroyed of ${Math.round(r.totalPoints)}</span></div>
        <div class="cell"><b id="pts-eff">${atkPts ? fx((100 * r.meanPoints) / atkPts, 0) : '–'}</b><span>points destroyed per 100 pts attacking (${atkPts} pts)</span></div>
      </div>`;
    })() : ''}
    ${st.abilityMortals > 0.005 ? `<div class="tiny muted" style="margin-top:6px">Includes ${fx(st.abilityMortals)} mortal wounds from abilities / stratagems on average.</div>` : ''}
    ${shockHtml('the target is', shockOdds(tinfo?.cu, { alive: r.totalModels, lostAtLeast: r.killsAtLeast, wounds: r.totalWounds, woundsAtLeast: r.woundsAtLeast, pWipe: r.pWipe }), 'shock-target')}
    <div class="section"><h2>Chance of exactly N ${what}</h2>
      ${seg('chart-mode', d.mode, [['models', 'Models destroyed'], ['damage', 'Damage dealt']], 'compact')}
      <div class="readout" id="readout">${readout(d, state.selBar ?? d.exact.indexOf(Math.max(...d.exact)))}</div>
      <div class="chart" id="chart">${chartSvg(d)}</div>
      <div class="tiny muted">Tap a bar for its odds. ${r.trials.toLocaleString()} simulated attacks${state.busy ? ' (refining…)' : ''}.</div>
    </div>
    <div class="section"><h2>Odds table</h2>
      <table class="dist"><thead><tr><th>${d.mode === 'models' ? 'Models' : 'Damage'}</th><th>Exactly</th><th>At least</th></tr></thead>
      <tbody>${rows.map(x => `<tr><td>${x.k}</td><td>${pct(x.p)}</td><td>${pct(x.ge)}</td></tr>`).join('')}</tbody></table>
    </div>
    <div class="section"><h2>Average per step</h2><div class="pipeline">
      <div><b>${fx(st.attacks)}</b><span>Attacks</span></div>
      <div><b>${fx(st.hits)}</b><span>Hits</span></div>
      <div><b>${fx(st.wounds)}</b><span>Wounds</span></div>
      <div><b>${fx(st.unsaved + st.mortals)}</b><span>Unsaved</span></div>
      <div><b>${fx(r.meanWounds)}</b><span>Damage</span></div>
    </div>${st.mortals > 0.005 ? `<div class="tiny muted" style="margin-top:4px">Unsaved includes ${fx(st.mortals)} Devastating Wounds (mortal wounds; each hits one model).</div>` : ''}</div>
    ${r.perAttacker.length > 1 ? `<div class="section"><h2>Per attacking unit (in order)</h2>
      <table class="dist"><thead><tr><th>Unit</th><th>Avg kills</th><th>Avg dmg</th></tr></thead><tbody>
      ${r.perAttacker.map(p => `<tr><td>${esc(p.name)}</td><td>${fx(p.kills)}</td><td>${fx(p.wounds)}</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${r.groupKills.length > 1 ? `<div class="section"><h2>By model type</h2>
      <table class="dist"><thead><tr><th>Models</th><th>Avg destroyed</th></tr></thead><tbody>
      ${r.groupKills.map(g => `<tr><td>${esc(g.name)}${g.character ? ' (character)' : ''}</td><td>${fx(g.mean, 2)} / ${g.count}</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${(() => {
      const used = [];
      for (const e of s.attackers) {
        const cu = atkArmy()?.units.find(u => u.key === e.unitKey);
        if (!cu) continue;
        const { rules, on } = rulesFor(e, cu, tinfo);
        for (const ru of rules) if (on.has(ru.id)) used.push({ who: cu.name, label: ru.label, source: ru.source, cp: ru.cp ?? 0 });
      }
      if (tinfo) {
        const don = enabledRules(tinfo.profile, s);
        for (const ru of tinfo.profile.rules) if (don.has(ru.id) && ru.phases.includes(state.phase)) used.push({ who: tinfo.cu.name, label: ru.label, source: ru.source, cp: ru.cp ?? 0 });
      }
      if (!used.length) return '';
      const cp = used.reduce((a, u) => a + u.cp, 0);
      return `<div class="section"><h2>Rules applied${cp ? ` · ${cp}CP of stratagems` : ''}</h2>${used.map(u =>
        `<div class="ability"><b>${esc(u.label)}</b> <span class="muted">· ${esc(u.source)}</span> <span class="muted tiny">(${esc(u.who)})</span></div>`).join('')}</div>`;
    })()}
    ${r.hazardMW > 0 ? `<div class="warnbox">Hazardous: attacker suffers ${fx(r.hazardMW, 2)} mortal wounds on average.</div>` : ''}
    ${unsupported.size ? `<div class="warnbox">Not modelled: ${[...unsupported].map(esc).join('; ')}.</div>` : ''}
    ${sc ? `<div class="tiny muted" style="margin-top:10px">Defender allocation: non-character groups first (the one with the best save first), characters last. Rules: 11th edition core rules.</div>` : ''}`;
}

function readout(d, k) {
  if (k == null || k < 0 || k >= d.exact.length) return '';
  const unit = d.mode === 'models' ? (k === 1 ? 'model' : 'models') : 'damage';
  return `<b>${k} ${unit}</b>: exactly ${pct(d.exact[k])} · at least ${pct(d.atLeast[k])}`;
}

function wireChart() {
  const chart = document.getElementById('chart');
  if (!chart || !state.result) return;
  const d = chartData(state.result);
  chart.querySelectorAll('.hit').forEach(el => {
    const show = () => {
      const k = Number(el.dataset.bar);
      state.selBar = k;
      chart.querySelectorAll('.bar').forEach((b, i) => b.classList.toggle('sel', i === k));
      // readout line above the plot (a floating tooltip would sit under the thumb on a phone)
      const ro = document.getElementById('readout');
      if (ro) ro.innerHTML = readout(d, k);
    };
    el.addEventListener('pointerenter', show);
    el.addEventListener('click', show);
  });
}

// ---------------------------------------------------------------------------
// Events

function findEntry(uid) {
  return setup().attackers.find(a => String(a.uid) === String(uid));
}

function changed({ full = true, calc = true } = {}) {
  persist();
  if (full) render();
  if (calc) scheduleCalc();
}

function coerce(v) {
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^-?\d+$/.test(v)) return Number(v);
  return v;
}

app.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const a = el.dataset.action;
  const s = setup();
  if (a.startsWith('mission-')) {
    if (missionAction(a, el) === 'render') changed({ calc: false });
    return;
  }
  if (a.startsWith('game-')) {
    if (a === 'game-save') saveGame();
    else if (a === 'game-new') { startNewGame(); window.scrollTo(0, 0); }
    else if (a === 'game-save-new') saveGame({ asNew: true });
    else if (a === 'game-load') loadGame(el.dataset.id);
    else if (a === 'game-review') { reviewGame(el.dataset.id); window.scrollTo(0, 0); }
    else if (a === 'game-delete') {
      const g = state.games.find(x => x.id === el.dataset.id);
      if (!g || !window.confirm(`Delete the saved game “${g.name}”?`)) return;
      state.games = removeGame(state.games, g.id);
      persistGames();
      if (state.mission?.savedId === g.id) missionSetSavedId(null);
      gameNote(`Deleted “${g.name}”.`);
    }
    return changed({ calc: false });
  }
  if (a === 'board-live') {
    // the live table is Play's: on Plan, "Start the game from this plan" makes it from the plan on screen and opens Play
    // (the only way to it from Plan; Play › Table has no way back here but the Plan tab)
    if (state.view !== 'board') return;
    if (!boardStartFromPlan()) return;
    console.log('[calc] start the game from the plan on screen: Play › Table');
    goStep('table');
    state.sheet = null;
    window.scrollTo(0, 0);
    return changed();
  }
  if (a.startsWith('board-')) {
    if (boardAction(a, el) === 'render') {
      // an action that put a plan on screen from Play › Table goes on Deploy; one that put the live table on screen goes on Play
      if (state.view === 'table' && !boardIsLive()) { state.view = 'board'; console.log('[calc] a plan is on screen: Plan'); }
      else if (state.view === 'board' && boardIsLive()) { state.view = 'table'; console.log('[calc] the live table is on screen: Play › Table'); }
      changed();
    }
    return;
  }
  if (a.startsWith('pack-') && packAction(a, el)) return;
  if (a.startsWith('event-')) {
    const view0 = state.view;
    if (eventAction(a, el) === 'render') {
      changed();
      // Start ▶ opens another tab: show it from the top (the event card is at the bottom of Armies, and the new
      // tab kept that scroll position — the round looked as if it had not started)
      if (state.view !== view0) window.scrollTo(0, 0);
    }
    return;
  }
  switch (a) {
    case 'brief-grid':
      // "every unit vs every unit": my army attacking theirs, from the brief
      state.side = state.mission?.me ?? 'A';
      state.sheet = 'grid';
      startGrid();
      return renderSheet();
    case 'backup-save': return void saveBackupFile();
    case 'backup-send': return void sendBackup();
    case 'backup-receive': return void receiveBackup();
    case 'backup-undo':
      if (window.confirm('Put back what was on this device before the last restore?')) { try { if (undoRestore(localStorage)) location.reload(); } catch (err) { backupNote(`Could not undo (${err?.message ?? err}).`); } }
      return;
    case 'view': {
      const v = el.dataset.value;
      // table mode: set-up, the board planner, the forecast and the calculator are closed — say so on the Play view
      if (tableMode() && TABLE_CLOSED.includes(v)) {
        state.mission.tableNotice = v;
        state.view = 'mission';
        state.sheet = null;
        return changed({ calc: false });
      }
      if (v === 'mission') state.view = 'mission';   // (the Mission module as it was left: its own tab)
      else goStep(v);
      state.sheet = null;
      if (!isTool()) window.scrollTo(0, 0);
      return changed();
    }
    case 'tool-close':
      goStep(state.lastStep && !isTool(state.lastStep) ? state.lastStep : 'armies');
      state.sheet = null;
      return changed();
    case 'parse': {
      const side = el.dataset.side;
      const ta = app.querySelector(`textarea[data-side="${side}"]`);
      if (state.armies[side] && (ta?.value ?? '') !== loadedText(side)) leaveSavedGame('a list was changed');
      if ((ta?.value ?? '') !== loadedText(side)) { boardListChanged(side); missionLoss({ side, clearSide: true }); }
      state.texts[side] = ta?.value ?? '';
      state.attach[side] = null; // a (re)loaded list starts from its own attachments
      parseArmy(side);
      return changed();
    }
    case 'practice-start': {
      // no opponent: the empty side becomes the stand-in, and the Board opens on Deploy
      const side = el.dataset.side;
      if (state.armies[side] || !state.armies[other(side)]) return;
      state.texts[side] = PRACTICE_TEXT;
      state.attach[side] = null;
      parseArmy(side);
      console.log(`[calc] practice deployment: army ${other(side)} (${state.armies[other(side)].faction}) with no opponent`);
      state.view = 'board';
      return changed();
    }
    case 'load-default': {
      // army A back to the default attacker list (default-list.mjs), the same way "Load army A" loads a pasted list
      const side = 'A';
      if (loadedText(side) !== DEFAULT_ATTACKER_LIST) {
        if (state.armies[side]) leaveSavedGame('a list was changed');
        boardListChanged(side); missionLoss({ side, clearSide: true });
      }
      state.texts[side] = DEFAULT_ATTACKER_LIST;
      state.attach[side] = null;
      parseArmy(side);
      console.log(`[calc] army A: back to the default list (${state.armies[side]?.name ?? 'did not import'})`);
      return changed();
    }
    case 'clear':
      state.texts[el.dataset.side] = '';
      state.attach[el.dataset.side] = null;
      state.armies[el.dataset.side] = null;
      for (const k of Object.keys(state.setups)) if (k.startsWith(el.dataset.side + ':') || k.startsWith(other(el.dataset.side) + ':')) state.setups[k] = { targetKey: null, attackers: [], ruleOverrides: {}, defManual: {} };
      return changed();
    case 'attach-suggest': {
      const side = el.dataset.side;
      const army = state.armies[side];
      if (!army) return;
      const sug = suggestAttachments(army);
      console.log(`[calc] army ${side}: suggested attachments ${JSON.stringify(sug)}`);
      applyAttachments(side, sug);
      return changed();
    }
    case 'reset-attach': {
      const side = el.dataset.side;
      const army = state.armies[side];
      if (army) applyAttachments(side, army.defaultAttachments, { edited: false });
      return changed();
    }
    case 'phase':
      state.phase = el.dataset.value;
      return changed();
    case 'swap':
      state.side = other(state.side);
      state.selBar = null;
      return changed();
    case 'open-add':
      state.sheet = 'add';
      return renderSheet();
    case 'open-results':
      if (document.getElementById('attack-pane')) return;   // already on screen (wide layout)
      state.sheet = 'results';
      state.selBar = null;
      return renderSheet();
    case 'close-sheet':
      state.sheet = null;
      return renderSheet();
    case 'open-attach':
      state.sheet = 'attach';
      state.sheetArg = { side: el.dataset.side, host: Number(el.dataset.host) };
      return renderSheet();
    case 'open-join':
      state.sheet = 'join';
      state.sheetArg = { side: el.dataset.side, char: Number(el.dataset.char) };
      return renderSheet();
    case 'attach':
      applyAttach(el.dataset.side, Number(el.dataset.char), Number(el.dataset.host));
      state.sheet = null;
      return changed();
    case 'detach':
      applyAttach(el.dataset.side, Number(el.dataset.char), null);
      return changed();
    case 'loss': {
      // models left / a damaged model, for the game on the tracker (Play)
      const side = el.dataset.side, cu = state.armies[side]?.units.find(u => u.key === el.dataset.unit);
      const g = groupsLeft(side, cu).find(x => x.key === el.dataset.group);
      if (!g) return;
      const round = el.dataset.round != null ? Number(el.dataset.round) : lossRound();
      missionLoss({ side, unit: cu.key, unitName: cu.name, group: g.key, groupName: g.name, field: el.dataset.field, delta: Number(el.dataset.delta), count: g.count, W: g.W, round });
      if (el.closest('#target-losses')) state.openCasualties = true;
      return changed();
    }
    case 'loss-unit': {
      // the whole unit: the next model to go is a plain one; one given back goes to the last group that lost one
      const side = el.dataset.side, cu = state.armies[side]?.units.find(u => u.key === el.dataset.unit);
      const round = el.dataset.round != null ? Number(el.dataset.round) : lossRound();
      const order = lossOrder(groupsLeft(side, cu, round)), d = Number(el.dataset.delta);
      const g = d < 0 ? order.find(x => x.left > 0) : [...order].reverse().find(x => x.left < x.count);
      if (!g) return;
      missionLoss({ side, unit: cu.key, unitName: cu.name, group: g.key, groupName: g.name, field: 'count', delta: d, count: g.count, W: g.W, round });
      if (el.closest('#target-losses')) state.openCasualties = true;
      return changed();
    }
    case 'atk-round-now':
      state.atkRound = null;
      return changed();
    case 'loss-reset': {
      const side = el.dataset.side, cu = state.armies[side]?.units.find(u => u.key === el.dataset.unit);
      if (cu) missionLoss({ side, unit: cu.key, unitName: cu.name, reset: true });
      return changed();
    }
    case 'inrange': {
      const e = findEntry(el.dataset.uid);
      if (!e) return;
      const cu = atkArmy()?.units.find(u => u.key === e.unitKey);
      const total = cu ? bodyguardModels(cu).total : 0;
      e.inRange = Math.max(0, Math.min(total, (e.inRange ?? total) + Number(el.dataset.delta)));
      delete e.inRangeBy;   // set by hand: one number for every weapon again
      if (e.inRange === total) e.inRange = null;
      return changed();
    }
    case 'crib-jump': {
      const to = document.getElementById(el.dataset.to);
      if (to?.tagName === 'DETAILS') to.open = true;
      to?.scrollIntoView({ block: 'start', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      return null;
    }
    case 'rules-side':
      state.rulesSide = el.dataset.value;
      return changed({ calc: false });
    case 'intel-side':
      state.intelSide = el.dataset.value;
      state.intelQuery = '';
      return changed({ calc: false });
    case 'intel-mode':
      state.intelMode = ['phase', 'opp'].includes(el.dataset.value) ? el.dataset.value : 'units';
      return changed({ calc: false });
    case 'intel-opp-phase':
      // from Their army: their rules phase by phase (By phase, on the opponent's side)
      state.intelMode = 'phase';
      state.intelSide = other(state.mission?.me ?? 'A');
      window.scrollTo(0, 0);
      return changed({ calc: false });
    case 'intel-phase': {
      state.intelPhase = el.dataset.value;
      changed({ calc: false });
      // the chosen phase starts right under the strip
      const strip = document.getElementById('phase-strip');
      if (strip) {
        const top = strip.getBoundingClientRect().top + window.scrollY - (document.querySelector('header.top')?.offsetHeight ?? 53);
        if (window.scrollY > top) window.scrollTo(0, top);
      }
      return;
    }
    case 'target-this': {
      // the chosen unit becomes the target; the other army attacks
      state.side = other(el.dataset.side);
      const st = setup();
      st.targetKey = el.dataset.key;
      state.view = 'attack';
      window.scrollTo(0, 0);
      return changed();
    }
    case 'open-library':
      state.sheet = 'library';
      state.sheetArg = { side: el.dataset.side };
      if (state.gameLists) state.gameLists = { ...state.gameLists, sendMsg: null, sendName: null, error: null };
      return renderSheet();
    case 'lib-save': {
      const side = el.dataset.side;
      const army = state.armies[side];
      if (!army) return;
      const name = app.querySelector('input[data-input="lib-name"]')?.value?.trim() || army.faction;
      const existing = state.library.findIndex(l => l.name === name);
      const item = { id: Date.now(), name, faction: army.faction, text: state.texts[side], savedAt: Date.now() };
      if (existing >= 0) state.library[existing] = item; else state.library.unshift(item);
      persistLibrary();
      console.log(`[calc] list saved to library: ${name}`);
      return render();
    }
    case 'lib-load': {
      const l = state.library[Number(el.dataset.i)];
      if (!l) return;
      loadListInto(el.dataset.side, l.text);
      state.sheet = null;
      console.log(`[calc] library list "${l.name}" loaded into ${el.dataset.side}`);
      return changed();
    }
    case 'round-started-ok':
      state.roundStart = null;
      return render();
    case 'store-lists':
      fetchGameLists();
      return;
    case 'store-load': {
      const a = state.gameLists?.items?.[Number(el.dataset.i)];
      if (a) loadGameList(el.dataset.side, a.army_name);
      return;
    }
    case 'store-send':
      sendToGame(el.dataset.side);
      return;
    case 'lib-delete':
      state.library.splice(Number(el.dataset.i), 1);
      persistLibrary();
      return render();
    case 'open-threats':
      state.sheet = 'threats';
      startThreats(el.dataset.side, el.dataset.key);
      return renderSheet();
    case 'threat-pick': {
      const t = state.threats;
      if (!t) return;
      state.side = other(t.side);
      state.phase = el.dataset.phase;
      const st = setup();
      st.targetKey = t.key;
      st.attackers = [{ uid: uidSeq++, unitKey: el.dataset.atk, counts: {}, mods: {}, assumeSit: true }];
      state.view = 'attack';
      state.sheet = null;
      window.scrollTo(0, 0);
      return changed();
    }
    case 'open-grid':
      state.sheet = 'grid';
      startGrid();
      return renderSheet();
    case 'assume-me':
    case 'assume-opp': {
      const who = a === 'assume-me' ? 'me' : 'opp', v = el.dataset.value;
      if (!ASSUME_LEVELS.includes(v) || state.assume?.[who] === v) return;
      state.assume = { ...(state.assume ?? {}), [who]: v };
      state.assumeOpen = true;   // the control stays open through the re-draw
      persist();
      console.log(`[calc] assume: ${who === 'me' ? 'your' : 'their'} attacks -> ${v} (you are army ${meSide()})`);
      // everything worked out with the old assumption goes: the grid, the threats, the Board's odds and rules
      rulesMemo.clear();
      if (state.grid) { state.grid = null; if (state.sheet === 'grid') startGrid(); }
      if (state.threats && state.sheet === 'threats') startThreats(state.threats.side, state.threats.key);
      scheduleCalc();
      render();
      if (state.sheet) renderSheet();
      return;
    }
    case 'grid-metric':
      state.gridMetric = el.dataset.value;
      return renderSheet();
    case 'grid-phase':
      // the grid follows the calculator's phase: switching it here switches the Attack tab too
      if (state.phase === el.dataset.value) return;
      state.phase = el.dataset.value;
      persist();
      startGrid();
      return renderSheet();
    case 'grid-pick': {
      // open that matchup on the Attack tab (the grid can be opened from the Intel brief too):
      // this unit is the only attacker, the column unit the target, in the grid's phase
      if (state.grid) { state.side = state.grid.side; state.phase = state.grid.phase; }
      const ps = setup();
      ps.targetKey = el.dataset.def;
      // (assumeSit: the situation the grid assumed, so the Attack tab shows the cell's number; a situation chip ends it)
      ps.attackers = [{ uid: uidSeq++, unitKey: el.dataset.atk, counts: {}, mods: {}, assumeSit: true }];
      state.sheet = null;
      state.view = 'attack';
      console.log(`[calc] grid: open ${el.dataset.atk} -> ${el.dataset.def} (${state.phase})`);
      window.scrollTo(0, 0);
      return changed();
    }
    case 'share-link':
      makeShareLink(el.dataset.from === 'board' ? 'board' : 'attack');
      return;
    case 'share-link-copy': {
      const s = state.shareLink;
      if (!s?.url) return;
      const done = () => { s.copied = true; render(); if (state.sheet) renderSheet(); };
      (navigator.clipboard?.writeText(s.url) ?? Promise.reject(new Error('no clipboard'))).then(done).catch(() => {
        const inp = document.getElementById('share-link-url');
        inp?.select(); try { if (document.execCommand('copy')) done(); } catch { /* select it for the user */ }
      });
      return;
    }
    case 'share-link-send':
      navigator.share?.({ title: `Combat Calc: ${state.shareLink?.title ?? ''}`, url: state.shareLink?.url }).catch(() => {});
      return;
    case 'share-link-close':
      state.shareLink = null;
      render(); if (state.sheet) renderSheet();
      return;
    case 'shared-error-close':
      state.shareError = null;
      return render();
    case 'shared-keep':
      if (!state.viewing) return;
      if (!window.confirm('Keep a copy: these two lists become your armies A and B, and the shared plan is saved with them. Your saved lists, games and other plans stay.')) return;
      state.viewing = null;
      persistBoardNow();
      history.replaceState(null, '', location.pathname + location.search);
      console.log('[calc] shared link: kept a copy');
      return changed();
    case 'shared-close':
      state.viewing = null;
      history.replaceState(null, '', location.pathname + location.search);
      location.reload();
      return;
    case 'open-print':
      state.sheet = 'print';
      return renderSheet();
    case 'print-go': {
      // print only the sheet: a copy of it in #print-root (calc.css @media print hides everything else)
      let root = document.getElementById('print-root');
      if (!root) { root = document.createElement('div'); root.id = 'print-root'; document.body.appendChild(root); }
      root.innerHTML = printSheetHtml(printData());
      console.log('[calc] print: game-day sheet');
      window.print();
      return;
    }
    case 'open-gaps':
      state.sheet = 'gaps';
      runGaps(el.dataset.side === 'B' ? 'B' : 'A');
      return renderSheet();
    case 'open-saved':
      state.sheet = 'saved';
      state.savedNote = null;
      return renderSheet();
    case 'save-scenario': {
      const name = app.querySelector('input[data-input="save-name"]')?.value?.trim() || 'Scenario';
      state.saved.unshift({
        id: Date.now(), name, savedAt: Date.now(), sig: listsSignature(),
        side: state.side, phase: state.phase, setup: JSON.parse(JSON.stringify(s)),
        summary: state.result ? { meanKills: state.result.meanKills, pWipe: state.result.pWipe, meanWounds: state.result.meanWounds } : null,
      });
      state.saved = state.saved.slice(0, 50);
      persistSaved();
      state.savedNote = `Saved “${name}”.`;
      return render();
    }
    case 'load-scenario': {
      const sv = state.saved[Number(el.dataset.i)];
      if (!sv) return;
      state.side = sv.side;
      state.phase = sv.phase;
      const st = JSON.parse(JSON.stringify(sv.setup));
      for (const a of st.attackers ?? []) a.uid = uidSeq++;
      const atkKeys = new Set(atkArmy()?.units.map(u => u.key) ?? []);
      const defKeys = new Set(defArmy()?.units.map(u => u.key) ?? []);
      const before = (st.attackers ?? []).length;
      st.attackers = (st.attackers ?? []).filter(a => atkKeys.has(a.unitKey));
      const lostTarget = st.targetKey && !defKeys.has(st.targetKey);
      if (lostTarget) st.targetKey = null;
      state.setups[`${sv.side}:${sv.phase}`] = st;
      state.sheet = null;
      if (sv.sig !== listsSignature() && (lostTarget || st.attackers.length < before)) {
        console.warn('[calc] saved scenario made with other lists: some units are missing');
      }
      return changed();
    }
    case 'delete-scenario':
      state.saved.splice(Number(el.dataset.i), 1);
      persistSaved();
      return render();
    case 'open-chain':
      return openChain();
    case 'chain-gap':
      state.chain.gap = Math.max(1, Math.min(24, state.chain.gap + Number(el.dataset.delta)));
      runChain();
      return renderSheet();
    case 'chain-mod':
      state.chain.mod = Number(el.dataset.value);
      runChain();
      return renderSheet();
    case 'chain-reroll':
      state.chain.reroll = !state.chain.reroll;
      runChain();
      return renderSheet();
    case 'chain-back':
      state.chain.back = state.chain.back === false;
      runChain();
      return renderSheet();
    case 'chain-overwatch':
      state.chain.overwatch = !state.chain.overwatch;
      runChain();
      return renderSheet();
    case 'open-charge':
      state.sheet = 'charge';
      return renderSheet();
    case 'charge-gap':
      state.charge.gap = Math.max(2.5, Math.min(24, state.charge.gap + Number(el.dataset.delta)));
      persist();
      return renderSheet();
    case 'charge-mod':
      state.charge.mod = Number(el.dataset.value);
      persist();
      return renderSheet();
    case 'charge-reroll':
      state.charge.reroll = !state.charge.reroll;
      persist();
      return renderSheet();
    case 'add': {
      s.attackers.push({ uid: uidSeq++, unitKey: el.dataset.key, counts: {}, mods: {} });
      state.sheet = null;
      return changed();
    }
    case 'remove':
      s.attackers = s.attackers.filter(x => String(x.uid) !== el.dataset.uid);
      return changed();
    case 'move-up': {
      const i = s.attackers.findIndex(x => String(x.uid) === el.dataset.uid);
      if (i > 0) [s.attackers[i - 1], s.attackers[i]] = [s.attackers[i], s.attackers[i - 1]];
      return changed();
    }
    case 'count': {
      const e = findEntry(el.dataset.uid);
      if (!e || !applyCount(e, targetInfo(), el.dataset.row, Number(el.dataset.delta))) return;
      console.log(`[calc] weapon count ${el.dataset.row} ${Number(el.dataset.delta) > 0 ? '+' : '-'}1 on ${e.unitKey}: now ${e.counts?.[el.dataset.row]} (models in range ${e.inRange ?? 'all'})`);
      return changed();
    }
    case 'count-auto': {
      const e = findEntry(el.dataset.uid);
      if (!e) return;
      e.counts = {};
      delete e.countsFor;
      return changed();
    }
    case 'arule': {
      const e = findEntry(el.dataset.uid);
      if (!e || !toggleAttackerRule(e, el.dataset.id)) return;
      return changed();
    }
    case 'shooting-type': {
      const e = findEntry(el.closest('[data-uid]')?.dataset.uid);
      if (!e) return;
      e.mods ??= {};
      e.mods.shootingType = el.dataset.value;
      e.mods.engaged = el.dataset.value === 'cq';         // 10.06 / 17.03: its close-quarters weapons have no -1 against the unit it is engaged with
      if (el.dataset.value !== 'cq') e.mods.engagedOther = false;
      if (el.dataset.value !== 'normal') { e.mods.stationary = false; e.mods.heavyOk = false; }
      return changed();
    }
    case 'cq-target': {
      // (10.06) an engaged MONSTER / VEHICLE may shoot a unit it is not engaged with: -1 to hit with every weapon then
      const e = findEntry(el.closest('[data-uid]')?.dataset.uid);
      if (!e) return;
      e.mods ??= {};
      e.mods.engagedOther = el.dataset.value === 'other';
      return changed();
    }
    case 'doctrine': {
      const e = findEntry(el.dataset.uid);
      if (!e) return;
      e.mods ??= {};
      e.mods.doctrine = e.mods.doctrine === el.dataset.value ? '' : el.dataset.value;
      return changed();
    }
    case 'distance': {
      const e = findEntry(el.dataset.uid);
      if (!e) return;
      e.mods ??= {};
      const d = Number(el.dataset.delta);
      e.mods.distance = e.mods.distance == null ? (d > 0 ? 6 : null) : Math.max(1, Math.min(48, e.mods.distance + d));
      return changed();
    }
    case 'amod-toggle': {
      const e = findEntry(el.dataset.uid);
      if (!e) return;
      e.mods ??= {};
      e.mods[el.dataset.key] = !e.mods[el.dataset.key];
      if (e.assumeSit) { delete e.assumeSit; console.log('[calc] a situation set by hand: the assumed situation (from the grid) is off'); }
      return changed();
    }
    case 'assume-sit-off': {
      const e = findEntry(el.dataset.uid);
      if (!e?.assumeSit) return;
      delete e.assumeSit;
      console.log(`[calc] assumed situation off for ${e.unitKey}: the situation chips decide`);
      return changed();
    }
    case 'mod': {
      const v = coerce(el.dataset.value);
      if (el.dataset.scope === 'def') s.defManual[el.dataset.key] = v;
      else {
        const e = findEntry(el.dataset.uid);
        if (!e) return;
        e.mods ??= {};
        e.mods[el.dataset.key] = v;
        e.openMods = true;
      }
      return changed();
    }
    case 'defmod-toggle':
      s.defManual[el.dataset.key] = !s.defManual[el.dataset.key];
      return changed();
    case 'rule': {
      if (!toggleDefRule(s, targetInfo(), el.dataset.id)) return;
      return changed();
    }
    default:
  }
});

// sheet lives outside #app's main but inside it in the DOM; chart-mode buttons
document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-action="chart-mode"]');
  if (!el) return;
  state.chartMode = el.dataset.value;
  state.selBar = null;
  renderSheet();
});

app.addEventListener('change', (ev) => {
  const el = ev.target;
  if (el.dataset?.input === 'backup-file') {
    const file = el.files?.[0];
    if (!file) return;
    file.text().then((txt) => { let b = null; try { b = JSON.parse(txt); } catch { /* not JSON */ } restoreBackup(b, `“${file.name}”`); });
    el.value = '';
    return;
  }
  const evr = eventChange(el);      // 'quiet': the card has already updated itself in place (a result typed in)
  if (evr) return el.dataset.input === 'event-name' || evr === 'quiet' ? undefined : changed({ calc: false });
  if (boardChange(el)) return changed({ calc: false });
  const mc = missionChange(el);
  if (mc === 'quiet') return persist();
  if (mc) return changed({ calc: false });
  if (el.dataset.input === 'chain-charger') {
    state.chain.chargerKey = el.value;
    runChain();
    return renderSheet();
  }
  if (el.dataset.input === 'attach') {
    applyAttach(el.dataset.side, Number(el.dataset.char), el.value === '' ? null : Number(el.value));
    return changed();
  }
  if (el.dataset.input === 'target') {
    const s = setup();
    s.targetKey = el.value || null;
    state.selBar = null;
    changed();
  }
});
app.addEventListener('input', (ev) => {
  const el = ev.target;
  if (boardNoteInput(el)) return;   // a Board note: kept as it is typed
  if (el.dataset.input === 'mission-score') { missionChange(el); return; }
  if (el.dataset.input === 'text') { state.texts[el.dataset.side] = el.value; persist(); }
  if (el.dataset.input === 'game-name') { state.gameName = el.value; persist(); return; }
  if (el.dataset.input === 'new-game-name') { state.newGameName = el.value; return; }
  if (packInput(el)) return;
  if (el.dataset.input === 'intel-search') {
    state.intelQuery = el.value;
    const list = document.getElementById('intel-list');
    if (list) list.innerHTML = intelList(intelSide());
  }
});
app.addEventListener('toggle', (ev) => {
  const el = ev.target;
  if (el.dataset?.details === 'casualties') state.openCasualties = el.open;
  if (el.dataset?.details === 'backup') state.openBackup = el.open;
  if (el.dataset?.details === 'event' && state.event) state.event.open = el.open;
  if (el.dataset?.details?.startsWith('brief-')) (state.briefOpen ??= {})[el.dataset.details.slice(6)] = el.open;
  if (el.dataset?.details === 'board-tray' && state.board) state.board.trayClosed = !el.open;
  // the selected unit's panel on the Board: each section stays open / shut through re-draws
  if (el.dataset?.details === 'board-fold') setBoardFold(el.dataset.key, el.open);
  // Mission tab panels stay open while their buttons re-draw the page
  if (el.dataset?.details === 'games') state.openGames = el.open;
  if (el.dataset?.details === 'games-play') state.openGamesPlay = el.open;
  if (el.dataset?.details?.startsWith('mission-') && state.mission) (state.mission.open ??= {})[el.dataset.details] = el.open;
  if (el.dataset?.details === 'mods') {
    const e = findEntry(el.dataset.uid);
    if (e) { e.openMods = el.open; persist(); }
  }
}, true);

// ---------------------------------------------------------------------------
// Boot

let freshDevice = false;
try { freshDevice = localStorage.getItem(LS_KEY) == null; } catch { /* private mode */ }
restore();
restoreSaved();
restoreLibrary();
restoreGames();
initBoard({
  state, esc, seg, chip, signature: listsSignature, wide, pairWipe, registerHost, branchWins, branchStats, forecastBranches,
  // the mission set-up is locked while a game is on the tracker
  gameInProgress: () => missionInProgress(), gameRound: () => missionState().game.round, gameScore: () => missionScore(),
  // the Board's live table follows the tracker (round, turn, phase, hands) and reads the unit-vs-unit odds
  // the Coach card's 📈 From here tab on Play: the forecast from the tracker as it stands
  fromHere: () => heroHtml(),
  gameNow: () => missionNow(), pairTable: () => pairTable(), pairsComplete: () => pairsComplete(), moveForecasts: (base, variants, opts) => moveForecasts(base, variants, opts), stratOdds: (jobs) => stratOdds(jobs), coachPlan: (c) => coachRun(c),
  // models left (the game on the tracker): the board draws the models that are left and edits the same record
  groupsLeft: (side, cu, round, log) => groupsLeft(side, cu, round, log), gameForLog: (rec) => gameForRecord(state.games, rec), lossSteppers: (side, cu, opt) => lossSteppers(side, cu, opt),
  // the board's tablet / phone layout follows its own breakpoint (a portrait tablet is under 900 px wide)
  rerender: () => { if (state.view === 'board' || state.view === 'table') render(); },
  // one army's list (for "use my deployment against another opponent")
  shareLinkHtml, sideSig, listName: (X) => listLabel(X), me: () => (practiceSide() ? other(practiceSide()) : state.mission?.me ?? 'A'),
  // the matchup card's odds (shoot / fight / shoot, charge and fight), worked out off the page's thread
  boardMatchup: (spec) => boardMatchup(spec), matchupKey: (spec) => matchupKey(spec),
  boardRules: (spec) => boardRules(spec), assumeHtml: (id) => assumeHtml(id), assumeLevel: (side) => assumeOf(state.armies[side]), assumeName: (side) => ASSUME_NAMES[assumeOf(state.armies[side])] ?? '', assumeSig: () => assumeSig(), boardRuleToggle: (spec, ph, atk, id) => boardRuleToggle(spec, ph, atk, id), boardSitToggle: (spec, ph, atk, key) => boardSitToggle(spec, ph, atk, key),
  boardDefRuleToggle: (spec, ph, id) => boardDefRuleToggle(spec, ph, id), boardStratHints: (spec) => boardStratHints(spec),
  boardWeapons: (spec) => boardWeapons(spec), boardCount: (spec, phase, row, delta, atk) => boardCount(spec, phase, row, delta, atk), boardCountsAuto: (spec, phase, atk) => boardCountsAuto(spec, phase, atk),
  // "Shoot / Fight ->" from the board: that unit attacks that target, with the measured gap
  // cover / inRange (shooting): from the board's 11e line of sight — inRange = models that can see and reach
  // attackers (several units into one target): [{ attacker, distance, halfRange, cover, inRange, reach, chargeGap }];
  // charger: the one that charges in "Shoot, charge and fight"
  openAttack({ side, phase, attacker, target, distance, halfRange, cover, inRange, reach, chain, chargeGap, round, attackers, charger }) {
    state.atkRound = round ?? null;   // models left as of the Board turn it came from
    state.side = side;
    state.phase = phase;
    const list = attackers ?? [{ attacker, distance, halfRange, cover, inRange, reach, chargeGap }];
    const st = setup();
    st.targetKey = target;
    const entryFor = (a) => {
      const mods = { distance: a.distance, halfRange: a.halfRange };
      let e = st.attackers.find(x => x.unitKey === a.attacker);
      if (e) e.mods = { ...(e.mods ?? {}), ...mods };
      else e = { uid: uidSeq++, unitKey: a.attacker, counts: {}, mods };
      if (phase === 'shooting' && a.cover !== undefined) { e.inRange = a.inRange ?? null; e.inRangeBy = a.reach ?? null; }
      return e;
    };
    if (list.length === 1) {
      // one unit: it joins the attackers already set against this target, or replaces them
      const e = entryFor(list[0]);
      if (!st.attackers.includes(e)) st.attackers = [e];
    } else st.attackers = list.map(entryFor);
    if (phase === 'shooting') {
      const cv = boardCover(list);
      if (cv.all !== undefined) st.defManual = { ...(st.defManual ?? {}), cover: cv.all };
      for (const e of st.attackers) { if (cv.each && e.unitKey in cv.each) e.cover = cv.each[e.unitKey]; else if (list.some(a => a.attacker === e.unitKey)) delete e.cover; }
    }
    // weapon counts set on the Board for this matchup: now the Attack tab's (and the Board reads them from there)
    const phs = chain ? ['shooting', 'fight'] : [phase];
    for (const a of list) for (const ph of phs) {
      const k = boardCountKey(side, ph, a.attacker, target), bc = state.boardCounts[k];
      if (!bc) continue;
      const pst = state.setups[`${side}:${ph}`] ??= { targetKey: target, attackers: [], ruleOverrides: {}, defManual: {} };
      let pe = pst.attackers.find(x => x.unitKey === a.attacker);
      if (!pe) { pe = { uid: uidSeq++, unitKey: a.attacker, counts: {}, mods: { distance: a.distance, halfRange: a.halfRange } }; if (ph !== phase) { pst.targetKey = target; pst.attackers = [pe]; } }
      if (bc.auto) { pe.counts = {}; delete pe.countsFor; } else if (bc.counts) { pe.counts = { ...bc.counts }; pe.countsFor = target; }
      if (bc.rules) pe.ruleOverrides = { ...(pe.ruleOverrides ?? {}), ...bc.rules };
      if (bc.mods) pe.mods = { ...(pe.mods ?? {}), ...bc.mods };
      delete state.boardCounts[k];
    }
    for (const ph of phs) {
      const k = boardDefKey(side, ph, target), bd = state.boardCounts[k];
      if (!bd?.drules) continue;
      const pst = state.setups[`${side}:${ph}`] ??= { targetKey: target, attackers: [], ruleOverrides: {}, defManual: {} };
      pst.ruleOverrides = { ...(pst.ruleOverrides ?? {}), ...bd.drules };
      delete state.boardCounts[k];
    }
    state.view = 'attack';
    window.scrollTo(0, 0);
    const ch = list.find(a => a.attacker === (charger ?? attacker)) ?? list[0];
    if (chain) setTimeout(() => openChain({ chargerKey: ch.attacker, gap: ch.chargeGap ?? ch.distance }), 0);
    console.log(`[calc] board -> calculator: ${list.map(a => `${a.attacker} (${a.distance}"${a.cover !== undefined ? `, cover ${a.cover}, models seeing ${a.inRange ?? 'all'}` : ''})`).join(' + ')} ${phase} into ${target}${chain ? `, ${ch.attacker} charges` : ''}`);
  },
});
initMission({ state, esc, seg, chip, pairOdds, assumeSig: () => assumeSig(), wide, gamesCard, autoSave, oddsIn: () => boardOddsIn(), plannedVp: () => (state.view === 'table' ? boardPlannedVp() : null) });
// casualties set on the Attack tab before models left were kept per attack set-up: carry them into the game's
// record once, from the start of the battle (round 0); the old setting stays where it was, unused
for (const [k, st] of Object.entries(state.setups ?? {})) {
  const defSide = other(k.split(':')[0]), g = state.mission?.game;
  if (!g || !st?.defOverrides || !state.armies[defSide]) continue;
  const log = (g.lossLog ??= { A: {}, B: {} });
  for (const [tk, ovr] of Object.entries(st.defOverrides)) {
    const cu = state.armies[defSide].units.find(u => u.key === tk);
    if (!cu || !ovr || !Object.keys(ovr).length || log[defSide]?.[tk]) continue;
    const U = ((log[defSide] ??= {})[tk] = {});
    for (const gr of profileFor(cu, state.armies[defSide]).groups) {
      const o = ovr[gr.key];
      if (!o) continue;
      const e = {};
      if (o.count != null && o.count < gr.count) e.lost = gr.count - o.count;
      if (o.woundsLeftFirst != null && o.woundsLeftFirst < gr.W) e.wl = o.woundsLeftFirst;
      if (Object.keys(e).length) U[gr.key] = { 0: e };
    }
    console.log(`[calc] casualties on ${defSide} ${tk} carried into the game's models left (from round 0)`);
  }
}
initPacks({ state, esc, renderSheet: () => renderSheet(), loadListInto, changed: () => changed() });
initEvent({ state, esc, seg, loadList: loadListInto, persistLibrary, sideSig, newGame: missionNewGame, gameInProgress: missionInProgress, gameScore: missionScore });
initBrief({ state, esc, wide, sheetOf, tableMode });
// a share link (#s=...): view it read-only, over this device's own state (nothing is saved while viewing)
const shareCode = location.hash.startsWith(SHARE_PREFIX) ? location.hash.slice(SHARE_PREFIX.length) : null;
if (shareCode) state.viewing = { loading: true };
window.addEventListener('hashchange', () => { if (location.hash.startsWith(SHARE_PREFIX)) location.reload(); });
// a fresh device (no calc state saved yet) starts with the default list as the attacker (army A); a list
// cleared by hand or by "New game" stays cleared
if (!shareCode && freshDevice && !state.texts.A.trim()) {
  state.texts.A = DEFAULT_ATTACKER_LIST;
  state.attach.A = null;
  console.log('[calc] attacker slot empty: loaded the default list (Adeptus Custodes – A)');
}
parseArmy('A');
parseArmy('B');
// step 1 (Game) when nothing is loaded and there are saved games to pick from; otherwise where you were
if (!(state.armies.A && state.armies.B) && state.view !== 'game') state.view = !state.armies.A && !state.armies.B && state.games.length ? 'game' : 'armies';
render();
scheduleCalc();
if (shareCode) openShared(shareCode);

// ask the browser not to clear the saved lists and plans when the device runs low on space
if (navigator.storage?.persist && (state.armies.A || state.armies.B)) {
  navigator.storage.persisted().then(p => p || navigator.storage.persist()).then((p) => { state.persisted = !!p; console.log(`[calc] storage persistent: ${!!p}`); }).catch(() => {});
}

// A new version: the page still runs the version it was loaded with. If it has not been touched yet it reloads into
// the new one at once, else it offers to (lists and plans are saved either way).
let touched = false;
for (const t of ['pointerdown', 'keydown', 'input']) window.addEventListener(t, () => { touched = true; }, { once: true, capture: true });
function newVersion(why) {
  if (document.getElementById('update-banner')) return;
  if (!touched) { console.log(`[calc] new version (${why}): reloading into it`); location.reload(); return; }
  const bar = document.createElement('div');
  bar.id = 'update-banner';
  bar.className = 'update-banner';
  bar.innerHTML = '<span class="grow">A new version of the app is ready.</span><button class="btn primary" id="update-reload">Reload</button>';
  document.body.appendChild(bar);
  bar.querySelector('#update-reload').addEventListener('click', () => location.reload());
  console.log(`[calc] new version available (${why})`);
}
// A module of this version is gone from the server (a lazily loaded chunk - AR, the 3D board - on a page left open
// across a deploy): the bundler's import fails with vite:preloadError. Handled like a new version (the import then
// resolves to undefined; the callers check for that and stop quietly).
window.addEventListener('vite:preloadError', (ev) => {
  ev.preventDefault();
  console.warn('[calc] a module of this version could not load (a newer release replaced it)', ev.payload);
  newVersion('a module of this version is gone');
});
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
    // check for a new version whenever the app comes back to the foreground
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch(err => console.warn('[calc] service worker not registered', err));
  // a new version took over (sw.js: its whole set of files is ready)
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return;
    newVersion('a new service worker took over');
  });
}

// Text shared to the installed app (manifest share_target: Claude's answer, "Share" in the Claude app): onto the
// Board's live table, drawn like a pasted plan. The address is cleaned so a reload does not take it again.
{
  const q = new URLSearchParams(location.search), shared = [q.get('share_text'), q.get('share_title'), q.get('share_url')].filter(Boolean).join('\n').trim();
  if (shared) {
    history.replaceState(null, '', location.pathname);
    console.log(`[calc] text shared to the app: ${shared.length} characters`);
    if (state.armies.A && state.armies.B && boardSharedText(shared)) { state.view = 'table'; render(); if (boardTakeShared()) render(); }
    else if (state.armies.A && state.armies.B) { state.view = 'board'; render(); }
  }
}

// Test / debugging access to the calc's own modules: `await window.__calc.mod('sight')` is the module the page itself
// runs (the same instance its own imports use; the app is bundled since Phase 0 S7, so the modules have no URL of
// their own any more). Tests use this instead of importing modules by URL (.llm/phase0-workspace-design.md §5.4).
// Explicit map: a bundler only keeps modules it can see imported.
const MODS = {
  adapter: () => import('./adapter.mjs'),
  backup: () => import('./backup.mjs'),
  board: () => import('@w40k/geometry/board'),
  boardview: () => import('./boardview.mjs'),
  choose: () => import('./choose.mjs'),
  coach: () => import('./coach.mjs'),
  engine: () => import('./engine.mjs'),
  forecast: () => import('./forecast.mjs'),
  missionview: () => import('./missionview.mjs'),
  nextturn: () => import('./nextturn.mjs'),
  photo: () => import('./photo.mjs'),
  planeval: () => import('./planeval.mjs'),
  sight: () => import('./sight.mjs'),
  // the builder's dataset store as this page loaded it (one instance, the calc's data refresh applied: the e2e checks it)
  store: () => import('@w40k/builder-core/store'),
  'terrain-11e': () => import('@w40k/data/terrain-11e'),
};
function calcMod(name) {
  const load = MODS[name];
  if (!load) return Promise.reject(new Error(`__calc.mod: no module "${name}" (known: ${Object.keys(MODS).join(', ')})`));
  return load();
}

// test / debugging hook
window.__calc = { state, gameParts, scenario, runCalc, defaultScenario, atkArmy, defArmy, board: _boardDebug, mission: _missionDebug, event: _eventDebug, losses: (side, key, round) => lossesOf(side, key, round), mod: calcMod };
