import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import workspaceMemory, {
  discoverMemoryDirs,
  memoryGroups,
  memorySection,
  readMemoryItem,
} from "../extensions/memory.js";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-memory-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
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

describe("memoryGroups", () => {
  it("keeps only folders that hold memory files", () => {
    const root = tempDir();
    const agentDir = join(root, "agent");
    const project = join(root, "project");
    mkdirSync(join(agentDir, "pi-memory"), { recursive: true });
    mkdirSync(join(project, "pi-memory"), { recursive: true });
    writeFileSync(join(project, "pi-memory", "pnpm.md"), "---\nname: 用 pnpm\n---\n");

    const groups = memoryGroups(project, agentDir, root);

    expect(groups.map((group) => group.level)).toEqual(["project"]);
    expect(groups[0].items.map((item) => item.file)).toEqual(["pnpm.md"]);
  });
});

describe("memorySection", () => {
  it("groups entries by level with their descriptions", () => {
    const root = tempDir();
    const agentDir = join(root, "agent");
    const project = join(root, "repo");
    mkdirSync(join(agentDir, "pi-memory"), { recursive: true });
    mkdirSync(join(project, "pi-memory"), { recursive: true });
    writeFileSync(
      join(agentDir, "pi-memory", "中文.md"),
      "---\nname: 回答中文\ndescription: 用户要求所有回答用中文\n---\n",
    );
    writeFileSync(
      join(project, "pi-memory", "pnpm.md"),
      "---\nname: 用 pnpm\ndescription: 项目包管理用 pnpm\n---\n",
    );

    const text = memorySection(project, agentDir, root);

    expect(text).toContain("Memory:");
    expect(text).toContain("Global (");
    expect(text).toContain("- 回答中文 — 用户要求所有回答用中文 (中文.md)");
    expect(text).toContain("Project (");
    expect(text).toContain("- 用 pnpm — 项目包管理用 pnpm (pnpm.md)");
  });

  it("renders the Parent group label", () => {
    const root = tempDir();
    const project = join(root, "repo", "sub");
    mkdirSync(join(root, "repo", "pi-memory"), { recursive: true });
    mkdirSync(project, { recursive: true });
    writeFileSync(
      join(root, "repo", "pi-memory", "parent.md"),
      "---\nname: 共享约定\ndescription: 仓库级共享约定\n---\n",
    );

    const text = memorySection(project, join(root, "agent"), root);

    expect(text).toContain("Parent (");
    expect(text).toContain("- 共享约定 — 仓库级共享约定 (parent.md)");
  });

  it("hints how to create the first memory when none exist", () => {
    const root = tempDir();
    const project = join(root, "empty");
    mkdirSync(project, { recursive: true });

    const text = memorySection(project, join(root, "agent"), root);
    expect(text).toContain("none yet");
    expect(text).not.toContain("Global (");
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

  function memoryProject(): { root: string; agentDir: string; project: string } {
    const root = tempDir();
    const agentDir = join(root, "agent");
    const project = join(root, "project");
    mkdirSync(agentDir);
    mkdirSync(join(project, "pi-memory"), { recursive: true });
    writeFileSync(
      join(project, "pi-memory", "first.md"),
      "---\nname: 第一条\ndescription: 第一条记忆\n---\n正文秘密\n",
    );
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
    return { root, agentDir, project };
  }

  it("keeps the summary index and leaves pi's context files alone", async () => {
    const { project } = memoryProject();
    const { pi, handlers, registerTool } = createMockPi();
    workspaceMemory(pi);

    const event = {
      systemPromptOptions: {
        sections: {} as Record<string, string>,
        contextFiles: [{ path: "/tmp/AGENTS.md", content: "agents" }],
      },
    };
    await handlers.before_agent_start(event, { cwd: project });

    expect(event.systemPromptOptions.sections.memory).toContain("第一条记忆");
    expect(event.systemPromptOptions.sections.memory).not.toContain("正文秘密");
    expect(event.systemPromptOptions.contextFiles).toEqual([
      { path: "/tmp/AGENTS.md", content: "agents" },
    ]);
    expect(registerTool).not.toHaveBeenCalled();
  });

  it("appends one visible entry on fresh sessions only", async () => {
    const { project } = memoryProject();
    const { pi, handlers, appendEntry } = createMockPi();
    workspaceMemory(pi);

    await handlers.session_start({ reason: "resume" }, { cwd: project });
    await handlers.session_start({ reason: "reload" }, { cwd: project });
    expect(appendEntry).not.toHaveBeenCalled();

    await handlers.session_start({ reason: "startup" }, { cwd: project });
    expect(appendEntry).toHaveBeenCalledTimes(1);
    const [entryType, data] = appendEntry.mock.calls[0];
    expect(entryType).toBe("pi-memory-index");
    expect(data.groups[0].files[0]).toContain("first.md");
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
    const { project } = memoryProject();
    const { pi, renderers, commands } = createMockPi();
    workspaceMemory(pi);

    expect(renderers["pi-memory-index"]).toBeDefined();
    expect(commands.memory).toBeDefined();

    const entry = {
      data: { groups: [{ dir: "/p/pi-memory", level: "project", files: ["a — x (a.md)"] }] },
    };
    const collapsed = renderers["pi-memory-index"](entry, { expanded: false }, theme);
    const expanded = renderers["pi-memory-index"](entry, { expanded: true }, theme);
    expect(collapsed.children).toHaveLength(1);
    expect(expanded.children.length).toBeGreaterThan(1);
    expect(project).toBeTruthy();
  });

  it("lists files for the /memory command", async () => {
    const { project } = memoryProject();
    const { pi, commands } = createMockPi();
    workspaceMemory(pi);

    const notify = vi.fn();
    await commands.memory.handler("", { cwd: project, ui: { notify } });

    expect(notify).toHaveBeenCalledWith(expect.stringContaining("first.md"), "info");
  });
});
