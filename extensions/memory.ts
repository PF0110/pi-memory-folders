/**
 * Pi workspace memory.
 *
 * Discovers pi-memory/ folders like AGENTS.md: the global agent dir, then every
 * ancestor of the cwd (nearest last). Each memory is one markdown file; every
 * file's full body is loaded into the system prompt as project instructions,
 * exactly like AGENTS.md. The extension never creates or edits memory files.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const MEMORY_DIR = "pi-memory";

const INSTRUCTIONS =
  "Workspace memory: the pi-memory files below are loaded as project instructions. When something durable comes up (a lasting fact, preference, or decision), create or update pi-memory/<name>.md in the working directory with `name` and `description` frontmatter; the folder is created for you. Use the global ~/.pi/agent/pi-memory only when the user explicitly asks for a memory shared across projects.";

const NO_FILES =
  "Workspace memory: no memory files yet. When something durable comes up, create pi-memory/<name>.md in the working directory with `name` and `description` frontmatter. Use the global ~/.pi/agent/pi-memory only when the user explicitly asks for a memory shared across projects.";

export type MemoryLevel = "global" | "parent" | "project";

export interface MemoryDir {
  dir: string;
  level: MemoryLevel;
}

export interface MemoryFile {
  /** Absolute path with `/` separators. */
  path: string;
  /** Full file contents, without a leading BOM. */
  content: string;
}

export function getAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
}

/** Global first, then ancestors root-to-cwd so the nearest folder is last. */
export function discoverMemoryDirs(
  cwd: string,
  agentDir = getAgentDir(),
  stopAt?: string,
): MemoryDir[] {
  const dirs: MemoryDir[] = [];
  const seen = new Set<string>();
  const add = (dir: string, level: MemoryLevel) => {
    if (!seen.has(dir) && existsSync(dir)) {
      seen.add(dir);
      dirs.push({ dir, level });
    }
  };

  add(join(agentDir, MEMORY_DIR), "global");

  const stop = stopAt ? resolve(stopAt) : undefined;
  const chain: MemoryDir[] = [];
  let dir = cwd;
  while (true) {
    const memoryDir = join(dir, MEMORY_DIR);
    if (existsSync(memoryDir)) {
      chain.unshift({ dir: memoryDir, level: dir === cwd ? "project" : "parent" });
    }
    if (stop && resolve(dir) === stop) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  for (const entry of chain) add(entry.dir, entry.level);

  return dirs;
}

/** Full contents of every memory file, in discovery order and sorted per folder. */
export function memoryFiles(cwd: string, agentDir = getAgentDir(), stopAt?: string): MemoryFile[] {
  const files: MemoryFile[] = [];
  for (const { dir } of discoverMemoryDirs(cwd, agentDir, stopAt)) {
    let names: string[];
    try {
      names = readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
        .map((entry) => entry.name)
        .sort();
    } catch {
      continue;
    }
    for (const name of names) {
      try {
        const file = join(dir, name);
        files.push({
          path: file.replace(/\\/g, "/"),
          content: readFileSync(file, "utf-8").replace(/^\uFEFF/, ""),
        });
      } catch {
        // Unreadable file: skip it rather than failing the whole prompt.
      }
    }
  }
  return files;
}

export default function workspaceMemory(pi: ExtensionAPI) {
  pi.on("before_agent_start", async (event, ctx) => {
    const options = event.systemPromptOptions;
    if (!options) return;
    // Rescan each run so a memory written mid-session shows up on the next turn.
    const files = memoryFiles(ctx.cwd);

    // Keep pi's own context files (AGENTS.md and friends); replace anything a
    // previous run added, so cwd changes and rescans never duplicate entries.
    const contextFiles = options.contextFiles ?? (options.contextFiles = []);
    for (let i = contextFiles.length - 1; i >= 0; i--) {
      if (contextFiles[i].path.replace(/\\/g, "/").includes(`/${MEMORY_DIR}/`)) {
        contextFiles.splice(i, 1);
      }
    }
    contextFiles.push(...files);

    options.sections.memory = files.length > 0 ? INSTRUCTIONS : NO_FILES;
  });

  pi.registerCommand("memory", {
    description: "List the pi-memory files loaded into the system prompt",
    handler: async (_args, ctx) => {
      const files = memoryFiles(ctx.cwd);
      if (files.length === 0) {
        ctx.ui.notify(
          "No pi-memory files. Create pi-memory/<name>.md in the working directory to add one.",
          "info",
        );
        return;
      }
      ctx.ui.notify(files.map((file) => file.path).join("\n"), "info");
    },
  });
}
