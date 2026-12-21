// FactionStratagemLoaderData.parse_csv_file (40k/autoloads/FactionStratagemLoader.gd)
// over the file's text: Wahapedia/40kdc pipe-delimited CSV. No quoting: every
// line is split on the delimiter as is.
//
// Godot details kept:
//   - lines come from FileAccess.get_line() (every "\r" dropped, "\0" ends a line);
//   - a leading BOM on the header line is removed;
//   - trailing headers that strip to "" are dropped; other headers are
//     strip_edges()d, values are NOT;
//   - lines that strip to "" are skipped;
//   - a row maps min(headers, values) fields, in header order (a short row
//     simply lacks the last keys; extra values are ignored).
import { fileLines, stripEdges } from './godot-string.ts';

export type CsvRow = { [header: string]: string };

export function parseCsvText(text: string, delimiter = '|'): CsvRow[] {
  const lines = fileLines(text);
  let header = lines.length ? lines[0] : '';
  if (header.length > 0 && header.charCodeAt(0) === 0xfeff) header = header.slice(1);
  const headers = header.split(delimiter);
  while (headers.length > 0 && stripEdges(headers[headers.length - 1]) === '') headers.pop();
  const out: CsvRow[] = [];
  for (let li = 1; li < lines.length; li++) {
    const line = lines[li];
    if (stripEdges(line) === '') continue;
    const values = line.split(delimiter);
    const row: CsvRow = {};
    const n = Math.min(headers.length, values.length);
    for (let i = 0; i < n; i++) row[stripEdges(headers[i])] = values[i];
    out.push(row);
  }
  return out;
}
