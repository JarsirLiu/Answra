# Note：Skill 发送前重扫与热重载

状态：已实施

## 问题

skill 原先只在 host 创建时扫描一次，只有 `setWorkspaceRoot` 变化才重扫。结果是：

- 模型和用户都能用 `workspace.edit` / `run-command` 写 skill 文件，但改完当前会话看不到，`/skills` 面板也仍是启动时快照。
- MCP 已经是「发送前重读配置，下一轮生效」，skill 却要重启 CLI；同样由本地文件驱动的两类能力行为不一致。
- 用户想让模型自己维护 skill 时，链路在「写入」之后断掉，模型无法在下一轮验证或使用自己刚写的规程。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/core/skill/catalog.ts`：`LazySkillCatalog` 新增 `refresh()`，重扫当前来源并返回新增 / 更新 / 移除摘要；扫描失败保留上一份目录。
  - `apps/agent/src/coding/host.ts`：`CodingHost.refreshSkills()`，未注入 `skillRoots` 时返回空结果。
  - `apps/agent/src/core/skill/index.ts`、`apps/agent/src/index.ts`：导出 `SkillRefreshResult`。
  - `apps/cli/src/session/codingSession.ts`：`CodingSessionHost.refreshSkills?()` 与 `CodingSession.refreshSkills()`。
  - `apps/cli/src/adapters/agentCodingHost.ts`：转发宿主刷新。
  - `apps/cli/src/cli/codeCommand.ts`：`send` / `enqueue` 前重扫；变化提示与告警去重。
  - `apps/cli/src/remote/host/commandPort.ts`：远端 host 在每条 `chat.send` 前重扫自己的 skill 目录。
  - `apps/cli/src/tui/panelHandlers.ts`：打开 `/skills` 面板前刷新。
- UI/进程/协议/持久化表面：
  - 不新增命令、面板、wire 协议或持久化字段；用户可见变化是「改完 skill，下一条消息生效」以及一条变化 / 告警通知。
  - 一次性 `answra code` 不重载（与 MCP 一致，启动时已加载）；桌面 worker 未接 skill 热重载。
- 相关 Note：
  - [内置 skill 的校验](../architecture/2026-12-03-bundled-skill-validation.md)
  - [MCP 配置交给 AI 写 + 热重载](./2026-12-03-cli-mcp-hot-reload.md)
  - [Agent Skill 目录扫描与按需加载](../../proposed/architecture/2026-11-17-agent-skill-catalog-and-loading.md)

## 影响表面

- 用户可见：改完 workspace / 用户 skill 后，下一条消息生效；新增 / 更新 / 移除出现一条通知，坏文件出现一条去重告警。
- 运行时：catalog 在轮次之间整体替换，`prepare` 下一轮读到新索引与新正文；运行中的 ToolSet、transcript 与 Turn 状态不变。
- 协议 / 持久化：不新增 wire 命令、IPC 或数据库字段；skill 仍只存在文件系统。
- 远程：远端 host 在 `chat.send` 前重扫 host 机器上的 skill；controller 的 `/skills` 通过 `listSkills` 读取宿主快照。
- 未覆盖：一次性 `answra code` 与桌面 worker 不接入该刷新路径。

## 决定

- **发送前重扫，不做文件监听。** 与 MCP 同一时机：`codeCommand` 包装的 `send` / `enqueue` 先 `refreshSkills()` 再进入 runtime；`fs.watch` 的平台差异、半写文件与生命周期复杂度不值得为「更早一点」承担。
- **只替换 catalog，不重建 host。** `prepare()` 每轮都读 `skills.list()` 并重新 `authorize`，所以新索引、新正文在下一轮自然生效；运行中的 ToolSet 不被替换。
- **失败保留旧目录。** 扫描异常时返回 `error`，catalog 维持上一份可用结果；单个文件坏掉仍按既有规则跳过并记 warning，不让整个目录消失。
- **坏文件不能静默消失。** 「存在但读不了」（权限、软链接环、用目录冒充 `SKILL.md`）和「同来源重名被忽略」都会产生 warning，与缺字段 / 超预算一样进入通知；否则用户只会看到 skill 凭空少了一条。
- **变化要可见。** 返回 `added` / `updated` / `removed`，TUI 用一条通知列出前三个名字；warning 按内容去重，避免坏文件每条消息刷屏。`/skills` 面板打开前也刷新，面板与模型看到同一份目录。
- **远端 host 自己刷新。** 远端会话的 workspace 与 skill 都在 host 机器上，controller 不重扫；host 在 `chat.send` 前重扫，controller 的 `/skills` 继续走 `listSkills` 读取。
- **仍然不做运行期写保护。** 通用 `workspace.edit` / `run-command` 无法被工具层可靠拦截（shell 可绕过）；本次只保证「写入后下一轮可见」，不承诺「模型不能写」。

## 模块边界

- `core/skill` 只负责扫描、diff 与索引；不判断何时刷新。
- `coding/host` 只暴露 `refreshSkills()`；调用时机由 CLI 组合根决定。
- CLI 的 `codeCommand` 决定「发送前」这一时机，并把结果投影成通知；面板与远端适配只调用端口，不自己扫描。
- `SkillInfo` 仍是唯一快照形状；`refresh` 不引入第二套目录模型。

## 曾考虑的替代方案

- **`fs.watch` 监听 skill 目录**：平台差异、编辑器半写文件与监听生命周期复杂，而且仍然需要重扫与失败保留；相比发送前重扫只快一点，却多一层状态。舍弃。
- **每次 `prepare()`（每个 tool step）都重扫**：同一轮多个 step 会重复扫描，skill 在 turn 中途反复变化也会让 system prompt 不稳定；改为只在用户提交时重扫。舍弃。
- **只提供 `/skills reload` 手动刷新**：能修面板，但模型刚写完 skill 仍无法在下一轮使用，自维护链路依然断。舍弃。
- **发送前无条件重建 catalog 但不做 diff**：能生效，但无法提示新增 / 移除，用户看不出模型改了什么；diff 只是字符串比较，成本可接受。舍弃。
- **给 skill 文件加专用写工具或写保护**：新增权限层且仍可被 shell 绕过，与 MCP「不新增专用工具」的决定不一致。舍弃。
- **Hermes Agent 的 skill 索引增量 note（`agent/skills_index_delta.py`）**：它把 system prompt 整个会话冻结以保 prefix cache，所以需要逐轮把索引差异写成一条 user-message note。Answra 每个 step 都重建 system prompt，下一轮本来就会拿到新索引；再加 note 只会多一条需要维护的状态通道。舍弃。
- **Hermes Agent 的 mtime 签名 + 30s TTL 缓存（`tools/skills_tool.py`）**：它服务上百 skill、多 profile / 多 scope 的 gateway，需要避免每条消息全量扫描。Answra 当前 3 个内置 + 7 个工作区 skill 约 80KB，全量重扫更简单，也没有「mtime 和大小都没变但内容变了」的漏判。舍弃；skill 数量上百后再评估。
- **Hermes Agent 的 2 秒变更轮询广播（`tui_gateway/change_watcher.py`）**：用于多客户端 gateway 的 UI 实时刷新；TUI 在打开 `/skills` 前刷新已经够用，不值得为面板常驻一个轮询线程。舍弃。

## 验收标准

- 可观察结果：
  - 会话中新增 / 修改 / 删除 workspace skill 后，下一条消息的 system prompt 索引与 `skill.load` 正文使用新内容。
  - 变化时出现一条 `Skill 已更新：…` 通知；坏文件、读不了的路径或同来源重名出现一次告警，不重复刷屏。
  - `/skills` 面板打开时显示最新目录。
  - 远端 host 收到 `chat.send` 时使用 host 机器上的最新 skill。
- 自动化验证：
  - `apps/agent/test/core/skill/catalog.test.ts`：新增 / 更新 / 删除、无变化、坏文件保留旧目录、读不了的 `SKILL.md`、同来源重名告警。
  - `apps/agent/test/coding/hostSkills.test.ts`：`refreshSkills` 在不重建 host 的情况下返回新增条目；无 `skillRoots` 返回空结果。
  - `apps/cli` 的 `test/skills`、`test/tui`、`test/remote` 覆盖面板刷新、远端发送与现有回归。

## 后果与防回退

- skill 改动在**下一条消息**生效，不是写入瞬间；回答用户时不要承诺「现在就能用」。
- 模型改写 skill 会跨会话持久生效，这是有意的自维护能力，也意味着 skill 正文是持久化 prompt。变化通知是最低限度的审计面；不要静默重载或去掉通知。
- 扫描失败必须保留上一份目录；不要退回「失败即清空」，否则一次半写文件会让模型突然失去全部 skill。
- 坏 skill 仍只跳过该文件，不得让扫描异常中断发送或拖垮会话。
- 不做 `fs.watch`；外部改完文件后要再发一条消息（或打开 `/skills`）才会重扫。
- 一次性 `answra code` 与桌面 worker 未接入该刷新路径，不得声称这两处也热更新。

## 验证

- `pnpm --filter @answra/agent exec vitest run test/core/skill test/coding/hostSkills.test.ts`：8 files / 60 tests passed。
- `pnpm --filter @answra/cli exec vitest run test/skills test/tui test/remote`：60 files / 400 tests passed。
- `pnpm --filter @answra/agent typecheck`、`pnpm --filter @answra/cli typecheck`：通过。
- `pnpm exec biome check`（本切片 11 个文件）：通过。
- `pnpm db:check`、`pnpm architecture:check`、`pnpm tokens:check`、`pnpm --filter @answra/desktop profiles:check`：通过。
- `pnpm skills:check`：2 passed（内置 skill 内容校验仍生效）。
- 全量 `pnpm verify` 在本工作区未通过：工作区同时存在另一批进行中的 transcript/queued-user 改动（`packages/ui/test/conversationItems.test.ts` 缺少 `queuedUserItem`，另有 3 个文件未格式化），失败点不在本切片；提交前需由该批次补齐后再跑一次全量。
