import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, bench, describe } from "vitest";

import {
  type MemoryGroup,
  memoryGroupsAsync,
  memorySection,
  resetMemoryScanCache,
  scoreMemory,
  selectFocus,
  tokenize,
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

function syntheticGroups(count: number): MemoryGroup[] {
  const items = Array.from({ length: count }, (_, index) => ({
    name: `memory ${index}`,
    description:
      index === 7 ? "构建命令是 make demo；需要构建或编译项目时读" : `第 ${index} 条记忆的摘要内容`,
    file: `m${String(index).padStart(4, "0")}.md`,
  }));
  return [{ dir: join(root, "synthetic"), level: "project", items }];
}

const groups1000 = syntheticGroups(1000);
const groups10000 = syntheticGroups(10000);
const prompt = "构建命令是什么";

/** The 0.6.x algorithm: tokenize every item on every call, no index. */
function legacySelect(groups: MemoryGroup[], query: string) {
  const tokens = tokenize(query);
  return groups
    .flatMap((group) =>
      group.items.map((item) => ({ ...item, dir: group.dir, score: scoreMemory(tokens, item) })),
    )
    .filter((item) => item.score >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);
}

describe("memory scan", () => {
  bench("cold scan 20 files", () => {
    resetMemoryScanCache();
    memorySection(small, { agentDir, stopAt: root });
  });
  bench("warm scan 20 files", () => {
    memorySection(small, { agentDir, stopAt: root });
  });
  bench("cold scan 200 files", () => {
    resetMemoryScanCache();
    memorySection(medium, { agentDir, stopAt: root });
  });
  bench("warm scan 200 files", () => {
    memorySection(medium, { agentDir, stopAt: root });
  });
  bench("cold scan 1000 files", () => {
    resetMemoryScanCache();
    memorySection(large, { agentDir, stopAt: root });
  });
  bench("warm scan 1000 files", () => {
    memorySection(large, { agentDir, stopAt: root });
  });
  bench("cold scan async 200 files", async () => {
    resetMemoryScanCache();
    await memoryGroupsAsync(medium, agentDir, root);
  });
  bench("cold scan async 1000 files", async () => {
    resetMemoryScanCache();
    await memoryGroupsAsync(large, agentDir, root);
  });
  bench("warm scan async 1000 files", async () => {
    await memoryGroupsAsync(large, agentDir, root);
  });
});

describe("relevance scoring", () => {
  bench("legacy selectFocus 1000 memories", () => {
    legacySelect(groups1000, prompt);
  });
  bench("indexed selectFocus 1000 memories", () => {
    selectFocus(groups1000, prompt);
  });
  bench("indexed selectFocus 10000 memories", () => {
    selectFocus(groups10000, prompt);
  });
});

afterAll(() => {
  resetMemoryScanCache();
  rmSync(root, { recursive: true, force: true });
});
