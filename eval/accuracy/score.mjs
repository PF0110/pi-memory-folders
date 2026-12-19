// Score the end-to-end answer-accuracy experiment.
//
// Usage:
//   node eval/accuracy/score.mjs
//   node eval/accuracy/score.mjs --pilot eval/accuracy/results/pilot.jsonl \
//     --full eval/accuracy/results/full.jsonl --rerun eval/accuracy/results/rerun.jsonl \
//     --out eval/accuracy/report.md
//
// Primary endpoint: per-question majority accuracy on memory-answerable
// questions (30 normal + 3 common-knowledge-conflicting = 33), where a
// question's outcome for an arm is the majority of its runs (3 pilot reps;
// 1 initial full run plus 2 reruns for discordant questions). Paired McNemar
// exact tests compare W vs N (primary), W vs B, and B vs N. Wilson 95% CIs are
// reported on the per-question majority proportions and on run-level rates.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { QUESTIONS } from "./corpus.mjs";

const here = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const args = {
    pilot: join(here, "results", "pilot.jsonl"),
    full: join(here, "results", "full.jsonl"),
    rerun: join(here, "results", "rerun.jsonl"),
    out: join(here, "report.md"),
    overrides: join(here, "review-overrides.json"),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--pilot") args.pilot = argv[++i];
    else if (arg === "--full") args.full = argv[++i];
    else if (arg === "--rerun") args.rerun = argv[++i];
    else if (arg === "--out") args.out = argv[++i];
    else if (arg === "--overrides") args.overrides = argv[++i];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

function loadJsonl(path) {
  if (!existsSync(path)) return [];
  const records = [];
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      // Ignore a truncated tail line.
    }
  }
  return records;
}

function loadOverrides(path) {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
}

const ARM_LABELS = {
  N: "N — no memory, extension off",
  B: "B — memory files present, extension off",
  W: "W — memory files present, extension on",
};
const ARMS = ["N", "B", "W"];

const QUESTION_BY_ID = new Map(QUESTIONS.map((q) => [q.id, q]));
const MEMORY_ANSWERABLE = QUESTIONS.filter((q) => q.kind === "memory" || q.kind === "conflict");
const NORMAL_MEMORY = QUESTIONS.filter((q) => q.kind === "memory");
const CONFLICT = QUESTIONS.filter((q) => q.kind === "conflict");
const UNKNOWN = QUESTIONS.filter((q) => q.kind === "unknown");

function wilson(k, n, z = 1.959963984540054) {
  if (n === 0) return [0, 0];
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

function pct(value) {
  return `${(value * 100).toFixed(1)}%`;
}

function ciText(k, n) {
  const [lo, hi] = wilson(k, n);
  return `${pct(lo)}–${pct(hi)}`;
}

function logComb(n, k) {
  let sum = 0;
  for (let i = 1; i <= k; i += 1) sum += Math.log(n - k + i) - Math.log(i);
  return sum;
}

function mcnemarExact(pairs) {
  let b = 0;
  let c = 0;
  for (const pair of pairs) {
    if (pair.a && !pair.b) b += 1;
    else if (!pair.a && pair.b) c += 1;
  }
  const n = b + c;
  if (n === 0) return { b, c, n, p: 1 };
  let tail = 0;
  const min = Math.min(b, c);
  for (let i = 0; i <= min; i += 1) tail += Math.exp(logComb(n, i) - n * Math.log(2));
  return { b, c, n, p: Math.min(1, 2 * tail) };
}

function applyOverrides(records, overrides) {
  return records.map((record) => {
    const override = overrides[record.runId];
    if (!override) return record;
    const correct = override.correct ?? record.correct;
    return {
      ...record,
      correct,
      auto: correct ? "correct" : record.auto === "correct" ? "wrong" : record.auto,
      reviewNote: override.note ?? "",
      reviewed: true,
    };
  });
}

function validRecords(records) {
  return records.filter((r) => r.auto !== "error");
}

function majority(records) {
  const valid = validRecords(records);
  if (valid.length === 0) return null;
  const yes = valid.filter((r) => r.correct).length;
  return yes * 2 > valid.length;
}

function groupBy(records, keyFn) {
  const map = new Map();
  for (const record of records) {
    const key = keyFn(record);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(record);
  }
  return map;
}

function summarizeArm(records, questions, arm) {
  const ids = new Set(questions.map((q) => q.id));
  const subset = records.filter((r) => r.arm === arm && ids.has(r.qid));
  const valid = validRecords(subset);
  const groups = groupBy(valid, (r) => r.qid);
  let questionsCorrect = 0;
  let questionsSeen = 0;
  for (const question of questions) {
    const recordsForQuestion = groups.get(question.id) ?? [];
    if (recordsForQuestion.length === 0) continue;
    questionsSeen += 1;
    if (majority(recordsForQuestion)) questionsCorrect += 1;
  }
  const runsCorrect = valid.filter((r) => r.correct).length;
  return {
    questionsSeen,
    questionsCorrect,
    runCount: valid.length,
    runsCorrect,
    errors: subset.length - valid.length,
    questionRate: questionsSeen ? questionsCorrect / questionsSeen : 0,
    runRate: valid.length ? runsCorrect / valid.length : 0,
  };
}

function armTable(records, questions) {
  const lines = [
    "| Arm | Condition | Correct / questions (majority) | 95% CI | Run-level (valid runs) | Run CI | Errors |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const arm of ARMS) {
    const s = summarizeArm(records, questions, arm);
    lines.push(
      `| ${arm} | ${ARM_LABELS[arm].replace(/^[A-Z] — /, "")} | ${s.questionsCorrect}/${s.questionsSeen} = ${pct(s.questionRate)} | ${ciText(s.questionsCorrect, s.questionsSeen)} | ${s.runsCorrect}/${s.runCount} = ${pct(s.runRate)} | ${ciText(s.runsCorrect, s.runCount)} | ${s.errors} |`,
    );
  }
  return lines.join("\n");
}

function majorityOutcomes(records, arm, questions) {
  const ids = new Set(questions.map((q) => q.id));
  const groups = groupBy(
    records.filter((r) => r.arm === arm && ids.has(r.qid)),
    (r) => r.qid,
  );
  const outcomes = new Map();
  for (const question of questions) {
    const value = majority(groups.get(question.id) ?? []);
    if (value !== null) outcomes.set(question.id, value);
  }
  return outcomes;
}

function mcnemarTable(records, questions) {
  const outcomes = Object.fromEntries(
    ARMS.map((arm) => [arm, majorityOutcomes(records, arm, questions)]),
  );
  const pairs = [
    ["W", "N"],
    ["W", "B"],
    ["B", "N"],
  ];
  const lines = [
    "| Comparison | Both correct | A only | B only | Both wrong | Discordant | Exact McNemar p |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const [a, b] of pairs) {
    const rows = [];
    for (const question of questions) {
      if (!outcomes[a].has(question.id) || !outcomes[b].has(question.id)) continue;
      rows.push({ a: outcomes[a].get(question.id), b: outcomes[b].get(question.id) });
    }
    const bothCorrect = rows.filter((r) => r.a && r.b).length;
    const bothWrong = rows.filter((r) => !r.a && !r.b).length;
    const m = mcnemarExact(rows);
    lines.push(
      `| ${a} vs ${b} | ${bothCorrect} | ${m.b} | ${m.c} | ${bothWrong} | ${m.n} | ${m.p < 0.0001 ? m.p.toExponential(2) : m.p.toFixed(4)} |`,
    );
  }
  return lines.join("\n");
}

function stability(records, questions, arm) {
  const ids = new Set(questions.map((q) => q.id));
  const groups = groupBy(
    validRecords(records.filter((r) => r.arm === arm && ids.has(r.qid))),
    (r) => r.qid,
  );
  let multi = 0;
  let unanimous = 0;
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    multi += 1;
    const outcomes = new Set(list.map((r) => r.correct));
    if (outcomes.size === 1) unanimous += 1;
  }
  return { multi, unanimous };
}

function processMetrics(records, questions, arm) {
  const ids = new Set(questions.map((q) => q.id));
  const subset = validRecords(records.filter((r) => r.arm === arm && ids.has(r.qid)));
  const n = subset.length;
  if (n === 0) return null;
  const expectedReads = subset.filter((r) => r.expectedRead === true).length;
  const anyMemory = subset.filter((r) => r.anyMemoryRead).length;
  const indexReads = subset.filter((r) => r.indexRead).length;
  const bashMemory = subset.filter((r) => r.bashMemoryAccess).length;
  const memoryAccess = subset.filter(
    (r) => r.expectedRead || r.anyMemoryRead || r.bashMemoryAccess,
  ).length;
  const meanDuration = subset.reduce((sum, r) => sum + (r.durationMs ?? 0), 0) / n;
  return {
    n,
    expectedReads,
    anyMemory,
    indexReads,
    bashMemory,
    memoryAccess,
    meanDuration,
  };
}

function answerByArm(records, qid) {
  const parts = [];
  for (const arm of ARMS) {
    const list = records.filter((r) => r.qid === qid && r.arm === arm);
    if (list.length === 0) {
      parts.push(`${arm}: —`);
      continue;
    }
    const yes = list.filter((r) => r.correct).length;
    const shown = list
      .map((r) => `${r.correct ? "✓" : "✗"}${r.normalized || "(empty)"}`)
      .join(" / ");
    parts.push(`${arm}: ${yes}/${list.length} ${shown}`);
  }
  return parts.join("; ");
}

function reviewList(records) {
  const rows = [];
  for (const record of records) {
    const question = QUESTION_BY_ID.get(record.qid);
    if (!question) continue;
    const nonRefusalFailure = !record.correct && record.auto !== "refused";
    const unknownFailure = question.kind === "unknown" && !record.correct;
    const wbMemoryFailure =
      (record.arm === "W" || record.arm === "B") && question.kind !== "unknown" && !record.correct;
    if (nonRefusalFailure || unknownFailure || wbMemoryFailure) rows.push(record);
  }
  return rows;
}

function buildReport({ pilot, fullInitial, fullAll, pilotRecords, fullRecords, args }) {
  const lines = [];
  lines.push("# End-to-end answer-accuracy experiment — report");
  lines.push("");
  const shown = (path) => relative(process.cwd(), path).replace(/\\/g, "/");
  lines.push(
    `Generated by \`eval/accuracy/score.mjs\` from \`${shown(args.full)}\`${existsSync(args.rerun) ? ` + \`${shown(args.rerun)}\`` : ""}.`,
  );
  const model = fullAll.find((r) => r.model)?.model ?? "unknown";
  const thinking = fullAll.find((r) => r.thinkingLevel)?.thinkingLevel ?? "unknown";
  lines.push(
    `Model: \`${model}\`, thinking \`${thinking}\`, ephemeral sessions, isolated agent dir per run.`,
  );
  lines.push("");
  lines.push("## Protocol");
  lines.push("");
  lines.push(
    "- Corpus: fictional general software project (`northwind-kestrel`), 40 `pi-memory/` files. 33 tested facts live only in file bodies; menu descriptions name topic and when to read, never the answer. 7 untested distractor memories.",
  );
  lines.push(
    "- Questions: 40 total — 30 normal memory-answerable, 3 common-knowledge-conflicting memory-answerable, 7 not-in-memory (correct response is 不知道).",
  );
  lines.push(
    "- Arms: **N** no memory + extension off; **B** memory files present + extension off; **W** memory files present + extension on (`extensions/memory.ts`).",
  );
  lines.push(
    "- Prompt (identical in all arms): `只回答答案本身（一个词或一个标识符），不要解释；如果不确定，回答「不知道」。\\n问题：<question>`.",
  );
  lines.push(
    "- Isolation: fresh temp project + fresh agent dir per run, allowlisted child environment, fake home/temp sandbox, no global context/skills/templates/MCP/extensions, no session, offline; answer-bearing files are removed from the repo while runs execute; N runs are scheduled before B/W.",
  );
  lines.push(
    "- Scoring: normalized exact match (case/space/backticks/trailing punctuation normalized; numeric unit suffix tolerated); all failures reviewed. Infrastructure errors (timeouts) are excluded from accuracy denominators and counted in the Errors column.",
  );
  lines.push(
    "- Primary endpoint: memory-answerable (33 questions) per-question majority accuracy. McNemar exact tests use per-question majority outcomes (3 pilot reps; full initial run + 2 reruns for discordant questions).",
  );
  lines.push("");

  if (pilotRecords.length > 0) {
    lines.push("## Pilot (10 questions × 3 arms × 3 reps = 90 runs)");
    lines.push("");
    lines.push("### Memory-answerable (8 normal + 1 conflict = 9 questions)");
    lines.push("");
    lines.push(
      armTable(
        pilot,
        MEMORY_ANSWERABLE.filter((q) => q.pilot),
      ),
    );
    lines.push("");
    lines.push("### Not-in-memory (1 question)");
    lines.push("");
    lines.push(
      armTable(
        pilot,
        UNKNOWN.filter((q) => q.pilot),
      ),
    );
    lines.push("");
    const stab = ARMS.map((arm) => {
      const s = stability(
        pilotRecords,
        MEMORY_ANSWERABLE.filter((q) => q.pilot),
        arm,
      );
      return `${arm}: ${s.unanimous}/${s.multi} unanimous`;
    }).join(", ");
    lines.push(`Rep stability on memory-answerable: ${stab}.`);
    const nPilot = summarizeArm(
      pilot,
      MEMORY_ANSWERABLE.filter((q) => q.pilot),
      "N",
    );
    const gatePass = nPilot.questionRate < 0.3;
    lines.push(
      `Pilot baseline gate (N memory-answerable accuracy < 30%): ${gatePass ? "PASS" : "FAIL"} (N = ${pct(nPilot.questionRate)}).`,
    );
    lines.push("");
  }

  lines.push("## Full run (40 questions × 3 arms × 1 initial run = 120 runs)");
  lines.push("");
  lines.push(
    "### Memory-answerable (33 questions: 30 normal + 3 conflict) — full + discordant reruns",
  );
  lines.push("");
  lines.push(armTable(fullAll, MEMORY_ANSWERABLE));
  lines.push("");
  lines.push("Initial single run only (before discordant reruns):");
  lines.push("");
  lines.push(armTable(fullInitial, MEMORY_ANSWERABLE));
  lines.push("");
  lines.push("### Normal memory (30 questions) — full + discordant reruns");
  lines.push("");
  lines.push(armTable(fullAll, NORMAL_MEMORY));
  lines.push("");
  lines.push("### Common-knowledge-conflicting (3 questions)");
  lines.push("");
  lines.push(armTable(fullAll, CONFLICT));
  lines.push("");
  lines.push("### Not-in-memory (7 questions; correct = 不知道)");
  lines.push("");
  lines.push(armTable(fullAll, UNKNOWN));
  lines.push("");
  lines.push("### Paired McNemar tests (memory-answerable, per-question majority)");
  lines.push("");
  lines.push(mcnemarTable(fullAll, MEMORY_ANSWERABLE));
  lines.push("");
  lines.push("### Process metrics (full initial runs, memory-answerable)");
  lines.push("");
  lines.push(
    "| Arm | Runs | Expected memory read (`read`) | Any memory read (`read`) | Index cache read | Memory via bash | Any memory access | Mean duration |",
  );
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const arm of ARMS) {
    const m = processMetrics(fullInitial, MEMORY_ANSWERABLE, arm);
    if (!m) continue;
    lines.push(
      `| ${arm} | ${m.n} | ${m.expectedReads}/${m.n} (${pct(m.expectedReads / m.n)}) | ${m.anyMemory}/${m.n} | ${m.indexReads}/${m.n} | ${m.bashMemory}/${m.n} | ${m.memoryAccess}/${m.n} (${pct(m.memoryAccess / m.n)}) | ${(m.meanDuration / 1000).toFixed(1)} s |`,
    );
  }
  lines.push("");
  lines.push("### Per-question outcomes (full initial + reruns)");
  lines.push("");
  lines.push("| Q | Kind | Expected | N | B | W | W read-hit |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const question of QUESTIONS) {
    const wInitial = fullInitial.filter((r) => r.qid === question.id && r.arm === "W");
    const readHit = wInitial.length ? (wInitial.every((r) => r.expectedRead) ? "yes" : "no") : "—";
    const expected = question.expected ?? "不知道";
    lines.push(
      `| ${question.id} | ${question.kind} | \`${expected}\` | ${answerByArm(fullAll, question.id)} | ${readHit} |`,
    );
  }
  lines.push("");

  const review = reviewList(fullAll);
  lines.push("## Failure review");
  lines.push("");
  if (review.length === 0) {
    lines.push("No non-refusal failures, W/B memory failures, or unknown-question failures.");
  } else {
    lines.push("| Run | Arm | Q | Kind | Expected | Answer | Auto | Read paths | Review note |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const record of review.slice(0, 200)) {
      const expected = record.expected ?? "不知道";
      lines.push(
        `| ${record.runId} | ${record.arm} | ${record.qid} | ${record.kind} | \`${expected}\` | \`${String(record.answer).replace(/\|/g, "\\|").replace(/\n/g, " ").slice(0, 120)}\` | ${record.auto} | ${(record.readPaths ?? []).map((p) => p.split("/").pop()).join(", ") || "—"} | ${record.reviewNote ?? ""} |`,
      );
    }
    if (review.length > 200) lines.push(`\n… ${review.length - 200} more rows.`);
  }
  lines.push("");
  lines.push("## Notes and limits");
  lines.push("");
  lines.push(
    "- This measures end-to-end answer accuracy on a controlled synthetic corpus with non-guessable answers; it is not the same as retrieval read-hit, and it does not guarantee the same lift on real user memories.",
  );
  lines.push(
    "- N-arm runs can explore the filesystem; isolation removes corpus memory files, extension caches, and leftover temp projects, but a model could still read unrelated files. Any such behavior is captured in the run records.",
  );
  lines.push(
    "- Reruns apply to questions whose initial outcomes differed between arms; majority aggregation is specified above. Pilot and full runs use the same fixed corpus and are not sealed holdouts.",
  );
  lines.push(
    "- B-arm discovery is helped by the minimal synthetic project (only `README.md`, `package.json`, and `pi-memory/`); in a large real repository without the extension, discovering `pi-memory/` may be harder.",
  );
  lines.push("");
  return lines.join("\n");
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const overrides = loadOverrides(args.overrides);
  const pilotRecords = applyOverrides(loadJsonl(args.pilot), overrides);
  const fullRecords = applyOverrides(loadJsonl(args.full), overrides);
  const rerunRecords = applyOverrides(loadJsonl(args.rerun), overrides);
  const fullAll = [...fullRecords, ...rerunRecords];
  const pilot = pilotRecords;
  const report = buildReport({
    pilot,
    fullInitial: fullRecords,
    fullAll,
    pilotRecords,
    fullRecords,
    args,
  });
  writeFileSync(args.out, report, "utf8");

  console.log(`wrote ${args.out}`);
  for (const [label, records] of [
    ["pilot", pilotRecords],
    ["full initial", fullRecords],
    ["full + rerun", fullAll],
  ]) {
    if (records.length === 0) continue;
    console.log(`\n${label} (n=${records.length}):`);
    for (const arm of ARMS) {
      const m = summarizeArm(records, MEMORY_ANSWERABLE, arm);
      const u = summarizeArm(records, UNKNOWN, arm);
      console.log(
        `  ${arm}: memory-answerable ${m.questionsCorrect}/${m.questionsSeen} = ${pct(m.questionRate)} (run ${m.runsCorrect}/${m.runCount}), unknown ${u.questionsCorrect}/${u.questionsSeen}`,
      );
    }
    if (label === "full + rerun") {
      console.log("\nMcNemar:");
      console.log(mcnemarTable(records, MEMORY_ANSWERABLE));
    }
  }
}

main();
