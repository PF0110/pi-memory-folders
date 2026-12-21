# pi-memory-folders

**0 tools · 0 subprocesses · 0 auto-writes — a compact memory menu; the model chooses what to read.**

English | [简体中文](README.zh-CN.md)

Workspace memory for Pi: one `pi-memory/` folder per directory level, one markdown file per memory. The system prompt carries a compact **menu** — the full index for small sets, or a pointer plus a generated index file for large sets — and a short `Focus:` line naming the files whose text overlaps the current request. The model decides what to read (FreeHand-style: the harness decides the least); bodies stay on disk until the model opens them. No tools, no subprocesses, no automatic memory writes; a collapsible "memory loaded" entry appears at session start, plus a `/memory` preview.

## Why pi-memory-folders

|                  | pi-memory-folders                          | @aoshizuku/pi-memory               | pi-memory-forge         | jayzeng/pi-memory         |
| ---------------- | ------------------------------------------ | ---------------------------------- | ----------------------- | ------------------------- |
| Context per turn | small: full menu; large: ~30-token pointer | ~290 resident; ~730 for 30 entries | up to 200 lines / 25 KB | up to 16K chars + 7 tools |
| Model tools      | **0**                                      | 0                                  | 0                       | 7                         |
| Selection        | model reads the menu + name-only focus     | model reads the index              | model reads files       | injected + tools          |
| Bodies           | read on demand                             | read on demand                     | read on demand          | injected                  |

## Where files live

Discovered level by level, like Pi loads `AGENTS.md`:

1. Global: `~/.pi/agent/pi-memory/` (or `$PI_CODING_AGENT_DIR/pi-memory/`)
2. `pi-memory/` in the current working directory
3. `pi-memory/` in each parent directory, up to the drive root

Global comes first, then parents from root to cwd, the project last.

## What a memory looks like

One markdown file is one memory; the first lines are the summary:

```text
---
name: use pnpm
description: This project uses pnpm, not npm; read when choosing a package manager
---
Any details you want.
```

- `description` is the menu text (truncated to 80 characters). Write it as **topic + trigger words/synonyms + when to read** — it is what the model reads to choose. Example: `缓存 key 前缀与 TTL；排查缓存、过期、清理时读`.
- Files without frontmatter still show up: the filename and the first body line become the summary.
- Empty files are listed too, marked `(empty)`.

## What the model sees

**Small sets (≤12 memories):** a `<memory>` block with the instruction and the full menu, one line per memory:

```
- use pnpm — This project uses pnpm, not npm (pnpm.md)
```

**Larger sets (>12 memories):** the instruction plus a pointer:

```
Memory: 137 files. Index: ~/.pi/agent/cache/pi-memory/<id>.md. Read when relevant; write pi-memory/<name>.md (name/description).
```

The full index is a derived cache file under the agent directory (grouped, capped at 150 lines / 12 KB) that the model can read on demand. A truncated list ends with a `list truncated` marker naming the full count.

When the current prompt overlaps memory text, a separate name-only line helps the model look at the right candidates first:

```
Focus: build.md, deploy.md
```

The focus line lists up to six file names (never descriptions), so it costs roughly 10 tokens. Ranking is local and deterministic: bilingual synonym concepts, IDF weighting, and terms derived from the name, description, filename, and the body prefix the scanner already read. No relevance score is written into the menu, no bodies are injected, and no extra file I/O is done for Focus. The index is rescanned every agent run: edits and deletions appear on the next turn.

**Wrong-path reads.** Models sometimes aim a read next to the index file (`~/.pi/agent/cache/pi-memory/<name>.md`), where no memory exists, and lose a round trip to the error. When such a path names exactly one memory file, the extension redirects the read to that memory and prefixes the result with `[pi-memory] actual file: <real path>` so the next call goes to the right place. Writes and edits through the `write`/`edit` tools into the index cache are refused, and the reason names the real memory path. Only non-existent paths inside the index cache folder are affected; existing files, ambiguous names and other folders are untouched. This costs nothing in the system prompt — the note appears only in the redirected result.

## What you see at session start

When a new session starts, a collapsed entry is added to the chat: `pi-memory · 3 files (project · Ctrl+O to expand)`. Press `Ctrl+O` to expand it and see each file's path and summary. The entry is display-only and is never sent to the model — zero LLM context; `resume` / `fork` / `reload` do not add duplicates. Use `/memory` any time to preview the menu.

The startup banner's `[Context]` section lists only Pi's core context files (`AGENTS.md` and friends); `pi-memory/` never appears there — that is Pi's display rule. The session-start entry is the equivalent visibility.

## `/memory` command

`/memory` previews exactly what the model sees in its `<memory>` menu (display-only, never sent to the model). `/memory list` lists the memory files discovered for the session. Both append display-only warnings: `Missing frontmatter` and `Weak description` (short or generic descriptions that are unlikely to retrieve well).

## Creating and writing

- Nothing is created automatically at session start; when the model actually needs to remember something, it writes `pi-memory/<name>.md` with the built-in `write` tool (`write` creates the folder).
- Writes and edits to `pi-memory/*.md` through the `write`/`edit` tools are checked: non-empty frontmatter `name` and `description` are required. A missing, empty, or block-style field is refused, and the reason shows the frontmatter template so the model can retry. If an edit cannot be simulated against the current file (for example `oldText` is missing, ambiguous, overlapping, or unchanged), it is refused as well and the model is told to re-read the file and retry, so the frontmatter check cannot be skipped. Existing files without those fields still use the filename/first body line fallbacks, and `/memory` lists them under `Missing frontmatter` (and short/generic descriptions under `Weak description`).
- The extension itself never writes memory files; it only reads. The derived index cache under `~/.pi/agent/cache/pi-memory/` is the only file it maintains.
- By default memories go to the **current working directory's** `pi-memory/`; only when you explicitly ask for a memory shared across projects does the model write to `~/.pi/agent/pi-memory/`.
- Parent-level `pi-memory/` folders are discovered and listed but never written to by default.
- With no memories yet, the hint tells the model the format and location.

## Context cost

| Scenario      | Per-turn memory tokens                              |
| ------------- | --------------------------------------------------- |
| ≤12 memories  | ~22 token instruction + ~15–25 per entry + ~7 focus |
| 300 memories  | ~36 token pointer + ~7 focus (no per-entry lines)   |
| 1000 memories | same pointer + focus (~43 total)                    |

Measured in real Pi (first model call, baseline ~1,465 tokens including tool schemas): the extension adds +22 tokens/turn with no memories, +123 with 3, +368 with 12, and +54–57 for large sets (pointer + focus); 0.7.1 added +36/+145/+389/+103–104. Bodies enter the context only when the model reads them. Large sets cost orders of magnitude less than an always-inlined index.

## Performance

Every pi-memory folder is watched (`fs.watch`), scanned with an mtime cache and a hot menu cache; unchanged menus are returned without scanning. `npm run bench` (Windows dev machine):

| Workload                                | Observed time |
| --------------------------------------- | ------------- |
| Warm menu (any size)                    | ~1–2 µs       |
| Warm hook (1000 memories, menu + focus) | ~3–7 µs       |
| Cold scan, 20 files                     | ~2–4 ms       |
| Cold scan, 200 files                    | ~9–13 ms      |
| Cold scan, 1000 files                   | ~44–55 ms     |
| Cold scan, 200 files (parallel)         | ~9–14 ms      |
| Cold scan, 1000 files (parallel)        | ~46–56 ms     |
| Cold hook, 1000 files (scan + focus)    | ~54–74 ms     |
| Focus names, 1000 memories (match)      | ~1 µs         |
| Focus names, 1000 memories (no match)   | ~2 µs         |

Cold scans are I/O-bound and vary with disk/CPU load; the ranges cover observed runs. All scan paths use the parallel scan. Tokenization and the Focus index are built lazily on the first Focus call, so menus and scans that never need Focus do not pay for it; the cold hook row includes that one-time build. The per-run hot path is cached. A full stat validation runs every 5 minutes as a fallback.

## Evaluation

Quality is measured by what a real Pi agent actually reads, not by a synthetic relevance gate:

- One-use blind sets (authored by independent agents, never used for tuning, now sealed under `eval/archive/`):
  - holdout2 (data platform): **28/32 = 87.5%** expected memories read.
  - holdout3 (STM32/embedded): **28/32 = 87.5%**.
  - combined unseen domains: **56/64 = 87.5%**.
- `npm run eval:pi --holdout` — the open blind dev set: **31/32 = 96.9%** (pure menu without focus: 24/32 = 75.0%).
- Inline 20-question set: **19/20 = 95%**.
- End-to-end answer accuracy (40-question corpus, three arms): memory-answerable **33/33** with the extension, **33/33** with memory files alone, **0/33** without memory (`eval/accuracy/report.md`).
- Offline Focus/index benchmark (`eval/retrieval/`, deterministic):
  - Dev (160 memories, 520 prompts): wrong Focus candidates **2215 → 3 (738× fewer)**, recall@6 **41.9% → 99.8%**, top-1 **31.6% → 99.8%**, precision **6.7% → 99.8%**, no-match prompts **30/30** empty.
  - Sealed (400 memories, 1320 prompts): wrong Focus candidates **5839 → 15 (389× fewer)**, recall@6 **39.8% → 99.6%**, top-1 **31.9% → 99.6%**, no-match prompts **80/80** empty.
- Real Pi on the sealed subset (120 prompts, 0 errors): **106/113 = 93.8%** expected memories read on the first pass; the 7 misses were body-value prompts with no read, and all 7 hit on rerun; **0/7** no-match prompts read memory. Menu-only arm (60 prompts): **55/57 = 96.5%**, **0/3** no-match reads.
- Writing A/B (30 memory-writing scenarios, real Pi): rubric-conforming descriptions **19/30 = 63.3% → 25/30 = 83.3%**; "when to read" criterion **66.7% → 86.7%**; average write calls 1.70 → 1.83; first-call input tokens 1521.8 → 1521.6 (no increase). Index text quality improved, but not 100× — under zero per-turn token increase, model compliance is the limit.
- A golden test asserts the menu output is byte-identical for a fixed fixture.

## Install

```bash
pi install npm:pi-memory-folders
```

Uninstall:

```bash
pi remove npm:pi-memory-folders
```

## What it does not do

- No tools (only the read-only `/memory` command)
- No relevance scores in the menu; Focus is a local name-only hint computed from names, descriptions, and the already-read body prefix (no embeddings, vector search, or LLM recall)
- No automatic directory creation, memory writing, or compaction
- No body injection (the model reads on demand)
- No embeddings, vector search, or LLM-based recall
- No multi-line YAML parsing — only the single-line `name:` / `description:` fields
- No subprocesses, no git writes, no cross-agent sync

## Security note

Summaries from project/parent `pi-memory/` folders go straight into the system prompt with no trust gate — the same level as `AGENTS.md`. A hostile repository could hide a `pi-memory/x.md` whose `description` line speaks to the model (up to 80 characters). Check for the folder before opening an unfamiliar repository.

## License

MIT. See [LICENSE](LICENSE).
