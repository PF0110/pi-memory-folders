import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { memoryGroups, resetMemoryScanCache, selectFocus } from "../extensions/memory.js";
import { PROMPTS, qualityMemories } from "./dataset.js";

let root = "";
let agentDir = "";
let project = "";

beforeAll(() => {
  resetMemoryScanCache();
  root = mkdtempSync(join(tmpdir(), "pi-memory-eval-"));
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

describe("★ relevance quality", () => {
  it("meets recall >= 0.95 and precision >= 0.90 on the labelled set", () => {
    const groups = memoryGroups(project, agentDir, root);
    const totalMemories = groups.reduce((sum, group) => sum + group.items.length, 0);
    expect(totalMemories).toBe(100);

    let truePositive = 0;
    let totalExpected = 0;
    let totalFocus = 0;
    const failures: string[] = [];

    for (const testCase of PROMPTS) {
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

    const recall = truePositive / totalExpected;
    const precision = totalFocus === 0 ? 1 : truePositive / totalFocus;
    console.log(
      `\n★ eval: recall=${(recall * 100).toFixed(1)}% precision=${(precision * 100).toFixed(1)}% ` +
        `(TP=${truePositive}, expected=${totalExpected}, focus=${totalFocus})`,
    );
    if (failures.length > 0) {
      console.log(`failures (${failures.length}):\n${failures.join("\n")}`);
    }

    expect(recall).toBeGreaterThanOrEqual(0.95);
    expect(precision).toBeGreaterThanOrEqual(0.9);
  });
});
