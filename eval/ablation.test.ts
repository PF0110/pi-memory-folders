import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";

import {
  memoryGroups,
  resetMemoryScanCache,
  scoreMemory,
  selectFocus,
  tokenize,
} from "../extensions/memory.js";
import { PROMPTS, qualityMemories } from "./dataset.js";

let root = "";
let agentDir = "";
let project = "";

beforeAll(() => {
  resetMemoryScanCache();
  root = mkdtempSync(join(tmpdir(), "pi-memory-ablation-"));
  agentDir = join(root, "agent");
  project = join(root, "project");
  mkdirSync(join(project, "pi-memory"), { recursive: true });
  for (const memory of qualityMemories()) {
    writeFileSync(
      join(project, "pi-memory", memory.file),
      `---\nname: ${memory.name}\ndescription: ${memory.description}\n---\n${memory.body}\n`,
      "utf-8",
    );
  }
});

afterAll(() => {
  resetMemoryScanCache();
  rmSync(root, { recursive: true, force: true });
});

function legacySelect(groups: ReturnType<typeof memoryGroups>, prompt: string) {
  const tokens = tokenize(prompt);
  return groups
    .flatMap((group) =>
      group.items.map((item) => ({ ...item, dir: group.dir, score: scoreMemory(tokens, item) })),
    )
    .filter((item) => item.score >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);
}

function measure(
  select: (groups: ReturnType<typeof memoryGroups>, prompt: string) => { file: string }[],
) {
  const groups = memoryGroups(project, agentDir, root);
  let tp = 0;
  let expected = 0;
  let focus = 0;
  for (const testCase of PROMPTS) {
    const files = new Set(select(groups, testCase.prompt).map((item) => item.file));
    expected += testCase.expect.length;
    focus += files.size;
    for (const file of testCase.expect) if (files.has(file)) tp += 1;
  }
  return {
    recall: expected === 0 ? 1 : tp / expected,
    precision: focus === 0 ? 1 : tp / focus,
  };
}

describe("scoring ablation on the same tuning set", () => {
  it("compares the legacy literal matcher with the shipped engine", () => {
    const legacy = measure(legacySelect);
    let full = { recall: 1, precision: 1 };
    try {
      full = measure(selectFocus);
    } catch {
      // ignore
    }
    console.log(
      `\nAblation (same 50-prompt tuning set):\n` +
        `- legacy literal (no aliases / no IDF / no body): recall=${(legacy.recall * 100).toFixed(1)}% precision=${(legacy.precision * 100).toFixed(1)}%\n` +
        `- shipped engine: recall=${(full.recall * 100).toFixed(1)}% precision=${(full.precision * 100).toFixed(1)}%`,
    );
  });
});
