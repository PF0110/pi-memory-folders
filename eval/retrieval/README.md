# Retrieval evaluation

Measures **Focus precision/recall** and **index text quality** without touching the old
`eval/archive/holdout2` / `holdout3` sealed sets.

## Datasets

- `dev/dataset.json` — 160 memories / 520 prompts, used for development and tuning.
- `sealed/dataset.json` — 400 memories / 1320 prompts, frozen for final validation.
  - `dev` sha256: `dd5193022ff6cf570b048cd8c72eaafc35498969ea1fb70ed8a81483de27455b`
  - `sealed` sha256: `4d842453ce62654305192a11be42319d8d8df137d40458600c4a9ec4f2525278`
  - Regenerate with `npm run eval:retrieval:build` only before a freeze; do not tune on sealed.

Both cover multiple fictional projects, Chinese/English prompts, exact/paraphrase/cross-language
queries, body-value queries, long bodies, weak descriptions, near-duplicate distractors,
multi-memory queries, and no-match queries.

## Scripts

```bash
# Offline deterministic Focus metrics + description rubric (dev)
npm run eval:retrieval

# Sealed offline validation (run once after freeze)
npm run eval:retrieval:sealed -- --label final --out eval/retrieval/results/final-sealed.json

# Real Pi read-hit on a fixed sealed subset (product arm / menu-only arm)
node eval/retrieval/run-pi.mjs --arm product --count 120 --concurrency 4
node eval/retrieval/run-pi.mjs --arm menu --count 120 --menu-count 60 --concurrency 4

# Real Pi writing A/B: baseline prompt/template vs current, scored by the rubric
npx vite-node eval/retrieval/write-ab.ts --count 30 --concurrency 4
npx vite-node eval/retrieval/write-ab.ts --score-only
```

`run-pi.mjs` uses isolated temp projects/agent dirs, `--no-session`, and counts redirected
`cache/pi-memory/<memory>.md` reads (path repair) as reads of that memory file.

## Metrics

- **Focus**: `recall@6`, `fullRecall` (all expected files present), wrong-candidate count
  (Focus entries not expected), precision, top-1 hit rate, no-match empty rate.
- **Description rubric** (rule-based, heuristic): `topic`, `triggers/synonyms`, `when`,
  `distinct`; conforming requires all four. Also reported for model-written descriptions in
  `write-ab.ts`.
- **Real Pi**: expected memory read via `read` (including redirected index-cache reads),
  extra memory files read, index reads, no-match memory reads, errors, first-call input tokens.

## Final offline results

| Dataset | Memories / prompts | Wrong candidates (baseline → final) | Reduction | Recall@6      | Top-1         | No-match empty |
| ------- | ------------------ | ----------------------------------- | --------- | ------------- | ------------- | -------------- |
| dev     | 160 / 520          | 2215 → 3                            | 738×      | 41.9% → 99.8% | 31.6% → 99.8% | 30/30          |
| sealed  | 400 / 1320         | 5839 → 15                           | 389×      | 39.8% → 99.6% | 31.9% → 99.6% | 80/80          |

- Real Pi product arm (120 sealed prompts): 106/113 expected reads first pass (93.8%); the 7
  misses were body-value prompts with no read, all 7 hit on rerun; 0/7 no-match memory reads;
  0 errors.
- Real Pi menu-only arm (60 prompts): 55/57 (96.5%); 0/3 no-match memory reads; 0 errors.
- Writing A/B (30 scenarios): conforming descriptions 19/30 (63.3%) → 25/30 (83.3%); `when`
  66.7% → 86.7%; write calls 1.70 → 1.83; first-call input tokens 1521.8 → 1521.6.

Honest limits: the Focus 100× wrong-candidate target is met on the offline corpora, but real
Pi is model-nondeterministic and the subset is small; index text quality improved but did not
reach 100× because per-turn token increase is forbidden and the guard cannot enforce
semantics without false blocks. The sealed corpus was regenerated while cleaning generator
overlaps before the final freeze; treat `final-sealed.json` as the single frozen result.
