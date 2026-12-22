import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import workspaceMemory, {
  buildMemorySection,
  cacheWriteRefusal,
  discoverMemoryDirs,
  focusNames,
  getAgentDir,
  getMemoryScanStats,
  indexFilePath,
  memoryGroupsAsync,
  readMemoryItem,
  repairReadPath,
  resetMemoryScanCache,
  tokenize,
} from "../extensions/memory.js";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-memory-"));
  tempDirs.push(dir);
  return dir;
}

function writeMemoryFile(
  dir: string,
  file: string,
  name: string,
  description: string,
  body = "",
): void {
  writeFileSync(
    join(dir, file),
    `---\nname: ${name}\ndescription: ${description}\n---\n${body}`,
    "utf-8",
  );
}

function memoryProject(count = 1): { root: string; agentDir: string; project: string } {
  const root = tempDir();
  const agentDir = join(root, "agent");
  const project = join(root, "project");
  mkdirSync(agentDir);
  mkdirSync(join(project, "pi-memory"), { recursive: true });
  for (let i = 0; i < count; i += 1) {
    writeMemoryFile(
      join(project, "pi-memory"),
      `memory-${String(i).padStart(2, "0")}.md`,
      `记忆 ${i}`,
      `第 ${i} 条记忆的摘要`,
    );
  }
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  return { root, agentDir, project };
}

async function section(
  project: string,
  options: { agentDir?: string; stopAt?: string } = {},
): Promise<string> {
  const agentDir = options.agentDir ?? getAgentDir();
  const groups = await memoryGroupsAsync(project, agentDir, options.stopAt);
  return buildMemorySection(project, groups, agentDir, options.stopAt);
}

afterEach(() => {
  vi.useRealTimers();
  resetMemoryScanCache();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe("discoverMemoryDirs", () => {
  it("returns global first, then ancestors root-to-cwd", async () => {
    const root = tempDir();
    const agentDir = join(root, "agent");
    const project = join(root, "repo", "sub");
    mkdirSync(join(agentDir, "pi-memory"), { recursive: true });
    mkdirSync(join(root, "repo", "pi-memory"), { recursive: true });
    mkdirSync(join(project, "pi-memory"), { recursive: true });

    const found = discoverMemoryDirs(project, agentDir).filter((entry) =>
      entry.dir.startsWith(root),
    );

    expect(found.map((entry) => entry.level)).toEqual(["global", "parent", "project"]);
    expect(found[0].dir).toBe(join(agentDir, "pi-memory"));
    expect(found[2].dir).toBe(join(project, "pi-memory"));
  });

  it("skips levels without a pi-memory folder", async () => {
    const root = tempDir();
    const project = join(root, "a", "b");
    mkdirSync(project, { recursive: true });

    const found = discoverMemoryDirs(project, join(root, "agent")).filter((entry) =>
      entry.dir.startsWith(root),
    );

    expect(found).toEqual([]);
  });

  it("stops scanning at the stopAt directory", async () => {
    const root = tempDir();
    const project = join(root, "project");
    mkdirSync(join(root, "pi-memory"), { recursive: true });
    mkdirSync(join(project, "pi-memory"), { recursive: true });

    const found = discoverMemoryDirs(project, join(root, "agent"), project);

    expect(found.map((entry) => entry.level)).toEqual(["project"]);
  });
});

describe("readMemoryItem", () => {
  it("reads name and description from frontmatter", async () => {
    const dir = tempDir();
    const file = join(dir, "pnpm.md");
    writeFileSync(
      file,
      "---\nname: 用 pnpm\ndescription: 这个项目包管理用 pnpm\ntype: project\n---\n\n细节随便写。\n",
    );

    expect(await readMemoryItem(file)).toEqual({
      name: "用 pnpm",
      description: "这个项目包管理用 pnpm",
      file: "pnpm.md",
    });
  });

  it("falls back to the filename and first body line without frontmatter", async () => {
    const dir = tempDir();
    const file = join(dir, "回答中文.md");
    writeFileSync(file, "\n# 回答一律用中文\n\n正文\n");

    expect(await readMemoryItem(file)).toEqual({
      name: "回答中文",
      description: "回答一律用中文",
      file: "回答中文.md",
    });
  });

  it("treats a leading horizontal rule as body, not frontmatter", async () => {
    const dir = tempDir();
    const file = join(dir, "rule.md");
    writeFileSync(file, "---\n# Title\n---\nBody line\n");

    expect(await readMemoryItem(file)).toEqual({
      name: "rule",
      description: "Title",
      file: "rule.md",
    });
  });

  it("reads only the top of large files", async () => {
    const dir = tempDir();
    const file = join(dir, "big.md");
    writeFileSync(file, "---\nname: big\ndescription: 大文件的摘要\n---\n" + "x".repeat(100_000));

    expect(await readMemoryItem(file)).toEqual({
      name: "big",
      description: "大文件的摘要",
      file: "big.md",
    });
  });

  it("handles CRLF line endings and a BOM", async () => {
    const dir = tempDir();
    const file = join(dir, "crlf.md");
    writeFileSync(
      file,
      "\uFEFF---\r\nname: 用 pnpm\r\ndescription: 包管理用 pnpm\r\n---\r\n正文\r\n",
    );

    expect(await readMemoryItem(file)).toEqual({
      name: "用 pnpm",
      description: "包管理用 pnpm",
      file: "crlf.md",
    });
  });

  it("ignores a header without a closing marker", async () => {
    const dir = tempDir();
    const file = join(dir, "open.md");
    writeFileSync(file, "---\n# Title\nrest of body\n");

    expect(await readMemoryItem(file)).toEqual({
      name: "open",
      description: "Title",
      file: "open.md",
    });
  });

  it("truncates long descriptions at 80 characters", async () => {
    const dir = tempDir();
    const file = join(dir, "long.md");
    writeFileSync(file, `---\nname: long\ndescription: ${"x".repeat(200)}\n---\n`);

    const item = await readMemoryItem(file);
    expect(item.description).toBe(`${"x".repeat(79)}…`);
    expect(item.description.length).toBe(80);
  });

  it("marks empty files instead of dropping them", async () => {
    const dir = tempDir();
    const file = join(dir, "第一条相关记忆.md");
    writeFileSync(file, "");

    expect(await readMemoryItem(file)).toEqual({
      name: "第一条相关记忆",
      description: "(empty)",
      file: "第一条相关记忆.md",
    });
  });
});

describe("memoryGroupsAsync", () => {
  it("keeps only folders that hold memory files", async () => {
    const root = tempDir();
    const agentDir = join(root, "agent");
    const project = join(root, "project");
    mkdirSync(join(agentDir, "pi-memory"), { recursive: true });
    mkdirSync(join(project, "pi-memory"), { recursive: true });
    writeMemoryFile(join(project, "pi-memory"), "pnpm.md", "用 pnpm", "项目包管理用 pnpm");

    const groups = await memoryGroupsAsync(project, agentDir, root);

    expect(groups.map((group) => group.level)).toEqual(["project"]);
    expect(groups[0].items.map((item) => item.file)).toEqual(["pnpm.md"]);
  });
});

describe("focusNames", () => {
  it("returns matching file names only, and nothing for unrelated prompts", async () => {
    const root = tempDir();
    const agentDir = join(root, "agent");
    const project = join(root, "project");
    mkdirSync(join(project, "pi-memory"), { recursive: true });
    writeMemoryFile(join(project, "pi-memory"), "build.md", "构建演示", "构建命令是 make demo");
    writeMemoryFile(join(project, "pi-memory"), "pnpm.md", "用 pnpm", "项目包管理用 pnpm");
    writeMemoryFile(
      join(project, "pi-memory"),
      "e2e.md",
      "端到端测试",
      "E2E 覆盖登录主流程；跑之前先起本地服务",
    );
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);

    const groups = await memoryGroupsAsync(project, agentDir, root);

    expect(focusNames(groups, "构建命令是什么")).toEqual(["build.md"]);
    expect(focusNames(groups, "Do E2E tests need the app running first?")).toContain("e2e.md");
    expect(focusNames(groups, "天气怎么样")).toEqual([]);
    expect(focusNames(groups, "")).toEqual([]);
  });
});

describe("buildMemorySection", () => {
  it("inlines the full menu without relevance markers", async () => {
    const root = tempDir();
    const agentDir = join(root, "agent");
    const project = join(root, "repo");
    mkdirSync(join(agentDir, "pi-memory"), { recursive: true });
    mkdirSync(join(project, "pi-memory"), { recursive: true });
    writeMemoryFile(join(agentDir, "pi-memory"), "中文.md", "回答中文", "用户要求所有回答用中文");
    writeMemoryFile(join(project, "pi-memory"), "pnpm.md", "用 pnpm", "项目包管理用 pnpm");

    const text = await section(project, { agentDir, stopAt: root });

    expect(text).toContain("Memory:");
    expect(text).toContain("Global (");
    expect(text).toContain("- 回答中文 — 用户要求所有回答用中文 (中文.md)");
    expect(text).toContain("- 用 pnpm — 项目包管理用 pnpm (pnpm.md)");
    expect(text).not.toContain("★");
  });

  it("renders the Parent group label", async () => {
    const root = tempDir();
    const project = join(root, "repo", "sub");
    mkdirSync(join(root, "repo", "pi-memory"), { recursive: true });
    mkdirSync(project, { recursive: true });
    writeMemoryFile(join(root, "repo", "pi-memory"), "parent.md", "共享约定", "仓库级共享约定");

    const text = await section(project, { agentDir: join(root, "agent"), stopAt: root });

    expect(text).toContain("Parent (");
    expect(text).toContain("- 共享约定 — 仓库级共享约定 (parent.md)");
  });

  it("hints how to create the first memory when none exist", async () => {
    const root = tempDir();
    const project = join(root, "empty");
    mkdirSync(project, { recursive: true });

    const text = await section(project, { agentDir: join(root, "agent"), stopAt: root });
    expect(text).toContain("none yet");
    expect(text).not.toContain("Global (");
  });

  it("switches to a pointer and cache file above twelve entries", async () => {
    const { root, agentDir, project } = memoryProject(13);

    const text = await section(project, { agentDir, stopAt: root });
    const path = indexFilePath(project, agentDir);

    expect(text).toContain("Index:");
    expect(text).toContain(path);
    expect(text).not.toContain("- 记忆 0 —");
    const index = readFileSync(path, "utf-8");
    expect(index).toContain("- 记忆 0 — 第 0 条记忆的摘要 (memory-00.md)");
    expect(index).toContain("## Project (");
  });

  it("caps the generated index at 150 lines", async () => {
    const { root, agentDir, project } = memoryProject(200);

    await section(project, { agentDir, stopAt: root });
    const index = readFileSync(indexFilePath(project, agentDir), "utf-8");

    expect(index.trimEnd().split("\n").length).toBeLessThanOrEqual(150);
    expect(index).toContain("list truncated");
  });

  it("keeps the index file unchanged when nothing changed", async () => {
    const { root, agentDir, project } = memoryProject(13);
    await section(project, { agentDir, stopAt: root });
    const path = indexFilePath(project, agentDir);
    const first = statSync(path);

    await section(project, { agentDir, stopAt: root });
    const second = statSync(path);

    expect(second.mtimeMs).toBe(first.mtimeMs);
  });

  it("keeps the exact prompt format for a fixed fixture (golden)", async () => {
    const root = tempDir();
    const agentDir = join(root, "agent");
    const project = join(root, "repo");
    mkdirSync(join(agentDir, "pi-memory"), { recursive: true });
    mkdirSync(join(project, "pi-memory"), { recursive: true });
    writeMemoryFile(join(agentDir, "pi-memory"), "中文.md", "回答中文", "用户要求所有回答用中文");
    writeMemoryFile(join(project, "pi-memory"), "pnpm.md", "用 pnpm", "项目包管理用 pnpm");

    const text = await section(project, { agentDir, stopAt: root });

    expect(text.split(root.replace(/\\/g, "/")).join("<ROOT>")).toBe(
      `Memory: read when relevant; write pi-memory/<name>.md (name/description: topic+when).
Global (<ROOT>/agent/pi-memory):
- 回答中文 — 用户要求所有回答用中文 (中文.md)
Project (<ROOT>/repo/pi-memory):
- 用 pnpm — 项目包管理用 pnpm (pnpm.md)`,
    );
  });
});

describe("scan cache", () => {
  it("async cold scan returns the same groups", async () => {
    const { root, agentDir, project } = memoryProject(3);

    const groups = await memoryGroupsAsync(project, agentDir, root);

    expect(groups.reduce((sum, group) => sum + group.items.length, 0)).toBe(3);
    expect(groups[0]?.items[0]?.file).toBe("memory-00.md");
  });

  it("async scan sees a folder created after an empty scan", async () => {
    const root = tempDir();
    const agentDir = join(root, "agent");
    const project = join(root, "project");
    mkdirSync(agentDir);
    mkdirSync(project);
    resetMemoryScanCache();

    expect(await memoryGroupsAsync(project, agentDir)).toEqual([]);
    mkdirSync(join(project, "pi-memory"));
    writeMemoryFile(join(project, "pi-memory"), "first.md", "first", "the first memory");
    const groups = await memoryGroupsAsync(project, agentDir);
    expect(groups.flatMap((group) => group.items.map((item) => item.file))).toContain("first.md");
  });

  it("does not read file contents again when nothing changed", async () => {
    const { root, agentDir, project } = memoryProject(3);

    await section(project, { agentDir, stopAt: root });
    const first = getMemoryScanStats();
    expect(first.reads).toBeGreaterThan(0);

    await section(project, { agentDir, stopAt: root });
    const second = getMemoryScanStats();
    expect(second.reads).toBe(first.reads);
  });

  it("re-reads a file after it changes", async () => {
    const { root, agentDir, project } = memoryProject(1);

    await section(project, { agentDir, stopAt: root });

    writeMemoryFile(
      join(project, "pi-memory"),
      "memory-00.md",
      "记忆 0",
      "更新后的摘要内容更长一些",
    );
    resetMemoryScanCache();
    const text = await section(project, { agentDir, stopAt: root });

    expect(text).toContain("更新后的摘要内容更长一些");
    expect(getMemoryScanStats().reads).toBeGreaterThan(0);
  });

  it("drops deleted files from the menu", async () => {
    const { root, agentDir, project } = memoryProject(2);
    rmSync(join(project, "pi-memory", "memory-00.md"));
    resetMemoryScanCache();

    const text = await section(project, { agentDir, stopAt: root });

    expect(text).not.toContain("memory-00.md");
    expect(text).toContain("memory-01.md");
  });

  it("refreshes a changed file through the watcher without resetting the cache", async () => {
    const { root, agentDir, project } = memoryProject(1);
    expect(await section(project, { agentDir, stopAt: root })).toContain("第 0 条记忆的摘要");

    writeMemoryFile(
      join(project, "pi-memory"),
      "memory-00.md",
      "记忆 0",
      "更新后的摘要内容更长一些",
    );

    await vi.waitFor(
      async () => {
        expect(await section(project, { agentDir, stopAt: root })).toContain(
          "更新后的摘要内容更长一些",
        );
      },
      { timeout: 3000, interval: 20 },
    );
    expect(getMemoryScanStats().watcherEvents).toBeGreaterThan(0);
  });

  it("drops a deleted file through the watcher without resetting the cache", async () => {
    const { root, agentDir, project } = memoryProject(2);
    expect(await section(project, { agentDir, stopAt: root })).toContain("memory-00.md");

    rmSync(join(project, "pi-memory", "memory-00.md"));

    await vi.waitFor(
      async () => {
        const text = await section(project, { agentDir, stopAt: root });
        expect(text).not.toContain("memory-00.md");
        expect(text).toContain("memory-01.md");
      },
      { timeout: 3000, interval: 20 },
    );
  });

  it("does not cache an async scan that raced with a watcher event", async () => {
    const { root, agentDir, project } = memoryProject(0);
    const dir = join(project, "pi-memory");
    for (let i = 0; i < 1200; i += 1) {
      writeMemoryFile(dir, `m-${String(i).padStart(4, "0")}.md`, `m ${i}`, `desc ${i}`);
    }
    resetMemoryScanCache();

    const pending = memoryGroupsAsync(project, agentDir, root);
    await new Promise((resolve) => setTimeout(resolve, 5));
    writeMemoryFile(dir, "m-0000.md", "m 0", "updated description");
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 50));

    const groups = await memoryGroupsAsync(project, agentDir, root);
    const item = groups.flatMap((group) => group.items).find((entry) => entry.file === "m-0000.md");
    expect(item?.description).toBe("updated description");
  });
});

describe("index-cache path handling", () => {
  function cacheFixture(count = 2) {
    const { root, agentDir, project } = memoryProject(count);
    const cacheDir = join(agentDir, "cache", "pi-memory");
    mkdirSync(cacheDir, { recursive: true });
    const indexFile = indexFilePath(project, agentDir);
    writeFileSync(indexFile, "# pi-memory index\n");
    return { root, agentDir, project, cacheDir, indexFile };
  }

  it("answers a read addressed next to the index from the real memory file", async () => {
    const { agentDir, project, cacheDir } = cacheFixture();

    expect(await repairReadPath(join(cacheDir, "memory-01.md"), project, agentDir)).toBe(
      join(project, "pi-memory", "memory-01.md"),
    );
    expect(
      await repairReadPath(join(cacheDir, "memory-01.md").replaceAll("/", "\\"), project, agentDir),
    ).toBe(join(project, "pi-memory", "memory-01.md"));
  });

  it("matches a lower-case drive letter on Windows", async () => {
    if (process.platform !== "win32") return;
    const { agentDir, project, cacheDir } = cacheFixture();

    const lowered = join(cacheDir, "memory-00.md").replace(/^[A-Z]:/, (drive) =>
      drive.toLowerCase(),
    );

    expect(await repairReadPath(lowered, project, agentDir)).toBe(
      join(project, "pi-memory", "memory-00.md"),
    );
  });

  it("normalizes ./ and ../ segments before checking the index cache", async () => {
    const { agentDir, project, cacheDir } = cacheFixture();
    const dotted = `${cacheDir}/./memory-00.md`;
    const escaped = `${agentDir}/cache/other/../pi-memory/memory-00.md`;

    expect(await repairReadPath(dotted, project, agentDir)).toBe(
      join(project, "pi-memory", "memory-00.md"),
    );
    expect(await cacheWriteRefusal(escaped, project, agentDir)).toContain("generated index cache");
  });

  it("uses the agentDir argument when resolving memories", async () => {
    const { project } = memoryProject(1);
    const otherRoot = tempDir();
    const otherAgent = join(otherRoot, "agent");
    mkdirSync(join(otherAgent, "pi-memory"), { recursive: true });
    writeMemoryFile(join(otherAgent, "pi-memory"), "only-here.md", "only", "only in other agent");
    const otherCache = join(otherAgent, "cache", "pi-memory");
    mkdirSync(otherCache, { recursive: true });
    const path = join(otherCache, "only-here.md");

    expect(await repairReadPath(path, project, otherAgent)).toBe(
      join(otherAgent, "pi-memory", "only-here.md"),
    );
    expect(await cacheWriteRefusal(path, project, otherAgent)).toContain(
      join(otherAgent, "pi-memory", "only-here.md").replaceAll("\\", "/"),
    );
  });

  it("expands ~/ and keeps @ literal like Pi 1.11", async () => {
    const home = homedir();
    const root = mkdtempSync(join(home, "pi-memory-home-"));
    tempDirs.push(root);
    const agentDir = join(root, "agent");
    const project = join(root, "project");
    mkdirSync(agentDir);
    mkdirSync(join(project, "pi-memory"), { recursive: true });
    writeMemoryFile(join(project, "pi-memory"), "memory-00.md", "home", "home memory");
    const cacheDir = join(agentDir, "cache", "pi-memory");
    mkdirSync(cacheDir, { recursive: true });
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
    resetMemoryScanCache();

    const rel = relative(home, join(cacheDir, "memory-00.md")).split("\\").join("/");
    const tildePath = `~/${rel}`;
    expect(await repairReadPath(tildePath, project, agentDir)).toBe(
      join(project, "pi-memory", "memory-00.md"),
    );
    expect(await cacheWriteRefusal(tildePath, project, agentDir)).toContain(
      "generated index cache",
    );

    const atPath = `@${join(cacheDir, "memory-00.md")}`;
    expect(await repairReadPath(atPath, project, agentDir)).toBeNull();
    expect(await cacheWriteRefusal(atPath, project, agentDir)).toBeNull();
  });

  it("answers a read that treats the index file as a directory", async () => {
    const { agentDir, project, cacheDir, indexFile } = cacheFixture();

    expect(await repairReadPath(join(indexFile, "memory-00.md"), project, agentDir)).toBe(
      join(project, "pi-memory", "memory-00.md"),
    );
    expect(
      await repairReadPath(join(cacheDir, "1234abcd.md", "memory-00.md"), project, agentDir),
    ).toBe(join(project, "pi-memory", "memory-00.md"));
  });

  it("leaves existing files, other folders and unknown names alone", async () => {
    const { agentDir, project, cacheDir, indexFile } = cacheFixture();

    expect(await repairReadPath(indexFile, project, agentDir)).toBeNull();
    expect(
      await repairReadPath(join(project, "pi-memory", "memory-00.md"), project, agentDir),
    ).toBeNull();
    expect(await repairReadPath("pi-memory/memory-00.md", project, agentDir)).toBeNull();
    expect(await repairReadPath(join(cacheDir, "missing.md"), project, agentDir)).toBeNull();
    expect(
      await repairReadPath(join(agentDir, "cache", "other", "memory-00.md"), project, agentDir),
    ).toBeNull();
    expect(await repairReadPath(join(cacheDir, "memory-00"), project, agentDir)).toBeNull();
  });

  it("leaves a name that matches several memories alone", async () => {
    const { root, agentDir, project, cacheDir } = cacheFixture();
    mkdirSync(join(root, "pi-memory"), { recursive: true });
    writeMemoryFile(join(root, "pi-memory"), "memory-00.md", "上层记忆", "同名文件");
    resetMemoryScanCache();

    expect(await repairReadPath(join(cacheDir, "memory-00.md"), project, agentDir)).toBeNull();

    rmSync(join(root, "pi-memory"), { recursive: true, force: true });
    resetMemoryScanCache();
    expect(await repairReadPath(join(cacheDir, "memory-00.md"), project, agentDir)).toBe(
      join(project, "pi-memory", "memory-00.md"),
    );
  });

  it("refuses a write into the index cache and names the memory", async () => {
    const { agentDir, project, cacheDir, indexFile } = cacheFixture();
    const real = join(project, "pi-memory", "memory-01.md").replaceAll("\\", "/");

    const refusal = await cacheWriteRefusal(join(cacheDir, "memory-01.md"), project, agentDir);
    expect(refusal).toContain("generated index cache");
    expect(refusal).toContain(real);

    expect(await cacheWriteRefusal(indexFile, project, agentDir)).toContain(
      "generated index cache",
    );
    expect(await cacheWriteRefusal(join(cacheDir, "unknown.md"), project, agentDir)).toContain(
      "Memory files live in:",
    );
    expect(
      await cacheWriteRefusal(join(project, "pi-memory", "memory-01.md"), project, agentDir),
    ).toBeNull();
    expect(await cacheWriteRefusal(join(project, "README.md"), project, agentDir)).toBeNull();
    expect(
      await cacheWriteRefusal(join(agentDir, "cache", "other", "x.md"), project, agentDir),
    ).toBeNull();
  });
});

describe("workspaceMemory", () => {
  function createMockPi() {
    const handlers: Record<string, (event: any, ctx: any) => any> = {};
    const registerTool = vi.fn();
    const appendEntry = vi.fn();
    const renderers: Record<
      string,
      (entry: any, options: { expanded: boolean }, theme: any) => any
    > = {};
    const commands: Record<
      string,
      { description?: string; handler: (args: string, ctx: any) => Promise<void> }
    > = {};
    return {
      pi: {
        on(event: string, handler: (event: any, ctx: any) => Promise<void>) {
          handlers[event] = handler;
        },
        registerTool,
        appendEntry,
        registerEntryRenderer(customType: string, renderer: any) {
          renderers[customType] = renderer;
        },
        registerCommand(name: string, options: any) {
          commands[name] = options;
        },
      } as any,
      handlers,
      registerTool,
      appendEntry,
      renderers,
      commands,
    };
  }

  const theme = {
    bold: (text: string) => text,
    fg: (_color: string, text: string) => text,
    bg: (_color: string, text: string) => text,
  };

  it("sets the menu and removes stale focus, leaving pi's context files alone", async () => {
    const { project } = memoryProject(1);
    const { pi, handlers, registerTool } = createMockPi();
    workspaceMemory(pi);

    const event = {
      messageType: "user",
      prompt: "随便聊聊",
      systemPromptOptions: {
        sections: { memory_focus: "stale" } as Record<string, string>,
        contextFiles: [{ path: "/tmp/AGENTS.md", content: "agents" }],
      },
    };
    await handlers.before_agent_start(event, { cwd: project });

    expect(event.systemPromptOptions.sections.memory).toContain("记忆 0");
    expect(event.systemPromptOptions.sections.memory_focus).toBeUndefined();
    expect(event.systemPromptOptions.contextFiles).toEqual([
      { path: "/tmp/AGENTS.md", content: "agents" },
    ]);
    expect(registerTool).not.toHaveBeenCalled();
  });

  it("adds a name-only focus line when the prompt matches", async () => {
    const { project } = memoryProject(1);
    const { pi, handlers } = createMockPi();
    workspaceMemory(pi);

    const event = {
      messageType: "user",
      prompt: "记忆",
      systemPromptOptions: { sections: {} as Record<string, string> },
    };
    await handlers.before_agent_start(event, { cwd: project });

    expect(event.systemPromptOptions.sections.memory_focus).toBe("Focus: memory-00.md");
  });

  it("appends one visible entry on fresh sessions only", async () => {
    const { project } = memoryProject(1);
    const { pi, handlers, appendEntry } = createMockPi();
    workspaceMemory(pi);

    await handlers.session_start({ reason: "resume" }, { cwd: project });
    await handlers.session_start({ reason: "reload" }, { cwd: project });
    expect(appendEntry).not.toHaveBeenCalled();

    await handlers.session_start({ reason: "startup" }, { cwd: project });
    expect(appendEntry).toHaveBeenCalledTimes(1);
    const [entryType, data] = appendEntry.mock.calls[0];
    expect(entryType).toBe("pi-memory-index");
    expect(data.groups[0].files[0]).toContain("memory-00.md");
  });

  it("skips the entry when no memory files exist", async () => {
    const root = tempDir();
    const project = join(root, "empty");
    mkdirSync(project, { recursive: true });
    vi.stubEnv("PI_CODING_AGENT_DIR", join(root, "agent"));

    const { pi, handlers, appendEntry } = createMockPi();
    workspaceMemory(pi);
    await handlers.session_start({ reason: "startup" }, { cwd: project });

    expect(appendEntry).not.toHaveBeenCalled();
  });

  it("registers the index and preview renderers and the /memory command", async () => {
    const { project } = memoryProject(1);
    const { pi, renderers, commands } = createMockPi();
    workspaceMemory(pi);

    expect(renderers["pi-memory-index"]).toBeDefined();
    expect(renderers["pi-memory-preview"]).toBeDefined();
    expect(commands.memory).toBeDefined();

    const entry = {
      data: { groups: [{ dir: "/p/pi-memory", level: "project", files: ["a — x (a.md)"] }] },
    };
    const collapsed = renderers["pi-memory-index"](entry, { expanded: false }, theme);
    const expanded = renderers["pi-memory-index"](entry, { expanded: true }, theme);
    expect(collapsed.children).toHaveLength(1);
    expect(expanded.children.length).toBeGreaterThan(1);
    const preview = renderers["pi-memory-preview"](
      { data: { text: "line one\nline two" } },
      { expanded: true },
      theme,
    );
    expect(preview.children.length).toBeGreaterThan(2);
    expect(project).toBeTruthy();
  });

  it("lists files for /memory list", async () => {
    const { project } = memoryProject(1);
    const { pi, commands } = createMockPi();
    workspaceMemory(pi);

    const notify = vi.fn();
    await commands.memory.handler("list", { cwd: project, ui: { notify } });

    expect(notify).toHaveBeenCalledWith(expect.stringContaining("memory-00.md"), "info");
  });

  it("previews the menu the model sees for /memory", async () => {
    const { project } = memoryProject(1);
    const { pi, commands, appendEntry } = createMockPi();
    workspaceMemory(pi);

    await commands.memory.handler("", { cwd: project, ui: { notify: vi.fn() } });

    expect(appendEntry).toHaveBeenCalledTimes(1);
    const [entryType, data] = appendEntry.mock.calls[0];
    expect(entryType).toBe("pi-memory-preview");
    expect(data.text).toContain("记忆 0");
  });

  it("redirects a read for the index folder and names the real file once", async () => {
    const { agentDir, project } = memoryProject(2);
    const cacheDir = join(agentDir, "cache", "pi-memory");
    mkdirSync(cacheDir, { recursive: true });
    const { pi, handlers } = createMockPi();
    workspaceMemory(pi);

    const read = {
      toolCallId: "call-1",
      toolName: "read",
      input: { path: join(cacheDir, "memory-01.md") },
    };
    expect(await handlers.tool_call(read, { cwd: project })).toBeUndefined();
    expect(read.input.path).toBe(join(project, "pi-memory", "memory-01.md"));

    const note = `[pi-memory] actual file: ${join(project, "pi-memory", "memory-01.md").replaceAll("\\", "/")}\n`;
    const annotate = () =>
      handlers.tool_result(
        {
          toolCallId: "call-1",
          toolName: "read",
          input: { path: read.input.path },
          content: [{ type: "text", text: "BODY" }],
          structuredContent: "BODY",
          isError: false,
        },
        { cwd: project },
      );

    expect(annotate()).toEqual({
      content: [{ type: "text", text: `${note}BODY` }],
      structuredContent: `${note}BODY`,
    });
    expect(annotate()).toBeUndefined();
    expect(
      handlers.tool_result(
        {
          toolCallId: "call-2",
          toolName: "read",
          input: { path: join(project, "pi-memory", "memory-00.md") },
          content: [{ type: "text", text: "BODY" }],
          isError: false,
        },
        { cwd: project },
      ),
    ).toBeUndefined();
  });

  it("refuses writes into the index cache but not into memory files", async () => {
    const { agentDir, project } = memoryProject(1);
    const cacheDir = join(agentDir, "cache", "pi-memory");
    mkdirSync(cacheDir, { recursive: true });
    const { pi, handlers } = createMockPi();
    workspaceMemory(pi);

    const write = await handlers.tool_call(
      { toolCallId: "w1", toolName: "write", input: { path: join(cacheDir, "memory-00.md") } },
      { cwd: project },
    );
    expect(write.block).toBe(true);
    expect(write.reason).toContain("generated index cache");
    expect(write.reason).toContain(
      join(project, "pi-memory", "memory-00.md").replaceAll("\\", "/"),
    );

    const edit = await handlers.tool_call(
      { toolCallId: "w2", toolName: "edit", input: { path: join(cacheDir, "memory-00.md") } },
      { cwd: project },
    );
    expect(edit.block).toBe(true);

    expect(
      await handlers.tool_call(
        {
          toolCallId: "w3",
          toolName: "edit",
          input: {
            path: join(project, "pi-memory", "memory-00.md"),
            edits: [
              {
                oldText: "description: 第 0 条记忆的摘要",
                newText: "description: 第 0 条记忆的摘要（更新）",
              },
            ],
          },
        },
        { cwd: project },
      ),
    ).toBeUndefined();
    expect(
      await handlers.tool_call(
        { toolCallId: "w4", toolName: "bash", input: { command: "ls" } },
        { cwd: project },
      ),
    ).toBeUndefined();
  });

  it("matches a read name case-insensitively on Windows", async () => {
    const { agentDir, project } = memoryProject(1);
    const cacheDir = join(agentDir, "cache", "pi-memory");
    mkdirSync(cacheDir, { recursive: true });
    const result = await repairReadPath(join(cacheDir, "MEMORY-00.md"), project, agentDir);
    expect(result).toBe(
      process.platform === "win32" ? join(project, "pi-memory", "memory-00.md") : null,
    );
  });

  it("discovers a memory folder created after an empty scan", async () => {
    const root = tempDir();
    const agentDir = join(root, "agent");
    const project = join(root, "project");
    mkdirSync(agentDir);
    mkdirSync(project);
    resetMemoryScanCache();
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);

    expect(await memoryGroupsAsync(project, agentDir)).toEqual([]);
    expect(await section(project, { agentDir })).toContain("none yet");

    mkdirSync(join(project, "pi-memory"));
    writeMemoryFile(join(project, "pi-memory"), "first.md", "first", "the first memory");
    const groups = await memoryGroupsAsync(project, agentDir);
    expect(groups.flatMap((group) => group.items.map((item) => item.file))).toContain("first.md");
    expect(await section(project, { agentDir })).toContain("first.md");
  });

  it("marks a byte-truncated index and keeps the marker line", async () => {
    const { agentDir, project } = memoryProject(0);
    const description = "记".repeat(80);
    for (let i = 0; i < 60; i += 1) {
      writeMemoryFile(
        join(project, "pi-memory"),
        `big-${String(i).padStart(2, "0")}.md`,
        `大 ${i}`,
        description,
      );
    }
    resetMemoryScanCache();
    await section(project, { agentDir });
    const content = readFileSync(indexFilePath(project, agentDir), "utf8");
    const lines = content.trimEnd().split("\n");
    expect(Buffer.byteLength(content, "utf8")).toBeLessThanOrEqual(12 * 1024);
    expect(lines.length).toBeLessThanOrEqual(150);
    expect(content).toContain("60 memories total; list truncated");
    expect(lines.at(-1)).toContain("list truncated");
    const body = lines.slice(0, -1);
    while (body.at(-1) === "") body.pop();
    expect(body.at(-1)).toMatch(/^- /);
  });

  it("keeps the marker when the line cap truncates the index", async () => {
    const { agentDir, project } = memoryProject(0);
    for (let i = 0; i < 200; i += 1) {
      writeMemoryFile(
        join(project, "pi-memory"),
        `line-${String(i).padStart(3, "0")}.md`,
        `line ${i}`,
        "short description",
      );
    }
    resetMemoryScanCache();
    await section(project, { agentDir });
    const content = readFileSync(indexFilePath(project, agentDir), "utf8");
    expect(content).toContain("200 memories total; list truncated");
    expect(content.trimEnd().split("\n").length).toBeLessThanOrEqual(150);
  });

  it("recreates a deleted index file on the next validation pass", async () => {
    const { agentDir, project } = memoryProject(13);
    resetMemoryScanCache();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T00:00:00Z"));
    expect(await section(project, { agentDir })).toContain("Index:");
    const path = indexFilePath(project, agentDir);
    expect(existsSync(path)).toBe(true);

    rmSync(path);
    expect(await section(project, { agentDir })).toContain("Index:");
    expect(existsSync(path)).toBe(false);

    vi.setSystemTime(new Date("2026-12-19T00:06:00Z"));
    const text = await section(project, { agentDir });
    expect(text).toContain("Index:");
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, "utf8")).toContain("memory-00.md");
  });

  it("drops sentence punctuation from tokens", async () => {
    expect(tokenize("How to run tests.").has("tests")).toBe(true);
    expect(tokenize("How to run tests.").has("tests.")).toBe(false);
    expect(tokenize("uses pnpm, not npm.").has("npm")).toBe(true);
    for (const word of ["end-to-end", "node.js", "3.12"]) {
      expect(tokenize(word).has(word)).toBe(true);
    }
    expect(tokenize("well-").has("well")).toBe(true);
    expect(tokenize("well-").has("well-")).toBe(false);
  });

  it("finds a memory whose description ends with a period", async () => {
    const { agentDir, project } = memoryProject(0);
    writeMemoryFile(join(project, "pi-memory"), "ci.md", "CI", "How to run tests.");
    resetMemoryScanCache();
    const groups = await memoryGroupsAsync(project, agentDir);
    expect(focusNames(groups, "run tests")).toEqual(["ci.md"]);
  });

  it("expands 数据库 and 环境变量 through reachable bigram aliases", async () => {
    const { agentDir, project } = memoryProject(0);
    writeMemoryFile(join(project, "pi-memory"), "db.md", "database", "Postgres settings.");
    writeMemoryFile(join(project, "pi-memory"), "env.md", "env", "Environment files for deploys.");
    resetMemoryScanCache();
    const groups = await memoryGroupsAsync(project, agentDir);
    expect(focusNames(groups, "数据库用什么")).toContain("db.md");
    expect(focusNames(groups, "环境变量怎么配置")).toContain("env.md");
  });

  it("blocks memory writes without frontmatter name or description", async () => {
    const { project } = memoryProject(1);
    const { pi, handlers } = createMockPi();
    workspaceMemory(pi);
    const write = async (path: string, content: string) =>
      await handlers.tool_call(
        { toolCallId: "w", toolName: "write", input: { path, content } },
        { cwd: project },
      );

    const blocked = await write(join(project, "pi-memory", "new.md"), "body only");
    expect(blocked.block).toBe(true);
    expect(blocked.reason).toContain("missing frontmatter");
    expect(blocked.reason).toContain("description:");
    const noName = await write(
      join(project, "pi-memory", "new.md"),
      "---\ndescription: when to read\n---\nbody",
    );
    expect(noName.block).toBe(true);
    expect(noName.reason).toContain("missing name");
    expect(
      (await write(join(project, "pi-memory", "new.md"), "---\nname: x\ndescription: |\n---\nbody"))
        .block,
    ).toBe(true);
    expect(
      await write(
        join(project, "pi-memory", "new.md"),
        "---\nname: x\ndescription: when to read\n---\nbody",
      ),
    ).toBeUndefined();
    expect(await write(join(project, "notes.md"), "body only")).toBeUndefined();
  });

  it("keeps @ paths literal and resolves Pi 1.11 Unicode-space spellings", async () => {
    const { project } = memoryProject(1);
    writeFileSync(
      join(project, "pi-memory", "会議 メモ.md"),
      "---\nname: 会议\ndescription: keep me\n---\nbody\n",
      "utf-8",
    );
    const { pi, handlers } = createMockPi();
    workspaceMemory(pi);
    const call = async (toolName: "write" | "edit", input: Record<string, unknown>) =>
      await handlers.tool_call(
        { toolCallId: "u", toolName, input } as Parameters<typeof handlers.tool_call>[0],
        { cwd: project },
      );

    expect(
      await call("write", {
        path: join(project, "@pi-memory", "new.md"),
        content: "body only",
      }),
    ).toBeUndefined();
    expect(
      await call("edit", {
        path: join(project, "@pi-memory", "memory-00.md"),
        edits: [{ oldText: "missing", newText: "x" }],
      }),
    ).toBeUndefined();

    expect(
      (
        await call("write", {
          path: join(project, "pi-memory", "新　文件.md"),
          content: "body only",
        })
      ).block,
    ).toBe(true);
    expect(
      (
        await call("edit", {
          path: join(project, "pi-memory", "会議　メモ.md"),
          edits: [{ oldText: "description: keep me", newText: "description: " }],
        })
      ).block,
    ).toBe(true);
    expect(
      await call("edit", {
        path: join(project, "pi-memory", "会議　メモ.md"),
        edits: [{ oldText: "body", newText: "changed" }],
      }),
    ).toBeUndefined();
  });

  it("validates edits against the resulting memory content", async () => {
    const { project } = memoryProject(1);
    writeFileSync(join(project, "pi-memory", "legacy.md"), "legacy body\n", "utf-8");
    writeFileSync(
      join(project, "pi-memory", "valid.md"),
      "---\nname: valid\ndescription: keep me\n---\nbody\n",
      "utf-8",
    );
    writeFileSync(
      join(project, "pi-memory", "crlf.md"),
      "---\r\nname: crlf\r\ndescription: keep\r\n---\r\nbody\r\n",
      "utf-8",
    );
    writeFileSync(
      join(project, "pi-memory", "dollar.md"),
      "---\nname: dollar\ndescription: keep me\n---\nbody\n",
      "utf-8",
    );
    const { pi, handlers } = createMockPi();
    workspaceMemory(pi);
    const edit = async (path: string, oldText: string, newText: string) =>
      await handlers.tool_call(
        { toolCallId: "e", toolName: "edit", input: { path, edits: [{ oldText, newText }] } },
        { cwd: project },
      );

    expect(
      (await edit(join(project, "pi-memory", "legacy.md"), "legacy body", "new body")).block,
    ).toBe(true);
    expect(
      await edit(
        join(project, "pi-memory", "legacy.md"),
        "legacy body",
        "---\nname: legacy\ndescription: when to read\n---\nlegacy body",
      ),
    ).toBeUndefined();
    expect(await edit(join(project, "pi-memory", "valid.md"), "body", "new body")).toBeUndefined();
    expect(
      (await edit(join(project, "pi-memory", "valid.md"), "description: keep me", "description: "))
        .block,
    ).toBe(true);
    expect(
      (await edit(join(project, "pi-memory", "valid.md"), "name: valid", "name: ")).block,
    ).toBe(true);
    expect(
      (await edit(join(project, "pi-memory", "crlf.md"), "description: keep\n", "")).block,
    ).toBe(true);
    expect(
      await edit(
        join(project, "pi-memory", "dollar.md"),
        "description: keep me",
        "description: $'",
      ),
    ).toBeUndefined();
  });

  it("mirrors Pi fuzzy matching when validating edits", async () => {
    const { project } = memoryProject(1);
    writeFileSync(
      join(project, "pi-memory", "curly.md"),
      "---\nname: curly\ndescription: don\u2019t use pnpm\n---\nbody\n",
      "utf-8",
    );
    writeFileSync(
      join(project, "pi-memory", "trailing.md"),
      "---\nname: trailing\ndescription: keep me\n---\nline one   \nline two\n",
      "utf-8",
    );
    writeFileSync(
      join(project, "pi-memory", "curly-body.md"),
      "---\nname: curly-body\ndescription: keep me\n---\nrun \u201cpnpm\u201d \u2014 now\n",
      "utf-8",
    );
    const { pi, handlers } = createMockPi();
    workspaceMemory(pi);
    const edit = async (path: string, oldText: string, newText: string) =>
      await handlers.tool_call(
        { toolCallId: "e", toolName: "edit", input: { path, edits: [{ oldText, newText }] } },
        { cwd: project },
      );

    const curlyDelete = await edit(
      join(project, "pi-memory", "curly.md"),
      "description: don't use pnpm",
      "description: ",
    );
    expect(curlyDelete.block).toBe(true);
    expect(curlyDelete.reason).toContain("missing description");
    expect(
      await edit(join(project, "pi-memory", "curly.md"), "don't use pnpm", "use npm"),
    ).toBeUndefined();
    expect(
      await edit(
        join(project, "pi-memory", "trailing.md"),
        "line one\nline two",
        "line one\nline changed",
      ),
    ).toBeUndefined();
    expect(
      await edit(
        join(project, "pi-memory", "curly-body.md"),
        'run "pnpm" - now',
        'run "pnpm" - fixed',
      ),
    ).toBeUndefined();
  });

  it("blocks memory edits whose result cannot be simulated", async () => {
    const { project } = memoryProject(1);
    writeFileSync(
      join(project, "pi-memory", "valid.md"),
      "---\nname: valid\ndescription: keep me\n---\nbody\n",
      "utf-8",
    );
    const { pi, handlers } = createMockPi();
    workspaceMemory(pi);
    const editMany = async (path: string, edits: Array<{ oldText: string; newText: string }>) =>
      await handlers.tool_call(
        { toolCallId: "e", toolName: "edit", input: { path, edits } },
        { cwd: project },
      );
    const path = join(project, "pi-memory", "valid.md");

    const missing = await editMany(path, [{ oldText: "name: new", newText: "name: " }]);
    expect(missing.block).toBe(true);
    expect(missing.reason).toContain("could not read the current memory file or apply this edit");
    expect((await editMany(path, [{ oldText: "---", newText: "x" }])).block).toBe(true);
    expect(
      (
        await editMany(path, [
          { oldText: "body", newText: "one" },
          { oldText: "od", newText: "two" },
        ])
      ).block,
    ).toBe(true);
    expect(
      await editMany(join(project, "notes.md"), [{ oldText: "missing", newText: "x" }]),
    ).toBeUndefined();
    expect(
      await editMany(path, [
        { oldText: "description: keep me", newText: "description: still here" },
      ]),
    ).toBeUndefined();
  });

  it("warns in /memory about files without frontmatter name or description", async () => {
    const { project } = memoryProject(1);
    writeFileSync(join(project, "pi-memory", "legacy.md"), "legacy body\n", "utf-8");
    writeFileSync(
      join(project, "pi-memory", "nameless.md"),
      "---\ndescription: has description\n---\nbody\n",
      "utf-8",
    );
    writeFileSync(
      join(project, "pi-memory", "weak.md"),
      "---\nname: weak\ndescription: 项目记录；需要时读\n---\nbody\n",
      "utf-8",
    );
    const { pi, commands, appendEntry } = createMockPi();
    workspaceMemory(pi);

    await commands.memory.handler("", { cwd: project, ui: { notify: vi.fn() } });

    expect(appendEntry).toHaveBeenCalledTimes(1);
    const data = appendEntry.mock.calls[0]?.[1] as { text: string };
    expect(data.text).toContain("Missing frontmatter:");
    expect(data.text).toContain("legacy.md (name, description)");
    expect(data.text).toContain("nameless.md (name)");
    expect(data.text).not.toContain("memory-00.md (");
    expect(data.text).toContain("Weak description: weak.md");
    expect(data.text).not.toContain("Weak description: memory-00.md");
  });

  it("derives body-prefix terms for Focus without injecting the body", async () => {
    const { agentDir, project } = memoryProject(0);
    writeMemoryFile(join(project, "pi-memory"), "build.md", "harbor 构建命令", "构建、编译");
    writeFileSync(
      join(project, "pi-memory", "weak.md"),
      "---\nname: harbor notes\ndescription: 项目记录；需要时读\n---\n记录：harbor 的接口约定值是 H1-api-345，涉及接口、API、前缀。\n",
      "utf-8",
    );
    resetMemoryScanCache();
    const groups = await memoryGroupsAsync(project, agentDir);
    expect(focusNames(groups, "How do I compile for harbor?")).toContain("build.md");
    expect(focusNames(groups, "Which memory records H1-api-345?")).toContain("weak.md");
    const text = await section(project, { agentDir });
    expect(text).not.toContain("H1-api-345");
  });

  it("keeps the per-turn prompt prefix token-neutral", async () => {
    const { agentDir, project } = memoryProject(1);
    const text = await section(project, { agentDir });
    const firstLine = text.split("\n")[0] ?? "";
    expect(firstLine).toBe(
      "Memory: read when relevant; write pi-memory/<name>.md (name/description: topic+when).",
    );
    expect(firstLine.length).toBeLessThanOrEqual(88);
  });
});
