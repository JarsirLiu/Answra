# Note：MCP 配置交给 AI 写 + 热重载

状态：已实施

## 问题

Phase 1 已让 CLI 读取两份 `mcp.json` 并连接 stdio / Streamable HTTP server，但用户侧只有「手写文件 + 重启 CLI」这一条路：

- 没有任何入口告诉模型 MCP 配置在哪、长什么样，所以「把这段 JSON 发给你，帮我配上」无法完成。
- `createCliMcpTools` 在启动时读一次就把条目交给 host，改完文件必须重启 CLI 才生效。
- 失败只打一行 stderr，模型与用户都看不到「哪个 server 没连上、为什么」。

用户明确要求的形态是：**把配置发给 AI（或让 AI 看文档），AI 自己写配置文件，MCP 热更新**；不要新增专用工具、确认框、粘贴识别或管理面板，也不要让系统提示背负 MCP 路径这类非通用信息。

## 涉及范围

- 代码/模块：
  - 新增 `packages/skills/mcp-config/SKILL.md`：MCP 配置的唯一操作规程（路径、格式、合并语义、secret 规则、验证步骤、生效边界）。
  - `apps/agent/src/core/tool/mcp/catalog.ts`：server 集合改为可变，新增 `applyServers` / `reconnect` / 失败摘要。
  - `apps/agent/src/core/tool/mcp/definitionKey.ts`（新增）：server 定义的规范化指纹，用于差异重连。
  - `apps/agent/src/core/tool/registry.ts`：新增 `unregister`。
  - `apps/agent/src/coding/host.ts`：`CodingHost.setMcpTools`，初始条目走同一路径。
  - `apps/cli/src/mcp/contracts.ts`（新增）：`McpRuntime` / `McpRefreshResult` 端口。
  - `apps/cli/src/adapters/mcpTools.ts`：`createCliMcpTools` 重写为 `createCliMcpRuntime`，新增 `refresh`。
  - `apps/cli/src/cli/{codeCommand,dependencies,remoteSessionCommands}.ts`、`apps/cli/src/main.ts`：注入运行时；发送前重载并同步 TUI / 远程 host。
  - `apps/cli/src/session/codingSession.ts`、`apps/cli/src/adapters/agentCodingHost.ts`、`apps/cli/src/remote/host/commandPort.ts`、`apps/cli/src/tui/commands/ports.ts`：`setMcpTools` 透传。
- UI/进程/协议/持久化表面：
  - 不新增命令、面板、IPC 或远程能力；用户可见变化是「改完 `mcp.json`，下一条消息生效」与一条重载通知。
  - `mcp.json` 结构、合并规则与 `${env:NAME}` 约束不变；本切片不写回配置。
  - skill 示例由测试用 `parseMcpDocument` 解析，schema 变化时测试失败。
- 相关 Note：
  - [MCP 客户端](./2026-12-02-mcp-client.md)
  - [MCP server 角色](../../proposed/architecture/2026-12-02-mcp-server-role.md)
  - [skill 可见性不带白名单](../architecture/2026-12-01-skill-availability-without-allowlist.md)

## 决定

### 1. 知识放 skill，不放系统提示

- `packages/skills/mcp-config/SKILL.md` 写明：全局/项目文件路径（含三个平台的默认目录与项目根规则）、`version: 1` 与 `servers` 记录结构、stdio / http 必填字段、`null` 删除与项目覆盖、`${env:NAME}` 只写引用、先读后写与读回验证、下一轮生效。
- 系统提示只多出 skill 索引里自动生成的 `name` / `description`，不新增任何 MCP 专用段落。
- 路径规则与 `packages/config/src/paths.ts` 一致，因此不需要宿主注入运行时路径；skill 要求模型在写之前用 `Test-Path` / `ls` 确认目标目录。
- 模型用现有的 `workspace.read` / `workspace.edit` 操作文件，不新增 `mcp.configure` 一类工具。

### 2. Agent 目录可整体替换

- `McpToolCatalog` 内部按 id 保存 slot：`connected` 持有 client 与 `tools/list` 结果，`failed` 只保留截断后的错误。
- `applyServers(servers)` 用规范化定义指纹比较：未变化的 server 复用连接，变化的关闭旧 client 后重连，移除的关闭；随后按输入顺序重建条目与摘要。
- 模型工具名每次从空的 `usedNames` 按输入顺序重新分配，保证重连前后同名工具在模型侧稳定。
- 失败不再只写日志：`McpServerSummary` 增加 `status` 与 `error`，调用方据此把「连接失败：原因」展示给用户。
- `reconnect(serverId)` 强制重连单个 server，未知 id 抛错；失败不会自动重试，只有定义变化或显式重连才会再次连接。

### 3. 注册表在轮次之间换工具

- `ToolRegistry.unregister(id)` 只摘除注册，不 dispose；连接生命周期仍归 `McpToolCatalog`。
- `CodingHost.setMcpTools(entries)` 先注销上一批 MCP 条目再注册新条目；启动时传入的 `mcpTools` 走同一个私有函数。
- 授权边界不变：coding profile 仍声明 `mcp:*` 可选组；`prepare` 每轮重新 `authorize`，因此新条目在下一轮 run 生效，运行中的 ToolSet 不被替换。

### 4. 发送前重读，而不是监听文件

- `McpRuntime.refresh(workspaceRoot)` 重读两层文件、合并、解析 `${env:NAME}`，与当前已应用定义比较；不变时直接返回现有条目，不重连。
- `refresh` 在 `codeCommand` 包装的 `send` / `enqueue` 前调用；`answra code` 的非交互一次性执行不做重载（启动时已加载）。
- 变化后同时调用本机 `CodingSessionHost.setMcpTools` 与已开启远程 host 的 `setMcpTools`，两者共用同一份 catalog，不会重复拉起 stdio 进程。
- 读盘失败（例如编辑器正在半写）时保留上一份可用连接，只返回诊断；诊断按内容去重，同样的错误不会每条消息重复提示。
- 重载结果通过 `store.notify` 提示，不直写 stderr：`onStatus` 只在 TUI 启动前的 `load` 阶段使用。

### 5. 明确不做

- 不做粘贴识别：用户把 JSON 贴进输入框，模型本来就能收到并直接写文件。
- 不做确认面板与写入授权：模型已有 `run-command`，写 `mcp.json` 不构成新的权限等级；secret 约束由 schema 在重载时校验。
- 不做 `/mcp` 面板、启停写回与 `answra mcp` 子命令：本轮只解决「AI 写配置 + 生效」，浏览/重连后续按需另立 Note。

## 影响表面

- 用户可见：对模型说「帮我配这个 MCP」，模型直接写 `mcp.json`，并在下一条消息前完成连接；失败时出现一条带原因的通知。
- 运行时：MCP 工具可在轮次之间整体替换；ToolSet 生成、模型调用与 transcript 不变。
- 配置：不新增字段；仍然只写 `${env:NAME}` 引用，环境变量在 CLI 启动时读取，新增变量需要重启。
- 远程：远程 host 的工具注册表随重载同步；host 停止后不再被引用。

## 曾考虑的替代方案

- **宿主注入 `mcp.configure` 工具 + 用户确认面板**：能约束写入，但要新增工具、profile 授权、确认 UI 与阻塞等待路径；与 `edit` 工具职责重复，且用户明确不要确认流程。舍弃。
- **把路径与格式写进系统提示**：每次请求都背一份只偶尔使用的说明，且静态文本无法覆盖 `APPDATA` / `XDG_CONFIG_HOME` 的差异；skill 按需加载才是正确位置。舍弃。
- **粘贴检测 + 确认页**：需要劫持提交路径、区分「整段 JSON」与普通消息，还要提供 `Esc` 退回；模型直接读输入更简单。舍弃。
- **`/mcp` 面板（浏览 / 重连 / 启停）**：交互价值真实，但需要新命令、面板、access 规则与配置写回；本轮先打通「AI 写 + 生效」，面板另立提案。舍弃。
- **每次重载重建整个 catalog**：实现简单，但一个慢 server 会拖累所有动作；改为按定义差异重连。舍弃。
- **`fs.watch` 监听 `mcp.json`**：与「轮次之间替换工具」的边界不一致，平台差异与半写文件处理复杂；改为发送前重读。舍弃。
- **失败 server 每条消息自动重试**：冲动实现会让一个不可用的 server 在每次发送前阻塞；只有定义变化或显式重连才重试。舍弃。

## 验收标准

- 可观察结果：
  - 让模型添加一个 stdio server 后，`mcp.json` 出现合法条目，下一条消息的工具集包含新工具。
  - 修改已有 server 的 `command` 后，下一条消息只重连该 server；其他 server 的连接保持。
  - 删除条目后工具消失；文件损坏时保留旧连接并提示错误，修复后自动恢复。
  - 远程 host 开启期间重载，远程会话下一轮也拿到新工具。
- 自动化验证：
  - `apps/agent/test/core/tool/mcp.test.ts`：差异重连、丢弃关闭、单 server 重连、失败摘要与恢复、`unregister`。
  - `apps/cli/test/adapters/mcpTools.test.ts`：加载、合并、环境变量、损坏层、复用连接、重载差异、删除、读盘失败保留、失败诊断。
  - `apps/cli/test/adapters/mcpSkill.test.ts`：skill 内 JSON 示例可被 `parseMcpDocument` 解析，且覆盖两种 transport、`${env:NAME}` 与生效边界。

## 后果与防回退

- 模型获得了写 `mcp.json` 的能力，等于可以让 CLI 在下次启动/重载时拉起任意 stdio 命令。这不是新增权限等级（模型已有 `run-command`），但必须保持「配置只写 `${env:NAME}`、不写明文 secret」的 schema 约束，不得为了让导入更宽松而放开。
- 失败 server 不会自动重试；如果用户抱怨「修好了还不生效」，先检查定义是否真的变化，或后续在 `/mcp` 面板补显式重连。
- 重载发生在发送前，若此时已有 run 在运行，旧 client 可能被关闭，该 server 的进行中调用会失败；这是「变更会替换连接」的代价，面板化重连时需保持同样语义。
- 桌面 worker 仍未接线，不得声称桌面会话可用 MCP 工具。
- `refresh` 不做文件监听；外部改完文件后必须再发一条消息或重载，静默「文件已改但连接没变」是刻意行为。

## 验证

- `pnpm --filter @answra/agent exec vitest run test/core/tool/mcp.test.ts`：18 passed。
- `pnpm --filter @answra/cli exec vitest run test/adapters/mcpTools.test.ts`：11 passed。
- `pnpm --filter @answra/cli exec vitest run test/adapters/mcpSkill.test.ts`：2 passed。
- `pnpm --filter @answra/agent typecheck`：通过。
- `pnpm --filter @answra/cli typecheck`：本切片文件无报错（同工作区并行进行中的 provider Key 编辑另有未完成改动）。
