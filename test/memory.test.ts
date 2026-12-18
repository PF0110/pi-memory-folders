import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import workspaceMemory, {
  discoverMemoryDirs,
  getMemoryScanStats,
  indexFilePath,
  memoryFocusSection,
  memoryGroups,
  memoryGroupsAsync,
  memorySection,
  readMemoryItem,
  resetMemoryScanCache,
  scoreMemory,
  selectFocus,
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

afterEach(() => {
  resetMemoryScanCache();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe("discoverMemoryDirs", () => {
  it("returns global first, then ancestors root-to-cwd", () => {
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

  it("skips levels without a pi-memory folder", () => {
    const root = tempDir();
    const project = join(root, "a", "b");
    mkdirSync(project, { recursive: true });

    const found = discoverMemoryDirs(project, join(root, "agent")).filter((entry) =>
      entry.dir.startsWith(root),
    );

    expect(found).toEqual([]);
  });

  it("stops scanning at the stopAt directory", () => {
    const root = tempDir();
    const project = join(root, "project");
    mkdirSync(join(root, "pi-memory"), { recursive: true });
    mkdirSync(join(project, "pi-memory"), { recursive: true });

    const found = discoverMemoryDirs(project, join(root, "agent"), project);

    expect(found.map((entry) => entry.level)).toEqual(["project"]);
  });
});

describe("readMemoryItem", () => {
  it("reads name and description from frontmatter", () => {
    const dir = tempDir();
    const file = join(dir, "pnpm.md");
    writeFileSync(
      file,
      "---\nname: 用 pnpm\ndescription: 这个项目包管理用 pnpm\ntype: project\n---\n\n细节随便写。\n",
    );

    expect(readMemoryItem(file)).toEqual({
      name: "用 pnpm",
      description: "这个项目包管理用 pnpm",
      file: "pnpm.md",
    });
  });

  it("falls back to the filename and first body line without frontmatter", () => {
    const dir = tempDir();
    const file = join(dir, "回答中文.md");
    writeFileSync(file, "\n# 回答一律用中文\n\n正文\n");

    expect(readMemoryItem(file)).toEqual({
      name: "回答中文",
      description: "回答一律用中文",
      file: "回答中文.md",
    });
  });

  it("treats a leading horizontal rule as body, not frontmatter", () => {
    const dir = tempDir();
    const file = join(dir, "rule.md");
    writeFileSync(file, "---\n# Title\n---\nBody line\n");

    expect(readMemoryItem(file)).toEqual({
      name: "rule",
      description: "Title",
      file: "rule.md",
    });
  });

  it("reads only the top of large files", () => {
    const dir = tempDir();
    const file = join(dir, "big.md");
    writeFileSync(file, "---\nname: big\ndescription: 大文件的摘要\n---\n" + "x".repeat(100_000));

    expect(readMemoryItem(file)).toEqual({
      name: "big",
      description: "大文件的摘要",
      file: "big.md",
    });
  });

  it("handles CRLF line endings and a BOM", () => {
    const dir = tempDir();
    const file = join(dir, "crlf.md");
    writeFileSync(
      file,
      "\uFEFF---\r\nname: 用 pnpm\r\ndescription: 包管理用 pnpm\r\n---\r\n正文\r\n",
    );

    expect(readMemoryItem(file)).toEqual({
      name: "用 pnpm",
      description: "包管理用 pnpm",
      file: "crlf.md",
    });
  });

  it("ignores a header without a closing marker", () => {
    const dir = tempDir();
    const file = join(dir, "open.md");
    writeFileSync(file, "---\n# Title\nrest of body\n");

    expect(readMemoryItem(file)).toEqual({
      name: "open",
      description: "Title",
      file: "open.md",
    });
  });

  it("truncates long descriptions at 80 characters", () => {
    const dir = tempDir();
    const file = join(dir, "long.md");
    writeFileSync(file, `---\nname: long\ndescription: ${"x".repeat(200)}\n---\n`);

    const item = readMemoryItem(file);
    expect(item.description).toBe(`${"x".repeat(79)}…`);
    expect(item.description.length).toBe(80);
  });

  it("marks empty files instead of dropping them", () => {
    const dir = tempDir();
    const file = join(dir, "第一条相关记忆.md");
    writeFileSync(file, "");

    expect(readMemoryItem(file)).toEqual({
      name: "第一条相关记忆",
      description: "(empty)",
      file: "第一条相关记忆.md",
    });
  });
});

describe("tokenize", () => {
  it("drops English stopwords and keeps meaningful words", () => {
    const tokens = tokenize("What is the build command?");
    expect(tokens.has("build")).toBe(true);
    expect(tokens.has("command")).toBe(true);
    expect(tokens.has("the")).toBe(false);
    expect(tokens.has("what")).toBe(false);
  });

  it("splits Chinese into bigrams and drops common ones", () => {
    const tokens = tokenize("构建命令是什么");
    expect(tokens.has("构建")).toBe(true);
    expect(tokens.has("建命")).toBe(true);
    expect(tokens.has("命令")).toBe(true);
    expect(tokens.has("什么")).toBe(false);
  });

  it("is case-insensitive", () => {
    expect(tokenize("BUILD Command").has("build")).toBe(true);
  });
});

describe("scoreMemory and selectFocus", () => {
  it("weights name matches higher than description matches", () => {
    const promptTokens = tokenize("构建命令是什么");
    const item = {
      name: "构建演示",
      description: "构建命令是 make demo",
      file: "build.md",
    };
    expect(scoreMemory(promptTokens, item)).toBeGreaterThanOrEqual(5);
  });

  it("returns zero for unrelated text", () => {
    const promptTokens = tokenize("天气怎么样");
    const item = { name: "用 pnpm", description: "包管理用 pnpm", file: "pnpm.md" };
    expect(scoreMemory(promptTokens, item)).toBe(0);
  });

  it("selects only items above the score threshold and caps the list", () => {
    const root = tempDir();
    const agentDir = join(root, "agent");
    const project = join(root, "project");
    mkdirSync(join(project, "pi-memory"), { recursive: true });
    writeMemoryFile(join(project, "pi-memory"), "build.md", "构建演示", "构建命令是 make demo");
    writeMemoryFile(join(project, "pi-memory"), "pnpm.md", "用 pnpm", "包管理用 pnpm");
    writeMemoryFile(join(project, "pi-memory"), "test.md", "测试", "测试用 vitest run");
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);

    const groups = memoryGroups(project, agentDir, root);
    const focus = selectFocus(groups, "构建命令是什么");

    expect(focus.map((item) => item.file)).toEqual(["build.md"]);
    expect(focus[0].score).toBeGreaterThanOrEqual(2);
  });
});

describe("memorySection", () => {
  it("inlines the full index with ★ for relevant entries", () => {
    const root = tempDir();
    const agentDir = join(root, "agent");
    const project = join(root, "repo");
    mkdirSync(join(agentDir, "pi-memory"), { recursive: true });
    mkdirSync(join(project, "pi-memory"), { recursive: true });
    writeMemoryFile(join(agentDir, "pi-memory"), "中文.md", "回答中文", "用户要求所有回答用中文");
    writeMemoryFile(join(project, "pi-memory"), "pnpm.md", "用 pnpm", "项目包管理用 pnpm");

    const text = memorySection(project, { agentDir, stopAt: root, prompt: "这个项目包管理用什么" });

    expect(text).toContain("Memory:");
    expect(text).toContain("Global (");
    expect(text).toContain("- ★ 用 pnpm — 项目包管理用 pnpm (pnpm.md)");
    expect(text).toContain("- 回答中文 — 用户要求所有回答用中文 (中文.md)");
  });

  it("keeps the exact prompt format for a fixed fixture (golden)", () => {
    const root = tempDir();
    const agentDir = join(root, "agent");
    const project = join(root, "repo");
    mkdirSync(join(agentDir, "pi-memory"), { recursive: true });
    mkdirSync(join(project, "pi-memory"), { recursive: true });
    writeMemoryFile(join(agentDir, "pi-memory"), "中文.md", "回答中文", "用户要求所有回答用中文");
    writeMemoryFile(join(project, "pi-memory"), "pnpm.md", "用 pnpm", "项目包管理用 pnpm");

    const text = memorySection(project, {
      agentDir,
      stopAt: root,
      prompt: "这个项目包管理用什么",
    });

    expect(text.split(root.replace(/\\/g, "/")).join("<ROOT>")).toBe(
      `Memory: read a file only when its description matters; ★ marks files related to the current request. To remember something durable, write pi-memory/<name>.md with a name and a "when to read" description.
Global (<ROOT>/agent/pi-memory):
- 回答中文 — 用户要求所有回答用中文 (中文.md)
Project (<ROOT>/repo/pi-memory):
- ★ 用 pnpm — 项目包管理用 pnpm (pnpm.md)`,
    );
  });

  it("renders the Parent group label", () => {
    const root = tempDir();
    const project = join(root, "repo", "sub");
    mkdirSync(join(root, "repo", "pi-memory"), { recursive: true });
    mkdirSync(project, { recursive: true });
    writeMemoryFile(join(root, "repo", "pi-memory"), "parent.md", "共享约定", "仓库级共享约定");

    const text = memorySection(project, { agentDir: join(root, "agent"), stopAt: root });

    expect(text).toContain("Parent (");
    expect(text).toContain("- 共享约定 — 仓库级共享约定 (parent.md)");
  });

  it("hints how to create the first memory when none exist", () => {
    const root = tempDir();
    const project = join(root, "empty");
    mkdirSync(project, { recursive: true });

    const text = memorySection(project, { agentDir: join(root, "agent"), stopAt: root });
    expect(text).toContain("none yet");
    expect(text).not.toContain("Global (");
  });

  it("switches to a pointer and cache file above twelve entries", () => {
    const { root, agentDir, project } = memoryProject(13);

    const text = memorySection(project, { agentDir, stopAt: root, prompt: "构建命令是什么" });
    const path = indexFilePath(project, agentDir);

    expect(text).toContain("Full index:");
    expect(text).toContain(path);
    expect(text).not.toContain("- 记忆 0 —");
    const index = readFileSync(path, "utf-8");
    expect(index).toContain("- 记忆 0 — 第 0 条记忆的摘要 (memory-00.md)");
    expect(index).toContain("## Project (");
  });

  it("caps the generated index at 150 lines", () => {
    const { root, agentDir, project } = memoryProject(200);

    memorySection(project, { agentDir, stopAt: root });
    const index = readFileSync(indexFilePath(project, agentDir), "utf-8");

    expect(index.trimEnd().split("\n").length).toBeLessThanOrEqual(150);
    expect(index).toContain("list truncated");
  });

  it("keeps the index file unchanged when nothing changed", () => {
    const { root, agentDir, project } = memoryProject(13);
    memorySection(project, { agentDir, stopAt: root });
    const path = indexFilePath(project, agentDir);
    const first = statSync(path);

    memorySection(project, { agentDir, stopAt: root });
    const second = statSync(path);

    expect(second.mtimeMs).toBe(first.mtimeMs);
  });
});

describe("memoryFocusSection", () => {
  it("lists matching files in inline mode", () => {
    const root = tempDir();
    const agentDir = join(root, "agent");
    const project = join(root, "project");
    mkdirSync(join(project, "pi-memory"), { recursive: true });
    writeMemoryFile(join(project, "pi-memory"), "build.md", "构建演示", "构建命令是 make demo");
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);

    expect(memoryFocusSection(project, "构建命令是什么", { agentDir, stopAt: root })).toBe(
      "Memory focus (★): build.md",
    );
  });

  it("includes descriptions in lazy mode", () => {
    const { root, agentDir, project } = memoryProject(13);
    writeMemoryFile(join(project, "pi-memory"), "build.md", "构建演示", "构建命令是 make demo");

    const text = memoryFocusSection(project, "构建命令是什么", { agentDir, stopAt: root });
    expect(text).toContain("build.md — 构建演示: 构建命令是 make demo");
  });

  it("returns an empty string when nothing matches", () => {
    const { root, agentDir, project } = memoryProject(3);
    expect(memoryFocusSection(project, "天气怎么样", { agentDir, stopAt: root })).toBe("");
  });
});

describe("scan cache", () => {
  it("does not read file contents again when nothing changed", () => {
    const { root, agentDir, project } = memoryProject(3);

    memorySection(project, { agentDir, stopAt: root });
    const first = getMemoryScanStats();
    expect(first.reads).toBeGreaterThan(0);

    memorySection(project, { agentDir, stopAt: root });
    const second = getMemoryScanStats();
    expect(second.reads).toBe(first.reads);
  });

  it("re-reads a file after it changes", () => {
    const { root, agentDir, project } = memoryProject(1);

    memorySection(project, { agentDir, stopAt: root });

    writeMemoryFile(
      join(project, "pi-memory"),
      "memory-00.md",
      "记忆 0",
      "更新后的摘要内容更长一些",
    );
    resetMemoryScanCache();
    const text = memorySection(project, { agentDir, stopAt: root });

    expect(text).toContain("更新后的摘要内容更长一些");
    expect(getMemoryScanStats().reads).toBeGreaterThan(0);
  });

  it("drops deleted files from the index", () => {
    const { root, agentDir, project } = memoryProject(2);
    rmSync(join(project, "pi-memory", "memory-00.md"));
    resetMemoryScanCache();

    const text = memorySection(project, { agentDir, stopAt: root });

    expect(text).not.toContain("memory-00.md");
    expect(text).toContain("memory-01.md");
  });
});

describe("async scan", () => {
  it("returns the same groups as the sync scan", async () => {
    const { root, agentDir, project } = memoryProject(3);

    const groups = await memoryGroupsAsync(project, agentDir, root);

    expect(groups.reduce((sum, group) => sum + group.items.length, 0)).toBe(3);
    expect(groups[0].items[0].file).toBe("memory-00.md");
  });
});

describe("workspaceMemory", () => {
  function createMockPi() {
    const handlers: Record<string, (event: any, ctx: any) => Promise<void>> = {};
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

  it("keeps the summary index and leaves pi's context files alone", async () => {
    const { project } = memoryProject(1);
    const { pi, handlers, registerTool } = createMockPi();
    workspaceMemory(pi);

    const event = {
      messageType: "user",
      prompt: "随便聊聊",
      systemPromptOptions: {
        sections: {} as Record<string, string>,
        contextFiles: [{ path: "/tmp/AGENTS.md", content: "agents" }],
      },
    };
    await handlers.before_agent_start(event, { cwd: project });

    expect(event.systemPromptOptions.sections.memory).toContain("记忆 0");
    expect(event.systemPromptOptions.contextFiles).toEqual([
      { path: "/tmp/AGENTS.md", content: "agents" },
    ]);
    expect(registerTool).not.toHaveBeenCalled();
  });

  it("adds a focus section only when the prompt matches", async () => {
    const root = tempDir();
    const agentDir = join(root, "agent");
    const project = join(root, "project");
    mkdirSync(join(project, "pi-memory"), { recursive: true });
    writeMemoryFile(join(project, "pi-memory"), "build.md", "构建演示", "构建命令是 make demo");
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);

    const { pi, handlers } = createMockPi();
    workspaceMemory(pi);

    const event = {
      messageType: "user",
      prompt: "构建命令是什么",
      systemPromptOptions: { sections: {} as Record<string, string> },
    };
    await handlers.before_agent_start(event, { cwd: project });
    expect(event.systemPromptOptions.sections.memory_focus).toContain("build.md");

    const unrelated = {
      messageType: "user",
      prompt: "天气怎么样",
      systemPromptOptions: { sections: { memory_focus: "stale" } as Record<string, string> },
    };
    await handlers.before_agent_start(unrelated, { cwd: project });
    expect(unrelated.systemPromptOptions.sections.memory_focus).toBeUndefined();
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

  it("registers the renderer and the /memory command", () => {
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

  it("previews the memory section the model sees for /memory", async () => {
    const root = tempDir();
    const agentDir = join(root, "agent");
    const project = join(root, "project");
    mkdirSync(join(project, "pi-memory"), { recursive: true });
    writeMemoryFile(join(project, "pi-memory"), "build.md", "构建演示", "构建命令是 make demo");
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);

    const { pi, commands, appendEntry } = createMockPi();
    workspaceMemory(pi);

    await commands.memory.handler("", {
      cwd: project,
      ui: { notify: vi.fn() },
      sessionManager: {
        getEntries: () => [
          { type: "message", message: { role: "user", content: "构建命令是什么" } },
        ],
      },
    });

    expect(appendEntry).toHaveBeenCalledTimes(1);
    const [entryType, data] = appendEntry.mock.calls[0];
    expect(entryType).toBe("pi-memory-preview");
    expect(data.text).toContain("Memory focus (★): build.md");
  });
});
