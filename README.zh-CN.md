# pi-memory-folders

**0 工具 · 0 子进程 · 0 自动写入 —— 摘要索引带相关性标记，正文留在磁盘上，模型需要时才读。**

[English](README.md) | 简体中文

Pi 的工作区记忆：每层一个 `pi-memory/` 文件夹，一条记忆一个 md 文件。扩展把**摘要索引**放进系统提示，并用 `★` 标出与当前请求相关的条目；所有正文都留在磁盘上——模型自己决定读不读（Freehand 式：harness 做最少的决定）。不注册工具、不起子进程、不自动写记忆；新会话开始时在聊天区插一条可折叠的"已加载记忆"条目，另有一个只读的 `/memory` 命令。

## 为什么选 pi-memory-folders

|            | pi-memory-folders                           | @aoshizuku/pi-memory         | pi-memory-forge              | jayzeng/pi-memory        |
| ---------- | ------------------------------------------- | ---------------------------- | ---------------------------- | ------------------------ |
| 每轮上下文 | 小集合 ~100 tokens；任意规模 ~50–250 tokens | 常驻 ~290；30 条 ~730 tokens | 最多 200 行 / 25 KB          | 最多 16K 字符 + 7 个工具 |
| 模型工具   | **0**                                       | 0                            | 0                            | 7                        |
| 相关性信号 | **每轮 ★ 标记**                             | —                            | —                            | —                        |
| 刷新方式   | 每轮重扫（编辑/删除下一轮生效）             | —                            | 会话开始 / tree / compaction | stable 快照              |
| 正文       | 按需读取                                    | 按需读取                     | 按需读取                     | 注入                     |

对比数据来自各扩展自己的文档；我们的数据来自 `npm run bench` 与下方的成本表。

## 文件在哪

像 pi 加载 `AGENTS.md` 一样逐层发现：

1. 全局：`~/.pi/agent/pi-memory/`（或 `$PI_CODING_AGENT_DIR/pi-memory/`）
2. 当前工作目录的 `pi-memory/`
3. 每一级父目录的 `pi-memory/`，一直向上到盘符根

全局排最前，父目录从根到 cwd，项目排最后。

## 一条记忆长什么样

一个 md 文件就是一条记忆，头两行是摘要：

```text
---
name: 用 pnpm
description: 这个项目包管理用 pnpm，不用 npm
---
详细内容随便写。
```

- `description` 进索引（截断到 80 字符）；请把它写成**"何时该读"**的提示——这是模型判断是否读取的依据。
- 没写 frontmatter 的文件不会丢：用文件名和正文第一行当摘要。
- 空文件也会列出来，标成 `(empty)`。

## 模型看到什么

**小集合（≤12 条）**：`<memory>` 块里是完整索引，一行一条，与当前请求相关的条目带 `★`：

```
- ★ 用 pnpm — 这个项目包管理用 pnpm (pnpm.md)
```

另有一个小 section 点名焦点文件：`Memory focus (★): pnpm.md`。

**较大集合（>12 条）**：提示里只留指针：

```
Memory: 137 files across 4 folders. Full index: ~/.pi/agent/cache/pi-memory/<hash>.md. Read it when a task may depend on prior knowledge.
```

完整索引写入 agent 目录下的派生缓存文件（原子写、上限 150 行 / 12KB），模型需要时用内置 `read` 读取。`Memory focus (★)` 会列出最相关的条目及描述，常见问题甚至不需要读索引文件。记忆文件本身从不被写入或移动。

索引每轮重扫：编辑和删除下一轮就生效。`pi-memory/` 里没有索引文件；缓存文件只是派生数据。

## 启动时你看到什么

新会话开始时，聊天区会插一条**折叠**条目：`pi-memory · 3 files (project · Ctrl+O to expand)`，按 `Ctrl+O` 展开可看每个文件的路径与摘要。它只显示、不发给模型，**不占任何 LLM 上下文**；`resume` / `fork` / `reload` 不会再插重复条目。随时可用 `/memory` 查当前会话发现的文件。

启动横幅的 `[Context]` 只列 pi 核心发现的上下文文件（`AGENTS.md` 等），不会列 `pi-memory/`——这是 pi 的显示规则，上面那条目就是替代的可见处。

## `/memory` 命令

`/memory` 会把模型当前在 `<memory>` 段里看到的内容（含 `★` 标记和 `Memory focus` 行）预览到聊天区——只显示、不发给模型。`/memory list` 列出当前会话发现的记忆文件；`/memory <文本>` 可按自定义查询预览。

## 创建与写入

- 会话开始**不会**自动建任何目录；第一次真正要记东西时，模型用内置 `write` 新建 `pi-memory/<名字>.md`（`write` 会自动建目录）。
- 扩展自己从不写记忆文件，只读；唯一维护的是 `~/.pi/agent/cache/pi-memory/` 下的派生索引缓存。
- 默认写**当前工作目录**的 `pi-memory/`；只有你明确说"写到全局 / 所有项目共用"时才写 `~/.pi/agent/pi-memory/`。
- 父目录级的 `pi-memory/` 会被发现和列出，但默认不往那里写。
- 没有记忆时，提示会告诉模型格式和位置。

## 上下文成本

| 场景    | 每轮记忆相关 tokens                     |
| ------- | --------------------------------------- |
| ≤12 条  | 指引 ~30–35 + 每条 ~15–25（4 条约 113） |
| 300 条  | 指针 ~50 + 最多 6 条焦点（约 50–250）   |
| 1000 条 | 同上（约 50–250）                       |

正文只在模型读取时才进上下文。因此 300–1000 条记忆的场景，相对"全量内联索引"可省 40–600 倍上下文。

## 性能

每个 `pi-memory/` 目录都有 `fs.watch` 监听 + mtime 缓存，未变化的文件绝不重读。`npm run bench`（200 文件，Windows 开发机）：

| 扫描               | 平均耗时 |
| ------------------ | -------- |
| 冷扫描（缓存重置） | ~18.8 ms |
| 热扫描（缓存命中） | ~0.8 µs  |

该基准下热扫描比冷扫描快约 22,000 倍；每 30 秒做一次全量 stat 校验，兜底任何漏掉的文件系统事件。

## 安装

```bash
pi install npm:pi-memory-folders
```

卸载：

```bash
pi remove npm:pi-memory-folders
```

## 它不做什么

- 不注册工具（只有一个只读的 `/memory` 命令）
- 不自动创建目录、不自动写记忆、不压缩
- 不把正文注入上下文（模型按需 `read`）
- 不做 embedding、向量检索或 LLM 召回
- 不解析多行 YAML，只认 `name:` / `description:` 这两个单行字段
- 不 spawn 子进程、不写 git、不跨 agent 同步

## 安全风险

项目/父目录里的 `pi-memory/` 摘要会直接进系统提示，没有信任门槛——和 `AGENTS.md` 同级。陌生仓库里可能藏有 `pi-memory/x.md`，用 `description` 一行对模型说话（最多 80 字符）。打开陌生仓库前先看有没有这个目录。

## License

MIT — 基于 [juanje/pi-agents-memory](https://github.com/juanje/pi-agents-memory) 重写。
