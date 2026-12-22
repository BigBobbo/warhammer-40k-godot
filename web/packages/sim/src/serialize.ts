// Reports are plain JSON already (no bigint, no class instances). These
// helpers pin the format on the way out and check it on the way in, so a
// saved report (or one posted from a worker / server) is recognised.

import { REPORT_FORMAT } from './api.ts';
import type { BranchReport, PlayOutReport } from './api.ts';

export type Report = PlayOutReport | BranchReport;

/** Stable JSON text of a report (key order as built; no floats are re-rounded). */
export function serializeReport(report: Report, space?: number): string {
  return JSON.stringify(report, null, space);
}

export function parseReport(text: string): Report {
  const r = JSON.parse(text) as { format?: unknown; kind?: unknown };
  if (r === null || typeof r !== 'object') throw new Error('not a sim report');
  if (r.format !== REPORT_FORMAT) throw new Error(`unsupported sim report format ${String(r.format)} (expected ${REPORT_FORMAT})`);
  if (r.kind !== 'playout' && r.kind !== 'branch') throw new Error(`unknown sim report kind ${String(r.kind)}`);
  return r as Report;
}

/** A report without per-play-out results (what a UI keeps / sends when it only needs the summaries). */
export function stripResults<R extends Report>(report: R): R {
  const drop = <T extends { results?: unknown }>(x: T): T => {
    const copy = { ...x };
    delete copy.results;
    return copy;
  };
  if (report.kind === 'playout') return drop(report) as R;
  return { ...report, options: report.options.map(drop) } as R;
}
