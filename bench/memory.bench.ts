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

async function section(project: string): Promise<string> {
  const groups = await memoryGroupsAsync(project, agentDir, root);
  return buildMemorySection(project, groups, agentDir, root);
}

const small = createProject("small", 20);
const medium = createProject("medium", 200);
const large = createProject("large", 1000);
const groups1000 = await memoryGroupsAsync(large, agentDir, root);

describe("memory menu", () => {
  bench("cold scan 20 files (full menu)", async () => {
    resetMemoryScanCache();
    await section(small);
  });
  bench("warm menu 20 files", async () => {
    await section(small);
  });
  bench("cold scan 200 files (index file)", async () => {
    resetMemoryScanCache();
    await section(medium);
  });
  bench("warm menu 200 files", async () => {
    await section(medium);
  });
  bench("cold scan 1000 files (index file)", async () => {
    resetMemoryScanCache();
    await section(large);
  });
  bench("warm menu 1000 files", async () => {
    await section(large);
  });
});

describe("agent hook path (scan cache + menu + focus)", () => {
  bench("warm hook 20 files", async () => {
    const groups = await memoryGroupsAsync(small, agentDir, root);
    await section(small);
    focusNames(groups, "构建命令是什么");
  });
  bench("warm hook 1000 files", async () => {
    const groups = await memoryGroupsAsync(large, agentDir, root);
    await section(large);
    focusNames(groups, "构建命令是什么");
  });
  bench("cold hook 20 files", async () => {
    resetMemoryScanCache();
    const groups = await memoryGroupsAsync(small, agentDir, root);
    await section(small);
    focusNames(groups, "构建命令是什么");
  });
  bench("cold hook 1000 files", async () => {
    resetMemoryScanCache();
    const groups = await memoryGroupsAsync(large, agentDir, root);
    await section(large);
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

describe("parallel cold scan", () => {
  bench("cold async scan 200 files", async () => {
    resetMemoryScanCache();
    await memoryGroupsAsync(medium, agentDir, root);
  });
  bench("cold async scan 1000 files", async () => {
    resetMemoryScanCache();
    await memoryGroupsAsync(large, agentDir, root);
  });
});

afterAll(() => {
  resetMemoryScanCache();
  rmSync(root, { recursive: true, force: true });
});
