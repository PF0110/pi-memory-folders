import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, bench, describe } from "vitest";

import {
  focusNames,
  memoryGroups,
  memoryGroupsAsync,
  memorySection,
  resetMemoryScanCache,
} from "../extensions/memory.js";

const root = mkdtempSync(join(tmpdir(), "pi-memory-bench-"));
const agentDir = join(root, "agent");

function createProject(name: string, count: number): string {
  const project = join(root, name);
  mkdirSync(join(project, "pi-memory"), { recursive: true });
  for (let i = 0; i < count; i += 1) {
    const file = `memory-${String(i).padStart(4, "0")}.md`;
    writeFileSync(
      join(project, "pi-memory", file),
      `---\nname: memory ${i}\ndescription: benchmark memory number ${i} for the scan cache path\n---\nbody\n`,
      "utf-8",
    );
  }
  return project;
}

const small = createProject("small", 20);
const medium = createProject("medium", 200);
const large = createProject("large", 1000);
const groups1000 = memoryGroups(large, agentDir, root);

describe("memory menu", () => {
  bench("cold scan 20 files (full menu)", () => {
    resetMemoryScanCache();
    memorySection(small, { agentDir, stopAt: root });
  });
  bench("warm menu 20 files", () => {
    memorySection(small, { agentDir, stopAt: root });
  });
  bench("cold scan 200 files (index file)", () => {
    resetMemoryScanCache();
    memorySection(medium, { agentDir, stopAt: root });
  });
  bench("warm menu 200 files", () => {
    memorySection(medium, { agentDir, stopAt: root });
  });
  bench("cold scan 1000 files (index file)", () => {
    resetMemoryScanCache();
    memorySection(large, { agentDir, stopAt: root });
  });
  bench("warm menu 1000 files", () => {
    memorySection(large, { agentDir, stopAt: root });
  });
});

describe("agent hook path (scan cache + menu + focus)", () => {
  bench("warm hook 20 files", async () => {
    const groups = await memoryGroupsAsync(small, agentDir, root);
    memorySection(small, { agentDir, stopAt: root });
    focusNames(groups, "构建命令是什么");
  });
  bench("warm hook 1000 files", async () => {
    const groups = await memoryGroupsAsync(large, agentDir, root);
    memorySection(large, { agentDir, stopAt: root });
    focusNames(groups, "构建命令是什么");
  });
  bench("cold hook 20 files", async () => {
    resetMemoryScanCache();
    const groups = await memoryGroupsAsync(small, agentDir, root);
    memorySection(small, { agentDir, stopAt: root });
    focusNames(groups, "构建命令是什么");
  });
  bench("cold hook 1000 files", async () => {
    resetMemoryScanCache();
    const groups = await memoryGroupsAsync(large, agentDir, root);
    memorySection(large, { agentDir, stopAt: root });
    focusNames(groups, "构建命令是什么");
  });
});

describe("focus names", () => {
  bench("focus names 1000 memories (match)", () => {
    focusNames(groups1000, "memory 7");
  });
  bench("focus names 1000 memories (no match)", () => {
    focusNames(groups1000, "天气怎么样");
  });
});

describe("parallel scan", () => {
  bench("cold async scan 200 files", async () => {
    resetMemoryScanCache();
    await memoryGroupsAsync(medium, agentDir, root);
  });
  bench("cold async scan 1000 files", async () => {
    resetMemoryScanCache();
    await memoryGroupsAsync(large, agentDir, root);
  });
  bench("warm async menu 1000 files", async () => {
    await memoryGroupsAsync(large, agentDir, root);
  });
});

afterAll(() => {
  resetMemoryScanCache();
  rmSync(root, { recursive: true, force: true });
});
