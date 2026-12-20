/**
 * Pi workspace memory.
 *
 * Discovers pi-memory/ folders like AGENTS.md: the global agent dir, then every
 * ancestor of the cwd (nearest last). Each memory is one markdown file with
 * `name` and `description` frontmatter. The system prompt carries a compact
 * menu: the full index for small sets, or a pointer to a generated index file
 * for large sets. The model chooses what to read; the extension never predicts
 * relevance, never injects bodies, and never creates or edits memory files.
 * A read addressed next to the index file is answered from the real memory and
 * its result names that file; writes into the index cache are refused.
 */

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
import { fileURLToPath } from "node:url";
import {
  type ExtensionAPI,
  isReadToolResult,
  isToolCallEventType,
} from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";

const MEMORY_DIR = "pi-memory";
const ENTRY_TYPE = "pi-memory-index";
const PREVIEW_TYPE = "pi-memory-preview";
const MAX_DESCRIPTION = 80;
// shortcut: a frontmatter block longer than 4 KB loses its fields and falls
// back to the body summary; fields are one line each, so real files never hit it.
const READ_PREFIX = 4096;
const READ_PROBE = 512;
// Inline the full menu while it stays small; above this the prompt keeps only a
// pointer and the full index moves to a generated cache file.
const FULL_INDEX_MAX = 12;
const INDEX_MAX_LINES = 150;
const INDEX_MAX_BYTES = 12 * 1024;
// Trust the watcher-backed cache between periodic stat validations.
const VALIDATION_INTERVAL_MS = 5 * 60_000;

const INSTRUCTIONS =
  "Memory: read when the description matters; write pi-memory/<name>.md (name/description).";

const NO_FILES = "Memory: none yet; write pi-memory/<name>.md (name/description).";

const FOCUS_MAX = 6;
const FOCUS_MIN_SCORE = 2;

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
  "am",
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

export interface MemorySectionOptions {
  agentDir?: string;
  stopAt?: string;
}

interface ScanStats {
  hits: number;
  misses: number;
  reads: number;
  watcherEvents: number;
}

interface ItemTokens {
  name: Set<string>;
  description: Set<string>;
  file: Set<string>;
}

const ITEM_TOKENS = Symbol("pi-memory-tokens");
type ItemWithTokens = MemoryItem & { [ITEM_TOKENS]?: ItemTokens };
const ITEM_HAS_NAME = Symbol("pi-memory-has-name");
const ITEM_HAS_DESCRIPTION = Symbol("pi-memory-has-description");
type ItemWithFrontmatter = MemoryItem & {
  [ITEM_HAS_NAME]?: boolean;
  [ITEM_HAS_DESCRIPTION]?: boolean;
};

const fileCache = new Map<
  string,
  { mtimeMs: number; size: number; item: MemoryItem; tokens: ItemTokens }
>();
const dirCache = new Map<string, { mtimeMs: number; names: string[] }>();
const watchers = new Map<string, FSWatcher>();
const scanStats: ScanStats = { hits: 0, misses: 0, reads: 0, watcherEvents: 0 };
const indexFileCache = new Map<string, { content: string; generation: number }>();
const sectionCache = new Map<string, { generation: number; epoch: number; text: string }>();
const groupsCache = new Map<string, { generation: number; groups: MemoryGroup[] }>();
const unstableGroups = new WeakSet<MemoryGroup[]>();
let cacheGeneration = 0;
// Bumped only by watcher callbacks, so an async scan can tell whether files
// changed while it was reading and must not cache its mixed result.
let watchEpoch = 0;
// Bumped by every full validation pass. Section text is rebuilt then, so a
// deleted index file is noticed and rewritten at least once per validation.
let validationEpoch = 0;
let lastValidationAt = 0;
let cachedAgentDir: string | undefined;
let lastSection:
  | {
      cwd: string;
      agentDir: string;
      stopAt: string;
      generation: number;
      epoch: number;
      text: string;
    }
  | undefined;
let lastGroups:
  | { cwd: string; agentDir: string; stopAt: string; generation: number; groups: MemoryGroup[] }
  | undefined;

export function resetMemoryScanCache(): void {
  fileCache.clear();
  dirCache.clear();
  indexFileCache.clear();
  sectionCache.clear();
  groupsCache.clear();
  cacheGeneration = 0;
  watchEpoch = 0;
  validationEpoch = 0;
  cachedAgentDir = undefined;
  lastSection = undefined;
  lastGroups = undefined;
  for (const watcher of watchers.values()) watcher.close();
  watchers.clear();
  scanStats.hits = 0;
  scanStats.misses = 0;
  scanStats.reads = 0;
  scanStats.watcherEvents = 0;
  lastValidationAt = 0;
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
      watchEpoch += 1;
      cacheGeneration += 1;
      dirCache.delete(dir);
      const prefix = dir.endsWith(sep) ? dir : `${dir}${sep}`;
      for (const key of fileCache.keys()) {
        if (key.startsWith(prefix) || key.startsWith(`${dir}/`)) fileCache.delete(key);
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

function isMissingFieldValue(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length === 0 || /^[|>][+-]?$/.test(trimmed);
}

function memoryItemFromText(text: string, fileName: string): MemoryItem {
  const { name, description, bodyStart } = parseFrontmatter(text);
  const hasName = !isMissingFieldValue(name);
  const hasDescription = !isMissingFieldValue(description);
  const item: MemoryItem = {
    name: name || fileName.replace(/\.md$/i, ""),
    description: clip((hasDescription ? description : firstBodyLine(text, bodyStart)) || "(empty)"),
    file: fileName,
  };
  Object.defineProperty(item, ITEM_HAS_NAME, { value: hasName, enumerable: false });
  Object.defineProperty(item, ITEM_HAS_DESCRIPTION, {
    value: hasDescription,
    enumerable: false,
  });
  return item;
}

function hasFrontmatterName(item: MemoryItem): boolean {
  return (item as ItemWithFrontmatter)[ITEM_HAS_NAME] === true;
}

function hasFrontmatterDescription(item: MemoryItem): boolean {
  return (item as ItemWithFrontmatter)[ITEM_HAS_DESCRIPTION] === true;
}

function missingFrontmatterWarning(groups: MemoryGroup[]): string {
  const missing = groups.flatMap((group) =>
    group.items.flatMap((item) => {
      const fields: string[] = [];
      if (!hasFrontmatterName(item)) fields.push("name");
      if (!hasFrontmatterDescription(item)) fields.push("description");
      return fields.length > 0 ? [`${item.file} (${fields.join(", ")})`] : [];
    }),
  );
  return missing.length > 0 ? `\n\nMissing frontmatter: ${missing.join(", ")}` : "";
}

export function readMemoryItem(file: string, fileName = basename(file)): MemoryItem {
  return memoryItemFromText(readPrefix(file), fileName);
}

export function tokenize(text: string): Set<string> {
  const tokens = new Set<string>();
  const lower = text.toLowerCase();
  // Separators (dot/hyphen) only count between word characters, so a sentence
  // period or a trailing hyphen is not part of the token.
  for (const match of lower.matchAll(/[a-z0-9](?:[a-z0-9_+]|[-.][a-z0-9_+])+/g)) {
    const word = match[0];
    if (word.length >= 2 && !EN_STOPWORDS.has(word)) {
      tokens.add(word);
      if (word.length >= 4 && word.endsWith("s") && !word.endsWith("ss")) {
        tokens.add(word.slice(0, -1));
      }
    }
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

function tokensForItem(item: MemoryItem): ItemTokens {
  return {
    name: tokenize(item.name),
    description: tokenize(item.description),
    file: tokenize(item.file.replace(/\.md$/i, "")),
  };
}

function attachTokens(item: MemoryItem): MemoryItem {
  Object.defineProperty(item, ITEM_TOKENS, {
    value: tokensForItem(item),
    enumerable: false,
  });
  return item;
}

function cacheItem(
  path: string,
  info: { mtimeMs: number; size: number },
  text: string,
  file: string,
): MemoryItem {
  const item = attachTokens(memoryItemFromText(text, file));
  fileCache.set(path, {
    mtimeMs: info.mtimeMs,
    size: info.size,
    item,
    tokens: (item as ItemWithTokens)[ITEM_TOKENS] as ItemTokens,
  });
  return item;
}

// Query-side only: never written into the prompt, never changes memory text.
const FOCUS_ALIASES: Record<string, string[]> = {
  review: ["评审"],
  tests: ["测试"],
  test: ["测试"],
  e2e: ["端到端"],
  app: ["应用"],
  running: ["运行"],
  run: ["运行"],
  first: ["第一"],
  deploy: ["部署"],
  deployment: ["部署"],
  cache: ["缓存"],
  branch: ["分支"],
  merge: ["合并"],
  config: ["配置"],
  permission: ["权限"],
  page: ["分页"],
  pagination: ["分页"],
  database: ["数据库"],
  commit: ["提交"],
  schema: ["表结构"],
  login: ["登录"],
  user: ["用户"],
  current: ["当前"],
  task: ["任务"],
  error: ["错误"],
  api: ["接口"],
  docs: ["文档"],
  document: ["文档"],
  build: ["构建"],
  release: ["发布"],
  rollback: ["回滚"],
  security: ["安全"],
  logging: ["日志"],
  migration: ["迁移"],
  "end-to-end": ["端到端"],
  名字: ["name"],
  name: ["名字"],
  称呼: ["name"],
  构建: ["build"],
  编译: ["build"],
  部署: ["deploy"],
  上线: ["deploy", "production"],
  发布: ["release"],
  测试: ["test"],
  配置: ["config"],
  分支: ["branch"],
  合并: ["merge"],
  回滚: ["rollback"],
  权限: ["permission"],
  数据: ["database"],
  端口: ["port"],
  日志: ["logging"],
  安全: ["security"],
  缓存: ["cache"],
  迁移: ["migration"],
  金额: ["currency"],
  时区: ["timezone"],
  评审: ["review"],
  用户: ["user"],
  任务: ["task"],
  当前: ["current"],
  错误: ["error"],
  接口: ["api"],
  文档: ["docs"],
  环境: ["env"],
  变量: ["env"],
  依赖: ["dependency"],
  版本: ["version"],
};

function expandFocusTokens(tokens: Set<string>): Map<string, number> {
  const expanded = new Map<string, number>();
  for (const token of tokens) expanded.set(token, 1);
  for (const token of tokens) {
    const aliases = FOCUS_ALIASES[token];
    if (!aliases) continue;
    for (const alias of aliases) {
      for (const part of tokenize(alias)) expanded.set(part, 1);
    }
  }
  return expanded;
}

function listNames(dir: string, validate: boolean): string[] {
  const cached = dirCache.get(dir);
  if (!validate && watchers.has(dir) && cached) {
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

function readItemCached(dir: string, file: string, validate: boolean): MemoryItem | null {
  const path = join(dir, file);
  const cached = fileCache.get(path);
  if (!validate && watchers.has(dir) && cached) {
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
    return cacheItem(path, info, text, file);
  } catch {
    fileCache.delete(path);
    return null;
  }
}

async function readItemCachedAsync(
  dir: string,
  file: string,
  validate: boolean,
): Promise<MemoryItem | null> {
  const path = join(dir, file);
  const cached = fileCache.get(path);
  if (!validate && watchers.has(dir) && cached) {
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
    return cacheItem(path, info, text, file);
  } catch {
    fileCache.delete(path);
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

export function listMemoryItems(dir: string, validate = false): MemoryItem[] {
  return listNames(dir, validate)
    .map((name) => readItemCached(dir, name, validate))
    .filter((item): item is MemoryItem => item !== null);
}

function storeGroups(
  key: string,
  cwd: string,
  agentDir: string,
  stopAt: string | undefined,
  groups: MemoryGroup[],
): void {
  // An empty result must not be cached: a directory created later has no
  // watcher yet, so the cache would hide the first memory for five minutes.
  if (groups.length > 0) {
    groupsCache.set(key, { generation: cacheGeneration, groups });
    lastGroups = { cwd, agentDir, stopAt: stopAt ?? "", generation: cacheGeneration, groups };
  } else {
    groupsCache.delete(key);
    lastGroups = undefined;
  }
}

function finishValidation(validate: boolean): void {
  if (validate) {
    lastValidationAt = Date.now();
    validationEpoch += 1;
  }
}

/** Discovered folders that actually hold at least one memory file. */
export function memoryGroups(
  cwd: string,
  agentDir = getAgentDir(),
  stopAt?: string,
): MemoryGroup[] {
  // A local flag, not shared state: scans must not clear each other's
  // validation mode if two of them overlap.
  const validate = Date.now() - lastValidationAt >= VALIDATION_INTERVAL_MS;
  const fast = tryLastGroups(cwd, agentDir, stopAt);
  if (fast) return fast;
  const key = `${cwd}|${agentDir}|${stopAt ?? ""}`;
  if (!validate) {
    const cached = groupsCache.get(key);
    if (cached && cached.generation === cacheGeneration) return cached.groups;
  }
  try {
    const groups = discoverMemoryDirs(cwd, agentDir, stopAt)
      .map(({ dir, level }) => ({ dir, level, items: listMemoryItems(dir, validate) }))
      .filter((group) => group.items.length > 0);
    storeGroups(key, cwd, agentDir, stopAt, groups);
    return groups;
  } finally {
    finishValidation(validate);
  }
}

/** Parallel cold scan for the agent hook; warm calls still hit the caches. */
export async function memoryGroupsAsync(
  cwd: string,
  agentDir = getAgentDir(),
  stopAt?: string,
): Promise<MemoryGroup[]> {
  const validate = Date.now() - lastValidationAt >= VALIDATION_INTERVAL_MS;
  const fast = tryLastGroups(cwd, agentDir, stopAt);
  if (fast) return fast;
  const key = `${cwd}|${agentDir}|${stopAt ?? ""}`;
  if (!validate) {
    const cached = groupsCache.get(key);
    if (cached && cached.generation === cacheGeneration) return cached.groups;
  }
  try {
    const watchBefore = watchEpoch;
    const groups = await Promise.all(
      discoverMemoryDirs(cwd, agentDir, stopAt).map(async ({ dir, level }) => {
        const names = listNames(dir, validate);
        const items = (
          await mapLimit(names, 32, (name) => readItemCachedAsync(dir, name, validate))
        ).filter((item): item is MemoryItem => item !== null);
        return { dir, level, items };
      }),
    );
    const filtered = groups.filter((group) => group.items.length > 0);
    if (watchEpoch === watchBefore) {
      storeGroups(key, cwd, agentDir, stopAt, filtered);
    } else {
      // A watcher fired while we were reading: this snapshot may be mixed.
      groupsCache.delete(key);
      lastGroups = undefined;
      unstableGroups.add(filtered);
    }
    return filtered;
  } finally {
    finishValidation(validate);
  }
}

function levelLabel(level: MemoryLevel): string {
  return level === "global" ? "Global" : level === "project" ? "Project" : "Parent";
}

interface FocusPosting {
  index: number;
  weight: number;
}

interface FocusIndex {
  items: MemoryItem[];
  postings: Map<string, FocusPosting[]>;
}

const focusIndexByGroups = new WeakMap<MemoryGroup[], FocusIndex>();

function focusIndexFor(groups: MemoryGroup[]): FocusIndex {
  const cached = focusIndexByGroups.get(groups);
  if (cached) return cached;
  const items: MemoryItem[] = [];
  const postings = new Map<string, FocusPosting[]>();
  for (const group of groups) {
    for (const item of group.items) {
      const index = items.length;
      items.push(item);
      const cachedItem = fileCache.get(join(group.dir, item.file));
      const tokens =
        (item as ItemWithTokens)[ITEM_TOKENS] ?? cachedItem?.tokens ?? tokensForItem(item);
      const add = (map: Map<string, FocusPosting[]>, set: Set<string>, weight: number) => {
        for (const token of set) {
          const posting: FocusPosting = { index, weight };
          const list = map.get(token);
          if (list) list.push(posting);
          else map.set(token, [posting]);
        }
      };
      add(postings, tokens.name, 2);
      add(postings, tokens.description, 1);
      add(postings, tokens.file, 1);
    }
  }
  const focusIndex: FocusIndex = { items, postings };
  focusIndexByGroups.set(groups, focusIndex);
  return focusIndex;
}

/** Up to six file names whose name/description/filename overlaps the prompt. */
export function focusNames(groups: MemoryGroup[], prompt: string, limit = FOCUS_MAX): string[] {
  if (!prompt) return [];
  const promptTokens = expandFocusTokens(tokenize(prompt));
  if (promptTokens.size === 0) return [];
  const index = focusIndexFor(groups);
  const scores = new Map<number, number>();
  for (const token of promptTokens.keys()) {
    for (const posting of index.postings.get(token) ?? []) {
      scores.set(posting.index, (scores.get(posting.index) ?? 0) + posting.weight);
    }
  }
  const ranked: Array<{ file: string; score: number }> = [];
  for (const [itemIndex, score] of scores) {
    if (score < FOCUS_MIN_SCORE) continue;
    const item = index.items[itemIndex];
    if (item) ranked.push({ file: item.file, score });
  }
  ranked.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
  const files: string[] = [];
  for (const entry of ranked) {
    if (files.includes(entry.file)) continue;
    files.push(entry.file);
    if (files.length >= limit) break;
  }
  return files;
}

export function indexFilePath(cwd: string, agentDir = getAgentDir()): string {
  // A short stable hash of the canonical cwd; no crypto dependency needed.
  let hash = 0x811c9dc5;
  for (const char of resolve(cwd)) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return join(agentDir, "cache", "pi-memory", `${hash.toString(16).padStart(8, "0")}.md`).replace(
    /\\/g,
    "/",
  );
}

function buildIndexFileContent(groups: MemoryGroup[]): string {
  const blocks = groups
    .filter((group) => group.items.length > 0)
    .map((group) => ({
      header: `## ${levelLabel(group.level)} (${group.dir.replace(/\\/g, "/")})`,
      items: group.items.map((item) => `- ${item.name} — ${item.description} (${item.file})`),
    }));
  const total = blocks.reduce((sum, block) => sum + block.items.length, 0);

  const render = (keep: number, truncated: boolean): string[] => {
    const lines = ["# pi-memory index", ""];
    let remaining = keep;
    for (const block of blocks) {
      if (remaining <= 0) break;
      lines.push(block.header);
      const take = Math.min(remaining, block.items.length);
      lines.push(...block.items.slice(0, take));
      lines.push("");
      remaining -= take;
    }
    if (truncated) lines.push(`- … ${total} memories total; list truncated`);
    return lines;
  };

  const fits = (lines: string[]): boolean =>
    lines.length <= INDEX_MAX_LINES &&
    Buffer.byteLength(`${lines.join("\n")}\n`, "utf8") <= INDEX_MAX_BYTES;

  const full = render(total, false);
  if (fits(full)) return `${full.join("\n")}\n`;

  // Keep as many leading entries as fit together with the marker. Binary
  // search works because adding entries only grows the output.
  let low = 0;
  let high = total - 1;
  let best = 0;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (fits(render(mid, true))) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return `${render(best, true).join("\n")}\n`;
}

/** Write the full index to a derived cache file and return its path. */
export function ensureIndexFile(
  cwd: string,
  groups: MemoryGroup[],
  agentDir = getAgentDir(),
): string {
  const path = indexFilePath(cwd, agentDir);
  const cached = indexFileCache.get(path);
  if (cached && cached.generation === cacheGeneration && existsSync(path)) return path;
  const content = buildIndexFileContent(groups);
  if (cached?.content === content && existsSync(path)) {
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

// Prefixed to a redirected read so the model sees where the file really lives.
const READ_NOTE = "[pi-memory] actual file: ";

// Windows and default macOS volumes are case-insensitive: fold them so a
// lower-case drive letter or a differently cased path still matches.
const foldCase = (value: string): string =>
  process.platform === "win32" || process.platform === "darwin" ? value.toLowerCase() : value;

function slashPath(path: string): string {
  return path.replaceAll("\\", "/").replace(/\/+$/, "");
}

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

function normalizeWindowsShellPath(filePath: string): string {
  if (!filePath.startsWith("/") || filePath.startsWith("//") || filePath.includes("\\")) {
    return filePath;
  }
  const match = /^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i.exec(filePath);
  if (!match) return filePath;
  const drive = match[1] ?? "";
  const suffix = match[2]?.replaceAll("/", "\\");
  return `${drive.toUpperCase()}:\\${suffix ?? ""}`;
}

/**
 * Mirrors Pi's tool path normalization (resolveToCwd): unicode spaces, a
 * leading "@", Windows shell paths, "~" home expansion, and file URLs. The
 * guard must resolve paths the same way the read/write/edit tools do.
 */
function normalizeToolPath(input: string): string {
  let normalized = input.replace(UNICODE_SPACES, " ");
  if (normalized.startsWith("@")) normalized = normalized.slice(1);
  if (process.platform === "win32") normalized = normalizeWindowsShellPath(normalized);
  if (normalized === "~") return homedir();
  if (
    normalized.startsWith("~/") ||
    (process.platform === "win32" && normalized.startsWith("~\\"))
  ) {
    return join(homedir(), normalized.slice(2));
  }
  if (/^file:\/\//.test(normalized)) {
    try {
      return fileURLToPath(normalized);
    } catch {
      return normalized;
    }
  }
  return normalized;
}

function resolveToolPath(path: string, cwd: string): string {
  return resolve(cwd, normalizeToolPath(path));
}

/** True when the path sits inside the folder that holds the generated index. */
function insideIndexCache(path: string, cwd: string, agentDir: string): boolean {
  const cacheDir = foldCase(resolveToolPath(dirname(indexFilePath(cwd, agentDir)), cwd));
  const target = foldCase(resolveToolPath(path, cwd));
  return target === cacheDir || target.startsWith(`${cacheDir}${sep}`);
}

/** The one memory file carrying this name, or null when there is none or several. */
function uniqueMemoryFile(name: string, groups: MemoryGroup[]): string | null {
  const hits = new Set<string>();
  for (const group of groups) {
    for (const item of group.items) {
      if (foldCase(item.file) === foldCase(name)) hits.add(join(group.dir, item.file));
    }
  }
  const [file] = hits;
  return hits.size === 1 && file !== undefined ? file : null;
}

/**
 * The memory file for a read addressed next to the index file. Models often try
 * `<index folder>/<name>.md`, where nothing exists, and lose a round trip to the
 * error. Only a name that matches exactly one memory qualifies.
 */
export function repairReadPath(path: string, cwd: string, agentDir = getAgentDir()): string | null {
  const slashed = slashPath(path);
  const name = slashed.slice(slashed.lastIndexOf("/") + 1);
  // The scan accepts any case of the extension, so accept the same here.
  if (!name.toLowerCase().endsWith(".md") || !insideIndexCache(slashed, cwd, agentDir)) return null;
  // Whatever really exists there (the index itself) is read as asked.
  if (existsSync(resolveToolPath(path, cwd))) return null;
  const file = uniqueMemoryFile(name, memoryGroups(cwd, agentDir));
  return file !== null && existsSync(file) ? file : null;
}

/**
 * Why a write into the index cache is refused, or null for any other path. The
 * message names the memory the model most likely meant, so it can retry at once.
 */
export function cacheWriteRefusal(
  path: string,
  cwd: string,
  agentDir = getAgentDir(),
): string | null {
  const slashed = slashPath(path);
  if (!insideIndexCache(slashed, cwd, agentDir)) return null;
  const groups = memoryGroups(cwd, agentDir);
  const file = uniqueMemoryFile(slashed.slice(slashed.lastIndexOf("/") + 1), groups);
  const dirs = [...new Set(groups.map((group) => group.dir.replace(/\\/g, "/")))];
  const where =
    file !== null
      ? ` That memory is stored at "${file.replace(/\\/g, "/")}" — write the change to that path.`
      : dirs.length > 0
        ? ` Memory files live in: ${dirs.join(", ")}.`
        : "";
  return `pi-memory: "${slashed}" is the generated index cache, not a memory file; nothing was written there.${where}`;
}

function buildMemorySection(
  cwd: string,
  groups: MemoryGroup[],
  agentDir: string,
  stopAt?: string,
): string {
  const key = `${cwd}|${agentDir}|${stopAt ?? ""}`;
  const total = groups.reduce((sum, group) => sum + group.items.length, 0);
  const unstable = unstableGroups.has(groups);
  const cached = unstable ? undefined : sectionCache.get(key);
  if (
    !unstable &&
    cached &&
    cached.generation === cacheGeneration &&
    cached.epoch === validationEpoch &&
    groups.length > 0 &&
    cached.text !== NO_FILES
  ) {
    return cached.text;
  }

  let text: string;
  if (groups.length === 0) {
    text = NO_FILES;
  } else if (total <= FULL_INDEX_MAX) {
    const parts = [INSTRUCTIONS];
    for (const group of groups) {
      parts.push(`${levelLabel(group.level)} (${group.dir.replace(/\\/g, "/")}):`);
      for (const item of group.items) {
        parts.push(`- ${item.name} — ${item.description} (${item.file})`);
      }
    }
    text = parts.join("\n");
  } else {
    const path = ensureIndexFile(cwd, groups, agentDir);
    text = `Memory: ${total} files. Index: ${path}. Read when relevant; write pi-memory/<name>.md (name/description).`;
  }
  // Do not cache the empty state: no watcher exists for a folder that was not
  // there yet, so a cached NO_FILES would hide the first memory for five minutes.
  // Also do not cache a scan that raced with a watcher event.
  if (unstable) {
    sectionCache.delete(key);
    if (
      lastSection &&
      lastSection.cwd === cwd &&
      lastSection.agentDir === agentDir &&
      lastSection.stopAt === (stopAt ?? "")
    ) {
      lastSection = undefined;
    }
  } else if (groups.length > 0) {
    sectionCache.set(key, { generation: cacheGeneration, epoch: validationEpoch, text });
    lastSection = {
      cwd,
      agentDir,
      stopAt: stopAt ?? "",
      generation: cacheGeneration,
      epoch: validationEpoch,
      text,
    };
  } else {
    sectionCache.delete(key);
    if (
      lastSection &&
      lastSection.cwd === cwd &&
      lastSection.agentDir === agentDir &&
      lastSection.stopAt === (stopAt ?? "")
    ) {
      lastSection = undefined;
    }
  }
  return text;
}

function sectionKey(cwd: string, agentDir: string, stopAt?: string): string {
  return `${cwd}|${agentDir}|${stopAt ?? ""}`;
}

function validationDue(): boolean {
  return Date.now() - lastValidationAt >= VALIDATION_INTERVAL_MS;
}

function agentDirCached(): string {
  return cachedAgentDir ?? (cachedAgentDir = getAgentDir());
}

function tryLastSection(cwd: string, agentDir: string, stopAt?: string): string | undefined {
  if (!lastSection || validationDue()) return undefined;
  if (
    lastSection.generation === cacheGeneration &&
    lastSection.epoch === validationEpoch &&
    lastSection.cwd === cwd &&
    lastSection.agentDir === agentDir &&
    lastSection.stopAt === (stopAt ?? "")
  ) {
    return lastSection.text;
  }
  return undefined;
}

function tryLastGroups(cwd: string, agentDir: string, stopAt?: string): MemoryGroup[] | undefined {
  if (!lastGroups || validationDue()) return undefined;
  if (
    lastGroups.generation === cacheGeneration &&
    lastGroups.cwd === cwd &&
    lastGroups.agentDir === agentDir &&
    lastGroups.stopAt === (stopAt ?? "")
  ) {
    return lastGroups.groups;
  }
  return undefined;
}

/** Cached section text is reusable unless it is empty. */
function sectionUsable(text: string): boolean {
  return text !== NO_FILES;
}

export function memorySection(cwd: string, options: MemorySectionOptions = {}): string {
  const agentDir = options.agentDir ?? agentDirCached();
  const fast = tryLastSection(cwd, agentDir, options.stopAt);
  if (fast !== undefined && sectionUsable(fast)) return fast;
  const key = sectionKey(cwd, agentDir, options.stopAt);
  if (!validationDue()) {
    const cached = sectionCache.get(key);
    if (
      cached &&
      cached.generation === cacheGeneration &&
      cached.epoch === validationEpoch &&
      sectionUsable(cached.text)
    ) {
      return cached.text;
    }
  }
  const groups = memoryGroups(cwd, agentDir, options.stopAt);
  return buildMemorySection(cwd, groups, agentDir, options.stopAt);
}

const MEMORY_FRONTMATTER_HINT =
  "pi-memory: memory files need frontmatter with a non-empty name and description:\n---\nname: <short name>\ndescription: <what it is + when to read>\n---\n<body>\nRewrite the file with this frontmatter.";

function memoryFrontmatterIssue(content: string): string | null {
  const lines = content.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return "missing frontmatter";
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i]?.trim() === "---") {
      end = i;
      break;
    }
  }
  if (end < 0) return "missing closing ---";
  let name = "";
  let description = "";
  for (let i = 1; i < end; i += 1) {
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(lines[i] ?? "");
    if (match?.[1] === "name") {
      name = (match[2] ?? "").trim().replace(/^["']|["']$/g, "");
    } else if (match?.[1] === "description") {
      description = (match[2] ?? "").trim().replace(/^["']|["']$/g, "");
    }
  }
  if (isMissingFieldValue(name)) return "missing name";
  if (isMissingFieldValue(description)) return "missing description";
  return null;
}

function isMemoryFilePath(path: string, cwd: string): boolean {
  const resolved = resolveToolPath(path, cwd).replaceAll("\\", "/");
  const parts = resolved.split("/");
  const file = parts.at(-1) ?? "";
  const parent = parts.at(-2) ?? "";
  return (
    foldCase(parent) === "pi-memory" &&
    file.toLowerCase().endsWith(".md") &&
    !foldCase(resolved).includes("/cache/pi-memory/")
  );
}

function normalizeEditText(text: string): string {
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

function applyMemoryEdits(
  text: string,
  edits: Array<{ oldText: string; newText: string }>,
): string | null {
  // Mirror Pi's edit tool: normalize BOM/CRLF, match every oldText against the
  // original content, then splice non-overlapping ranges from the end. Using
  // slices avoids String.replace's "$" replacement-pattern semantics.
  const base = normalizeEditText(text);
  const ranges: Array<{ start: number; end: number; newText: string }> = [];
  for (const edit of edits) {
    const oldText = normalizeEditText(edit.oldText);
    if (!oldText) return null;
    const start = base.indexOf(oldText);
    if (start < 0 || base.indexOf(oldText, start + 1) >= 0) return null;
    const end = start + oldText.length;
    if (ranges.some((range) => start < range.end && end > range.start)) return null;
    ranges.push({ start, end, newText: normalizeEditText(edit.newText) });
  }
  let out = base;
  for (const range of ranges.sort((a, b) => b.start - a.start)) {
    out = out.slice(0, range.start) + range.newText + out.slice(range.end);
  }
  return out;
}

interface EntryGroup {
  dir: string;
  level: MemoryLevel;
  files: string[];
}

export default function workspaceMemory(pi: ExtensionAPI) {
  pi.on("before_agent_start", async (event, ctx) => {
    const options = event.systemPromptOptions;
    if (!options) return;
    const prompt = event.messageType === "user" ? (event.prompt ?? "") : "";
    const groups = await memoryGroupsAsync(ctx.cwd);
    options.sections.memory = buildMemorySection(ctx.cwd, groups, getAgentDir());
    const focus = focusNames(groups, prompt);
    if (focus.length > 0) {
      options.sections.memory_focus = `Focus: ${focus.join(", ")}`;
    } else {
      delete options.sections.memory_focus;
    }
  });

  // Reads redirected to a real memory file, by tool call id: the result then
  // names that file, so the model's next edit does not aim next to the index.
  const redirectedReads = new Map<string, string>();

  pi.on("tool_call", (event, ctx) => {
    if (isToolCallEventType("read", event)) {
      const file = repairReadPath(event.input.path, ctx.cwd);
      if (file === null) return;
      event.input.path = file;
      redirectedReads.set(event.toolCallId, file);
      return;
    }
    if (isToolCallEventType("write", event) || isToolCallEventType("edit", event)) {
      const reason = cacheWriteRefusal(event.input.path, ctx.cwd);
      if (reason !== null) return { block: true, reason };
      if (isMemoryFilePath(event.input.path, ctx.cwd)) {
        let content: string | null = null;
        if (isToolCallEventType("write", event)) {
          content = event.input.content;
        } else {
          try {
            const existing = readFileSync(resolveToolPath(event.input.path, ctx.cwd), "utf-8");
            content = applyMemoryEdits(existing, event.input.edits);
          } catch {
            content = null;
          }
        }
        if (content !== null) {
          const issue = memoryFrontmatterIssue(content);
          if (issue !== null) {
            return {
              block: true,
              reason: `${MEMORY_FRONTMATTER_HINT} (${issue}; nothing was written.)`,
            };
          }
        }
      }
    }
  });

  pi.on("tool_result", (event) => {
    if (!isReadToolResult(event)) return;
    const file = redirectedReads.get(event.toolCallId);
    if (file === undefined) return;
    redirectedReads.delete(event.toolCallId);
    if (event.isError) return;
    const note = `${READ_NOTE}${file.replace(/\\/g, "/")}\n`;
    return {
      content: event.content.map((part) =>
        part.type === "text" ? { ...part, text: note + part.text } : part,
      ),
      // Returning content without structuredContent would drop the latter.
      ...(typeof event.structuredContent === "string"
        ? { structuredContent: note + event.structuredContent }
        : {}),
    };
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
    description: "Preview the memory menu the model sees; /memory list shows file paths",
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
        const warning = missingFrontmatterWarning(groups);
        ctx.ui.notify(`${lines.join("\n")}${warning}`, "info");
        return;
      }
      pi.appendEntry(PREVIEW_TYPE, {
        text: `${buildMemorySection(ctx.cwd, groups, getAgentDir())}${missingFrontmatterWarning(groups)}`,
      });
    },
  });
}
