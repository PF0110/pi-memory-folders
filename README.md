# pi-memory-folders

**0 tools · 0 subprocesses · 0 auto-writes — a relevance-marked summary index in the prompt; bodies stay on disk until the model reads them.**

English | [简体中文](README.zh-CN.md)

Workspace memory for Pi: one `pi-memory/` folder per directory level, one markdown file per memory. The extension keeps a **summary index** in the system prompt, marks the entries related to the current request with `★`, and leaves every body on disk — the model reads a file only when it decides to (Freehand-style: the harness decides the least). No tools, no subprocesses, no automatic memory writes; a collapsible "memory loaded" entry appears in the chat at session start, plus a read-only `/memory` command.

## Why pi-memory-folders

|                  | pi-memory-folders                                    | @aoshizuku/pi-memory               | pi-memory-forge                   | jayzeng/pi-memory         |
| ---------------- | ---------------------------------------------------- | ---------------------------------- | --------------------------------- | ------------------------- |
| Context per turn | ~100 tokens (small sets); ~50–250 tokens at any size | ~290 resident; ~730 for 30 entries | up to 200 lines / 25 KB           | up to 16K chars + 7 tools |
| Model tools      | **0**                                                | 0                                  | 0                                 | 7                         |
| Relevance signal | **★ per request**                                    | —                                  | —                                 | —                         |
| Freshness        | rescans every run (edits/deletes visible next turn)  | —                                  | session start / tree / compaction | stable snapshot           |
| Bodies           | read on demand                                       | read on demand                     | read on demand                    | injected                  |

Numbers for the compared extensions come from their own documentation; ours from `npm run bench` and the cost table below.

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
description: This project uses pnpm, not npm
---
Any details you want.
```

- `description` goes into the index (truncated to 80 characters); write it as a **"when to read"** hint — it is the signal the model uses to decide.
- Files without frontmatter still show up: the filename and the first body line become the summary.
- Empty files are listed too, marked `(empty)`.

## What the model sees

**Small sets (≤12 memories):** a `<memory>` block with the full index, one line per memory, with `★` on the entries related to the current request:

```
- ★ use pnpm — This project uses pnpm, not npm (pnpm.md)
```

A separate small section names the focused files: `Memory focus (★): pnpm.md`.

**Larger sets (>12 memories):** the prompt keeps only a pointer:

```
Memory: 137 files across 4 folders. Full index: ~/.pi/agent/cache/pi-memory/<hash>.md. Read it when a task may depend on prior knowledge.
```

The full index is written to a derived cache file under the agent directory (atomic write, capped at 150 lines / 12 KB) and read on demand with the built-in `read` tool. `Memory focus (★)` lists the top matching entries with their descriptions, so common questions need no index read at all. Memory files themselves are never written or moved.

The index is rescanned every agent run: edits and deletions appear on the next turn. No index file lives in `pi-memory/`; the cache file is derived data only.

## What you see at session start

When a new session starts, a collapsed entry is added to the chat: `pi-memory · 3 files (project · Ctrl+O to expand)`. Press `Ctrl+O` to expand it and see each file's path and summary. The entry is display-only and is never sent to the model — zero LLM context; `resume` / `fork` / `reload` do not add duplicates. Use `/memory` any time to list the files discovered for the current session.

The startup banner's `[Context]` section lists only Pi's core context files (`AGENTS.md` and friends); `pi-memory/` never appears there — that is Pi's display rule. The session-start entry is the equivalent visibility.

## `/memory` command

`/memory` previews exactly what the model sees in its `<memory>` section for the last request — including the `★` markers and `Memory focus` line — as a display-only chat entry (never sent to the model). `/memory list` lists the memory files discovered for the session; `/memory <text>` previews with a custom query.

## Creating and writing

- Nothing is created automatically at session start; when the model actually needs to remember something, it writes `pi-memory/<name>.md` with the built-in `write` tool (`write` creates the folder).
- The extension itself never writes memory files; it only reads. The derived index cache under `~/.pi/agent/cache/pi-memory/` is the only file it maintains.
- By default memories go to the **current working directory's** `pi-memory/`; only when you explicitly ask for a memory shared across projects does the model write to `~/.pi/agent/pi-memory/`.
- Parent-level `pi-memory/` folders are discovered and listed but never written to by default.
- With no memories yet, the hint tells the model the format and location.

## Context cost

| Scenario      | Per-turn memory tokens                                               |
| ------------- | -------------------------------------------------------------------- |
| ≤12 memories  | ~30–35 token instruction + ~15–25 per entry (e.g. ~113 tokens for 4) |
| 300 memories  | ~50 token pointer + up to 6 focus lines (≈50–250 total)              |
| 1000 memories | same pointer + focus (≈50–250 total)                                 |

Bodies enter the context only when the model reads them. 300–1000 memory sets therefore cost roughly 40–600× less context than an always-inlined index.

## Performance

Every pi-memory folder is watched (`fs.watch`), scanned with an mtime cache and an in-memory inverted index; unchanged files are never re-read. `npm run bench` (Windows dev machine):

| Workload                               | Mean time                       |
| -------------------------------------- | ------------------------------- |
| Cold scan, 20 files (sync)             | ~3.1 ms                         |
| Cold scan, 200 files (sync)            | ~19 ms                          |
| Cold scan, 200 files (parallel async)  | ~7.4 ms                         |
| Cold scan, 1000 files (parallel async) | ~32 ms                          |
| Warm scan, any size                    | ~0.8 µs                         |
| ★ scoring, 1000 memories               | ~3 µs (≈650× faster than 0.6.x) |
| ★ scoring, 10000 memories              | ~3 µs                           |

Warm scans are 10,000×+ faster than cold; a full stat validation runs every 5 minutes as a fallback. Cold scans use parallel async I/O and fall back to the sync path if it fails.

## Evaluation

| Set                                            | ★ recall                                 | ★ precision | Notes                                                                     |
| ---------------------------------------------- | ---------------------------------------- | ----------- | ------------------------------------------------------------------------- |
| Tuning set (`npm run eval`)                    | 100%                                     | 100%        | authored together with the engine — a regression gate, **not validation** |
| Blind dev holdout (`eval/holdout`)             | 75.0%                                    | 50.9%       | authored independently; used to study failures                            |
| **Blind final holdout (`npm run eval:final`)** | **66.7%**                                | **32.0%**   | authored by agents that never saw the code; run once, never tuned on      |
| Real pi (`npm run eval:pi --holdout`)          | **31/32 = 96.9%** expected memories read | —           | the model explores the index and extra files, compensating for missed ★   |

The gap is the honest limitation of literal keyword matching: paraphrased questions (e.g. "拉代码" vs "启动项目") share no tokens, so ★ misses; common words make it mark too many candidates. The extension stays lightweight and real-pi behavior is strong, but deterministic ★ quality is **not** at the 95% / 90% gate. A golden test asserts the `<memory>` output is byte-identical.

The ★ engine uses an inverted index, IDF weighting (a common word cannot star unrelated memories), query-side synonyms (叫/名字, 构建/build, 部署/deploy), and a body-text hint used only for scoring — it is never written into the prompt.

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
- No automatic directory creation, memory writing, or compaction
- No body injection (the model reads on demand)
- No embeddings, vector search, or LLM-based recall
- No multi-line YAML parsing — only the single-line `name:` / `description:` fields
- No subprocesses, no git writes, no cross-agent sync

## Security note

Summaries from project/parent `pi-memory/` folders go straight into the system prompt with no trust gate — the same level as `AGENTS.md`. A hostile repository could hide a `pi-memory/x.md` whose `description` line speaks to the model (up to 80 characters). Check for the folder before opening an unfamiliar repository.

## License

MIT — rewritten from [juanje/pi-agents-memory](https://github.com/juanje/pi-agents-memory).
