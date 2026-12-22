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
  existsSync,
  type FSWatcher,
  promises as fsp,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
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
  "Memory: read when relevant; write pi-memory/<name>.md (name/description: topic+when).";

const NO_FILES = "Memory: none yet; write pi-memory/<name>.md (name/description).";

const FOCUS_MAX = 6;
const FOCUS_MIN_SCORE = 0.1;
const FOCUS_RELATIVE_THRESHOLD = 0.95;
// Body terms are derived from the prefix the scanner already read; never more I/O.
const BODY_TOKEN_CHARS = 400;
const BODY_TOKEN_LIMIT = 80;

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
  "change",
  "changes",
  "changed",
  "clear",
  "view",
  "debug",
  "manage",
  "handle",
  "track",
  "send",
  "issue",
  "renew",
  "configure",
  "measure",
  "call",
  "compare",
  "run",
  "running",
  "add",
  "make",
  "get",
  "check",
  "management",
  "rule",
  "rules",
  "code",
  "codes",
  "expiry",
  "sleep",
  "command",
  "process",
  "location",
  "method",
  "resolution",
  "steps",
  "step",
  "policy",
  "setup",
  "data",
  "memory",
  "memories",
  "record",
  "records",
  "value",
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
  "because",
  "所以",
  "哪条",
  "条记",
  "忆记",
  "记录",
  "录了",
  "哪个",
  "哪些",
  "哪里",
  "关于",
  "有关",
  "相关",
  "告诉",
  "帮我",
  "帮忙",
  "请问",
  "更新",
  "修改",
  "查看",
  "查找",
  "处理",
  "获取",
  "运行",
  "进行",
  "改配",
  "找配",
  "规则",
  "数据",
  "过期",
  "管理",
  "排查",
  "刷新",
  "命令",
  "策略",
  "流程",
  "期时",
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
  body: Set<string>;
}

const ITEM_BODY_TEXT = Symbol("pi-memory-body-text");
type ItemWithBodyText = MemoryItem & { [ITEM_BODY_TEXT]?: string };
const ITEM_HAS_NAME = Symbol("pi-memory-has-name");
const ITEM_HAS_DESCRIPTION = Symbol("pi-memory-has-description");
type ItemWithFrontmatter = MemoryItem & {
  [ITEM_HAS_NAME]?: boolean;
  [ITEM_HAS_DESCRIPTION]?: boolean;
};

const fileCache = new Map<string, { mtimeMs: number; size: number; item: MemoryItem }>();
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

function hasCompleteFrontmatter(text: string): boolean {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return false;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === "---") return true;
  }
  return false;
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

interface ParsedFrontmatter {
  name: string;
  description: string;
  bodyStart: number;
  hasFrontmatter: boolean;
  closed: boolean;
}

function parseFrontmatter(text: string): ParsedFrontmatter {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") {
    return { name: "", description: "", bodyStart: 0, hasFrontmatter: false, closed: false };
  }

  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === "---") {
      end = i;
      break;
    }
  }
  if (end === -1) {
    return { name: "", description: "", bodyStart: 0, hasFrontmatter: true, closed: false };
  }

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
  if (!name && !description) {
    return { name: "", description: "", bodyStart: 0, hasFrontmatter: true, closed: true };
  }
  return { name, description, bodyStart: end + 1, hasFrontmatter: true, closed: true };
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

const WEAK_DESCRIPTION_GENERIC = new Set([
  "project",
  "projects",
  "note",
  "notes",
  "record",
  "records",
  "info",
  "information",
  "general",
  "misc",
  "related",
  "read",
  "needed",
  "when",
  "use",
  "used",
  "using",
  "need",
  "file",
  "files",
  "data",
  "doc",
  "docs",
  "documentation",
  "detail",
  "details",
  "stuff",
  "thing",
  "things",
  "项目",
  "记录",
  "相关",
  "说明",
  "配置",
  "信息",
  "内容",
  "文档",
  "问题",
  "处理",
  "文件",
  "使用",
  "需要",
  "时读",
  "时候",
  "可以",
  "进行",
  "用于",
  "以及",
  "这个",
  "那个",
  "一个",
  "当前",
  "工作",
  "任务",
  "系统",
  "数据",
  "设置",
  "选项",
  "功能",
  "方法",
  "方式",
  "情况",
  "地方",
  "部分",
  "主要",
  "详细",
  "简单",
  "普通",
  "通用",
  "一般",
  "目记",
  "要时",
]);

function weakDescriptionReason(description: string): string | null {
  const text = description.trim();
  if (text.length < 6) return "too short";
  const content = [...tokenize(text)].filter((token) => !WEAK_DESCRIPTION_GENERIC.has(token));
  if (content.length < 2) return "too generic";
  return null;
}

function weakDescriptionWarning(groups: MemoryGroup[]): string {
  const weak = groups.flatMap((group) =>
    group.items.flatMap((item) =>
      hasFrontmatterDescription(item) && weakDescriptionReason(item.description) !== null
        ? [item.file]
        : [],
    ),
  );
  return weak.length > 0 ? `\n\nWeak description: ${weak.join(", ")}` : "";
}

export async function readMemoryItem(file: string, fileName = basename(file)): Promise<MemoryItem> {
  return memoryItemFromText(await readPrefixAsync(file), fileName);
}

const CJK_PARTICLES = new Set([
  "的",
  "了",
  "是",
  "在",
  "和",
  "与",
  "及",
  "或",
  "把",
  "被",
  "就",
  "也",
  "都",
  "很",
  "吗",
  "呢",
  "吧",
  "啊",
  "么",
  "怎",
  "什",
  "哪",
  "这",
  "那",
  "个",
  "我",
  "你",
  "他",
  "她",
  "它",
  "们",
  "有",
  "没",
  "不",
  "为",
  "以",
  "而",
  "但",
  "还",
  "又",
  "再",
  "请",
  "帮",
  "给",
  "让",
  "对",
  "向",
  "从",
  "到",
]);

// Query-side bilingual concepts. Both languages add the same canonical token
// to item fields and to the prompt, so cross-language matches are symmetric
// without changing the model-visible prompt or index.
const FOCUS_CONCEPTS: Array<[string, string[]]> = [
  ["@build", ["build", "compile", "bundle", "构建", "编译", "打包"]],
  ["@deploy", ["deploy", "deployment", "ship", "部署", "上线"]],
  ["@release", ["release", "tag", "发布", "发版", "版本号", "标签"]],
  ["@test", ["test", "tests", "unit", "测试", "单测"]],
  ["@file", ["file", "files", "文件"]],
  ["@config", ["config", "configuration", "settings", "配置", "设置"]],
  ["@database", ["database", "db", "数据库"]],
  ["@connection", ["connection", "connect", "连接"]],
  ["@port", ["port", "端口"]],
  ["@api", ["api", "endpoint", "contract", "接口"]],
  ["@prefix", ["prefix", "前缀"]],
  ["@auth", ["auth", "login", "authentication", "鉴权", "登录", "认证"]],
  ["@cache", ["cache", "ttl", "缓存"]],
  ["@queue", ["queue", "message", "async", "队列", "消息", "异步"]],
  ["@cron", ["cron", "schedule", "job", "定时", "调度"]],
  ["@storage", ["storage", "bucket", "存储", "存储桶"]],
  ["@attachment", ["attachment", "附件"]],
  ["@upload", ["upload", "上传"]],
  ["@size", ["size", "大小"]],
  ["@limit", ["limit", "限制"]],
  ["@error", ["error", "exception", "错误", "错误码", "异常"]],
  ["@log", ["log", "logging", "level", "日志", "级别"]],
  ["@metrics", ["metrics", "monitor", "alert", "监控", "指标", "告警"]],
  ["@backup", ["backup", "back", "up", "restore", "snapshot", "备份", "恢复", "快照"]],
  ["@migration", ["migration", "schema", "upgrade", "迁移", "表结构", "升级"]],
  ["@dependency", ["dependency", "dependencies", "dep", "deps", "package", "依赖", "包管理"]],
  ["@version", ["version", "版本", "版本号"]],
  ["@security", ["security", "secret", "encryption", "安全", "密钥", "加密"]],
  ["@network", ["network", "proxy", "网络", "代理"]],
  ["@dns", ["dns", "domain", "resolve", "域名", "解析"]],
  ["@tls", ["tls", "certificate", "cert", "certs", "https", "证书"]],
  ["@container", ["container", "docker", "compose", "容器", "编排"]],
  ["@ci", ["ci", "pipeline", "runner", "构建机", "流水线"]],
  ["@lint", ["lint", "检查"]],
  ["@format", ["format", "formatter", "width", "格式化", "行宽", "风格"]],
  ["@docs", ["docs", "documentation", "guide", "文档", "说明", "手册"]],
  ["@i18n", ["i18n", "translation", "locale", "copy", "文案", "国际化", "翻译"]],
  ["@billing", ["billing", "price", "计费", "账单", "价格"]],
  ["@invoice", ["invoice", "tax", "receipt", "发票", "开票", "税号"]],
  ["@order", ["order", "checkout", "status", "订单", "下单", "状态"]],
  ["@inventory", ["inventory", "stock", "warehouse", "库存", "扣减", "仓库"]],
  ["@shipping", ["shipping", "logistics", "tracking", "parcel", "parcels", "物流", "快递", "轨迹"]],
  ["@report", ["report", "export", "stats", "报表", "导出", "统计"]],
  ["@notification", ["notification", "push", "notice", "notices", "通知", "推送", "提醒"]],
  ["@search", ["search", "index", "query", "搜索", "索引", "查询"]],
  ["@permission", ["permission", "role", "access", "权限", "角色", "访问"]],
  ["@session", ["session", "会话", "登录态"]],
  ["@token", ["token", "refresh", "令牌"]],
  ["@webhook", ["webhook", "callback", "event", "回调", "事件"]],
  ["@email", ["email", "mail", "template", "邮件", "模板"]],
  ["@sms", ["sms", "短信", "验证码"]],
  ["@firmware", ["firmware", "flash", "固件", "烧录"]],
  ["@uart", ["uart", "serial", "baud", "串口", "波特率"]],
  ["@gpio", ["gpio", "pin", "引脚", "电平"]],
  ["@timer", ["timer", "interrupt", "count", "定时器", "中断", "计数"]],
  ["@power", ["power", "current", "功耗", "电源", "休眠"]],
  ["@sensor", ["sensor", "sample", "calibrate", "传感器", "采样", "校准"]],
  ["@display", ["display", "screen", "显示", "屏幕"]],
];

const CJK_CONCEPT_TERMS = [
  ...new Set(
    FOCUS_CONCEPTS.flatMap(([, terms]) => terms.filter((term) => /[\u4e00-\u9fff]/.test(term))),
  ),
].sort((a, b) => b.length - a.length);

const CJK_CONCEPT_TERMS_BY_FIRST = new Map<string, string[]>();
for (const term of CJK_CONCEPT_TERMS) {
  const first = term[0]!;
  const list = CJK_CONCEPT_TERMS_BY_FIRST.get(first);
  if (list) list.push(term);
  else CJK_CONCEPT_TERMS_BY_FIRST.set(first, [term]);
}

export function tokenize(text: string): Set<string> {
  const tokens = new Set<string>();
  const lower = text.normalize("NFKC").toLowerCase();
  // Separators (dot/hyphen) only count between word characters, so a sentence
  // period or a trailing hyphen is not part of the token.
  for (const match of lower.matchAll(/[a-z0-9](?:[a-z0-9_+]|[-.][a-z0-9_+])+/g)) {
    const word = match[0];
    if (word.length >= 2 && !EN_STOPWORDS.has(word)) {
      tokens.add(word);
      if (
        word.length >= 4 &&
        word.endsWith("s") &&
        !word.endsWith("ss") &&
        !word.endsWith("us") &&
        !word.endsWith("is") &&
        !word.endsWith("as") &&
        !word.endsWith("os") &&
        word !== "https"
      ) {
        tokens.add(word.slice(0, -1));
      }
    }
  }
  for (const run of lower.match(/[\u4e00-\u9fff]+/g) ?? []) {
    if (run.length === 1) {
      if (!CJK_PARTICLES.has(run)) tokens.add(run);
      continue;
    }
    // Concept terms become one token each (登录态 stays 登录态, not 登录+录态);
    // uncovered runs keep bigrams, and bigrams crossing a concept boundary
    // (改配/找配 around 配置, 建命 around 构建) are dropped.
    const covered = new Array<boolean>(run.length).fill(false);
    let pos = 0;
    while (pos < run.length) {
      const candidates = CJK_CONCEPT_TERMS_BY_FIRST.get(run[pos]!) ?? [];
      let matched = false;
      for (const term of candidates) {
        if (pos + term.length <= run.length && run.startsWith(term, pos)) {
          for (let k = pos; k < pos + term.length; k += 1) covered[k] = true;
          tokens.add(term);
          pos += term.length;
          matched = true;
          break;
        }
      }
      if (!matched) pos += 1;
    }
    let cursor = 0;
    while (cursor < run.length) {
      if (covered[cursor]) {
        cursor += 1;
        continue;
      }
      let end = cursor;
      while (end < run.length && !covered[end]) end += 1;
      const segment = run.slice(cursor, end);
      if (segment.length === 1) {
        if (!CJK_PARTICLES.has(segment)) tokens.add(segment);
      } else {
        for (let i = 0; i < segment.length - 1; i += 1) {
          const bigram = segment.slice(i, i + 2);
          if (CJK_STOP_BIGRAMS.has(bigram)) continue;
          if (CJK_PARTICLES.has(bigram[0]!) || CJK_PARTICLES.has(bigram[1]!)) continue;
          tokens.add(bigram);
        }
      }
      cursor = end;
    }
  }
  return tokens;
}

function tokensForItem(item: MemoryItem): ItemTokens {
  return {
    name: withConcepts(tokenize(item.name)),
    description: withConcepts(tokenize(item.description)),
    file: withConcepts(tokenize(item.file.replace(/\.md$/i, ""))),
    body: new Set(),
  };
}

function extractBodyText(text: string): string {
  const { bodyStart, hasFrontmatter, closed } = parseFrontmatter(text);
  if (hasFrontmatter && !closed) return "";
  return text.split(/\r?\n/).slice(bodyStart).join("\n").slice(0, BODY_TOKEN_CHARS);
}

function bodyTokensFromText(body: string): Set<string> {
  return new Set([...withConcepts(tokenize(body))].slice(0, BODY_TOKEN_LIMIT));
}

function cacheItem(
  path: string,
  info: { mtimeMs: number; size: number },
  text: string,
  file: string,
): MemoryItem {
  const item = memoryItemFromText(text, file);
  Object.defineProperty(item, ITEM_BODY_TEXT, {
    value: extractBodyText(text),
    enumerable: false,
  });
  fileCache.set(path, {
    mtimeMs: info.mtimeMs,
    size: info.size,
    item,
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

const TOKEN_TO_CONCEPTS = new Map<string, Set<string>>();
for (const [concept, terms] of FOCUS_CONCEPTS) {
  for (const term of terms) {
    for (const token of tokenize(term)) {
      const set = TOKEN_TO_CONCEPTS.get(token);
      if (set) set.add(concept);
      else TOKEN_TO_CONCEPTS.set(token, new Set([concept]));
    }
  }
}

function conceptsForToken(token: string): Set<string> | undefined {
  const direct = TOKEN_TO_CONCEPTS.get(token);
  if (direct) return direct;
  if (token.length >= 4 && token.endsWith("s")) {
    return TOKEN_TO_CONCEPTS.get(token.slice(0, -1));
  }
  return undefined;
}

function withConcepts(tokens: Set<string>): Set<string> {
  const out = new Set(tokens);
  for (const token of tokens) {
    const concepts = conceptsForToken(token);
    if (!concepts) continue;
    for (const concept of concepts) out.add(concept);
  }
  return out;
}

export function focusTokensForText(text: string): Set<string> {
  return withConcepts(tokenize(text));
}

function expandFocusTokens(tokens: Set<string>): Map<string, number> {
  const expanded = new Map<string, number>();
  const add = (token: string, weight = 1) => {
    expanded.set(token, Math.min(2, (expanded.get(token) ?? 0) + weight));
  };
  const addToken = (token: string) => {
    const concepts = conceptsForToken(token);
    if (concepts && concepts.size > 0) {
      for (const concept of concepts) add(concept);
    } else {
      add(token);
    }
  };
  for (const token of tokens) {
    if (token.endsWith("s") && token.length >= 4 && tokens.has(token.slice(0, -1))) continue;
    addToken(token);
  }
  for (const token of tokens) {
    // Concept tokens already carry their bilingual synonyms; skipping the old
    // manual aliases here avoids double-counting one query word.
    if (conceptsForToken(token)?.size) continue;
    const aliases = FOCUS_ALIASES[token];
    if (!aliases) continue;
    for (const alias of aliases) {
      const aliasTokens = tokenize(alias);
      for (const part of aliasTokens) {
        if (part === token) continue;
        if (part.endsWith("s") && part.length >= 4 && aliasTokens.has(part.slice(0, -1))) continue;
        addToken(part);
      }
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

/** Parallel scan for the agent hook, tools and commands; warm calls hit the caches. */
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
  idf: Map<string, number>;
  lengthNorm: number[];
}

const focusIndexByGroups = new WeakMap<MemoryGroup[], FocusIndex>();

function focusIndexFor(groups: MemoryGroup[]): FocusIndex {
  const cached = focusIndexByGroups.get(groups);
  if (cached) return cached;
  const items: MemoryItem[] = [];
  const postings = new Map<string, FocusPosting[]>();
  const docLengths: number[] = [];
  for (const group of groups) {
    for (const item of group.items) {
      const index = items.length;
      items.push(item);
      const tokens = tokensForItem(item);
      if (tokens.body.size === 0) {
        const bodyText = (item as ItemWithBodyText)[ITEM_BODY_TEXT];
        if (bodyText) tokens.body = bodyTokensFromText(bodyText);
      }
      const tokenWeights = new Map<string, number>();
      const add = (set: Set<string>, weight: number) => {
        for (const token of set) {
          // A token present in several fields counts once at its strongest field,
          // so common words do not pile up weights across name/description/body.
          tokenWeights.set(token, Math.max(tokenWeights.get(token) ?? 0, weight));
        }
      };
      add(tokens.name, 2);
      add(tokens.description, 1.5);
      add(tokens.file, 1);
      add(tokens.body, 2);
      docLengths.push(Math.max(1, tokenWeights.size));
      for (const [token, weight] of tokenWeights) {
        const posting: FocusPosting = { index, weight };
        const list = postings.get(token);
        if (list) list.push(posting);
        else postings.set(token, [posting]);
      }
    }
  }
  const totalDocs = items.length;
  const avgLength =
    totalDocs > 0 ? docLengths.reduce((sum, length) => sum + length, 0) / totalDocs : 1;
  const idf = new Map<string, number>();
  for (const [token, list] of postings) {
    const df = list.length;
    idf.set(token, Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5)));
  }
  const lengthNorm = docLengths.map((length) => 1 / (0.95 + 0.05 * (length / avgLength)));
  const focusIndex: FocusIndex = { items, postings, idf, lengthNorm };
  focusIndexByGroups.set(groups, focusIndex);
  return focusIndex;
}

/** Ranked Focus candidates with their scores (for evaluation and tests). */
export function focusRanked(
  groups: MemoryGroup[],
  prompt: string,
): Array<{ file: string; score: number }> {
  if (!prompt) return [];
  const promptTokens = expandFocusTokens(tokenize(prompt));
  if (promptTokens.size === 0) return [];
  const index = focusIndexFor(groups);
  const scores = new Map<number, number>();
  for (const [token, queryWeight] of promptTokens) {
    const idf = index.idf.get(token) ?? 0;
    if (idf === 0) continue;
    for (const posting of index.postings.get(token) ?? []) {
      const contribution =
        queryWeight * posting.weight * idf * (index.lengthNorm[posting.index] ?? 1);
      scores.set(posting.index, (scores.get(posting.index) ?? 0) + contribution);
    }
  }
  const ranked: Array<{ file: string; score: number }> = [];
  for (const [itemIndex, score] of scores) {
    if (score < FOCUS_MIN_SCORE) continue;
    const item = index.items[itemIndex];
    if (item) ranked.push({ file: item.file, score });
  }
  ranked.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
  return ranked;
}

/** Up to six file names whose name/description/filename/body-prefix overlaps the prompt. */
export function focusNames(groups: MemoryGroup[], prompt: string, limit = FOCUS_MAX): string[] {
  const ranked = focusRanked(groups, prompt);
  if (ranked.length === 0) return [];
  const cutoff = Math.max(FOCUS_MIN_SCORE, ranked[0]!.score * FOCUS_RELATIVE_THRESHOLD);
  const files: string[] = [];
  for (const entry of ranked) {
    if (entry.score < cutoff) break;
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
const NARROW_NO_BREAK_SPACE = "\u202F";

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
 * Mirrors Pi's tool path normalization (resolveToCwd): Windows shell paths,
 * "~" home expansion, and file URLs, keeping a leading "@" and Unicode spaces
 * as written (Pi 1.11+).
 */
function normalizeToolPath(input: string): string {
  let normalized = input;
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

interface PathCandidate {
  spelling: string;
  absolutePath: string;
}

// Mirrors Pi 1.11 read/edit candidate lookup: the path as written, macOS
// variants (AM/PM narrow space, NFD, curly apostrophe), then the same forms
// with Unicode spaces as plain spaces.
function pathVariants(filePath: string): string[] {
  const decomposed = filePath.normalize("NFD");
  return [
    filePath,
    filePath.replace(/ (AM|PM)\./gi, `${NARROW_NO_BREAK_SPACE}$1.`),
    decomposed,
    filePath.replace(/'/g, "\u2019"),
    decomposed.replace(/'/g, "\u2019"),
  ];
}

function pathForms(filePath: string): string[] {
  return [...pathVariants(filePath), ...pathVariants(filePath.replace(UNICODE_SPACES, " "))];
}

function urlPathForms(href: string): string[] {
  let url: URL;
  let names: string[][];
  try {
    url = new URL(href);
    names = url.pathname.split("/").map((name) => pathForms(decodeURIComponent(name)));
  } catch {
    return [];
  }
  const changed = new Set<string>();
  const first = names[0] ?? [];
  for (let form = 1; form < first.length; form += 1) {
    if (names.every((name) => name[form] === name[0])) continue;
    const varied = new URL(url);
    varied.pathname = names
      .map((name) => encodeURIComponent(name[form] ?? "").replace(/%3A/gi, ":"))
      .join("/");
    changed.add(varied.href);
  }
  return [...changed];
}

function pathSpellings(filePath: string): string[] {
  return filePath.startsWith("file://")
    ? [filePath, ...urlPathForms(filePath)]
    : pathForms(filePath);
}

function readPathCandidates(filePath: string, cwd: string): PathCandidate[] {
  const candidates = new Map<string, PathCandidate>();
  for (const spelling of pathSpellings(filePath)) {
    const absolutePath = resolveToolPath(spelling, cwd);
    if (!candidates.has(absolutePath)) candidates.set(absolutePath, { spelling, absolutePath });
  }
  return [...candidates.values()];
}

function existingPathCandidate(filePath: string, cwd: string): PathCandidate | null {
  for (const candidate of readPathCandidates(filePath, cwd)) {
    try {
      lstatSync(candidate.absolutePath);
      return candidate;
    } catch {
      // Try the next spelling.
    }
  }
  return null;
}

function insideIndexCachePath(targetPath: string, cwd: string, agentDir: string): boolean {
  const cacheDir = foldCase(resolveToolPath(dirname(indexFilePath(cwd, agentDir)), cwd));
  const target = foldCase(targetPath);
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
export async function repairReadPath(
  path: string,
  cwd: string,
  agentDir = getAgentDir(),
): Promise<string | null> {
  const candidates = readPathCandidates(path, cwd);
  // Whatever exists under any spelling (the index itself, a variant file) is
  // read as asked, just as Pi 1.11's read lookup does.
  if (candidates.some((candidate) => existsSync(candidate.absolutePath))) return null;
  const cacheCandidate = candidates.find((candidate) =>
    insideIndexCachePath(candidate.absolutePath, cwd, agentDir),
  );
  if (!cacheCandidate) return null;
  const slashed = slashPath(path);
  const name = slashed.slice(slashed.lastIndexOf("/") + 1);
  // The scan accepts any case of the extension, so accept the same here.
  if (!name.toLowerCase().endsWith(".md")) return null;
  const file = uniqueMemoryFile(name, await memoryGroupsAsync(cwd, agentDir));
  return file !== null && existsSync(file) ? file : null;
}

/**
 * Why a write into the index cache is refused, or null for any other path. The
 * message names the memory the model most likely meant, so it can retry at once.
 * Edits try Pi 1.11's path spellings; writes use the path as written.
 */
export async function cacheWriteRefusal(
  path: string,
  cwd: string,
  agentDir = getAgentDir(),
  variants = false,
): Promise<string | null> {
  const targets = variants
    ? readPathCandidates(path, cwd).map((candidate) => candidate.absolutePath)
    : [resolveToolPath(path, cwd)];
  if (!targets.some((target) => insideIndexCachePath(target, cwd, agentDir))) return null;
  const slashed = slashPath(path);
  const groups = await memoryGroupsAsync(cwd, agentDir);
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

export function buildMemorySection(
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
  } else if (groups.length > 0) {
    sectionCache.set(key, { generation: cacheGeneration, epoch: validationEpoch, text });
  } else {
    sectionCache.delete(key);
  }
  return text;
}

function validationDue(): boolean {
  return Date.now() - lastValidationAt >= VALIDATION_INTERVAL_MS;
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

const MEMORY_FRONTMATTER_HINT =
  "pi-memory: memory files need frontmatter with a non-empty name and description:\n---\nname: <short topic>\ndescription: <topic + trigger words/synonyms + when to read>\n---\n<body>\nExample: description: 缓存 key 前缀与 TTL；排查缓存、过期、清理时读\nRewrite the file with this frontmatter.";

const MEMORY_EDIT_UNVERIFIABLE =
  "pi-memory: could not read the current memory file or apply this edit to it to check the resulting frontmatter (file missing, oldText missing, not unique, overlapping, empty, or unchanged). Read the file again (or use write to create it) and retry with an exact, unique oldText; nothing was written.";

function memoryFrontmatterIssue(content: string): string | null {
  const parsed = parseFrontmatter(content);
  if (!parsed.hasFrontmatter) return "missing frontmatter";
  if (!parsed.closed) return "missing closing ---";
  if (isMissingFieldValue(parsed.name)) return "missing name";
  if (isMissingFieldValue(parsed.description)) return "missing description";
  return null;
}

function isMemoryFilePathResolved(resolved: string): boolean {
  const normalized = resolved.replaceAll("\\", "/");
  const parts = normalized.split("/");
  const file = parts.at(-1) ?? "";
  const parent = parts.at(-2) ?? "";
  return (
    foldCase(parent) === "pi-memory" &&
    file.toLowerCase().endsWith(".md") &&
    !foldCase(normalized).includes("/cache/pi-memory/")
  );
}

function stripBom(text: string): string {
  return text.startsWith("\uFEFF") ? text.slice(1) : text;
}

function normalizeToLF(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function normalizeForFuzzyMatch(text: string): string {
  return text
    .normalize("NFKC")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, "-")
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ");
}

interface EditMatch {
  found: boolean;
  index: number;
  matchLength: number;
  usedFuzzyMatch: boolean;
}

function fuzzyFindText(content: string, oldText: string): EditMatch {
  const exactIndex = content.indexOf(oldText);
  if (exactIndex !== -1) {
    return { found: true, index: exactIndex, matchLength: oldText.length, usedFuzzyMatch: false };
  }
  const fuzzyContent = normalizeForFuzzyMatch(content);
  const fuzzyOldText = normalizeForFuzzyMatch(oldText);
  const fuzzyIndex = fuzzyContent.indexOf(fuzzyOldText);
  if (fuzzyIndex === -1) {
    return { found: false, index: -1, matchLength: 0, usedFuzzyMatch: false };
  }
  return {
    found: true,
    index: fuzzyIndex,
    matchLength: fuzzyOldText.length,
    usedFuzzyMatch: true,
  };
}

function countEditOccurrences(content: string, oldText: string): number {
  const fuzzyContent = normalizeForFuzzyMatch(content);
  const fuzzyOldText = normalizeForFuzzyMatch(oldText);
  return fuzzyContent.split(fuzzyOldText).length - 1;
}

interface EditReplacement {
  matchIndex: number;
  matchLength: number;
  newText: string;
}

function lineSpans(content: string): Array<{ start: number; end: number }> {
  let offset = 0;
  return (content.match(/[^\n]*\n|[^\n]+/g) ?? []).map((line) => {
    const span = { start: offset, end: offset + line.length };
    offset = span.end;
    return span;
  });
}

function applyEditReplacements(
  content: string,
  replacements: EditReplacement[],
  offset = 0,
): string {
  let result = content;
  for (let i = replacements.length - 1; i >= 0; i -= 1) {
    const replacement = replacements[i]!;
    const matchIndex = replacement.matchIndex - offset;
    result =
      result.substring(0, matchIndex) +
      replacement.newText +
      result.substring(matchIndex + replacement.matchLength);
  }
  return result;
}

function widenEditReplacements(
  originalContent: string,
  baseContent: string,
  replacements: EditReplacement[],
): EditReplacement[] {
  const originalLines = lineSpans(originalContent);
  const baseLines = lineSpans(baseContent);
  if (originalLines.length !== baseLines.length) {
    throw new Error("base content has a different line count");
  }
  const groups: Array<{ startLine: number; endLine: number; replacements: EditReplacement[] }> = [];
  const sorted = [...replacements].sort((a, b) => a.matchIndex - b.matchIndex);
  for (const replacement of sorted) {
    const replacementStart = replacement.matchIndex;
    const replacementEnd = replacement.matchIndex + replacement.matchLength;
    let startLine = -1;
    for (let i = 0; i < baseLines.length; i += 1) {
      const line = baseLines[i]!;
      if (replacementStart >= line.start && replacementStart < line.end) {
        startLine = i;
        break;
      }
    }
    if (startLine === -1) throw new Error("replacement outside base content");
    let endLine = startLine;
    while (endLine < baseLines.length && baseLines[endLine]!.end < replacementEnd) {
      endLine += 1;
    }
    if (endLine >= baseLines.length) throw new Error("replacement outside base content");
    const endLineExclusive = endLine + 1;
    const current = groups[groups.length - 1];
    if (current && startLine < current.endLine) {
      current.endLine = Math.max(current.endLine, endLineExclusive);
      current.replacements.push(replacement);
      continue;
    }
    groups.push({ startLine, endLine: endLineExclusive, replacements: [replacement] });
  }
  return groups.map((group) => {
    const groupStartOffset = baseLines[group.startLine]!.start;
    const groupEndOffset = baseLines[group.endLine - 1]!.end;
    const originalStart = originalLines[group.startLine]!.start;
    return {
      matchIndex: originalStart,
      matchLength: originalLines[group.endLine - 1]!.end - originalStart,
      newText: applyEditReplacements(
        baseContent.slice(groupStartOffset, groupEndOffset),
        group.replacements,
        groupStartOffset,
      ),
    };
  });
}

export function applyMemoryEdits(
  text: string,
  edits: Array<{ oldText: string; newText: string }>,
): string | null {
  // Mirror Pi's edit tool: strip BOM, normalize line endings, match every
  // oldText against the original content (exact first, then fuzzy using the
  // same normalization Pi applies), then splice non-overlapping ranges from
  // the end. Using slices avoids String.replace's "$" replacement semantics.
  try {
    const base = normalizeToLF(stripBom(text));
    const normalizedEdits = edits.map((edit) => ({
      oldText: normalizeToLF(edit.oldText),
      newText: normalizeToLF(edit.newText),
    }));
    if (normalizedEdits.some((edit) => edit.oldText.length === 0)) return null;
    const initialMatches = normalizedEdits.map((edit) => fuzzyFindText(base, edit.oldText));
    const usedFuzzyMatch = initialMatches.some((match) => match.usedFuzzyMatch);
    const replacementBase = usedFuzzyMatch ? normalizeForFuzzyMatch(base) : base;
    const matched: Array<EditReplacement & { editIndex: number }> = [];
    for (let i = 0; i < normalizedEdits.length; i += 1) {
      const edit = normalizedEdits[i]!;
      const match = fuzzyFindText(replacementBase, edit.oldText);
      if (!match.found) return null;
      if (countEditOccurrences(replacementBase, edit.oldText) > 1) return null;
      matched.push({
        editIndex: i,
        matchIndex: match.index,
        matchLength: match.matchLength,
        newText: edit.newText,
      });
    }
    matched.sort((a, b) => a.matchIndex - b.matchIndex);
    for (let i = 1; i < matched.length; i += 1) {
      const previous = matched[i - 1]!;
      const current = matched[i]!;
      if (previous.matchIndex + previous.matchLength > current.matchIndex) return null;
    }
    const replacements = usedFuzzyMatch
      ? widenEditReplacements(base, replacementBase, matched)
      : matched;
    const out = applyEditReplacements(base, replacements);
    if (out === base) return null;
    return out;
  } catch {
    return null;
  }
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

  pi.on("tool_call", async (event, ctx) => {
    if (isToolCallEventType("read", event)) {
      const file = await repairReadPath(event.input.path, ctx.cwd);
      if (file === null) return;
      event.input.path = file;
      redirectedReads.set(event.toolCallId, file);
      return;
    }
    if (isToolCallEventType("write", event) || isToolCallEventType("edit", event)) {
      const isEdit = isToolCallEventType("edit", event);
      const reason = await cacheWriteRefusal(event.input.path, ctx.cwd, undefined, isEdit);
      if (reason !== null) return { block: true, reason };
      const existing = isEdit ? existingPathCandidate(event.input.path, ctx.cwd) : null;
      const targetPath = existing?.absolutePath ?? resolveToolPath(event.input.path, ctx.cwd);
      if (isMemoryFilePathResolved(targetPath)) {
        let content: string;
        if (isToolCallEventType("write", event)) {
          content = event.input.content;
        } else {
          let simulated: string | null = null;
          try {
            const existingText = readFileSync(targetPath, "utf-8");
            simulated = applyMemoryEdits(existingText, event.input.edits);
          } catch {
            simulated = null;
          }
          // Fail closed: if the edit cannot be simulated, Pi might still apply
          // it (for example after a parallel edit changed the file), so block
          // instead of letting the frontmatter check be skipped.
          if (simulated === null) {
            return { block: true, reason: MEMORY_EDIT_UNVERIFIABLE };
          }
          content = simulated;
        }
        const issue = memoryFrontmatterIssue(content);
        if (issue !== null) {
          return {
            block: true,
            reason: `${MEMORY_FRONTMATTER_HINT} (${issue}; nothing was written.)`,
          };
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
      const warnings = `${missingFrontmatterWarning(groups)}${weakDescriptionWarning(groups)}`;
      if (args.trim() === "list") {
        const lines = groups.map(
          (group) =>
            `${group.dir.replace(/\\/g, "/")}:\n${group.items.map((item) => `  ${item.file}`).join("\n")}`,
        );
        ctx.ui.notify(`${lines.join("\n")}${warnings}`, "info");
        return;
      }
      pi.appendEntry(PREVIEW_TYPE, {
        text: `${buildMemorySection(ctx.cwd, groups, getAgentDir())}${warnings}`,
      });
    },
  });
}
