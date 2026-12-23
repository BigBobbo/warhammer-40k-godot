#!/usr/bin/env python3
"""Regenerate src/ai-glossary-data.ts from Godot's 40k/scripts/AIReasoningGlossary.gd (TERMS, CONTEXT_LABELS).
Run from the repository root: python3 web/packages/board/scripts/gen-ai-glossary.py"""
import json, re

src = open('40k/scripts/AIReasoningGlossary.gd').read()
start = src.index('const TERMS := {')
end = src.index('\n}\n', start)
terms = []
for line in src[start + len('const TERMS := {'):end].split('\n'):
    l = line.strip()
    if not l or l.startswith('#'):
        continue
    m = re.match(r'^"([^"]+)":\s*(\{.*\}),?\s*(#.*)?$', l)
    if not m:
        raise SystemExit('unparsed TERMS line: ' + l)
    terms.append((m.group(1), json.loads(m.group(2))))
cs = src.index('const CONTEXT_LABELS := {')
ce = src.index('\n}\n', cs)
ctx = {}
for line in src[cs + len('const CONTEXT_LABELS := {'):ce].split('\n'):
    l = line.strip().rstrip(',')
    if not l or l.startswith('#'):
        continue
    k, v = l.split(':', 1)
    ctx[json.loads(k)] = json.loads(v.strip())
out = [
    "// GENERATED from 40k/scripts/AIReasoningGlossary.gd (TERMS, CONTEXT_LABELS) — the K suggestion breakdown's plain-English",
    "// names for decision-record values. Regenerate rather than edit (scripts/gen-ai-glossary.py).",
    "",
    "export interface GlossaryTerm {", "  label?: string;", "  help?: string;", "  fmt?: string;", "  sum?: boolean;", "  good?: string;", "  hidden?: boolean;", "}", "",
    "/** AIReasoningGlossary.TERMS, in Godot's order (the reading order of the summary facts). */",
    "export const TERMS: ReadonlyArray<readonly [string, GlossaryTerm]> = [",
]
out += [f"  [{json.dumps(k)}, {json.dumps(d, ensure_ascii=False)}]," for k, d in terms]
out += ["];", "", "/** AIReasoningGlossary.CONTEXT_LABELS */", "export const CONTEXT_LABELS: ReadonlyArray<readonly [string, string]> = ["]
out += [f"  [{json.dumps(k)}, {json.dumps(v, ensure_ascii=False)}]," for k, v in ctx.items()]
out += ["];"]
open('web/packages/board/src/ai-glossary-data.ts', 'w').write('\n'.join(out) + '\n')
print(f'{len(terms)} terms, {len(ctx)} context labels')
