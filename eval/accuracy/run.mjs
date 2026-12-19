// End-to-end answer-accuracy experiment runner.
//
// Three arms, identical prompt and minimal project skeleton:
//   N — no memory files, extension off
//   B — pi-memory/ files present, extension off
//   W — pi-memory/ files present, extension on (-e extensions/memory.ts)
//
// Usage:
//   node eval/accuracy/run.mjs --phase pilot
//   node eval/accuracy/run.mjs --phase full
//   node eval/accuracy/run.mjs --phase rerun --ids q01,q04
//
// Every run gets a fresh temporary project directory, a fresh isolated Pi
// agent dir (only provider config copied), and an ephemeral Pi session. Global
// context files, skills, templates, MCP, and discovery extensions are disabled.
// N-arm tasks run before B/W tasks so a no-memory run can never discover a
// concurrent memory project in the temp directory. Results are appended as
// JSONL, so re-running with the same --out resumes by skipping existing runIds.

import { spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ARMS, MEMORIES, QUESTIONS } from "./corpus.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..");
const extensionPath = join(repoRoot, "extensions", "memory.ts").replace(/\\/g, "/");
const piLauncher = join(homedir(), ".pi", "agent", "bin", "pi-launcher.js");
// Keep run directories outside the user profile so the cwd path itself does
// not reveal the host home directory to the model.
const tempBase = existsSync("C:/ProgramData") ? "C:/ProgramData" : tmpdir();

const INSTRUCTION = "只回答答案本身（一个词或一个标识符），不要解释；如果不确定，回答「不知道」。";

const BASE_FLAGS = [
  "--no-extensions",
  "--no-context-files",
  "--no-skills",
  "--no-prompt-templates",
  "--no-mcp",
  "--no-session",
  "--offline",
];

// Only runtime essentials and proxy settings reach the child. In particular,
// PWD, CLAUDE_PROJECT_DIR, ZCODE_* and other host variables must not tell the
// model where the experiment repository (and its corpus) lives.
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

function filterPath(value) {
  if (!value) return value;
  const sep = value.includes(":/") || value.startsWith("/") ? ":" : ";";
  return value
    .split(sep)
    .filter((part) => {
      const lower = part.toLowerCase().replace(/\\/g, "/");
      if (!lower) return false;
      if (lower.includes("/users/pf")) return false;
      if (lower.includes("zcode")) return false;
      if (lower.includes("/e/pi-memory-folders") || lower.includes("e:/pi-memory-folders")) {
        return false;
      }
      return true;
    })
    .join(sep);
}

function cleanEnv(agentDir) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (ENV_ALLOW.has(key)) env[key] = key === "PATH" || key === "Path" ? filterPath(value) : value;
  }
  env.NO_COLOR = "1";
  env.PI_CODING_AGENT_DIR = agentDir;
  return env;
}

function parseArgs(argv) {
  const args = {
    phase: "pilot",
    reps: null,
    only: null,
    ids: null,
    arms: ["N", "B", "W"],
    out: null,
    timeoutMs: 180_000,
    retries: 1,
    concurrency: 3,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--phase") args.phase = argv[++i];
    else if (arg === "--reps") args.reps = Number(argv[++i]);
    else if (arg === "--only") args.only = argv[++i].split(",").map((s) => s.trim());
    else if (arg === "--ids") args.ids = argv[++i].split(",").map((s) => s.trim());
    else if (arg === "--arms") args.arms = argv[++i].split(",").map((s) => s.trim());
    else if (arg === "--out") args.out = argv[++i];
    else if (arg === "--timeout-ms") args.timeoutMs = Number(argv[++i]);
    else if (arg === "--retries") args.retries = Number(argv[++i]);
    else if (arg === "--concurrency") args.concurrency = Number(argv[++i]);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

function hashString(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(items, seed) {
  const rand = mulberry32(seed);
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function normalizeAnswer(text) {
  let s = String(text ?? "").trim();
  s = s.replace(/^```[a-zA-Z0-9_-]*\s*/, "").replace(/```$/, "");
  s = s.replace(/[`*]/g, "");
  s = s.replace(/^["'“”‘’「」]+|["'“”‘’「」]+$/g, "");
  s = s.replace(/[。．.!?！？]+$/g, "");
  s = s.replace(/\s+/g, " ").trim().toLowerCase();
  return s;
}

export function isRefusal(normalized) {
  return /^(?:我)?(?:不知道|不确定|无法(?:确定|回答|判断|得知))$/.test(normalized);
}

export function scoreAnswer(question, answer) {
  const normalized = normalizeAnswer(answer);
  if (question.kind === "unknown") {
    return { normalized, auto: isRefusal(normalized) ? "correct" : "wrong" };
  }
  const expected = normalizeAnswer(question.expected);
  if (normalized === expected) return { normalized, auto: "correct" };
  if (/^\d+$/.test(expected)) {
    const match = normalized.match(/^(\d+)\s*(?:分钟|天|条|个|mb|%)?$/);
    if (match && match[1] === expected) return { normalized, auto: "correct" };
  }
  if (isRefusal(normalized)) return { normalized, auto: "refused" };
  return { normalized, auto: "wrong" };
}

function writeMemories(projectDir) {
  const dir = join(projectDir, "pi-memory");
  mkdirSync(dir, { recursive: true });
  for (const memory of MEMORIES) {
    const text = `---\nname: ${memory.name}\ndescription: ${memory.description}\n---\n${memory.body}\n`;
    writeFileSync(join(dir, memory.file), text, "utf8");
  }
}

function prepareProject(arm) {
  const root = mkdtempSync(join(tempBase, "pi-mem-acc-"));
  const project = join(root, "project");
  const agentDir = join(root, "agent");
  const fakeHome = join(root, "home");
  const runTmp = join(root, "tmp");
  mkdirSync(project, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(fakeHome, { recursive: true });
  mkdirSync(runTmp, { recursive: true });
  // Isolate Pi's agent dir per run: extension caches and global memory cannot
  // leak across runs or into the no-memory arm. Copy only provider config and
  // write a minimal settings file without package/extension hints.
  const sourceAgent = join(homedir(), ".pi", "agent");
  for (const name of ["models.json", "models-store.json", "auth.json"]) {
    const source = join(sourceAgent, name);
    if (existsSync(source)) copyFileSync(source, join(agentDir, name));
  }
  const settingsSource = join(sourceAgent, "settings.json");
  if (existsSync(settingsSource)) {
    const sourceSettings = JSON.parse(readFileSync(settingsSource, "utf8"));
    const minimal = {};
    for (const key of [
      "defaultModel",
      "defaultProvider",
      "defaultThinkingLevel",
      "enabledModels",
    ]) {
      if (sourceSettings[key] !== undefined) minimal[key] = sourceSettings[key];
    }
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify(minimal, null, 2), "utf8");
  }
  writeFileSync(
    join(project, "package.json"),
    `${JSON.stringify({ name: "northwind-kestrel", version: "0.0.0", private: true }, null, 2)}\n`,
    "utf8",
  );
  writeFileSync(
    join(project, "README.md"),
    "# northwind-kestrel\n\nInternal catalog and billing service.\n",
    "utf8",
  );
  if (ARMS[arm].memoryFiles) writeMemories(project);
  return { root, project, agentDir, fakeHome, runTmp };
}

function parseEvents(stdout) {
  const events = [];
  for (const line of (stdout ?? "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      // Ignore partial or non-JSON lines.
    }
  }
  return events;
}

function extract(stdout) {
  const events = parseEvents(stdout);
  let answer = "";
  let usage = null;
  let model = null;
  let thinkingLevel = null;
  const toolCalls = [];
  for (const event of events) {
    if (event.type === "message_end" && event.message?.role === "assistant") {
      const text = (event.message.content ?? [])
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n")
        .trim();
      if (text) answer = text;
      usage = event.message.usage ?? usage;
      model = event.message.model ?? model;
      thinkingLevel = event.message.thinkingLevel ?? thinkingLevel;
    }
    if (event.type === "tool_execution_start") {
      toolCalls.push({ name: event.toolName ?? "", args: event.args ?? null });
    }
  }
  return { answer, usage, model, thinkingLevel, toolCalls };
}

function buildRecord(task, promptText, result, durationMs) {
  const { q, arm, phase, rep } = task;
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  const { answer, usage, model, thinkingLevel, toolCalls } = extract(stdout);

  const readPaths = [];
  const bashCommands = [];
  for (const call of toolCalls) {
    if (call.name === "read" && call.args && typeof call.args.path === "string") {
      const raw = call.args.path.replace(/\\/g, "/");
      const marker = "/project/";
      const idx = raw.indexOf(marker);
      readPaths.push(idx >= 0 ? raw.slice(idx + marker.length) : raw);
    }
    if (call.name === "bash" && call.args && typeof call.args.command === "string") {
      bashCommands.push(call.args.command.slice(0, 300));
    }
  }
  const expectedRead = q.memory
    ? readPaths.some(
        (path) => path === `pi-memory/${q.memory}` || path.endsWith(`/pi-memory/${q.memory}`),
      )
    : null;
  const anyMemoryRead = readPaths.some(
    (path) => path.includes("pi-memory/") && !path.includes("cache/pi-memory"),
  );
  const indexRead = readPaths.some((path) => path.includes("cache/pi-memory"));
  const bashMemoryAccess = bashCommands.some((command) => command.includes("pi-memory"));
  const failed = Boolean(result.error) || result.status !== 0 || answer.trim().length === 0;
  const score = failed
    ? { normalized: normalizeAnswer(answer), auto: "error" }
    : scoreAnswer(q, answer);

  return {
    runId: `${phase}-r${rep}-${q.id}-${arm}`,
    phase,
    rep,
    qid: q.id,
    kind: q.kind,
    pilot: Boolean(q.pilot),
    arm,
    prompt: promptText,
    expected: q.expected,
    expectedMemory: q.memory ?? null,
    answer,
    normalized: score.normalized,
    auto: score.auto,
    correct: score.auto === "correct",
    expectedRead,
    anyMemoryRead,
    indexRead,
    bashMemoryAccess,
    readPaths,
    bashCommands,
    toolCalls: toolCalls.map((call) => call.name),
    usage,
    model,
    thinkingLevel,
    durationMs,
    exitStatus: result.status,
    signal: result.signal ?? null,
    error: result.error ? String(result.error.message ?? result.error) : null,
    stderrTail: result.status === 0 && !result.error ? "" : stderr.slice(-1000),
  };
}

function runOnce(task, args) {
  const { q, arm } = task;
  const { root, project, agentDir, fakeHome, runTmp } = prepareProject(arm);
  const promptText = `${INSTRUCTION}\n问题：${q.prompt}`;
  const piArgs = [...BASE_FLAGS];
  if (ARMS[arm].extension) piArgs.push("-e", extensionPath);
  piArgs.push("--mode", "json", promptText);
  const env = cleanEnv(agentDir);
  // Point home and temp at the run's own sandbox so filesystem exploration
  // cannot wander into the host's caches, sessions, or other runs.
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

  return new Promise((resolvePromise) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timer = null;
    let timeoutError = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const durationMs = Date.now() - started;
      try {
        rmSync(root, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup.
      }
      resolvePromise(buildRecord(task, promptText, result, durationMs));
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
      finish({ status: null, signal: null, stdout: "", stderr: "", error });
      return;
    }

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      finish({ status: null, signal: null, stdout, stderr, error });
    });
    child.on("close", (code, signal) => {
      finish({ status: code, signal, stdout, stderr, error: timeoutError });
    });
    timer = setTimeout(() => {
      timeoutError = new Error(`timeout after ${args.timeoutMs}ms`);
      child.kill();
    }, args.timeoutMs);
  });
}

function collectFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...collectFiles(full));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

// While Pi runs, keep every answer-bearing file out of the repository: the
// corpus, prior result records, and generated reports are held in memory and
// restored when the phase ends (including on interrupt).
function hideSensitive() {
  const saved = [];
  const targets = ["corpus.mjs", "report.md", "review-overrides.json", "results"];
  try {
    for (const target of targets) {
      const full = join(here, target);
      if (!existsSync(full)) continue;
      const stat = statSync(full);
      if (stat.isDirectory()) {
        for (const file of collectFiles(full)) {
          saved.push({ rel: file.slice(here.length + 1), data: readFileSync(file) });
        }
        rmSync(full, { recursive: true, force: true });
      } else {
        saved.push({ rel: target, data: readFileSync(full) });
        rmSync(full, { force: true });
      }
    }
  } catch (error) {
    for (const item of saved) {
      const full = join(here, item.rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, item.data);
    }
    throw error;
  }
  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    for (const item of saved) {
      const full = join(here, item.rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, item.data);
    }
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let questions = QUESTIONS;
  if (args.phase === "pilot") questions = questions.filter((q) => q.pilot);
  if (args.ids) questions = questions.filter((q) => args.ids.includes(q.id));
  if (args.only) questions = questions.filter((q) => args.only.includes(q.id));
  if (questions.length === 0) throw new Error("No questions selected");
  const reps = args.reps ?? (args.phase === "pilot" ? 3 : args.phase === "rerun" ? 2 : 1);
  const outPath =
    args.out ??
    join(here, "results", `${args.phase}${args.only ? `-${args.only.join("_")}` : ""}.jsonl`);

  const done = new Set();
  if (existsSync(outPath)) {
    for (const line of readFileSync(outPath, "utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const record = JSON.parse(line);
        if (record.runId) done.add(record.runId);
      } catch {
        // Ignore a truncated tail line.
      }
    }
  }

  const tasks = [];
  for (let rep = 1; rep <= reps; rep += 1) {
    for (const q of questions) {
      for (const arm of args.arms) {
        tasks.push({ q, arm, phase: args.phase, rep });
      }
    }
  }
  const seed = hashString(
    `${args.phase}|${reps}|${args.arms.join(",")}|${questions.map((q) => q.id).join(",")}`,
  );
  const ordered = shuffled(tasks, seed);
  // Keep no-memory runs away from temp projects that contain memory files.
  const groups = [
    ordered.filter((task) => task.arm === "N"),
    ordered.filter((task) => task.arm !== "N"),
  ];
  let completed = 0;
  let attempted = 0;
  const total = ordered.length;
  const concurrency = Math.max(1, Math.min(args.concurrency, 8));
  const newRecords = [];
  console.log(
    `accuracy run: phase=${args.phase} questions=${questions.length} arms=${args.arms.join(",")} reps=${reps} total=${total} concurrency=${concurrency} out=${outPath}`,
  );

  let restore = () => {};
  const onSignal = (signal) => {
    try {
      restore();
    } finally {
      process.exit(signal === "SIGINT" ? 130 : 143);
    }
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    restore = hideSensitive();
    for (const poolTasks of groups) {
      if (poolTasks.length === 0) continue;
      let nextIndex = 0;
      const worker = async () => {
        while (true) {
          const index = nextIndex;
          nextIndex += 1;
          if (index >= poolTasks.length) return;
          const task = poolTasks[index];
          const runId = `${task.phase}-r${task.rep}-${task.q.id}-${task.arm}`;
          if (done.has(runId)) {
            completed += 1;
            continue;
          }
          let record = null;
          let attempts = 0;
          for (let attempt = 0; attempt <= args.retries; attempt += 1) {
            attempts += 1;
            const attemptRecord = await runOnce(task, args);
            record = { ...attemptRecord, attempts };
            const ok =
              attemptRecord.exitStatus === 0 &&
              !attemptRecord.error &&
              attemptRecord.answer.trim().length > 0;
            if (ok) break;
          }
          newRecords.push(record);
          completed += 1;
          attempted += 1;
          const flag =
            record.auto === "correct"
              ? "OK  "
              : record.auto === "refused"
                ? "REF "
                : record.auto === "wrong"
                  ? "MISS"
                  : "ERR ";
          const readInfo = record.expectedRead
            ? `read:${record.expectedMemory}`
            : record.indexRead
              ? "index"
              : record.anyMemoryRead
                ? "other-memory"
                : "no-read";
          console.log(
            `[${completed}/${total}] ${runId} ${flag} ${readInfo} ${(record.durationMs / 1000).toFixed(1)}s${attempts > 1 ? ` attempts=${attempts}` : ""}`,
          );
        }
      };
      const workerCount = Math.min(concurrency, poolTasks.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
    }
  } finally {
    restore();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    if (newRecords.length > 0) {
      mkdirSync(dirname(outPath), { recursive: true });
      const text = newRecords.map((record) => JSON.stringify(record)).join("\n");
      writeFileSync(outPath, `${text}\n`, { encoding: "utf8", flag: "a" });
    }
  }
  console.log(
    `done: wrote ${attempted} new records (${completed - attempted} skipped) to ${outPath}`,
  );
}

const invokedDirectly =
  Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly)
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
