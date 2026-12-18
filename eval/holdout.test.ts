import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { memoryGroups, resetMemoryScanCache, selectFocus } from "../extensions/memory.js";

const holdoutDir = join(dirname(fileURLToPath(import.meta.url)), "holdout");

interface HoldoutMemory {
  file: string;
  name: string;
  description: string;
  body: string;
}

interface HoldoutPrompt {
  prompt: string;
  expect: string[];
}

const memories = JSON.parse(
  readFileSync(join(holdoutDir, "memories.json"), "utf-8"),
) as HoldoutMemory[];
const prompts = JSON.parse(
  readFileSync(join(holdoutDir, "prompts.json"), "utf-8"),
) as HoldoutPrompt[];

let root = "";
let agentDir = "";
let project = "";

beforeAll(() => {
  resetMemoryScanCache();
  root = mkdtempSync(join(tmpdir(), "pi-memory-holdout-"));
  agentDir = join(root, "agent");
  project = join(root, "project");
  mkdirSync(join(project, "pi-memory"), { recursive: true });
  for (const memory of memories) {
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

describe("holdout (blind-authored, never used for tuning)", () => {
  it("reports ★ recall and precision without tuning on this set", () => {
    expect(memories.length).toBe(100);
    expect(prompts.length).toBeGreaterThanOrEqual(40);

    const groups = memoryGroups(project, agentDir, root);
    expect(groups.reduce((sum, group) => sum + group.items.length, 0)).toBe(100);

    let truePositive = 0;
    let totalExpected = 0;
    let totalFocus = 0;
    const failures: string[] = [];

    for (const testCase of prompts) {
      const files = new Set(selectFocus(groups, testCase.prompt).map((item) => item.file));
      const expected = new Set(testCase.expect);
      const hits = [...expected].filter((file) => files.has(file));
      truePositive += hits.length;
      totalExpected += expected.size;
      totalFocus += files.size;

      if (expected.size === 0) {
        if (files.size > 0) {
          failures.push(`${testCase.prompt} -> unexpected ${[...files].join(", ")}`);
        }
        continue;
      }
      const missed = [...expected].filter((file) => !files.has(file));
      const extra = [...files].filter((file) => !expected.has(file));
      if (missed.length > 0 || extra.length > 0) {
        failures.push(
          `${testCase.prompt} -> expected ${[...expected].join(", ")}; got ${[...files].join(", ")}`,
        );
      }
    }

    const recall = totalExpected === 0 ? 1 : truePositive / totalExpected;
    const precision = totalFocus === 0 ? 1 : truePositive / totalFocus;
    console.log(
      `\n★ holdout (blind): recall=${(recall * 100).toFixed(1)}% precision=${(precision * 100).toFixed(1)}% ` +
        `(TP=${truePositive}, expected=${totalExpected}, focus=${totalFocus})`,
    );
    if (failures.length > 0) {
      console.log(`holdout failures (${failures.length}):\n${failures.join("\n")}`);
    }
    expect(Number.isFinite(recall)).toBe(true);
    expect(Number.isFinite(precision)).toBe(true);
  });
});
