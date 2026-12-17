import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import workspaceMemory, { discoverMemoryDirs, memoryFiles } from "../extensions/memory.js";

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

describe("memoryFiles", () => {
  it("returns full bodies in discovery order: global, parent, project", () => {
    const root = tempDir();
    const agentDir = join(root, "agent");
    const project = join(root, "repo", "sub");
    mkdirSync(join(agentDir, "pi-memory"), { recursive: true });
    mkdirSync(join(root, "repo", "pi-memory"), { recursive: true });
    mkdirSync(join(project, "pi-memory"), { recursive: true });
    writeFileSync(
      join(agentDir, "pi-memory", "a.md"),
      "---\nname: 全局\ndescription: 全局约定\n---\n全局正文",
    );
    writeFileSync(join(root, "repo", "pi-memory", "b.md"), "仓库正文");
    writeFileSync(
      join(project, "pi-memory", "c.md"),
      "---\nname: 项目\ndescription: 项目约定\n---\n项目正文",
    );

    const files = memoryFiles(project, agentDir, root);

    expect(files.map((file) => file.path.split("/").pop())).toEqual(["a.md", "b.md", "c.md"]);
    expect(files[0].content).toContain("全局正文");
    expect(files[1].content).toBe("仓库正文");
    expect(files[2].content).toContain("项目正文");
    expect(files.every((file) => !file.path.includes("\\"))).toBe(true);
  });

  it("skips non-markdown files and strips a leading BOM", () => {
    const root = tempDir();
    const project = join(root, "project");
    mkdirSync(join(project, "pi-memory"), { recursive: true });
    writeFileSync(join(project, "pi-memory", "note.md"), "\uFEFF正文");
    writeFileSync(join(project, "pi-memory", "notes.txt"), "not a memory");
    writeFileSync(join(project, "pi-memory", "empty.md"), "");

    const files = memoryFiles(project, join(root, "agent"), root);

    expect(files.map((file) => file.path.split("/").pop())).toEqual(["empty.md", "note.md"]);
    expect(files[0].content).toBe("");
    expect(files[1].content).toBe("正文");
  });

  it("returns nothing when no pi-memory folder exists", () => {
    const root = tempDir();
    const project = join(root, "project");
    mkdirSync(project, { recursive: true });

    expect(memoryFiles(project, join(root, "agent"), root)).toEqual([]);
  });
});

describe("workspaceMemory", () => {
  function createMockPi() {
    const handlers: Record<string, (event: any, ctx: any) => Promise<void>> = {};
    const registerTool = vi.fn();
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
        registerCommand(name: string, options: any) {
          commands[name] = options;
        },
      } as any,
      handlers,
      registerTool,
      commands,
    };
  }

  it("loads memory bodies as context files and keeps pi's own context files", async () => {
    const root = tempDir();
    const agentDir = join(root, "agent");
    const project = join(root, "project");
    mkdirSync(agentDir);
    mkdirSync(join(project, "pi-memory"), { recursive: true });
    writeFileSync(
      join(project, "pi-memory", "first.md"),
      "---\nname: 第一条\ndescription: 第一条记忆\n---\n正文内容",
    );
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);

    const { pi, handlers, registerTool, commands } = createMockPi();
    workspaceMemory(pi);

    const event = {
      systemPromptOptions: {
        sections: {} as Record<string, string>,
        contextFiles: [{ path: "/tmp/AGENTS.md", content: "agents" }],
      },
    };
    await handlers.before_agent_start(event, { cwd: project });

    const { contextFiles, sections } = event.systemPromptOptions;
    expect(contextFiles[0]).toEqual({ path: "/tmp/AGENTS.md", content: "agents" });
    expect(contextFiles.some((file) => file.path.endsWith("/pi-memory/first.md"))).toBe(true);
    const memoryFile = contextFiles.find((file) => file.path.endsWith("first.md"));
    expect(memoryFile?.content).toContain("正文内容");
    expect(sections.memory).toContain("pi-memory/");
    expect(registerTool).not.toHaveBeenCalled();
    expect(commands.memory).toBeDefined();
  });

  it("refreshes on new files without duplicating entries", async () => {
    const root = tempDir();
    const agentDir = join(root, "agent");
    const project = join(root, "project");
    mkdirSync(agentDir);
    mkdirSync(join(project, "pi-memory"), { recursive: true });
    writeFileSync(
      join(project, "pi-memory", "first.md"),
      "---\nname: 第一条\ndescription: 第一条记忆\n---\n",
    );
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);

    const { pi, handlers } = createMockPi();
    workspaceMemory(pi);

    const event = {
      systemPromptOptions: {
        sections: {} as Record<string, string>,
        contextFiles: [] as Array<{ path: string; content: string }>,
      },
    };
    await handlers.before_agent_start(event, { cwd: project });
    writeFileSync(
      join(project, "pi-memory", "second.md"),
      "---\nname: 第二条\ndescription: 第二条记忆\n---\n",
    );
    await handlers.before_agent_start(event, { cwd: project });

    const memoryPaths = event.systemPromptOptions.contextFiles.map((file: any) => file.path);
    expect(memoryPaths.filter((path: string) => path.endsWith("first.md"))).toHaveLength(1);
    expect(memoryPaths.filter((path: string) => path.endsWith("second.md"))).toHaveLength(1);
  });

  it("hints how to create the first memory when none exist", async () => {
    const root = tempDir();
    const project = join(root, "empty");
    mkdirSync(project, { recursive: true });
    vi.stubEnv("PI_CODING_AGENT_DIR", join(root, "agent"));

    const { pi, handlers } = createMockPi();
    workspaceMemory(pi);

    const event = {
      systemPromptOptions: {
        sections: {} as Record<string, string>,
        contextFiles: [] as Array<{ path: string; content: string }>,
      },
    };
    await handlers.before_agent_start(event, { cwd: project });

    expect(event.systemPromptOptions.contextFiles).toEqual([]);
    expect(event.systemPromptOptions.sections.memory).toContain("no memory files yet");
  });

  it("lists loaded files for the /memory command", async () => {
    const root = tempDir();
    const agentDir = join(root, "agent");
    const project = join(root, "project");
    mkdirSync(agentDir);
    mkdirSync(join(project, "pi-memory"), { recursive: true });
    writeFileSync(join(project, "pi-memory", "first.md"), "---\nname: 第一条\n---\n");
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);

    const { pi, commands } = createMockPi();
    workspaceMemory(pi);

    const notify = vi.fn();
    await commands.memory.handler("", { cwd: project, ui: { notify } });

    expect(notify).toHaveBeenCalledWith(expect.stringContaining("first.md"), "info");
  });
});
