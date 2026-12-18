# pi-memory-folders

**0 tools · 0 subprocesses · 0 auto-writes — only summaries enter the prompt; the model reads bodies on demand.**

English | [简体中文](README.zh-CN.md)

Workspace memory for Pi: one `pi-memory/` folder per directory level, one markdown file per memory. The extension puts a **summary index** of your memories into the system prompt; the model decides from the descriptions whether to read a body — bodies are never pushed into context (Freehand-style: the harness decides the least). No tools, no subprocesses, no automatic writes; a collapsible "memory loaded" entry appears in the chat when a new session starts, plus a read-only `/memory` command.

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

- `description` goes into the prompt index (truncated to 80 characters); the model uses it to decide whether to read the body.
- Files without frontmatter still show up: the filename and the first body line become the summary.
- Empty files are listed too, marked `(empty)`.

## What the model sees

A small `<memory>` block in the system prompt: one instruction line plus an index grouped by level, one line per memory:

```
- use pnpm — This project uses pnpm, not npm (pnpm.md)
```

Bodies are not injected — the model opens the file with `read` when its description is relevant. The index is rescanned every turn, so a memory written mid-session appears on the next turn. No index file is stored on disk: the index exists only in the system prompt; `pi-memory/` holds nothing but your memory files.

## What you see at session start

When a new session starts, a collapsed entry is added to the chat: `pi-memory · 3 files (project · Ctrl+O to expand)`. Press `Ctrl+O` to expand it and see each file's path and summary. The entry is display-only and is never sent to the model — zero LLM context; `resume` / `fork` / `reload` do not add duplicates. Use `/memory` any time to list the files discovered for the current session.

The startup banner's `[Context]` section lists only Pi's core context files (`AGENTS.md` and friends); `pi-memory/` never appears there — that is Pi's display rule. The session-start entry is the equivalent visibility.

## `/memory` command

Read-only: lists the memory files discovered for the current session.

## Creating and writing

- Nothing is created automatically at session start; when the model actually needs to remember something, it writes `pi-memory/<name>.md` with the built-in `write` tool (`write` creates the folder).
- The extension itself never writes memory files; it only reads.
- By default memories go to the **current working directory's** `pi-memory/`; only when you explicitly ask for a memory shared across projects does the model write to `~/.pi/agent/pi-memory/`.
- Parent-level `pi-memory/` folders are discovered and listed but never written to by default.
- With no memories yet, the hint tells the model the format and location.

## Context cost

The one-line instruction is ~30–35 tokens; each index line is ~15–25 tokens (name + ≤80-char description + filename). Bodies enter the context only when the model reads them. There is no entry limit; the index grows with the number of memories — the 80-character description cap keeps each line cheap.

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
- No multi-line YAML parsing — only the single-line `name:` / `description:` fields
- No subprocesses, no git writes, no cross-agent sync

## Security note

Summaries from project/parent `pi-memory/` folders go straight into the system prompt with no trust gate — the same level as `AGENTS.md`. A hostile repository could hide a `pi-memory/x.md` whose `description` line speaks to the model (up to 80 characters). Check for the folder before opening an unfamiliar repository.

## License

MIT — rewritten from [juanje/pi-agents-memory](https://github.com/juanje/pi-agents-memory).
