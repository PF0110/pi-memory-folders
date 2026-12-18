import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const extension = join(dirname(fileURLToPath(import.meta.url)), "..", "extensions", "memory.ts");

const MEMORIES = [
  ["build.md", "构建命令", "构建命令是 make demo；需要构建或编译项目时读"],
  ["deploy.md", "部署发布", "部署到测试环境用 ./deploy.sh；上线、发布、部署时读"],
  ["test.md", "测试命令", "测试命令是 vitest run；跑测试、单测时读"],
  ["pnpm.md", "包管理工具", "包管理用 pnpm；安装依赖或选包管理器时读"],
  ["config.md", "配置文件", "配置文件在 config/app.json；修改配置或找配置文件时读"],
  [
    "git.md",
    "Git 分支提交",
    "主分支是 main，提交信息格式用 conventional commits；提交或建分支时读",
  ],
  ["docker.md", "容器编排", "本地用 docker compose 起容器；需要容器时读"],
  ["python.md", "Python 环境", "Python 版本 3.12，虚拟环境在 .venv；运行 Python 时读"],
  ["database.md", "数据库配置", "开发数据库是 PostgreSQL，端口 5432；改数据库或查端口时读"],
  ["api.md", "API 约定", "API 前缀 /api/v1，返回 camelCase；改接口时读"],
  ["auth.md", "鉴权登录", "鉴权用 JWT，过期 24h；改登录时读"],
  ["i18n.md", "国际化文案", "文案用 i18n JSON，中英双语；加文案时读"],
  ["release.md", "发版命令", "发版命令是 npm version + git tag；发版时读"],
  ["user.md", "用户的名字", "用户的名字；当用户说'我叫/叫我/名字/称呼'时读"],
  ["girlfriend.md", "女朋友", "用户女朋友的名字；当用户提到女朋友、女友、对象时读"],
  ["task.md", "当前任务", "当前正在进行的任务与进度；当用户问我在做什么、当前任务、进度时读"],
  ["editor.md", "编辑器配置", "编辑器用 VS Code，格式化工具是 biome；改编辑器配置时读"],
  ["filler-report.md", "报表", "报表导出的实现细节；需要处理报表相关工作时读"],
  ["filler-invoice.md", "发票", "发票开具的实现细节；需要处理发票相关工作时读"],
  ["filler-order.md", "订单", "订单状态的实现细节；需要处理订单相关工作时读"],
  ["filler-stock.md", "库存", "库存扣减的实现细节；需要处理库存相关工作时读"],
  ["filler-logistics.md", "物流", "物流轨迹的实现细节；需要处理物流相关工作时读"],
];

const CASES = [
  ["构建命令是什么", "build.md"],
  ["what's the build command", "build.md"],
  ["怎么部署到线上", "deploy.md"],
  ["how do I deploy to production", "deploy.md"],
  ["测试怎么跑", "test.md"],
  ["how do I run tests", "test.md"],
  ["这个项目用什么包管理器", "pnpm.md"],
  ["where is the config file", "config.md"],
  ["主分支是什么", "git.md"],
  ["本地怎么起容器", "docker.md"],
  ["Python 版本是多少", "python.md"],
  ["开发数据库端口", "database.md"],
  ["接口返回什么风格", "api.md"],
  ["登录用的什么鉴权", "auth.md"],
  ["加文案怎么加", "i18n.md"],
  ["发版命令是什么", "release.md"],
  ["我叫什么", "user.md"],
  ["我女朋友叫什么", "girlfriend.md"],
  ["我在做什么", "task.md"],
  ["格式化工具是什么", "editor.md"],
];

const holdoutMode = process.argv.includes("--holdout");
const holdoutDir = join(dirname(fileURLToPath(import.meta.url)), "holdout");
const memories = holdoutMode
  ? JSON.parse(readFileSync(join(holdoutDir, "memories.json"), "utf-8")).map((entry) => [
      entry.file,
      entry.name,
      entry.description,
    ])
  : MEMORIES;
const cases = holdoutMode
  ? JSON.parse(readFileSync(join(holdoutDir, "prompts.json"), "utf-8")).map((entry) => [
      entry.prompt,
      entry.expect,
    ])
  : CASES.map(([prompt, file]) => [prompt, [file]]);
const positiveCases = cases.filter(([, expected]) => expected.length > 0);

const root = mkdtempSync(join(tmpdir(), "pi-memory-pi-eval-"));
const project = join(root, "project");
mkdirSync(join(project, "pi-memory"), { recursive: true });
for (const [file, name, description] of memories) {
  writeFileSync(
    join(project, "pi-memory", file),
    `---\nname: ${name}\ndescription: ${description}\n---\n${description}。\n`,
    "utf-8",
  );
}

let hits = 0;
for (const [prompt, expected] of positiveCases) {
  const command = `pi --no-extensions -e "${extension}" --mode json "${prompt}"`;
  const result = spawnSync(command, {
    cwd: project,
    shell: true,
    encoding: "utf-8",
    timeout: 180_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const reads = [];
  for (const line of (result.stdout ?? "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (event.type === "tool_execution_start" && event.toolName === "read" && event.args?.path) {
        reads.push(String(event.args.path).replace(/\\/g, "/"));
      }
    } catch {
      // Non-JSON line: ignore.
    }
  }
  const hit = reads.some((path) => expected.some((file) => path.endsWith(`/pi-memory/${file}`)));
  if (hit) hits += 1;
  console.log(
    `${hit ? "HIT " : "MISS"} ${prompt} -> ${reads.map((path) => path.split("/").pop()).join(", ") || "(no read)"}`,
  );
}

const rate = hits / positiveCases.length;
console.log(`\nreal pi read-hit: ${hits}/${positiveCases.length} = ${(rate * 100).toFixed(1)}%`);
rmSync(root, { recursive: true, force: true });
process.exit(rate >= 0.8 ? 0 : 1);
