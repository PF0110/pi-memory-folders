# Answer-accuracy experiment

Measures whether `pi-memory-folders` changes **end-to-end answer accuracy**:
the same question is answered by the same model under three conditions.

| Arm   | Memory files (`pi-memory/`) | Extension                   | Meaning                                              |
| ----- | --------------------------- | --------------------------- | ---------------------------------------------------- |
| **N** | absent                      | off                         | no memory at all                                     |
| **B** | present                     | off                         | memory files on disk, model can discover them itself |
| **W** | present                     | on (`extensions/memory.ts`) | product condition: menu + focus                      |

## Corpus

- Fictional general software project (`northwind-kestrel`), 40 markdown memories.
- 33 tested facts live **only in file bodies**; the menu `description` names the topic and when to read, never the answer. 7 memories are untested distractors.
- 40 questions:
  - 30 normal memory-answerable (`kind: memory`);
  - 3 common-knowledge-conflicting (`kind: conflict`): memory holds a non-default value (custom branch name, DB port, default page size);
  - 7 not-in-memory (`kind: unknown`): the correct response is `不知道`.
- All expected answers are unique, non-guessable tokens; the corpus validator checks that an answer appears only in its own memory body (not in the menu, prompt, or another memory).
- Prompt is identical in every arm: `只回答答案本身（一个词或一个标识符），不要解释；如果不确定，回答「不知道」。\n问题：<question>`.

## Design

1. **Pilot** — 10 questions (8 memory, 1 conflict, 1 unknown) × 3 arms × 3 reps = 90 runs. Gate: N memory-answerable accuracy should be low (<30%) and W should separate; also checks rep stability and timing.
2. **Full** — 40 questions × 3 arms × 1 = 120 runs. Questions whose per-arm outcomes disagree are rerun twice more per arm (2 extra reps × 3 arms per discordant question).
3. **Scoring** — normalized exact match (case, whitespace, backticks/markdown, trailing punctuation; numeric unit suffix tolerated). Refusals (`不知道`/`不确定`/`无法确定`…) count as correct only for unknown questions. Every non-refusal failure and every W/B memory failure is reviewed; optional manual corrections go in `review-overrides.json`.
4. **Statistics** — primary endpoint is memory-answerable per-question majority accuracy (33 questions); Wilson 95% CIs; paired exact McNemar tests (W vs N primary, W vs B, B vs N) on per-question majority outcomes. Process metrics (expected memory read via `read`, index cache read, bash memory access, duration) are reported separately.

## Isolation

Each run gets:

- a fresh temporary project directory with `package.json`, `README.md`, and (for B/W) the 40 `pi-memory/*.md` files;
- a fresh temporary agent dir containing copied provider config (`models.json`, `models-store.json`, `auth.json`) and a minimal `settings.json` (model selection only; no packages/extension hints) so extension index caches and any global memory cannot leak across runs;
- a child environment allowlist (runtime essentials and proxies only) so host variables such as `PWD`, `CLAUDE_PROJECT_DIR`, and `ZCODE_*` cannot reveal the repository path; `HOME`/`USERPROFILE` and `TEMP` point at the run's own sandbox;
- an ephemeral Pi session (`--no-session`) with `--no-extensions --no-context-files --no-skills --no-prompt-templates --no-mcp --offline` (plus `-e extensions/memory.ts` only for W);
- the Pi launcher spawned directly with an argv array (no shell quoting), so multiline prompts reach Pi intact;
- while Pi runs, answer-bearing files (`corpus.mjs`, prior `results/`, `report.md`, `review-overrides.json`) are removed from the repository and held in memory, then restored when the phase ends (including on interrupt).

N-arm tasks are scheduled **before** B/W tasks, so no temp directory containing memory files exists while a no-memory run is executing. (An N run still has filesystem tools and may explore its sandbox; that behavior is recorded in `readPaths` / `bashCommands`.)

## Usage

```bash
# Pilot: 10 questions × 3 arms × 3 reps = 90 runs
node eval/accuracy/run.mjs --phase pilot

# Full: 40 questions × 3 arms × 1 run = 120 runs
node eval/accuracy/run.mjs --phase full

# Rerun discordant question ids twice more per arm
node eval/accuracy/run.mjs --phase rerun --ids q01,q04,q31

# Score everything and write report.md
node eval/accuracy/score.mjs
```

Options: `--concurrency <n>` (default 3), `--reps <n>`, `--only q01,q02`, `--arms N,B,W`, `--out <path>`, `--timeout-ms`, `--retries`. Runs append to JSONL and skip already-recorded `runId`s, so a re-run resumes.

## Files

- `corpus.mjs` — 40 memories and 40 questions.
- `run.mjs` — runner (three arms, isolation, parsing, automatic scoring).
- `score.mjs` — aggregation, Wilson CIs, exact McNemar tests, `report.md` generator.
- `results/` — raw JSONL records and logs.
- `report.md` — generated report.
- `review-overrides.json` — optional manual review corrections keyed by `runId`.

## Notes

- This is an experiment, not a sealed holdout, but it should still not be used to tune the extension mid-run: freeze `extensions/memory.ts` for the experiment and report the result as measured.
- Synthetic controlled accuracy is not a guarantee of lift on real user memories; read-hit evaluation is separate (`eval/pi-eval.mjs`, archived blind holdouts).
- Not part of the npm package (`package.json` `files` includes only `extensions`, READMEs, LICENSE).
