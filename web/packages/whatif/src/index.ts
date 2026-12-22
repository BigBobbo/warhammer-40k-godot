// @w40k/whatif: the what-if UI (plan §4 Phase 4.3).
export { mount } from './controller.ts';
export type { MountOptions, PolicyOption, WhatIfHandle } from './controller.ts';
export { adaptReport, margins, luckSummary } from './adapt.ts';
export type { LuckSummary } from './adapt.ts';
export { loadRootFile, browserGunzip } from './load.ts';
export type { LoadedRoot, Gunzip } from './load.ts';
export type { WhatIfView, OptionRow, Diff, Range, UnitRisk } from './adapt.ts';
export { describeAction, stateAfter, legalIn, whereOf, nextOptionId, defaultLabel, BASELINE } from './options.ts';
export type { Legal, Replayed } from './options.ts';
export { stateSource, recordedSource, recordGame } from './sources.ts';
export type { RootSource, TimelinePoint, RecordedGame } from './sources.ts';
export { saveSession, loadSession, STORAGE_KEY, saveLoadedFile, loadLoadedFile, ROOT_KEY } from './session.ts';
export type { WhatIfSession, RunSettings, StorageLike, LoadedFile } from './session.ts';
export { esc, luckHtml, statsHtml, histogramHtml, optionsHtml, runHtml, sourceHtml, errorsHtml } from './render.ts';
export { calcTableToState, calcTableSource, longAxisTurn } from './calc-table.ts';
export type { CalcLiveTable, CalcLiveSide, CalcToken, CalcTokenModel, CalcTableDeps, CalcTableResult } from './calc-table.ts';
