# Note：RunCommand 续接会话时容错启动参数残留

状态：已实施

## 问题

模型续接已有 shell 会话时，会把启动命令时的参数原样带回来，导致整次工具调用被判定为 `invalid-input`，Agent 无法继续读取同一个会话。

CLI 实际会话库（`2d77b374-b182-4590-99d0-cb8a78f3126d`）中出现过连续失败：

- `seq 26`：`{ sessionId, command: "", yieldTimeMs: 1000, timeoutMs: 180000, maxOutputLength: 12000 }`
- `seq 27`：`工具调用失败（invalid-input）：RunCommand 必须且只能提供 command 或 sessionId`
- `seq 28`：`{ sessionId, chars: "", yieldTimeMs: 1000, timeoutMs: 180000, maxOutputLength: 12000 }`
- `seq 29`：`工具调用失败（invalid-input）：RunCommand 的 timeoutMs 只用于启动新命令，不能和 sessionId 同时使用`

这不是 shell 执行失败，而是参数校验把「空字符串」和「续接时无意义的启动参数」当成了硬冲突。

## 涉及范围

- 代码：`apps/agent/src/core/tool/builtin/runCommand/tool.ts`（JSON Schema、`validateRunCommandInput`、`executeRunCommand`）
- 提示词：`apps/agent/src/core/tool/builtin/runCommand/environment.ts`
- 测试：`apps/agent/test/core/tool/shell/shellTools.test.ts`
- 表面：CLI 与桌面共用的 `RunCommand` 工具契约；不改变 shell 会话管理器和输出投影。

## 根因

- 校验器用 `input.command !== undefined` 判断「提供了 command」，空字符串也命中。
- `sessionId` 与 `timeoutMs` / `workdir` 同时出现时直接拒绝，而这两个字段只在启动新命令时生效。
- 模型复述上一条调用时保留 `timeoutMs`，于是每次续接都先撞校验，拿不到会话输出。

## 修复

- 空字符串或纯空白的 `command` 视为未提供；空字符串 `chars` 视为未写入。
- 续接会话时忽略 `workdir` 与 `timeoutMs`，不再让整次调用失败；`sessionId` 仍然必须是单个非空字符串。
- 非空 `command` 与非空 `chars` 的冲突仍保留：续接时同时给非空 `command` 说明模型意图不明确，继续拒绝并提示只传 `sessionId`。
- 执行分支只在 `chars` 非空时写入 stdin；启动分支只接受非空白 `command`。
- JSON Schema 与工具描述写清：续接只传 `sessionId` / `chars` / `yieldTimeMs` / `maxOutputLength`，启动参数在续接时被忽略。

## 决定

- 容错边界限定在「不会改变调用语义的残留字段」：空白字段和启动专用字段可以忽略。
- 不忽略非空 `command` + `sessionId`：这会让「续接旧会话」和「启动新命令」两个意图无法区分，保留为显式错误。
- 不把校验失败降级为自动重试；模型能在下一次调用看到明确提示并修正。

## 曾考虑的替代方案

- **继续保持严格校验，只改提示词：** 舍弃。模型已经多次复述启动参数，单纯加提示不能阻止同一轮工具链被打断。
- **续接时无条件忽略 `command`，即使非空：** 舍弃。会掩盖模型真正想启动新命令却误带旧 `sessionId` 的情况，用户会看到命令没有执行。
- **把 `timeoutMs` 应用到续接等待：** 舍弃。会话没有默认总超时，`yieldTimeMs` 才是单次等待窗口；把启动超时套到续接会改变语义。
- **让 `RunCommand` 自动创建新会话重跑：** 舍弃。会丢失原会话的输出和进程状态，且工具契约不应替模型猜测意图。

## 后果与防回退

- 模型重复携带 `timeoutMs` / `workdir` / 空 `command` / 空 `chars` 时，续接仍能成功。
- 未知 `sessionId` 仍然返回 `invalid-input`，由 `ShellSessionNotFoundError` 负责，不会被容错吞掉。
- 防回退测试必须覆盖：
  - `{ sessionId, command: "", chars: "", workdir: ".", timeoutMs: 1000 }` 能继续同一会话；
  - `{ command, chars: "" }` 能正常启动命令；
  - 非空 `command` + `sessionId`、非空 `chars` + `command` 仍然拒绝。

## 验证

- `pnpm --filter @answra/agent exec vitest run test/core/tool/shell/shellTools.test.ts`（20 例通过）
- 新增用例：续接时携带空白与启动参数、启动时携带空 `chars`、冲突参数仍被拒绝。
