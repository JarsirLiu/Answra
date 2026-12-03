# Note：CLI `/mcp` 面板

状态：已实施

## 问题

[MCP 热重载](./2026-12-03-cli-mcp-hot-reload.md) 解决了「AI 写配置、下一条消息生效」，但用户仍无法回答几个最基本的问题：

- 现在到底连上了哪些 server？各自暴露了多少工具？
- 某个 server 为什么没连上：缺环境变量、配置里 `enabled=false`，还是进程启动失败？
- 修好一个失败的 server 后，必须再发一条消息才能重连，没有显式重试入口。
- 临时不想在某个项目里加载某个 server，只能去手改 `mcp.json`，容易和全局定义、AI 写入互相覆盖。

Claude Code 的 `/mcp` 已经提供了这套浏览/重连/启停交互，用户明确要求复刻；本次补齐面板与非交互子命令。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/schema/mcp.ts`：文档新增可选 `disabled: string[]`；`resolveMcpServers(..., projectDisabled)` 返回带 `kind` 的跳过原因（`disabled` / `missing-env` / `duplicate`）。
  - `packages/config/src/mcpStore.ts`：新增 `updateDisabledMcpServers`，只合并项目文件的 `disabled` 字段，保留其他键；坏 JSON 拒绝覆盖。
  - `apps/agent/src/core/tool/mcp/catalog.ts`：`McpServerSummary.toolNames`，面板据此展示工具名。
  - `apps/cli/src/mcp/contracts.ts`：`McpServerView` / `McpSnapshot` / `McpPanelPort`，`McpRuntime` 增加 `snapshot` / `reconnect` / `setEnabled`。
  - `apps/cli/src/adapters/mcpTools.ts`：来源归属、跳过原因视图、快照、单 server / `all` 重连、启停写回并立即重载、错误脱敏、串行队列。
  - `apps/cli/src/tui/commands/handlers/mcp.ts`、`catalog.ts`、`dispatch.ts`、`ports.ts`：`/mcp` 入口与参数处理。
  - `apps/cli/src/tui/panels/McpPanel.tsx`：分组列表、详情、工具、重连、启停。
  - `apps/cli/src/tui/{panelHandlers,panels/panel,app/App,runTui}.tsx`、`apps/cli/src/cli/codeCommand.ts`：端口接线与两个 host 的工具集同步。
- UI/进程/协议/持久化表面：
  - 新命令 `/mcp`，只在 local 目标可用，且 `idleOnly`。
  - `mcp.json` 新增项目级可选字段 `disabled`；不新增远程协议、IPC 或桌面能力。
- 相关 Note：
  - [MCP 配置交给 AI 写 + 热重载](./2026-12-03-cli-mcp-hot-reload.md)
  - [MCP 客户端](./2026-12-02-mcp-client.md)
  - [CLI provider 面板](./2026-12-03-cli-provider-switch-panel.md)

## 决定

### 1. 面板只读运行时快照，不重读磁盘

- `McpRuntime.snapshot(workspaceRoot)` 返回最近一次 `load` / `refresh` / 面板动作后的视图，不重新解析 `mcp.json`。
- 面板打开时展示的就是「当前实际连接」而不是「文件里写了什么」；磁盘变化仍由下一条消息的 `refresh` 或面板动作触发。
- `McpPanelPort` 由 `codeCommand.ts` 实现：动作完成后的 entries 同时同步本机 host 与已连接的远程 host，避免远程目标继续使用旧工具集。

### 2. 启停只写项目级 `disabled` 列表

- `/mcp` 的 Space 与 `/mcp enable|disable <name>` 只调用 `updateDisabledMcpServers`，在项目根 `.answra/mcp.json` 追加/移除 id。
- 不把 server 定义复制进项目文件：全局定义更新后项目层不会留下过期副本；项目文件不存在时创建最小文档 `{ version: 1, servers: {}, disabled: [...] }`。
- 写入保留文件里的 `servers` 与未知字段；JSON 损坏或结构错误直接报错，不覆盖用户文件。
- `disabled` 为空时删除该字段，保持文件干净。
- 只有项目层 `disabled` 生效；全局文件里的同名字段被解析但忽略，语义是「只在某个项目禁用」。

### 3. `enabled=false` 与项目 disabled 是两种状态

- 配置里 `enabled=false`：server 定义保留、永不连接；面板显示 `disabled`、`toggleable: false`，提示「配置中已禁用（enabled=false）」，Space 不写文件，只提示编辑 `configPath`。
- 项目 `disabled`：面板显示 `disabled`、`toggleable: true`，可以 Space 开启。
- 缺环境变量、重复 id 等跳过原因统一显示为 `failed` + `reason`，可重连；重连前仍会重新解析环境变量。
- 没有「部分可用」状态：`connected` 但工具为 0 时仍显示 connected，详情里说明「server 已连接，但没有可用工具」。

### 4. 重连只做显式动作

- `r` 或 `/mcp reconnect <name>`：强制关闭并重连单个 server，用于修好配置/进程后立即恢复。
- `/mcp reconnect all`：只重试当前 `failed` 的 server；没有失败项时不重建连接，只返回提示。
- 已被项目禁用的 server 不能重连：先启用；`enabled=false` 的 server 同样拒绝并提示改文件。
- 面板动作与 `refresh` 共用同一工作区串行队列，避免重连与重载交错关闭连接。

### 5. 展示脱敏，不伪造状态

- HTTP endpoint 只显示 `origin`，不显示 path/query/hash；stdio 只显示 `command` 与 `args`。
- 连接错误把文本里的 URL 归一为 origin，避免 header/query 中的凭据进入终端。
- `env` / `headers` 只显示是否存在问题，不显示值。
- `@answra/mcp` 没有 OAuth / needs-auth 流程，面板不展示该类状态，也不提供登录动作。
- 工具名内联在详情中，最多 20 个，超出只显示「还有 N 个」；不单独做 `View tools` 子菜单。

### 6. 只在空闲时操作，只在本机可用

- `/mcp` 使用 `idleOnly("连接 MCP server")`：运行中不可打开或执行子命令，避免替换工具集打断进行中的 MCP 调用。
- `availability: "local"`：远程目标不显示 `/mcp`，非交互执行会得到「只作用于本机」的拒绝。
- 远程 host 仍随本机 `refresh` / 面板动作同步工具集；远程侧暂无独立面板。

## 影响表面

- 用户可见：`/mcp` 打开分组列表（Project MCPs / User MCPs），Enter 看详情与工具，`r` 重连，Space 启停，Esc 逐级返回。
- 配置：项目 `mcp.json` 可能新增 `disabled`；schema 版本不变，旧文件完全兼容。
- 运行时:面板动作会重建受影响 server 的连接；进行中的调用可能失败，与热重载语义一致。
- 远程：远程 host 的工具注册表跟随同步，远程目标不出现 `/mcp` 命令。

## 曾考虑的替代方案

- **把 server 定义复制到项目文件再置空**：能实现禁用，但全局更新后项目副本过期，且与 `null` 删除语义纠缠。舍弃，改用 `disabled` 列表。
- **新增 MCP 管理工具让模型启停**：需要 profile 授权与确认流程，且模型已有 `workspace.edit`；面板是给用户看的，不经模型。舍弃。
- **面板打开时重读磁盘**：能显示最新文件，但与「快照 = 实际连接」冲突，还会把半写文件带进 UI；读取仍交给 `refresh`。舍弃。
- **伪造 OAuth / needs-auth 状态**：`@answra/mcp` 没有该流程，展示无法落地的动作会误导用户。舍弃。
- **`/mcp` 在远程目标也开放**：远程 host 没有面板端口，且启停写的是本机项目文件；开放会写出与用户预期不符的位置。舍弃。
- **单独 `View tools` 子菜单**：工具数量有限，内联展示少一次进入层级；超过 20 个时截断。舍弃。
- **`/mcp enable all`**：批量写回容易误伤，且用户通常只针对单个 server；只允许单名。舍弃。

## 验收标准

- 可观察结果：
  - `/mcp` 列出两层 server，项目层覆盖全局同名项；项目 server 显示 Project，其余显示 User。
  - 失败 server 显示原因；缺环境变量与 `enabled=false` 可区分，后者不可通过面板开启。
  - `r` 重连单个失败 server 后状态变为 connected，工具数更新；`/mcp reconnect all` 只重试失败项。
  - Space 或 `/mcp disable <name>` 写入项目 `disabled`，下一条消息不再加载该 server；再次启用后恢复。
  - 运行中执行 `/mcp` 被拒绝；远程目标执行 `/mcp` 被拒绝。
- 自动化验证：
  - `packages/shared/test/mcp.test.ts`：`disabled` 解析、重复/非法项、项目禁用跳过。
  - `packages/config/test/mcpStore.test.ts`：创建最小文件、保留其他字段、清空删除字段、坏 JSON 拒绝覆盖。
  - `apps/agent/test/core/tool/mcp.test.ts`：摘要含 `toolNames`。
  - `apps/cli/test/adapters/mcpTools.test.ts`：来源、端点脱敏、项目禁用、配置禁用只读、单 server 重连。
  - `apps/cli/test/tui/panels/mcpPanel.test.tsx`：分组、详情、Esc 层级、重连、启停、只读提示。
  - `apps/cli/test/tui/commands/{mcpHandler,availability,commands}.test.ts`：参数、local-only、非法参数、命令索引。

## 后果与防回退

- `disabled` 是**项目级**概念；不要把它加进全局文件的生效路径，否则「所有项目都禁用」会变成隐式全局状态。
- 面板写回只允许碰 `disabled` 字段；不得顺手规范化 `servers`、补默认值或重排键，否则会与 AI 的 `workspace.edit` 产生无关 diff。
- `snapshot` 不重读磁盘是刻意行为；如果用户抱怨「文件改了面板没变」，先看下一条消息是否触发了 `refresh`，不要把读取塞进 `snapshot`。
- 面板不提供 OAuth；后续接入需要认证的 server 时应新增独立状态与动作，而不是复用 `failed`。
- 远程目标不显示 `/mcp`；若未来开放，必须先在远程协议里定义启停落点，不能直接写本机项目文件。
- 桌面 worker 仍未接 MCP，桌面端不得声称有 `/mcp` 面板。

## 验证

- `pnpm --filter @answra/shared test`：13 files / 118 passed。
- `pnpm --filter @answra/config test`：7 files / 55 passed。
- `pnpm --filter @answra/agent test`：129 files / 988 passed。
- `pnpm --filter @answra/cli test`：79 files / 549 passed。
- `pnpm --filter @answra/{shared,config,agent,cli} typecheck`：通过。
- 全量 `pnpm verify`：见提交前门禁结果。
