# Web deviations from Godot

Where the web port cannot do what Godot does (a browser has no file system, no
`user://`, no windowed tool), the mapping used instead. One entry per feature:
what Godot does, what the web does, and why. Gameplay rules are never listed
here: a rules difference is a Godot defect (`.llm/godot-defects-copied.md`) or a bug.

## AI test cases ("Good call" / "Bad call" on the K card) — AI4

| | Godot (`AISuggestionTestCases.save_case`) | Web (`@w40k/board/ai-test-cases` + `storage.ts`) |
|---|---|---|
| Files | `<id>.w40ksave` (SaveLoadManager / StateSerializer), `<id>.meta` (`_create_save_metadata`), `<id>.json` (`wh40k_ai_test_case`) | The same three files, same names and formats: `serializeGameState` (gzip + base64 past 50 KB, via the browser's `CompressionStream`), the `.meta` sidecar (incl. the SAVE-11 preview), the case JSON (keys sorted, `"  "` indent) |
| Where | `user://ai_test_cases/` (a folder on disk) | IndexedDB database `w40k-ai-test-cases`, store `files`, one record `{name, text, savedAt}` per file, keyed `ai_test_cases/<file name>` |
| Path shown in ReviewStatus | the globalized disk path of the `.json` | `indexeddb://ai_test_cases/<id>.json` |
| Getting a case into the repo | copy the pair from `user://ai_test_cases/` into `40k/tests/ai_cases/` | the card's **⬇ Download case files** button (after a save) downloads the three files; copy them into `40k/tests/ai_cases/` |
| Re-checking | `bash 40k/tests/run_ai_test_cases.sh` | the same script on the downloaded files: Godot loads a web-written `.w40ksave` (checked 2026-12-24: a web good case PASS, the matching bad case FAIL, the AI repeating the call). `checkCase` (the TS port of `check_case`) judges a decision in Node |
| Toast | ToastManager "AI test case saved (good call)" | no toast system on the board: the card's ReviewStatus line (green / red) only; the `Main: AI test case save (...)` log line is kept |

Why: a browser page cannot write files; IndexedDB keeps the case across reloads
like `user://`, and the files stay byte-compatible so the Godot runner checks them.
