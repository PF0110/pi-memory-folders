// Real-Pi retrieval evaluation on a fixed subset of the sealed dataset.
//
// Arms:
//   product — extensions/memory.ts (menu + Focus)
//   menu    — eval/retrieval/menu-only-extension.ts (menu only, no Focus)
//
// Usage:
//   node eval/retrieval/run-pi.mjs --arm product --count 120 --menu-count 0
//   node eval/retrieval/run-pi.mjs --arm both --count 120 --menu-count 60

import { spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..");
const extensionPath = join(repoRoot, "extensions", "memory.ts").replace(/\\/g, "/");
const menuExtensionPath = join(here, "menu-only-extension.ts").replace(/\\/g, "/");
const piLauncher = join(homedir(), ".pi", "agent", "bin", "pi-launcher.js");
const tempBase = existsSync("C:/ProgramData") ? "C:/ProgramData" : tmpdir();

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
    arm: "product",
    count: 120,
    menuCount: 60,
    concurrency: 3,
    timeoutMs: 180_000,
    retries: 1,
    out: null,
    dataset: "sealed",
    ids: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--arm") args.arm = argv[++i];
    else if (arg === "--count") args.count = Number(argv[++i]);
    else if (arg === "--menu-count") args.menuCount = Number(argv[++i]);
    else if (arg === "--concurrency") args.concurrency = Number(argv[++i]);
    else if (arg === "--timeout-ms") args.timeoutMs = Number(argv[++i]);
    else if (arg === "--retries") args.retries = Number(argv[++i]);
    else if (arg === "--out") args.out = argv[++i];
    else if (arg === "--dataset") args.dataset = argv[++i];
    else if (arg === "--ids") args.ids = argv[++i].split(",").map((s) => s.trim());
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

function selectPrompts(prompts, count) {
  if (count >= prompts.length) return prompts.map((_, i) => i);
  const indices = [];
  for (let i = 0; i < count; i += 1) {
    indices.push(Math.floor((i * prompts.length) / count));
  }
  return [...new Set(indices)];
}

function prepareProject(dataset) {
  const root = mkdtempSync(join(tempBase, "pi-retrieval-pi-"));
  const project = join(root, "project");
  const agentDir = join(root, "agent");
  const fakeHome = join(root, "home");
  const runTmp = join(root, "tmp");
  mkdirSync(project, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(fakeHome, { recursive: true });
  mkdirSync(runTmp, { recursive: true });
  const memoryDir = join(project, "pi-memory");
  mkdirSync(memoryDir, { recursive: true });
  for (const memory of dataset.memories) {
    writeFileSync(
      join(memoryDir, memory.file),
      `---\nname: ${memory.name}\ndescription: ${memory.description}\n---\n${memory.body}\n`,
      "utf-8",
    );
  }
  const sourceAgent = join(homedir(), ".pi", "agent");
  for (const name of ["models.json", "models-store.json", "auth.json"]) {
    const source = join(sourceAgent, name);
    if (existsSync(source)) copyFileSync(source, join(agentDir, name));
  }
  const settingsSource = join(sourceAgent, "settings.json");
  if (existsSync(settingsSource)) {
    const sourceSettings = JSON.parse(readFileSync(settingsSource, "utf-8"));
    const minimal = {};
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
    `${JSON.stringify({ name: "retrieval-eval", version: "0.0.0", private: true }, null, 2)}\n`,
    "utf-8",
  );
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
  let usage = null;
  let firstUsage = null;
  let model = null;
  let answer = "";
  const readPaths = [];
  const toolCalls = [];
  const bashCommands = [];
  for (const event of events) {
    if (event.type === "message_end" && event.message?.role === "assistant") {
      usage = event.message.usage ?? usage;
      if (!firstUsage) firstUsage = event.message.usage ?? null;
      model = event.message.model ?? model;
      const text = (event.message.content ?? [])
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n")
        .trim();
      if (text) answer = text;
    }
    if (event.type === "tool_execution_start") {
      toolCalls.push(event.toolName ?? "");
      if (event.toolName === "bash" && event.args && typeof event.args.command === "string") {
        bashCommands.push(event.args.command);
      }
      if (event.toolName === "read" && event.args && typeof event.args.path === "string") {
        const raw = event.args.path.replace(/\\/g, "/");
        const cacheMarker = "/cache/pi-memory/";
        if (raw.includes(cacheMarker)) {
          const idx = raw.indexOf(cacheMarker);
          readPaths.push(`cache/pi-memory/${raw.slice(idx + cacheMarker.length)}`);
        } else {
          const marker = "/pi-memory/";
          const idx = raw.indexOf(marker);
          readPaths.push(idx >= 0 ? raw.slice(idx + 1) : raw);
        }
      }
    }
  }
  return { usage, firstUsage, model, answer, readPaths, toolCalls, bashCommands };
}

function runOnce(task, args) {
  const { root, project, agentDir, fakeHome, runTmp } = prepareProject(task.dataset);
  const extension = task.arm === "menu" ? menuExtensionPath : extensionPath;
  const piArgs = [...BASE_FLAGS, "-e", extension, "--mode", "json", task.prompt.prompt];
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
      const extracted = extract(result.stdout ?? "");
      const expected = task.prompt.expect;
      const memoryFiles = new Set(task.dataset.memories.map((memory) => memory.file));
      const actualReadFiles = extracted.readPaths.flatMap((path) => {
        if (path.startsWith("pi-memory/")) return [path.slice("pi-memory/".length)];
        if (path.startsWith("cache/pi-memory/")) {
          const file = path.slice("cache/pi-memory/".length);
          return memoryFiles.has(file) ? [file] : [];
        }
        return [];
      });
      const expectedRead =
        expected.length > 0 && expected.every((file) => actualReadFiles.includes(file));
      const anyExpectedRead = expected.some((file) => actualReadFiles.includes(file));
      const extraMemoryFiles = actualReadFiles.filter((file) => !expected.includes(file));
      const indexRead = extracted.readPaths.some(
        (path) =>
          path.startsWith("cache/pi-memory/") &&
          !memoryFiles.has(path.slice("cache/pi-memory/".length)),
      );
      resolvePromise({
        arm: task.arm,
        id: task.prompt.id,
        prompt: task.prompt.prompt,
        expect: expected,
        tags: task.prompt.tags,
        readPaths: extracted.readPaths,
        actualReadFiles,
        expectedRead,
        anyExpectedRead,
        extraMemoryFiles,
        indexRead,
        bashMemoryAccess: extracted.bashCommands.some(
          (command) =>
            command.includes("pi-memory") || expected.some((file) => command.includes(file)),
        ),
        toolCalls: extracted.toolCalls,
        answer: extracted.answer.slice(0, 500),
        usage: extracted.usage,
        firstUsage: extracted.firstUsage,
        model: extracted.model,
        durationMs,
        status: result.status,
        error: result.error ? String(result.error.message ?? result.error) : null,
        stderrTail: result.status === 0 && !result.error ? "" : (result.stderr ?? "").slice(-500),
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

async function runPool(tasks, concurrency, args) {
  const results = new Array(tasks.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= tasks.length) return;
      let result;
      for (let attempt = 0; attempt <= args.retries; attempt += 1) {
        result = await runOnce(tasks[index], args);
        if (result.status === 0 && !result.error) break;
      }
      results[index] = result;
      const label = result.expectedRead ? "HIT " : result.anyExpectedRead ? "PART" : "MISS";
      console.log(
        `${label} [${result.arm}] ${result.id} ${result.prompt} -> ${
          result.readPaths
            .filter((p) => p.startsWith("pi-memory/"))
            .map((p) => p.slice("pi-memory/".length))
            .join(", ") || "(no memory read)"
        }`,
      );
    }
  });
  await Promise.all(workers);
  return results;
}

const args = parseArgs(process.argv.slice(2));
const dataset = JSON.parse(readFileSync(join(here, args.dataset, "dataset.json"), "utf-8"));
const selected = args.ids
  ? args.ids
      .map((id) => dataset.prompts.findIndex((prompt) => prompt.id === id))
      .filter((i) => i >= 0)
  : selectPrompts(dataset.prompts, args.count);
const prompts = selected.map((index) => dataset.prompts[index]);
const tasks = [];
if (args.arm === "product" || args.arm === "both") {
  for (const prompt of prompts) tasks.push({ arm: "product", prompt, dataset });
}
if (args.arm === "menu" || args.arm === "both") {
  const menuSelected = selectPrompts(prompts, Math.min(args.menuCount, prompts.length));
  for (const index of menuSelected) tasks.push({ arm: "menu", prompt: prompts[index], dataset });
}
const out = args.out ?? join(here, "results", `pi-${args.arm}-${args.count}.jsonl`);
mkdirSync(dirname(out), { recursive: true });
const results = await runPool(tasks, args.concurrency, args);
writeFileSync(out, `${results.map((r) => JSON.stringify(r)).join("\n")}\n`, "utf-8");

for (const arm of ["product", "menu"]) {
  const rows = results.filter((r) => r.arm === arm);
  if (rows.length === 0) continue;
  const positive = rows.filter((r) => r.expect.length > 0);
  const noMatch = rows.filter((r) => r.expect.length === 0);
  const errors = rows.filter((r) => r.status !== 0 || r.error);
  const sum = (xs) => xs.reduce((a, b) => a + b, 0);
  const avg = (xs) => (xs.length > 0 ? sum(xs) / xs.length : 0);
  console.log(`\n[${arm}] runs=${rows.length} errors=${errors.length}`);
  console.log(
    `positive=${positive.length} allExpectedRead=${sum(positive.map((r) => (r.expectedRead ? 1 : 0)))} (${(avg(positive.map((r) => (r.expectedRead ? 1 : 0))) * 100).toFixed(1)}%) anyExpectedRead=${sum(positive.map((r) => (r.anyExpectedRead ? 1 : 0)))}`,
  );
  console.log(
    `extraMemoryFiles/run=${avg(rows.map((r) => r.extraMemoryFiles.length)).toFixed(2)} anyMemoryRead=${sum(rows.map((r) => ((r.actualReadFiles ?? []).length > 0 ? 1 : 0)))} indexRead=${sum(rows.map((r) => (r.indexRead ? 1 : 0)))} noMatchRead=${sum(noMatch.map((r) => ((r.actualReadFiles ?? []).length > 0 ? 1 : 0)))}/${noMatch.length}`,
  );
  console.log(
    `durationMs mean=${avg(rows.map((r) => r.durationMs)).toFixed(0)} firstInput mean=${avg(rows.map((r) => r.firstUsage?.input ?? 0)).toFixed(1)} firstCacheRead mean=${avg(rows.map((r) => r.firstUsage?.cacheRead ?? 0)).toFixed(1)}`,
  );
}
console.log(`\nresults: ${out}`);
