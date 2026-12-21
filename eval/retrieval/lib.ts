import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  focusNames,
  type MemoryGroup,
  memoryGroupsAsync,
  resetMemoryScanCache,
  tokenize,
} from "../../extensions/memory.js";

export interface MemoryFixture {
  file: string;
  name: string;
  description: string;
  body: string;
}

export interface PromptFixture {
  id: string;
  prompt: string;
  expect: string[];
  tags: string[];
}

export interface RetrievalDataset {
  name: string;
  version: number;
  memories: MemoryFixture[];
  prompts: PromptFixture[];
}

export interface DescriptionScore {
  topic: boolean;
  triggers: boolean;
  when: boolean;
  distinct: boolean;
  conforming: boolean;
}

const GENERIC_TOKENS = new Set([
  "project",
  "projects",
  "note",
  "notes",
  "record",
  "records",
  "info",
  "information",
  "config",
  "configuration",
  "file",
  "files",
  "doc",
  "docs",
  "documentation",
  "stuff",
  "thing",
  "things",
  "general",
  "misc",
  "related",
  "use",
  "used",
  "using",
  "need",
  "needed",
  "when",
  "read",
  "see",
  "check",
  "details",
  "detail",
  "settings",
  "option",
  "options",
  "system",
  "data",
  "task",
  "tasks",
  "work",
  "the",
  "and",
  "for",
  "with",
  "this",
  "that",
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

const TRIGGER_LEXICON = new Set([
  "build",
  "compile",
  "bundle",
  "deploy",
  "release",
  "ship",
  "test",
  "tests",
  "unit",
  "config",
  "setting",
  "settings",
  "database",
  "db",
  "connection",
  "api",
  "endpoint",
  "prefix",
  "auth",
  "login",
  "authentication",
  "cache",
  "ttl",
  "expiry",
  "queue",
  "message",
  "async",
  "cron",
  "schedule",
  "timer",
  "storage",
  "bucket",
  "attachment",
  "upload",
  "size",
  "limit",
  "error",
  "code",
  "exception",
  "log",
  "logging",
  "level",
  "metrics",
  "monitor",
  "alert",
  "backup",
  "restore",
  "snapshot",
  "migration",
  "schema",
  "upgrade",
  "dependency",
  "package",
  "version",
  "secret",
  "encryption",
  "network",
  "proxy",
  "port",
  "dns",
  "domain",
  "resolve",
  "tls",
  "certificate",
  "https",
  "container",
  "docker",
  "compose",
  "ci",
  "pipeline",
  "runner",
  "lint",
  "check",
  "rule",
  "format",
  "formatter",
  "width",
  "documentation",
  "guide",
  "i18n",
  "translation",
  "locale",
  "billing",
  "invoice",
  "price",
  "tax",
  "receipt",
  "order",
  "checkout",
  "status",
  "inventory",
  "stock",
  "warehouse",
  "shipping",
  "logistics",
  "tracking",
  "report",
  "export",
  "stats",
  "notification",
  "push",
  "search",
  "index",
  "query",
  "permission",
  "role",
  "access",
  "session",
  "token",
  "refresh",
  "webhook",
  "callback",
  "event",
  "email",
  "mail",
  "template",
  "sms",
  "firmware",
  "flash",
  "uart",
  "serial",
  "baud",
  "gpio",
  "pin",
  "level",
  "interrupt",
  "count",
  "power",
  "sleep",
  "current",
  "sensor",
  "sample",
  "calibrate",
  "display",
  "screen",
  "构建",
  "编译",
  "打包",
  "部署",
  "上线",
  "发布",
  "测试",
  "单测",
  "鉴权",
  "登录",
  "认证",
  "缓存",
  "过期",
  "队列",
  "消息",
  "异步",
  "定时",
  "调度",
  "存储",
  "存储桶",
  "附件",
  "上传",
  "大小",
  "限制",
  "错误",
  "错误码",
  "异常",
  "日志",
  "输出",
  "级别",
  "监控",
  "指标",
  "告警",
  "备份",
  "恢复",
  "快照",
  "迁移",
  "升级",
  "表结构",
  "依赖",
  "包管理",
  "版本",
  "发版",
  "版本号",
  "标签",
  "安全",
  "密钥",
  "加密",
  "网络",
  "代理",
  "端口",
  "域名",
  "解析",
  "证书",
  "容器",
  "编排",
  "流水线",
  "构建机",
  "检查",
  "规则",
  "格式化",
  "行宽",
  "风格",
  "文档",
  "说明",
  "手册",
  "文案",
  "国际化",
  "翻译",
  "计费",
  "账单",
  "价格",
  "发票",
  "开票",
  "税号",
  "订单",
  "下单",
  "状态",
  "库存",
  "扣减",
  "仓库",
  "物流",
  "快递",
  "轨迹",
  "报表",
  "导出",
  "统计",
  "通知",
  "推送",
  "提醒",
  "搜索",
  "索引",
  "查询",
  "权限",
  "角色",
  "访问",
  "会话",
  "登录态",
  "令牌",
  "刷新",
  "回调",
  "事件",
  "邮件",
  "发送",
  "模板",
  "短信",
  "验证码",
  "固件",
  "烧录",
  "串口",
  "波特率",
  "引脚",
  "电平",
  "定时器",
  "中断",
  "计数",
  "功耗",
  "电源",
  "休眠",
  "传感器",
  "采样",
  "校准",
  "显示",
  "屏幕",
  "刷新率",
]);

const WHEN_CUE =
  /(时读|时用|时查|时看|时参考|的时候|需要|如果|当.{0,8}时|之前|之后|问题|when|whenever|before|after|if|need|needed|ask)/i;

const IDENTIFIER = /(?:`[^`]+`|[a-z][a-z0-9]*[-_][a-z0-9-]+|\d+[a-z0-9-]*)/i;

function buildDocumentFrequency(memories: MemoryFixture[]): Map<string, number> {
  const df = new Map<string, number>();
  for (const memory of memories) {
    const tokens = tokenize(`${memory.name} ${memory.description}`);
    for (const token of tokens) df.set(token, (df.get(token) ?? 0) + 1);
  }
  return df;
}

export function scoreDescription(
  memory: Pick<MemoryFixture, "file" | "name" | "description">,
  df: Map<string, number>,
  totalMemories: number,
): DescriptionScore {
  const description = memory.description.trim();
  const tokens = tokenize(description);
  const nameTokens = tokenize(`${memory.name} ${memory.file.replace(/\.md$/i, "")}`);
  const contentTokens = [...tokens].filter((token) => !GENERIC_TOKENS.has(token));
  const topic =
    description.length >= 4 &&
    description !== "(empty)" &&
    !/^[|>][+-]?$/.test(description) &&
    (contentTokens.some((token) => nameTokens.has(token)) ||
      contentTokens.some((token) => /^[a-z0-9][a-z0-9_.+-]*$/i.test(token) && token.length >= 3) ||
      (description.length >= 8 && contentTokens.length >= 2) ||
      IDENTIFIER.test(description));
  const triggers =
    [...tokens].some((token) => TRIGGER_LEXICON.has(token)) ||
    contentTokens.some((token) => /^[a-z0-9][a-z0-9_.+-]*$/i.test(token) && token.length >= 4);
  const when = WHEN_CUE.test(description);
  const threshold = Math.max(2, Math.ceil(totalMemories * 0.1));
  const distinct =
    contentTokens.some((token) => (df.get(token) ?? 0) > 0 && (df.get(token) ?? 0) <= threshold) ||
    IDENTIFIER.test(description);
  return { topic, triggers, when, distinct, conforming: topic && triggers && when && distinct };
}

export function scoreDatasetDescriptions(dataset: RetrievalDataset): {
  scores: Array<{ file: string; score: DescriptionScore }>;
  nonconforming: number;
  total: number;
} {
  const df = buildDocumentFrequency(dataset.memories);
  const scores = dataset.memories.map((memory) => ({
    file: memory.file,
    score: scoreDescription(memory, df, dataset.memories.length),
  }));
  return {
    scores,
    nonconforming: scores.filter((entry) => !entry.score.conforming).length,
    total: scores.length,
  };
}

export interface FocusPromptResult {
  id: string;
  prompt: string;
  expect: string[];
  tags: string[];
  focus: string[];
  fullRecall: boolean;
  recall: number;
  wrongCandidates: number;
  precision: number;
  top1Hit: boolean;
}

export interface FocusMetrics {
  prompts: number;
  recallAt6: number;
  fullRecallRate: number;
  wrongCandidates: number;
  wrongCandidatesPerPrompt: number;
  precision: number;
  top1HitRate: number;
  noMatchPrompts: number;
  noMatchEmptyRate: number;
  byTag: Record<string, { prompts: number; fullRecallRate: number; wrongPerPrompt: number }>;
  results: FocusPromptResult[];
}

export async function evaluateFocusDataset(
  dataset: RetrievalDataset,
  options: {
    root?: string;
    focus?: (groups: MemoryGroup[], prompt: string) => string[];
  } = {},
): Promise<FocusMetrics> {
  const focusFn = options.focus ?? focusNames;
  const root = options.root ?? mkdtempSync(join(tmpdir(), "pi-retrieval-eval-"));
  const project = join(root, "project");
  const agentDir = join(root, "agent");
  const memoryDir = join(project, "pi-memory");
  mkdirSync(memoryDir, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  for (const memory of dataset.memories) {
    writeFileSync(
      join(memoryDir, memory.file),
      `---\nname: ${memory.name}\ndescription: ${memory.description}\n---\n${memory.body}\n`,
      "utf-8",
    );
  }
  resetMemoryScanCache();
  try {
    const groups = await memoryGroupsAsync(project, agentDir, project);
    const results: FocusPromptResult[] = dataset.prompts.map((prompt) => {
      const focus = focusFn(groups, prompt.prompt);
      const expected = new Set(prompt.expect);
      const hits = focus.filter((file) => expected.has(file));
      const wrongCandidates = focus.length - hits.length;
      const fullRecall =
        prompt.expect.length === 0
          ? focus.length === 0
          : prompt.expect.every((f) => focus.includes(f));
      const recall =
        prompt.expect.length === 0
          ? focus.length === 0
            ? 1
            : 0
          : prompt.expect.filter((f) => focus.includes(f)).length / prompt.expect.length;
      const precision =
        focus.length === 0 ? (prompt.expect.length === 0 ? 1 : 0) : hits.length / focus.length;
      const top1Hit = prompt.expect.length > 0 && focus[0] !== undefined && expected.has(focus[0]);
      return {
        id: prompt.id,
        prompt: prompt.prompt,
        expect: prompt.expect,
        tags: prompt.tags,
        focus,
        fullRecall,
        recall,
        wrongCandidates,
        precision,
        top1Hit,
      };
    });
    const total = results.length;
    const positive = results.filter((r) => r.expect.length > 0);
    const noMatch = results.filter((r) => r.expect.length === 0);
    const byTag: FocusMetrics["byTag"] = {};
    for (const result of results) {
      for (const tag of result.tags) {
        const entry = byTag[tag] ?? { prompts: 0, fullRecallRate: 0, wrongPerPrompt: 0 };
        entry.prompts += 1;
        entry.fullRecallRate += result.fullRecall ? 1 : 0;
        entry.wrongPerPrompt += result.wrongCandidates;
        byTag[tag] = entry;
      }
    }
    for (const entry of Object.values(byTag)) {
      entry.fullRecallRate = entry.prompts > 0 ? entry.fullRecallRate / entry.prompts : 0;
      entry.wrongPerPrompt = entry.prompts > 0 ? entry.wrongPerPrompt / entry.prompts : 0;
    }
    const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
    return {
      prompts: total,
      recallAt6: total > 0 ? sum(results.map((r) => r.recall)) / total : 0,
      fullRecallRate: total > 0 ? sum(results.map((r) => (r.fullRecall ? 1 : 0))) / total : 0,
      wrongCandidates: sum(results.map((r) => r.wrongCandidates)),
      wrongCandidatesPerPrompt: total > 0 ? sum(results.map((r) => r.wrongCandidates)) / total : 0,
      precision: positive.length > 0 ? sum(positive.map((r) => r.precision)) / positive.length : 0,
      top1HitRate:
        positive.length > 0 ? sum(positive.map((r) => (r.top1Hit ? 1 : 0))) / positive.length : 0,
      noMatchPrompts: noMatch.length,
      noMatchEmptyRate:
        noMatch.length > 0
          ? sum(noMatch.map((r) => (r.focus.length === 0 ? 1 : 0))) / noMatch.length
          : 0,
      byTag,
      results,
    };
  } finally {
    resetMemoryScanCache();
    if (!options.root) rmSync(root, { recursive: true, force: true });
  }
}
