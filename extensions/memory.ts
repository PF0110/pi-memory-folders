/**
 * Pi workspace memory.
 *
 * Discovers pi-memory/ folders like AGENTS.md: the global agent dir, then every
 * ancestor of the cwd (nearest last). Each memory is one markdown file with
 * `name` and `description` frontmatter. Only the summaries form an index in the
 * system prompt; bodies stay out of context until the model decides to read
 * them. Small indexes are inlined; large ones move to a generated index file
 * the model can read on demand. A collapsible session-start entry shows the
 * developer which files are loaded, without spending any LLM context. The
 * extension never creates or edits memory files.
 */

import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  type FSWatcher,
  promises as fsp,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  watch,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";

const MEMORY_DIR = "pi-memory";
const ENTRY_TYPE = "pi-memory-index";
const PREVIEW_TYPE = "pi-memory-preview";
const MAX_DESCRIPTION = 80;
// Body text used only for relevance scoring, never rendered into the prompt.
const BODY_HINT_CHARS = 200;
const MAX_BODY_SCORE = 2;
// shortcut: a frontmatter block longer than 4 KB loses its fields and falls
// back to the body summary; fields are one line each, so real files never hit it.
const READ_PREFIX = 4096;
const READ_PROBE = 512;
// Inline the full index while it stays small; above this the prompt keeps only
// a pointer and the full index moves to a generated cache file.
const FULL_INDEX_MAX = 12;
const MAX_FOCUS = 6;
const MIN_SCORE = 2;
// Keep entries close to the best match, so a common word shared by many
// memories cannot star unrelated files.
const RELATIVE_THRESHOLD = 0.7;
const INDEX_MAX_LINES = 150;
const INDEX_MAX_BYTES = 12 * 1024;
// Trust the watcher-backed cache between periodic stat validations.
const VALIDATION_INTERVAL_MS = 5 * 60_000;

const INSTRUCTIONS =
  'Memory: read a file only when its description matters; ★ marks files related to the current request. To remember something durable, write pi-memory/<name>.md with a name and a "when to read" description.';

const NO_FILES =
  'Memory: none yet. Write pi-memory/<name>.md with a name and a "when to read" description when something durable comes up.';

const EN_STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "is",
  "are",
  "was",
  "were",
  "to",
  "of",
  "in",
  "on",
  "at",
  "for",
  "with",
  "and",
  "or",
  "not",
  "this",
  "that",
  "these",
  "those",
  "from",
  "by",
  "as",
  "be",
  "it",
  "its",
  "what",
  "when",
  "how",
  "why",
  "which",
  "do",
  "does",
  "did",
  "can",
  "could",
  "should",
  "would",
  "will",
  "you",
  "your",
  "i",
  "we",
  "my",
  "our",
]);

const CJK_STOP_BIGRAMS = new Set([
  "什么",
  "怎么",
  "这个",
  "那个",
  "我们",
  "你们",
  "他们",
  "可以",
  "一下",
  "如何",
  "是不",
  "不是",
  "一个",
  "没有",
  "现在",
  "还是",
  "就是",
  "如果",
  "因为",
  "所以",
]);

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

export interface FocusItem extends MemoryItem {
  dir: string;
  score: number;
}

export interface MemorySectionOptions {
  prompt?: string;
  agentDir?: string;
  stopAt?: string;
}

interface ScanStats {
  hits: number;
  misses: number;
  reads: number;
  watcherEvents: number;
}

interface ScoredTokens {
  name: Set<string>;
  description: Set<string>;
  file: Set<string>;
}

interface FileCacheValue {
  mtimeMs: number;
  size: number;
  item: MemoryItem;
  tokens: ScoredTokens;
  bodyHint: string;
}

interface Posting {
  index: number;
  weight: number;
  body: boolean;
}

interface FocusIndex {
  entries: Array<{ item: MemoryItem; dir: string }>;
  postings: Map<string, Posting[]>;
}

const fileCache = new Map<string, FileCacheValue>();
const bodyHints = new Map<string, string>();
const indexByGroups = new WeakMap<MemoryGroup[], FocusIndex>();
const dirCache = new Map<string, { mtimeMs: number; names: string[] }>();
const watchers = new Map<string, FSWatcher>();
const scanStats: ScanStats = { hits: 0, misses: 0, reads: 0, watcherEvents: 0 };
const indexFileCache = new Map<string, { content: string; generation: number }>();
const sectionCache = new Map<string, { generation: number; text: string }>();
const groupsCache = new Map<string, { generation: number; groups: MemoryGroup[] }>();
let cacheGeneration = 0;
let lastValidationAt = 0;
let validateAll = false;

export function resetMemoryScanCache(): void {
  fileCache.clear();
  bodyHints.clear();
  dirCache.clear();
  indexFileCache.clear();
  sectionCache.clear();
  groupsCache.clear();
  cacheGeneration = 0;
  for (const watcher of watchers.values()) watcher.close();
  watchers.clear();
  scanStats.hits = 0;
  scanStats.misses = 0;
  scanStats.reads = 0;
  scanStats.watcherEvents = 0;
  lastValidationAt = 0;
  validateAll = false;
}

export function getMemoryScanStats(): ScanStats & { watchers: number } {
  return { ...scanStats, watchers: watchers.size };
}

export function getAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
}

function ensureWatcher(dir: string): void {
  if (watchers.has(dir)) return;
  try {
    const watcher = watch(dir, { persistent: false }, () => {
      scanStats.watcherEvents += 1;
      cacheGeneration += 1;
      dirCache.delete(dir);
      const prefix = dir.endsWith(sep) ? dir : `${dir}${sep}`;
      for (const key of fileCache.keys()) {
        if (key.startsWith(prefix) || key.startsWith(`${dir}/`)) {
          fileCache.delete(key);
          bodyHints.delete(key);
        }
      }
    });
    watcher.on("error", () => {
      watcher.close();
      watchers.delete(dir);
    });
    watchers.set(dir, watcher);
  } catch {
    // Watch unavailable: stat-based validation still keeps results fresh.
  }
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
      ensureWatcher(dir);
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

function readBytes(file: string, size: number): string {
  try {
    const fd = openSync(file, "r");
    try {
      const buffer = Buffer.alloc(size);
      const bytes = readSync(fd, buffer, 0, size, 0);
      return buffer.toString("utf-8", 0, bytes).replace(/^\uFEFF/, "");
    } finally {
      closeSync(fd);
    }
  } catch {
    return "";
  }
}

function hasCompleteFrontmatter(text: string): boolean {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return false;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === "---") return true;
  }
  return false;
}

function readPrefix(file: string): string {
  const probe = readBytes(file, READ_PROBE);
  if (probe.startsWith("---") && !hasCompleteFrontmatter(probe)) {
    return readBytes(file, READ_PREFIX);
  }
  return probe;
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

function memoryItemFromText(text: string, fileName: string): MemoryItem {
  const { name, description, bodyStart } = parseFrontmatter(text);
  return {
    name: name || fileName.replace(/\.md$/i, ""),
    description: clip(description || firstBodyLine(text, bodyStart) || "(empty)"),
    file: fileName,
  };
}

function extractBodyHint(text: string): string {
  const { bodyStart } = parseFrontmatter(text);
  return text.split(/\r?\n/).slice(bodyStart).join(" ").toLowerCase().slice(0, BODY_HINT_CHARS);
}

function itemTokens(item: MemoryItem): ScoredTokens {
  return {
    name: tokenize(item.name),
    description: tokenize(item.description),
    file: tokenize(item.file.replace(/\.md$/i, "")),
  };
}

export function readMemoryItem(file: string, fileName = basename(file)): MemoryItem {
  return memoryItemFromText(readPrefix(file), fileName);
}

function listNames(dir: string): string[] {
  const cached = dirCache.get(dir);
  if (!validateAll && watchers.has(dir) && cached) {
    scanStats.hits += 1;
    return cached.names;
  }
  try {
    const info = statSync(dir);
    if (cached && cached.mtimeMs === info.mtimeMs) {
      scanStats.hits += 1;
      return cached.names;
    }
    scanStats.misses += 1;
    cacheGeneration += 1;
    const names = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
      .map((entry) => entry.name)
      .sort();
    dirCache.set(dir, { mtimeMs: info.mtimeMs, names });
    return names;
  } catch {
    return [];
  }
}

function readItemCached(dir: string, file: string): MemoryItem | null {
  const path = join(dir, file);
  const cached = fileCache.get(path);
  if (!validateAll && watchers.has(dir) && cached) {
    scanStats.hits += 1;
    return cached.item;
  }
  try {
    const info = statSync(path);
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
      scanStats.hits += 1;
      return cached.item;
    }
    scanStats.misses += 1;
    scanStats.reads += 1;
    cacheGeneration += 1;
    const text = readPrefix(path);
    const item = memoryItemFromText(text, file);
    const tokens = itemTokens(item);
    const bodyHint = extractBodyHint(text);
    fileCache.set(path, { mtimeMs: info.mtimeMs, size: info.size, item, tokens, bodyHint });
    bodyHints.set(path, bodyHint);
    return item;
  } catch {
    fileCache.delete(path);
    bodyHints.delete(path);
    return null;
  }
}

export function listMemoryItems(dir: string): MemoryItem[] {
  return listNames(dir)
    .map((name) => readItemCached(dir, name))
    .filter((item): item is MemoryItem => item !== null);
}

export function tokenize(text: string): Set<string> {
  const tokens = new Set<string>();
  const lower = text.toLowerCase();
  for (const match of lower.matchAll(/[a-z0-9][a-z0-9_+.-]+/g)) {
    const word = match[0];
    if (word.length >= 2 && !EN_STOPWORDS.has(word)) tokens.add(word);
  }
  for (const run of lower.match(/[\u4e00-\u9fff]+/g) ?? []) {
    if (run.length === 1) {
      tokens.add(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i += 1) {
      const bigram = run.slice(i, i + 2);
      if (!CJK_STOP_BIGRAMS.has(bigram)) tokens.add(bigram);
    }
  }
  return tokens;
}

export function scoreMemory(promptTokens: Set<string>, item: MemoryItem): number {
  if (promptTokens.size === 0) return 0;
  const nameTokens = tokenize(item.name);
  const descriptionTokens = tokenize(item.description);
  const fileTokens = tokenize(item.file.replace(/\.md$/i, ""));
  let score = 0;
  for (const token of promptTokens) {
    if (nameTokens.has(token)) score += 3;
    if (descriptionTokens.has(token)) score += 1;
    if (fileTokens.has(token)) score += 1;
  }
  return score;
}

// Query-side aliases only: they never change the prompt or the index content,
// they only let a short question hit the words a memory actually uses.
const QUERY_ALIASES: Record<string, string[]> = {
  叫我: ["名字", "称呼", "用户"],
  我叫: ["名字", "称呼", "用户"],
  名字: ["称呼", "叫我", "用户"],
  称呼: ["名字", "叫我", "用户"],
  用户: ["名字", "称呼"],
  女友: ["女朋友", "对象"],
  对象: ["女朋友", "女友"],
  在做: ["任务", "当前", "进度"],
  做什: ["任务", "进度"],
  干什: ["任务", "进度"],
  任务: ["当前", "进度"],
  当前: ["任务"],
  构建: ["编译", "build", "make"],
  编译: ["构建", "build"],
  build: ["构建", "编译"],
  部署: ["发布", "deploy", "上线"],
  发布: ["部署", "deploy"],
  deploy: ["部署", "发布"],
  测试: ["test", "vitest"],
  test: ["测试"],
  包管理: ["npm", "pnpm", "yarn", "依赖"],
  依赖: ["包管理", "npm", "pnpm"],
  配置: ["config", "设置"],
  config: ["配置", "设置"],
  回答: ["中文", "语言"],
  中文: ["回答", "语言"],
  流程: ["发版", "发布", "部署", "上线"],
  单测: ["测试"],
  跑测: ["测试"],
  做到: ["进度"],
  到哪: ["进度"],
  package: ["包管理", "pnpm"],
  manager: ["包管理"],
  file: ["文件"],
  production: ["上线", "发布"],
  database: ["数据库"],
  port: ["端口"],
  tests: ["测试"],
};

function tokenWeight(token: string): number {
  // Latin words of 4+ characters are much more discriminative than a CJK bigram.
  return /^[a-z0-9]/.test(token) && token.length >= 4 ? 2 : 1;
}

export function expandQueryTokens(tokens: Set<string>): Map<string, number> {
  const expanded = new Map<string, number>();
  for (const token of tokens) expanded.set(token, tokenWeight(token));
  for (const token of tokens) {
    const aliases = QUERY_ALIASES[token];
    if (!aliases) continue;
    const weight = tokenWeight(token);
    for (const alias of aliases) {
      // Aliases are raw text; split them the same way as any other input so a
      // multi-character Chinese alias matches the bigram postings.
      for (const part of tokenize(alias)) {
        expanded.set(part, Math.max(expanded.get(part) ?? 0, weight));
      }
    }
  }
  return expanded;
}

function focusIndexFor(groups: MemoryGroup[]): FocusIndex {
  const cached = indexByGroups.get(groups);
  if (cached) return cached;
  const entries: Array<{ item: MemoryItem; dir: string }> = [];
  const postings = new Map<string, Posting[]>();
  for (const group of groups) {
    for (const item of group.items) {
      const index = entries.length;
      entries.push({ item, dir: group.dir });
      const path = join(group.dir, item.file);
      const cachedItem = fileCache.get(path);
      const tokens = cachedItem?.tokens ?? itemTokens(item);
      const add = (set: Set<string>, weight: number, body = false) => {
        for (const token of set) {
          const posting: Posting = { index, weight, body };
          const list = postings.get(token);
          if (list) list.push(posting);
          else postings.set(token, [posting]);
        }
      };
      add(tokens.name, 3);
      add(tokens.description, 1);
      add(tokens.file, 1);
      const bodyHint = bodyHints.get(path);
      if (bodyHint) add(tokenize(bodyHint), 1, true);
    }
  }
  const focusIndex: FocusIndex = { entries, postings };
  indexByGroups.set(groups, focusIndex);
  return focusIndex;
}

function scoreFocusIndex(index: FocusIndex, prompt: string, limit: number): FocusItem[] {
  if (!prompt) return [];
  const tokens = expandQueryTokens(tokenize(prompt));
  if (tokens.size === 0) return [];
  const totals = new Map<number, { score: number; body: number }>();
  const totalItems = index.entries.length;
  for (const [token, weight] of tokens) {
    const list = index.postings.get(token);
    if (!list) continue;
    // Rare tokens are far more informative than a word shared by many memories.
    const idf = 1 + Math.log(1 + totalItems / (1 + list.length));
    for (const posting of list) {
      const total = totals.get(posting.index) ?? { score: 0, body: 0 };
      const contribution = posting.weight * weight * idf;
      if (posting.body) total.body += contribution;
      else total.score += contribution;
      totals.set(posting.index, total);
    }
  }
  const scored: FocusItem[] = [];
  let best = 0;
  for (const [entryIndex, total] of totals) {
    const score = total.score + Math.min(total.body, MAX_BODY_SCORE * 2);
    if (score < MIN_SCORE) continue;
    const entry = index.entries[entryIndex];
    if (!entry) continue;
    if (score > best) best = score;
    scored.push({ ...entry.item, dir: entry.dir, score });
  }
  return scored
    .filter((item) => item.score >= best * RELATIVE_THRESHOLD)
    .sort((a, b) => b.score - a.score || a.file.localeCompare(b.file))
    .slice(0, limit);
}

export function selectFocus(groups: MemoryGroup[], prompt: string, limit = MAX_FOCUS): FocusItem[] {
  return scoreFocusIndex(focusIndexFor(groups), prompt, limit);
}

/** Discovered folders that actually hold at least one memory file. */
export function memoryGroups(
  cwd: string,
  agentDir = getAgentDir(),
  stopAt?: string,
): MemoryGroup[] {
  validateAll = Date.now() - lastValidationAt >= VALIDATION_INTERVAL_MS;
  const key = `${cwd}|${agentDir}|${stopAt ?? ""}`;
  if (!validateAll) {
    const cached = groupsCache.get(key);
    if (cached && cached.generation === cacheGeneration) return cached.groups;
  }
  try {
    const groups = discoverMemoryDirs(cwd, agentDir, stopAt)
      .map(({ dir, level }) => ({ dir, level, items: listMemoryItems(dir) }))
      .filter((group) => group.items.length > 0);
    groupsCache.set(key, { generation: cacheGeneration, groups });
    return groups;
  } finally {
    if (validateAll) {
      lastValidationAt = Date.now();
      validateAll = false;
    }
  }
}

async function existsAsync(path: string): Promise<boolean> {
  try {
    await fsp.access(path);
    return true;
  } catch {
    return false;
  }
}

async function discoverMemoryDirsAsync(
  cwd: string,
  agentDir: string,
  stopAt?: string,
): Promise<MemoryDir[]> {
  const dirs: MemoryDir[] = [];
  const seen = new Set<string>();
  const add = async (dir: string, level: MemoryLevel) => {
    if (seen.has(dir) || !(await existsAsync(dir))) return;
    seen.add(dir);
    dirs.push({ dir, level });
    ensureWatcher(dir);
  };

  await add(join(agentDir, MEMORY_DIR), "global");

  const stop = stopAt ? resolve(stopAt) : undefined;
  const chain: MemoryDir[] = [];
  let dir = cwd;
  while (true) {
    const memoryDir = join(dir, MEMORY_DIR);
    if (await existsAsync(memoryDir)) {
      chain.unshift({ dir: memoryDir, level: dir === cwd ? "project" : "parent" });
    }
    if (stop && resolve(dir) === stop) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  for (const entry of chain) await add(entry.dir, entry.level);
  return dirs;
}

async function listNamesAsync(dir: string): Promise<string[]> {
  const cached = dirCache.get(dir);
  if (!validateAll && watchers.has(dir) && cached) {
    scanStats.hits += 1;
    return cached.names;
  }
  try {
    const info = await fsp.stat(dir);
    if (cached && cached.mtimeMs === info.mtimeMs) {
      scanStats.hits += 1;
      return cached.names;
    }
    scanStats.misses += 1;
    cacheGeneration += 1;
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    const names = entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
      .map((entry) => entry.name)
      .sort();
    dirCache.set(dir, { mtimeMs: info.mtimeMs, names });
    return names;
  } catch {
    return [];
  }
}

async function readBytesAsync(file: string, size: number): Promise<string> {
  try {
    const handle = await fsp.open(file, "r");
    try {
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await handle.read(buffer, 0, size, 0);
      return buffer.toString("utf-8", 0, bytesRead).replace(/^\uFEFF/, "");
    } finally {
      await handle.close();
    }
  } catch {
    return "";
  }
}

async function readPrefixAsync(file: string): Promise<string> {
  const probe = await readBytesAsync(file, READ_PROBE);
  if (probe.startsWith("---") && !hasCompleteFrontmatter(probe)) {
    return readBytesAsync(file, READ_PREFIX);
  }
  return probe;
}

async function readItemCachedAsync(dir: string, file: string): Promise<MemoryItem | null> {
  const path = join(dir, file);
  const cached = fileCache.get(path);
  if (!validateAll && watchers.has(dir) && cached) {
    scanStats.hits += 1;
    return cached.item;
  }
  try {
    const info = await fsp.stat(path);
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
      scanStats.hits += 1;
      return cached.item;
    }
    scanStats.misses += 1;
    scanStats.reads += 1;
    cacheGeneration += 1;
    const text = await readPrefixAsync(path);
    const item = memoryItemFromText(text, file);
    const tokens = itemTokens(item);
    const bodyHint = extractBodyHint(text);
    fileCache.set(path, { mtimeMs: info.mtimeMs, size: info.size, item, tokens, bodyHint });
    bodyHints.set(path, bodyHint);
    return item;
  } catch {
    fileCache.delete(path);
    bodyHints.delete(path);
    return null;
  }
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Parallel cold scan used by the extension; falls back to the sync path on errors. */
export async function memoryGroupsAsync(
  cwd: string,
  agentDir = getAgentDir(),
  stopAt?: string,
): Promise<MemoryGroup[]> {
  validateAll = Date.now() - lastValidationAt >= VALIDATION_INTERVAL_MS;
  const key = `${cwd}|${agentDir}|${stopAt ?? ""}`;
  if (!validateAll) {
    const cached = groupsCache.get(key);
    if (cached && cached.generation === cacheGeneration) return cached.groups;
  }
  try {
    const dirs = await discoverMemoryDirsAsync(cwd, agentDir, stopAt);
    const groups = await Promise.all(
      dirs.map(async ({ dir, level }) => {
        const names = await listNamesAsync(dir);
        const items = (await mapLimit(names, 32, (name) => readItemCachedAsync(dir, name))).filter(
          (item): item is MemoryItem => item !== null,
        );
        return { dir, level, items };
      }),
    );
    const filtered = groups.filter((group) => group.items.length > 0);
    groupsCache.set(key, { generation: cacheGeneration, groups: filtered });
    return filtered;
  } finally {
    if (validateAll) {
      lastValidationAt = Date.now();
      validateAll = false;
    }
  }
}

function levelLabel(level: MemoryLevel): string {
  return level === "global" ? "Global" : level === "project" ? "Project" : "Parent";
}

export function indexFilePath(cwd: string, agentDir = getAgentDir()): string {
  const hash = createHash("sha1").update(resolve(cwd)).digest("hex").slice(0, 12);
  return join(agentDir, "cache", "pi-memory", `${hash}.md`).replace(/\\/g, "/");
}

function buildIndexFileContent(groups: MemoryGroup[]): string {
  const lines: string[] = ["# pi-memory index", ""];
  let total = 0;
  for (const group of groups) {
    lines.push(`## ${levelLabel(group.level)} (${group.dir.replace(/\\/g, "/")})`);
    for (const item of group.items) {
      lines.push(`- ${item.name} — ${item.description} (${item.file})`);
      total += 1;
    }
    lines.push("");
  }
  let trimmed = lines;
  if (trimmed.length > INDEX_MAX_LINES) {
    trimmed = trimmed.slice(0, INDEX_MAX_LINES - 1);
    trimmed.push(`- … ${total} memories total; list truncated`);
  }
  let content = trimmed.join("\n");
  while (Buffer.byteLength(content, "utf8") > INDEX_MAX_BYTES && trimmed.length > 2) {
    trimmed = trimmed.slice(0, -1);
    content = trimmed.join("\n");
  }
  if (!content.endsWith("\n")) content += "\n";
  return content;
}

/** Write the full index to a derived cache file and return its path. */
export function ensureIndexFile(
  cwd: string,
  groups: MemoryGroup[],
  agentDir = getAgentDir(),
): string {
  const path = indexFilePath(cwd, agentDir);
  const cached = indexFileCache.get(path);
  if (cached && cached.generation === cacheGeneration) return path;
  const content = buildIndexFileContent(groups);
  if (cached?.content === content) {
    cached.generation = cacheGeneration;
    return path;
  }
  try {
    if (readFileSync(path, "utf-8") === content) {
      indexFileCache.set(path, { content, generation: cacheGeneration });
      return path;
    }
  } catch {
    // Missing or unreadable: rewrite below.
  }
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.tmp-${process.pid}`;
  writeFileSync(temp, content, "utf-8");
  renameSync(temp, path);
  indexFileCache.set(path, { content, generation: cacheGeneration });
  return path;
}

function buildMemorySection(
  cwd: string,
  groups: MemoryGroup[],
  prompt: string,
  agentDir: string,
): string {
  if (groups.length === 0) return NO_FILES;
  const total = groups.reduce((sum, group) => sum + group.items.length, 0);
  if (total <= FULL_INDEX_MAX) {
    const marked = new Set(selectFocus(groups, prompt).map((item) => `${item.dir}|${item.file}`));
    const parts = [INSTRUCTIONS];
    for (const group of groups) {
      parts.push(`${levelLabel(group.level)} (${group.dir.replace(/\\/g, "/")}):`);
      for (const item of group.items) {
        const star = marked.has(`${group.dir}|${item.file}`) ? "★ " : "";
        parts.push(`- ${star}${item.name} — ${item.description} (${item.file})`);
      }
    }
    return parts.join("\n");
  }
  const key = `${cwd}|${agentDir}`;
  const cached = sectionCache.get(key);
  if (cached && cached.generation === cacheGeneration) return cached.text;
  const path = ensureIndexFile(cwd, groups, agentDir);
  const text = `${INSTRUCTIONS}\nMemory: ${total} files across ${groups.length} folders. Full index: ${path}. Read it when a task may depend on prior knowledge.`;
  sectionCache.set(key, { generation: cacheGeneration, text });
  return text;
}

function buildMemoryFocus(groups: MemoryGroup[], prompt: string): string {
  const focus = selectFocus(groups, prompt);
  if (focus.length === 0) return "";
  const total = groups.reduce((sum, group) => sum + group.items.length, 0);
  if (total <= FULL_INDEX_MAX) {
    return `Memory focus (★): ${focus.map((item) => item.file).join(", ")}`;
  }
  return `Memory focus (★): ${focus
    .map((item) => `${item.file} — ${item.name}: ${item.description}`)
    .join("; ")}`;
}

export function memorySection(cwd: string, options: MemorySectionOptions = {}): string {
  const agentDir = options.agentDir ?? getAgentDir();
  const groups = memoryGroups(cwd, agentDir, options.stopAt);
  return buildMemorySection(cwd, groups, options.prompt ?? "", agentDir);
}

export function memoryFocusSection(
  cwd: string,
  prompt: string,
  options: Omit<MemorySectionOptions, "prompt"> = {},
): string {
  const agentDir = options.agentDir ?? getAgentDir();
  const groups = memoryGroups(cwd, agentDir, options.stopAt);
  return buildMemoryFocus(groups, prompt);
}

interface EntryGroup {
  dir: string;
  level: MemoryLevel;
  files: string[];
}

function lastUserPrompt(ctx: { sessionManager: { getEntries(): unknown[] } }): string {
  try {
    const entries = ctx.sessionManager.getEntries() as Array<Record<string, any>>;
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i];
      if (entry?.type !== "message") continue;
      const message = entry.message as Record<string, any> | undefined;
      if (message?.role !== "user") continue;
      const content = message.content;
      if (typeof content === "string") return content;
      if (Array.isArray(content)) {
        return content
          .filter((block) => block?.type === "text")
          .map((block) => String(block.text ?? ""))
          .join("\n");
      }
    }
  } catch {
    // Session unavailable: no prompt to preview.
  }
  return "";
}

export default function workspaceMemory(pi: ExtensionAPI) {
  pi.on("before_agent_start", async (event, ctx) => {
    const options = event.systemPromptOptions;
    if (!options) return;
    const prompt = event.messageType === "user" ? (event.prompt ?? "") : "";
    const groups = await memoryGroupsAsync(ctx.cwd);
    options.sections.memory = buildMemorySection(ctx.cwd, groups, prompt, getAgentDir());
    const focus = buildMemoryFocus(groups, prompt);
    if (focus) {
      options.sections.memory_focus = focus;
    } else {
      delete options.sections.memory_focus;
    }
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

  pi.registerEntryRenderer(PREVIEW_TYPE, (entry, { expanded }, theme) => {
    const data = entry.data as { text: string };
    const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
    box.addChild(new Text(theme.bold("pi-memory · what the model sees")));
    const lines = data.text.split("\n");
    const shown = expanded ? lines : lines.slice(0, 24);
    for (const line of shown) {
      box.addChild(new Text(line));
    }
    if (!expanded && lines.length > shown.length) {
      box.addChild(
        new Text(theme.fg("dim", `… ${lines.length - shown.length} more lines (Ctrl+O)`)),
      );
    }
    return box;
  });

  pi.on("session_start", async (event, ctx) => {
    // One visible marker per fresh session; resumes already carry the old one.
    if (event.reason !== "startup" && event.reason !== "new") return;
    const groups = await memoryGroupsAsync(ctx.cwd);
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
    description:
      "Preview the memory section the model sees (★ = related to the last request); /memory list shows file paths",
    handler: async (args, ctx) => {
      const groups = await memoryGroupsAsync(ctx.cwd);
      if (groups.length === 0) {
        ctx.ui.notify(
          "No pi-memory files. Create pi-memory/<name>.md in the working directory to add one.",
          "info",
        );
        return;
      }
      if (args.trim() === "list") {
        const lines = groups.map(
          (group) =>
            `${group.dir.replace(/\\/g, "/")}:\n${group.items.map((item) => `  ${item.file}`).join("\n")}`,
        );
        ctx.ui.notify(lines.join("\n"), "info");
        return;
      }
      const query = args.trim() && args.trim() !== "show" ? args.trim() : lastUserPrompt(ctx);
      const parts = [
        buildMemorySection(ctx.cwd, groups, query, getAgentDir()),
        buildMemoryFocus(groups, query),
      ];
      pi.appendEntry(PREVIEW_TYPE, { text: parts.filter((part) => part.length > 0).join("\n\n") });
    },
  });
}
