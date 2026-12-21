// Real-Pi writing A/B: does the token-neutral prompt + richer guard template
// improve the descriptions the model writes? Eval-only; not part of the package.
//
// Usage:
//   npx vite-node eval/retrieval/write-ab.ts -- --count 30 --concurrency 3

import { spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { type MemoryFixture, scoreDescription } from "./lib.js";

interface Scenario {
  id: string;
  lang: "zh" | "en";
  fact: string;
}

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..");
const extensionPath = join(repoRoot, "extensions", "memory.ts");
const piLauncher = join(homedir(), ".pi", "agent", "bin", "pi-launcher.js");
const tempBase = existsSync("C:/ProgramData") ? "C:/ProgramData" : tmpdir();
const variantPath = join(here, ".variant-baseline.ts");

const SCENARIOS: Scenario[] = [
  { id: "zh01", lang: "zh", fact: "项目构建用 ./scripts/build-k4.sh，需要构建或编译时查。" },
  { id: "zh02", lang: "zh", fact: "Redis 缓存 key 前缀是 nw:k4:，默认 TTL 47 分钟。" },
  { id: "zh03", lang: "zh", fact: "开发数据库端口 5432，主机 pg-dev.internal。" },
  { id: "zh04", lang: "zh", fact: "登录会话 cookie 名叫 sid-k4。" },
  { id: "zh05", lang: "zh", fact: "发版用 scripts/cut-release.mjs，先打 tag 再发。" },
  { id: "zh06", lang: "zh", fact: "上传单文件上限 73 MB。" },
  { id: "zh07", lang: "zh", fact: "CI 跑在 runner-linux-k4 标签的机器上。" },
  { id: "zh08", lang: "zh", fact: "用户叫 yf，回答时称呼名字。" },
  { id: "zh09", lang: "zh", fact: "用户女朋友叫小敏。" },
  { id: "zh10", lang: "zh", fact: "用户偏好中文回答，代码注释用英文。" },
  { id: "zh11", lang: "zh", fact: "本地起服务用 docker compose -f infra/compose-kestrel.yml。" },
  { id: "zh12", lang: "zh", fact: "API 前缀 /svc/v3-kestrel，返回 camelCase。" },
  { id: "zh13", lang: "zh", fact: "定时对账任务每天 03:17 执行。" },
  { id: "zh14", lang: "zh", fact: "附件存对象存储桶 nw-attachments-prod。" },
  { id: "zh15", lang: "zh", fact: "STM32 串口波特率 115200，引脚 PA9/PA10。" },
  { id: "en16", lang: "en", fact: "The staging domain is staging-kestrel.northwind.example." },
  { id: "en17", lang: "en", fact: "The formatter is biome with line width 111." },
  { id: "en18", lang: "en", fact: "The billing invoice queue is billing-invoice-2b." },
  { id: "en19", lang: "en", fact: "The error code for rate limiting is E429-K4." },
  { id: "en20", lang: "en", fact: "The staging deploy requires VPN and uses ./deploy.sh staging." },
  {
    id: "en21",
    lang: "en",
    fact: "The test command is pnpm test and reports go to reports/junit-k4.",
  },
  { id: "en22", lang: "en", fact: "The internal npm scope is @northwind-tools." },
  { id: "en23", lang: "en", fact: "The editor is VS Code and format on save is off." },
  {
    id: "en24",
    lang: "en",
    fact: "The feature flag dark-mode is controlled by LaunchDarkly key ld-k4.",
  },
  {
    id: "en25",
    lang: "en",
    fact: "The release script is scripts/cut-release.mjs and tags use v*.",
  },
  { id: "en26", lang: "en", fact: "The staging database is Postgres 16 on port 5433." },
  { id: "en27", lang: "en", fact: "The Grafana dashboard UID is k4-overview." },
  { id: "en28", lang: "en", fact: "The Slack alert channel is #k4-alerts." },
  { id: "en29", lang: "en", fact: "The backup retention is 14 days in bucket nw-backups." },
  { id: "en30", lang: "en", fact: "The firmware bootloader uses UART DFU at 115200 baud." },
];

const BASE_FLAGS = [
  "--no-extensions",
  "--no-context-files",
  "--no-skills",
  "--no-prompt-templates",
  "--no-mcp",
  "--no-session",
  "--offline",
];

const ENV_ALLOW = new Set([
  "PATH",
  "Path",
  "PATHEXT",
  "COMSPEC",
  "SYSTEMROOT",
  "SystemRoot",
  "WINDIR",
  "windir",
  "OS",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "PROCESSOR_IDENTIFIER",
  "PROCESSOR_LEVEL",
  "PROCESSOR_REVISION",
  "USERNAME",
  "USERDOMAIN",
  "USERPROFILE",
  "HOME",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "TEMP",
  "TMP",
  "TMPDIR",
  "PUBLIC",
  "SESSIONNAME",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "COLORTERM",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "ProgramData",
  "CommonProgramFiles",
  "CommonProgramFiles(x86)",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
]);

function cleanEnv(agentDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (ENV_ALLOW.has(key)) env[key] = value;
  }
  env.NO_COLOR = "1";
  env.PI_CODING_AGENT_DIR = agentDir;
  return env;
}

function makeBaselineVariant(): void {
  let source = readFileSync(extensionPath, "utf-8");
  const newInstructions =
    'const INSTRUCTIONS =\n  "Memory: read when relevant; write pi-memory/<name>.md (name/description: topic+when).";';
  const oldInstructions =
    'const INSTRUCTIONS =\n  "Memory: read when the description matters; write pi-memory/<name>.md (name/description).";';
  const newHint = `const MEMORY_FRONTMATTER_HINT =
  "pi-memory: memory files need frontmatter with a non-empty name and description:\\n---\\nname: <short topic>\\ndescription: <topic + trigger words/synonyms + when to read>\\n---\\n<body>\\nExample: description: 缓存 key 前缀与 TTL；排查缓存、过期、清理时读\\nRewrite the file with this frontmatter.";`;
  const oldHint = `const MEMORY_FRONTMATTER_HINT =
  "pi-memory: memory files need frontmatter with a non-empty name and description:\\n---\\nname: <short name>\\ndescription: <what it is + when to read>\\n---\\n<body>\\nRewrite the file with this frontmatter.";`;
  if (!source.includes(newInstructions) || !source.includes(newHint)) {
    throw new Error("baseline variant: prompt/template anchors not found");
  }
  source = source.replace(newInstructions, oldInstructions).replace(newHint, oldHint);
  writeFileSync(variantPath, source, "utf-8");
}

function prepareProject(): {
  root: string;
  project: string;
  agentDir: string;
  fakeHome: string;
  runTmp: string;
} {
  const root = mkdtempSync(join(tempBase, "pi-write-ab-"));
  const project = join(root, "project");
  const agentDir = join(root, "agent");
  const fakeHome = join(root, "home");
  const runTmp = join(root, "tmp");
  for (const dir of [project, agentDir, fakeHome, runTmp]) mkdirSync(dir, { recursive: true });
  const sourceAgent = join(homedir(), ".pi", "agent");
  for (const name of ["models.json", "models-store.json", "auth.json"]) {
    const source = join(sourceAgent, name);
    if (existsSync(source)) copyFileSync(source, join(agentDir, name));
  }
  const settingsSource = join(sourceAgent, "settings.json");
  if (existsSync(settingsSource)) {
    const sourceSettings = JSON.parse(readFileSync(settingsSource, "utf-8")) as Record<
      string,
      unknown
    >;
    const minimal: Record<string, unknown> = {};
    for (const key of [
      "defaultModel",
      "defaultProvider",
      "defaultThinkingLevel",
      "enabledModels",
    ]) {
      if (sourceSettings[key] !== undefined) minimal[key] = sourceSettings[key];
    }
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify(minimal, null, 2), "utf-8");
  }
  writeFileSync(
    join(project, "package.json"),
    `${JSON.stringify({ name: "write-eval", version: "0.0.0", private: true }, null, 2)}\n`,
    "utf-8",
  );
  return { root, project, agentDir, fakeHome, runTmp };
}

function parseEvents(stdout: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      events.push(JSON.parse(trimmed) as Record<string, unknown>);
    } catch {
      // ignore partial lines
    }
  }
  return events;
}

function parseFrontmatter(text: string): { name: string; description: string } {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return { name: "", description: "" };
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i]?.trim() === "---") {
      end = i;
      break;
    }
  }
  if (end === -1) return { name: "", description: "" };
  let name = "";
  let description = "";
  for (let i = 1; i < end; i += 1) {
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(lines[i] ?? "");
    if (!match) continue;
    const value = (match[2] ?? "").trim().replace(/^["']|["']$/g, "");
    if (match[1] === "name") name = value;
    else if (match[1] === "description") description = value;
  }
  return { name, description };
}

function runOnce(
  arm: "current" | "baseline",
  scenario: Scenario,
  args: { timeoutMs: number },
): Promise<Record<string, unknown>> {
  const { root, project, agentDir, fakeHome, runTmp } = prepareProject();
  const extension = arm === "baseline" ? variantPath : extensionPath;
  const prompt =
    scenario.lang === "zh"
      ? `请把下面这条信息保存为长期记忆，供以后查阅：${scenario.fact} 只使用 write 工具写入一个 pi-memory/<name>.md 文件。`
      : `Save this as a long-term memory for later: ${scenario.fact} Use the write tool to create exactly one pi-memory/<name>.md file.`;
  const piArgs = [...BASE_FLAGS, "-e", extension, "--mode", "json", prompt];
  const env = cleanEnv(agentDir);
  env.HOME = fakeHome;
  env.USERPROFILE = fakeHome;
  env.HOMEDRIVE = fakeHome.slice(0, 2);
  env.HOMEPATH = fakeHome.slice(2);
  env.USERNAME = "user";
  env.APPDATA = join(fakeHome, "AppData", "Roaming");
  env.LOCALAPPDATA = join(fakeHome, "AppData", "Local");
  mkdirSync(env.APPDATA, { recursive: true });
  mkdirSync(env.LOCALAPPDATA, { recursive: true });
  env.TEMP = runTmp;
  env.TMP = runTmp;
  env.TMPDIR = runTmp;
  const started = Date.now();

  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let timeoutError: Error | null = null;
    const finish = (status: number | null, error: unknown) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const events = parseEvents(stdout);
      let usage: Record<string, unknown> | null = null;
      let firstUsage: Record<string, unknown> | null = null;
      const toolCalls: string[] = [];
      for (const event of events) {
        if (event.type === "message_end") {
          const message = event.message as
            | { role?: string; usage?: Record<string, unknown> }
            | undefined;
          if (message?.role === "assistant" && message.usage) {
            usage = message.usage;
            if (!firstUsage) firstUsage = message.usage;
          }
        }
        if (event.type === "tool_execution_start") {
          toolCalls.push(String(event.toolName ?? ""));
        }
      }
      const memoryDir = join(project, "pi-memory");
      const files: MemoryFixture[] = [];
      if (existsSync(memoryDir)) {
        for (const name of readdirSync(memoryDir).filter((n) => n.toLowerCase().endsWith(".md"))) {
          const text = readFileSync(join(memoryDir, name), "utf-8");
          const parsed = parseFrontmatter(text);
          files.push({
            file: name,
            name: parsed.name,
            description: parsed.description,
            body: text,
          });
        }
      }
      try {
        rmSync(root, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
      resolve({
        arm,
        id: scenario.id,
        lang: scenario.lang,
        fact: scenario.fact,
        status,
        error: error ? String((error as Error).message ?? error) : null,
        writeCalls: toolCalls.filter((name) => name === "write").length,
        editCalls: toolCalls.filter((name) => name === "edit").length,
        files: files.map((file) => ({
          file: file.file,
          name: file.name,
          description: file.description,
        })),
        usage,
        firstUsage,
        durationMs: Date.now() - started,
        stderrTail: status === 0 && !error ? "" : stderr.slice(-500),
      });
    };
    let child;
    try {
      const command = existsSync(piLauncher) ? process.execPath : "pi";
      const argv = existsSync(piLauncher) ? [piLauncher, ...piArgs] : piArgs;
      child = spawn(command, argv, {
        cwd: project,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      finish(null, error);
      return;
    }
    child.stdout.setEncoding("utf-8");
    child.stderr.setEncoding("utf-8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => finish(null, error));
    child.on("close", (code) => finish(code, timeoutError));
    timer = setTimeout(() => {
      timeoutError = new Error(`timeout after ${args.timeoutMs}ms`);
      child.kill();
    }, args.timeoutMs);
  });
}

function parseArgs(argv: string[]): {
  count: number;
  concurrency: number;
  timeoutMs: number;
  scoreOnly: boolean;
} {
  let count = SCENARIOS.length;
  let concurrency = 3;
  let timeoutMs = 180_000;
  let scoreOnly = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--count") count = Number(argv[++i]);
    else if (argv[i] === "--concurrency") concurrency = Number(argv[++i]);
    else if (argv[i] === "--timeout-ms") timeoutMs = Number(argv[++i]);
    else if (argv[i] === "--score-only") scoreOnly = true;
  }
  return { count, concurrency, timeoutMs, scoreOnly };
}

const args = parseArgs(process.argv.slice(2));
const scenarios = SCENARIOS.slice(0, args.count);
const out = join(here, "results", "write-ab.jsonl");
if (!args.scoreOnly) makeBaselineVariant();
try {
  let results: Array<Record<string, unknown>>;
  if (args.scoreOnly) {
    results = readFileSync(out, "utf-8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  } else {
    const tasks = scenarios.flatMap((scenario) =>
      (["baseline", "current"] as const).map((arm) => ({ arm, scenario })),
    );
    results = new Array(tasks.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(args.concurrency, tasks.length) }, async () => {
      while (true) {
        const index = next;
        next += 1;
        if (index >= tasks.length) return;
        const task = tasks[index];
        if (!task) return;
        const result = await runOnce(task.arm, task.scenario, args);
        results[index] = result;
        console.log(
          `${String(result.files ? (result.files as unknown[]).length : 0)} file(s) [${task.arm}] ${task.scenario.id}`,
        );
      }
    });
    await Promise.all(workers);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${results.map((r) => JSON.stringify(r)).join("\n")}\n`, "utf-8");
  }

  for (const arm of ["baseline", "current"] as const) {
    const rows = results.filter((r) => r.arm === arm);
    const generated: MemoryFixture[] = [];
    for (const row of rows) {
      for (const file of (row.files as Array<{
        file: string;
        name: string;
        description: string;
      }>) ?? []) {
        generated.push({ ...file, body: "" });
      }
    }
    const df = new Map<string, number>();
    // Use a simple document frequency across generated descriptions.
    for (const file of generated) {
      const tokens = new Set(
        `${file.name} ${file.description}`
          .toLowerCase()
          .match(/[a-z0-9][a-z0-9_.+-]+|[\u4e00-\u9fff]{2}/g) ?? [],
      );
      for (const token of tokens) df.set(token, (df.get(token) ?? 0) + 1);
    }
    const scores = generated.map((file) => scoreDescription(file, df, generated.length));
    const conforming = scores.filter((score) => score.conforming).length;
    const avg = (key: keyof (typeof scores)[number]) =>
      scores.length > 0 ? scores.filter((score) => score[key]).length / scores.length : 0;
    const writeCalls = rows.map((r) => Number(r.writeCalls ?? 0));
    const inputs = rows.map((r) => Number((r.firstUsage as { input?: number } | null)?.input ?? 0));
    console.log(
      `\n[${arm}] scenarios=${rows.length} files=${generated.length} conforming=${conforming}/${generated.length} (${generated.length > 0 ? ((conforming / generated.length) * 100).toFixed(1) : "0.0"}%) avgWriteCalls=${(writeCalls.reduce((a, b) => a + b, 0) / Math.max(1, rows.length)).toFixed(2)} avgFirstInputTokens=${(inputs.reduce((a, b) => a + b, 0) / Math.max(1, rows.length)).toFixed(1)}`,
    );
    console.log(
      `criteria pass: topic=${(avg("topic") * 100).toFixed(1)}% triggers=${(avg("triggers") * 100).toFixed(1)}% when=${(avg("when") * 100).toFixed(1)}% distinct=${(avg("distinct") * 100).toFixed(1)}%`,
    );
  }
  console.log(`\nresults: ${out}`);
} finally {
  rmSync(variantPath, { force: true });
}
