import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  evaluateFocusDataset,
  type FocusMetrics,
  type RetrievalDataset,
  scoreDatasetDescriptions,
} from "./lib.js";

interface Report {
  dataset: string;
  label: string;
  generatedAt: string;
  memories: number;
  prompts: number;
  descriptions: {
    total: number;
    conforming: number;
    nonconforming: number;
    nonconformingRate: number;
  };
  focus: FocusMetrics;
}

function parseArgs(argv: string[]): {
  datasets: string[];
  label: string;
  out?: string;
  compare?: string;
} {
  const datasets: string[] = [];
  let label = "current";
  let out: string | undefined;
  let compare: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--sealed") {
      datasets.push("sealed");
    } else if (arg === "--dev") {
      datasets.push("dev");
    } else if (arg === "--dataset") {
      const value = argv[i + 1];
      if (value) datasets.push(value);
      i += 1;
    } else if (arg === "--label") {
      label = argv[i + 1] ?? label;
      i += 1;
    } else if (arg === "--out") {
      out = argv[i + 1];
      i += 1;
    } else if (arg === "--compare") {
      compare = argv[i + 1];
      i += 1;
    }
  }
  if (datasets.length === 0) datasets.push("dev");
  return { datasets, label, out, compare };
}

const here = dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
let baseline: Report | undefined;
if (args.compare) {
  baseline = JSON.parse(readFileSync(args.compare, "utf-8")) as Report;
}

for (const datasetName of args.datasets) {
  const datasetPath = join(here, datasetName, "dataset.json");
  const dataset = JSON.parse(readFileSync(datasetPath, "utf-8")) as RetrievalDataset;
  const descriptionScores = scoreDatasetDescriptions(dataset);
  const focus = await evaluateFocusDataset(dataset);
  const report: Report = {
    dataset: dataset.name,
    label: args.label,
    generatedAt: new Date().toISOString(),
    memories: dataset.memories.length,
    prompts: dataset.prompts.length,
    descriptions: {
      total: descriptionScores.total,
      conforming: descriptionScores.total - descriptionScores.nonconforming,
      nonconforming: descriptionScores.nonconforming,
      nonconformingRate:
        descriptionScores.total > 0 ? descriptionScores.nonconforming / descriptionScores.total : 0,
    },
    focus,
  };
  const out = args.out ?? join(here, "results", `${args.label}-${datasetName}.json`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`, "utf-8");
  console.log(
    `\n[${datasetName}] label=${args.label} memories=${report.memories} prompts=${report.prompts}`,
  );
  console.log(
    `descriptions: conforming=${report.descriptions.conforming}/${report.descriptions.total} nonconforming=${report.descriptions.nonconforming} (${(report.descriptions.nonconformingRate * 100).toFixed(1)}%)`,
  );
  console.log(
    `focus: recall@6=${(report.focus.recallAt6 * 100).toFixed(2)}% fullRecall=${(report.focus.fullRecallRate * 100).toFixed(2)}% wrong=${report.focus.wrongCandidates} (${report.focus.wrongCandidatesPerPrompt.toFixed(3)}/prompt) precision=${(report.focus.precision * 100).toFixed(2)}% top1=${(report.focus.top1HitRate * 100).toFixed(2)}% noMatchEmpty=${(report.focus.noMatchEmptyRate * 100).toFixed(2)}%`,
  );
  for (const [tag, stats] of Object.entries(report.focus.byTag)) {
    console.log(
      `  ${tag.padEnd(12)} prompts=${String(stats.prompts).padStart(4)} fullRecall=${(stats.fullRecallRate * 100).toFixed(1)}% wrong/prompt=${stats.wrongPerPrompt.toFixed(2)}`,
    );
  }
  if (baseline && baseline.dataset === dataset.name) {
    const b = baseline.focus;
    const wrongReduction =
      report.focus.wrongCandidates === 0
        ? "∞ (0 wrong)"
        : `${(b.wrongCandidates / report.focus.wrongCandidates).toFixed(2)}×`;
    console.log(
      `vs ${baseline.label}: wrong ${b.wrongCandidates} -> ${report.focus.wrongCandidates} (${wrongReduction}); recall ${(b.recallAt6 * 100).toFixed(2)}% -> ${(report.focus.recallAt6 * 100).toFixed(2)}%`,
    );
  }
  console.log(`report: ${out}`);
}
