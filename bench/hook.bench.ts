import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, bench, describe } from "vitest";

import {
  buildMemorySection,
  focusNames,
  memoryGroupsAsync,
  resetMemoryScanCache,
} from "../extensions/memory.js";

const root = mkdtempSync(join(tmpdir(), "pi-memory-hook-bench-"));
const agentDir = join(root, "agent");
const project = join(root, "project");
mkdirSync(join(project, "pi-memory"), { recursive: true });
for (let i = 0; i < 1000; i += 1) {
  writeFileSync(
    join(project, "pi-memory", `memory-${String(i).padStart(4, "0")}.md`),
    `---\nname: memory ${i}\ndescription: benchmark memory number ${i} for the scan cache path\n---\nbody\n`,
    "utf-8",
  );
}

const prompt = "构建命令是什么";

async function section(): Promise<string> {
  const groups = await memoryGroupsAsync(project, agentDir, root);
  return buildMemorySection(project, groups, agentDir, root);
}

describe("warm hook components (1000 memories)", () => {
  bench("groups cache hit", async () => {
    await memoryGroupsAsync(project, agentDir, root);
  });
  bench("menu cache hit", async () => {
    await section();
  });
  bench("focus names", async () => {
    const groups = await memoryGroupsAsync(project, agentDir, root);
    focusNames(groups, prompt);
  });
  bench("full hook", async () => {
    const groups = await memoryGroupsAsync(project, agentDir, root);
    await section();
    focusNames(groups, prompt);
  });
});

afterAll(() => {
  resetMemoryScanCache();
  rmSync(root, { recursive: true, force: true });
});
