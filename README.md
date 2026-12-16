# pi-memory-folders

**0 工具 · 0 子进程 · 0 自动写入 —— 干净轻量，上下文占用小。**

Pi 的工作区记忆：每层一个 `pi-memory/` 文件夹，一条记忆一个 md 文件；每条带 `name` / `description` 摘要。扩展把摘要做成索引放进系统提示，模型看摘要自己决定读不读，不强制。不注册工具、不起子进程、不自动写记忆。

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

- `description` 会进系统提示的索引，模型看它决定要不要读正文。
- 没写 frontmatter 的文件不会丢：用文件名和正文第一行当摘要。
- 空文件也会列出来，标成 `(empty)`。

## 模型看到什么

系统提示里固定一小段 `<memory>`：一句格式说明 + 按层级分组的索引，每行是

```
- 用 pnpm — 这个项目包管理用 pnpm，不用 npm (pnpm.md)
```

正文不注入——模型觉得相关时才用 `read` 打开那个文件。索引每轮重新扫描，所以刚写的记忆下一轮就能看到。

没有磁盘索引文件：索引只存在于系统提示里，`pi-memory/` 里只有你自己的记忆文件。

## 创建与写入

- 会话开始**不会**自动建任何目录；第一次真正要记东西时，模型用内置 `write` 新建 `pi-memory/<名字>.md`（`write` 会自动建目录）。
- 扩展自己从不写记忆文件，只读。
- 默认写**当前工作目录**的 `pi-memory/`；只有你明确说“写到全局 / 所有项目共用”时才写 `~/.pi/agent/pi-memory/`。
- 父目录级的 `pi-memory/` 会被发现和列出，但默认不往那里写。
- 没有记忆时，指针会告诉模型格式和位置。

## 上下文成本

一句格式说明约 60 tokens，每条记忆的索引行约 20–40 tokens（名字 + 摘要 + 文件名）。正文只在模型读的时候进上下文。没有条数上限，索引会随记忆数量增长。

## 安装

```bash
pi install ./path/to/pi-agents-memory
```

卸载：

```bash
pi remove pi-agents-memory
```

本地路径安装是按原路径加载的；改完扩展代码在 pi 里 `/reload` 或开新会话生效。

## 它不做什么

- 不注册工具或命令
- 不自动创建目录、不自动写记忆、不压缩
- 不生成 `MEMORY.md` 索引文件
- 不读旧的单文件 `MEMORY.md`（已完全替换）
- 不解析多行 YAML，只认 `name:` / `description:` 这两个单行字段
- 不 spawn 子进程、不写 git、不跨 agent 同步

## Legacy

- **旧单文件 `MEMORY.md`**：已完全替换，不再读。
- **旧路径指针**：已完全替换。
- **旧 `MEMORY.md` 位置索引**：已完全替换。

## 安全风险

项目/父目录里的 `pi-memory/` 摘要会直接进系统提示，没有信任门槛——和 `AGENTS.md` 同级。陌生仓库里可能藏有 `pi-memory/x.md`，用 `description` 一行对模型说话（最多 160 字符）。打开陌生仓库前先看有没有这个目录。

## License

MIT — 基于 [juanje/pi-agents-memory](https://github.com/juanje/pi-agents-memory) 重写。
