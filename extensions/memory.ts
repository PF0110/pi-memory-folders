/**
 * Pi workspace memory.
 *
 * Discovers pi-memory/ folders like AGENTS.md: the global agent dir, then every
 * ancestor of the cwd (nearest last). Each memory is one markdown file with
 * `name` and `description` frontmatter. Only the summaries form an index in the
 * system prompt; bodies stay out of context until the model decides to read
 * them. A collapsible session-start entry shows the developer which files are
 * loaded, without spending any LLM context. The extension never creates or
 * edits memory files.
 */

import { closeSync, existsSync, openSync, readdirSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";

const MEMORY_DIR = "pi-memory";
const ENTRY_TYPE = "pi-memory-index";
const MAX_DESCRIPTION = 80;
// shortcut: a frontmatter block longer than 4 KB loses its fields and falls
// back to the body summary; fields are one line each, so real files never hit it.
const READ_PREFIX = 4096;

const INSTRUCTIONS =
  "Memory: read a file only when its description matters. To remember something durable, write pi-memory/<name>.md with name and description frontmatter.";

const NO_FILES =
  "Memory: none yet. Write pi-memory/<name>.md with name and description frontmatter when something durable comes up.";

export type MemoryLevel = "global" | "parent" | "project";

export interface MemoryDir {
  dir: string;
  level: MemoryLevel;
}

export interface MemoryItem {
  name: string;
  description: string;
  file: string;
}

export interface MemoryGroup {
  dir: string;
  level: MemoryLevel;
  items: MemoryItem[];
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

function readPrefix(file: string): string {
  try {
    const fd = openSync(file, "r");
    try {
      const buffer = Buffer.alloc(READ_PREFIX);
      const bytes = readSync(fd, buffer, 0, READ_PREFIX, 0);
      return buffer.toString("utf-8", 0, bytes).replace(/^\uFEFF/, "");
    } finally {
      closeSync(fd);
    }
  } catch {
    return "";
  }
}

function parseFrontmatter(text: string): { name: string; description: string; bodyStart: number } {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return { name: "", description: "", bodyStart: 0 };

  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === "---") {
      end = i;
      break;
    }
  }
  if (end === -1) return { name: "", description: "", bodyStart: 0 };

  let name = "";
  let description = "";
  for (let i = 1; i < end; i++) {
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(lines[i]);
    if (!match) continue;
    const value = match[2].trim().replace(/^["']|["']$/g, "");
    if (match[1] === "name") name = value;
    else if (match[1] === "description") description = value;
  }
  // A leading `---` can be a markdown rule, not frontmatter. Only trust the
  // block when it actually carries one of our fields.
  if (!name && !description) return { name: "", description: "", bodyStart: 0 };
  return { name, description, bodyStart: end + 1 };
}

function firstBodyLine(text: string, from: number): string {
  for (const line of text.split(/\r?\n/).slice(from)) {
    const trimmed = line.trim();
    if (/^[-*_]{3,}$/.test(trimmed)) continue;
    const cleaned = trimmed.replace(/^#+\s*/, "");
    if (cleaned) return cleaned;
  }
  return "";
}

function clip(text: string): string {
  return text.length > MAX_DESCRIPTION ? `${text.slice(0, MAX_DESCRIPTION - 1)}…` : text;
}

export function readMemoryItem(file: string, fileName = basename(file)): MemoryItem {
  const text = readPrefix(file);
  const { name, description, bodyStart } = parseFrontmatter(text);
  return {
    name: name || fileName.replace(/\.md$/i, ""),
    description: clip(description || firstBodyLine(text, bodyStart) || "(empty)"),
    file: fileName,
  };
}

export function listMemoryItems(dir: string): MemoryItem[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
      .map((entry) => entry.name)
      .sort()
      .map((file) => readMemoryItem(join(dir, file), file));
  } catch {
    return [];
  }
}

/** Discovered folders that actually hold at least one memory file. */
export function memoryGroups(
  cwd: string,
  agentDir = getAgentDir(),
  stopAt?: string,
): MemoryGroup[] {
  return discoverMemoryDirs(cwd, agentDir, stopAt)
    .map(({ dir, level }) => ({ dir, level, items: listMemoryItems(dir) }))
    .filter((group) => group.items.length > 0);
}

export function memorySection(cwd: string, agentDir = getAgentDir(), stopAt?: string): string {
  const groups = memoryGroups(cwd, agentDir, stopAt);
  if (groups.length === 0) return NO_FILES;

  const parts = [INSTRUCTIONS];
  for (const { dir, level, items } of groups) {
    const label = level === "global" ? "Global" : level === "project" ? "Project" : "Parent";
    parts.push(`${label} (${dir.replace(/\\/g, "/")}):`);
    for (const item of items) {
      parts.push(`- ${item.name} — ${item.description} (${item.file})`);
    }
  }
  return parts.join("\n");
}

interface EntryGroup {
  dir: string;
  level: MemoryLevel;
  files: string[];
}

export default function workspaceMemory(pi: ExtensionAPI) {
  pi.on("before_agent_start", async (event, ctx) => {
    if (!event.systemPromptOptions) return;
    // Rescan each run so a memory written mid-session shows up on the next turn.
    event.systemPromptOptions.sections.memory = memorySection(ctx.cwd);
  });

  pi.registerEntryRenderer(ENTRY_TYPE, (entry, { expanded }, theme) => {
    const data = entry.data as { groups: EntryGroup[] };
    const count = data.groups.reduce((sum, group) => sum + group.files.length, 0);
    const levels = data.groups
      .map((group) => group.level)
      .filter((level, index, all) => all.indexOf(level) === index)
      .join(", ");
    const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
    const summary = `pi-memory · ${count} file${count === 1 ? "" : "s"}`;
    const hint = expanded ? "" : " · Ctrl+O to expand";
    box.addChild(new Text(`${theme.bold(summary)} ${theme.fg("dim", `(${levels}${hint})`)}`));
    if (expanded) {
      for (const group of data.groups) {
        box.addChild(new Text(theme.fg("dim", group.dir)));
        for (const file of group.files) {
          box.addChild(new Text(`  ${file}`));
        }
      }
    }
    return box;
  });

  pi.on("session_start", async (event, ctx) => {
    // One visible marker per fresh session; resumes already carry the old one.
    if (event.reason !== "startup" && event.reason !== "new") return;
    const groups = memoryGroups(ctx.cwd);
    if (groups.length === 0) return;
    pi.appendEntry(ENTRY_TYPE, {
      groups: groups.map(({ dir, level, items }) => ({
        dir: dir.replace(/\\/g, "/"),
        level,
        files: items.map((item) => `${item.name} — ${item.description} (${item.file})`),
      })),
    });
  });

  pi.registerCommand("memory", {
    description: "List the pi-memory files discovered for this session",
    handler: async (_args, ctx) => {
      const groups = memoryGroups(ctx.cwd);
      if (groups.length === 0) {
        ctx.ui.notify(
          "No pi-memory files. Create pi-memory/<name>.md in the working directory to add one.",
          "info",
        );
        return;
      }
      const lines = groups.map(
        (group) =>
          `${group.dir.replace(/\\/g, "/")}:\n${group.items.map((item) => `  ${item.file}`).join("\n")}`,
      );
      ctx.ui.notify(lines.join("\n"), "info");
    },
  });
}
