# pi-memory-folders

**0 工具 · 0 子进程 · 0 自动写入 —— 正文像 AGENTS.md 一样显性加载。**

Pi 的工作区记忆：每层一个 `pi-memory/` 文件夹，一条记忆一个 md 文件。扩展把每个文件的**正文**作为项目指令放进系统提示（和 `AGENTS.md` 同等待遇，每轮重建、压缩不丢），模型开箱就能看到。不注册工具、不起子进程、不自动写记忆，另提供一个只读的 `/memory` 命令列出已加载的文件。

## 文件在哪

像 pi 加载 `AGENTS.md` 一样逐层发现：

1. 全局：`~/.pi/agent/pi-memory/`（或 `$PI_CODING_AGENT_DIR/pi-memory/`）
2. 当前工作目录的 `pi-memory/`
3. 每一级父目录的 `pi-memory/`，一直向上到盘符根

全局排最前，父目录从根到 cwd，项目排最后。

## 一条记忆长什么样

一个 md 文件就是一条记忆，头两行是给人看的摘要，正文随便写：

```text
---
name: 用 pnpm
description: 这个项目包管理用 pnpm，不用 npm
---
详细内容随便写。
```

- `name` / `description` 是摘要；真正进入上下文的是整个文件正文。
- 没写 frontmatter 的文件同样加载，不会有内容被丢掉。

## 模型看到什么

每个记忆文件都会变成系统提示里的一个项目指令段：

```text
<project_instructions path="/path/to/repo/pi-memory/pnpm.md">
---
name: 用 pnpm
description: 这个项目包管理用 pnpm，不用 npm
---
详细内容随便写。
</project_instructions>
```

和 `AGENTS.md` 完全同级：每轮重新扫描（刚写的记忆下一轮就能看到），compaction 不会把它丢掉。另外有一小段 `<memory>` 指引告诉模型记忆的格式和该往哪写。

启动横幅的 `[Context]` 只列 pi 核心发现的上下文文件（`AGENTS.md` 等），不会列 `pi-memory/`——这是 pi 的显示规则，不影响上面说的加载。

## `/memory` 命令

只读：列出当前会话已加载进系统提示的记忆文件绝对路径，方便确认哪些记忆生效。

## 创建与写入

- 会话开始**不会**自动建任何目录；第一次真正要记东西时，模型用内置 `write` 新建 `pi-memory/<名字>.md`（`write` 会自动建目录）。
- 扩展自己从不写记忆文件，只读。
- 默认写**当前工作目录**的 `pi-memory/`；只有你明确说“写到全局 / 所有项目共用”时才写 `~/.pi/agent/pi-memory/`。
- 父目录级的 `pi-memory/` 会被发现和加载，但默认不往那里写。
- 没有记忆时，指引会告诉模型格式和位置。

## 上下文成本

每条记忆的**正文全部**进入系统提示，成本和 `AGENTS.md` 同级：文件多大就占多少上下文。写记忆时保持简短（一条事实、几行字），不要塞长文档。

## 安装

```bash
pi install E:\pi-memory-folders
```

npm 发布后也可以：

```bash
pi install npm:pi-memory-folders
```

卸载：

```bash
pi remove pi-memory-folders
```

本地路径安装是按原路径加载的；改完扩展代码在 pi 里 `/reload` 或开新会话生效。

> 启动横幅里，本地路径安装的扩展显示为 `memory.ts`（pi 取文件路径的最短唯一后缀）；从 npm 安装后显示为 `pi-memory-folders:...`。

## 它不做什么

- 不注册工具（只有一个只读的 `/memory` 命令）
- 不自动创建目录、不自动写记忆、不压缩
- 不生成 `MEMORY.md` 索引文件
- 不读旧的单文件 `MEMORY.md`（已完全替换）
- 不解析多行 YAML，frontmatter 只是给人看的，加载时原样进上下文
- 不 spawn 子进程、不写 git、不跨 agent 同步

## Legacy

- **旧单文件 `MEMORY.md`**：已完全替换，不再读。
- **旧路径指针**：已完全替换。
- **旧 `MEMORY.md` 位置索引**：已完全替换。

## 安全风险

项目/父目录里的 `pi-memory/` **正文会直接进系统提示**，没有信任门槛——和 `AGENTS.md` 同级。陌生仓库里可能藏有 `pi-memory/x.md`，整个文件都会对模型生效。打开陌生仓库前先看有没有这个目录。

## License

MIT — 基于 [juanje/pi-agents-memory](https://github.com/juanje/pi-agents-memory) 重写。
