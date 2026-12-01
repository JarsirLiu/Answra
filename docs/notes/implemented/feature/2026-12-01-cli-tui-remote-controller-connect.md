# Note：CLI TUI 内 `/connect` 远程 controller

状态：已实施

## 问题

用户要在普通 `answra` TUI 内直接输入一个命令连接另一台 CLI：远端机器照常启动 `answra`，在 TUI 内生成连接码；本机也照常启动 `answra`，用连接码连过去，得到与本机 TUI 等价的收发消息、工具执行和打断体验。

历史上 CLI 曾有 controller，但在 `e36c3f9` 中被删除，随后 `9720c64` 把远端协议从 `AgentEventEnvelope` 换成 `SessionFrame`，旧 controller 已无法编译。结果是 CLI 只保留 host，用户无法从 CLI 连接另一台 CLI。

同时，`packages/remote/src/reconnect/policy.ts` 把“3 次尝试”当成终态：1 + 2 + 4 秒后约 7 秒就 `exhausted`，文档要求的 120 秒预算不可达。若不先修，`/connect` 联调时无法区分“没连上”和“连上后又立即死掉”。

## 涉及范围

- 代码/模块：
  - `packages/remote/src/reconnect/policy.ts`、`packages/remote/src/index.ts`：重连预算改为时间预算唯一终态。
  - `packages/remote/src/reconnect/remoteControllerConnection.ts`：补 `listSessions` 委托。
  - `packages/remote-node/src/startRemoteController.ts`、`packages/remote-node/src/index.ts`：controller 常驻运行时，首次握手超时与后续 120 秒重连预算分离。
  - `apps/cli/src/tui/targets/`：`local` / `remote` 两个执行目标与唯一活动目标切换。
  - `apps/cli/src/tui/targets/remoteTarget.ts`、`apps/cli/src/remote/controller/remoteCodingSessionHost.ts`：把 `RemoteControllerConnection` 适配为现有 `CodingSessionHost`。
  - `apps/cli/src/remote/controller/modelSettings.ts`、`apps/cli/src/remote/credentials/fileRemoteCredentialStore.ts`：远端模型设置走 host，连接码持久化到 `remote/controller.json`。
  - `apps/cli/src/tui/commands/`：`/connect`、`/disconnect`。
  - `apps/cli/src/remote/host/commandPort.ts`：CLI host 注入会话目录后支持 `listSessions`。
  - `apps/cli/src/tui/app/viewStore.ts`、`App.tsx`、`chrome/StatusLine.tsx`：目标标签、工作区与隐藏输入提示。
- UI/进程/协议/持久化表面：
  - UI：状态行显示 `远程 <hostId 前 8 位> · <workspace>`；`/connect` 的连接码使用隐藏输入。
  - 进程：不新增进程；controller 在 CLI 主进程内运行。
  - 协议：复用 `@answra/remote` 的 controller/host 契约，不新增帧。
  - 持久化：controller 连接码写入 `resolveDefaultConfigDir()/remote/controller.json`；不写 API Key。
- 相关 Note：
  - [远程重连预算与链路存活检测](../../proposed/bug-fix/2026-12-01-remote-reconnect-budget-and-link-liveness.md)
  - [远程 CLI 控制——信令与 P2P 直连数据面](../../proposed/architecture/2026-11-13-remote-control-p2p-signaling.md)
  - [独立远程客户端会话入口](../../rejected/feature/2026-11-15-cli-slash-remote-management.md)

## 决定

- 普通 `answra` TUI 是唯一入口：
  - `/remote` 在本机开启 host 并生成持久连接码。
  - `/connect` 读取连接码、完成首次握手，然后把活动执行目标切到远端。
  - `/disconnect` 切回本机会话并关闭远程连接。
- 活动目标只有 `local` 与 `remote` 两个。`local` 始终存在；`remote` 由 `/connect` 建立、由 `/disconnect` 关闭。切换 `local → remote` 不销毁本机会话，切回时用 `refresh()` 追平后台内容。
- TUI 只依赖 `TuiTarget` 端口：运行控制器、模型设置、模型凭据、模型目录和帧重读口全部按活动目标解析。业务组件不判断“本地还是远程”。
- 远端命令面：
  - `send` → `chat.send`；`queued` 分支用 `waitQueueStart` 取 `turnId`。
  - `waitForTurn` → host 的 `waitQueue`，因为 `queueId === turnId`；已完成的 turn 幂等返回。
  - 断线不把等待当失败：连接非 `ready` 或遇到可重试 `remote-disconnected` 时，等下一次 `ready` 后重试，直到连接预算耗尽。
- 重连恢复由 CLI controller 主动追平：`connection.onSession` 每次 attempt 成功都重新发 snapshot，`TuiViewStore.applySnapshot` 对非活动会话安全忽略，`syncFrames` 再用 `lastSeq` 重读 durable 帧。`startAttempt` 的 `resync` 回调早于 `setState("ready")`，不能在其中调用 `connection.*`。
- 断网时停留在远程视图：发送被拒绝，不静默回退本机 Agent；用户显式 `/disconnect` 才回本机。
- 远端 host 必须声明 `coding` capability；非 coding host（例如桌面会话 host）直接报错，不尝试适配。
- 远端 `/sessions` 需要 host 注入 `ConversationSessionCatalog`；未注入时端口不提供 `listSessions`，controller 会明确报“当前宿主不支持会话历史”。

### 重连预算

`RemoteReconnectPolicy` 改为：

- 时间预算 `REMOTE_RECONNECT_MAX_ELAPSED_MS` 是唯一终态条件。
- 次数上限由退避档位推导，不再写死 3。
- 次数用尽后停在最后一档（30 秒）继续重试，直到 120 秒。

这修掉了“7 秒必死”的行为；应用层心跳、ICE `disconnected` 自愈和唤醒重建仍保留在原提案，不在本 Note 范围。

## 影响表面

- 用户在同一 TUI 内切换本机/远端，不需要退出或另起 `answra connect`。
- 状态行明确显示当前目标，避免把远端结果误认为本机执行。
- `/config`、`/model` 在远端目标下走 host 的模型设置；本机模型 Key 不发送到远端，远端 Key 也不落到本机。
- `/sessions`、`/new`、`/resume`、`/delete` 在远端目标下作用于远端 host 的会话目录。
- `/remote` 仍只负责 host；它不会把当前 TUI 变成 controller。

## 曾考虑的替代方案

- **恢复旧的 `answra connect` 独立 TUI 会话，而不是 TUI 内 `/connect`。** 舍弃。用户明确要求“在 CLI 里直接一个命令就能连接远程”，独立启动会话不满足；远端机器也要求无需执行 `answra remote host`，必须能在普通 TUI 内 `/remote` 生成连接码。
- **每个命令自己判断本地/远程归属，不建 target 抽象。** 舍弃。会把目标判断散落到 slash 命令、面板、运行控制器和事件投影里，任何新增命令都要重复判断；`TuiTarget` 把差异收在一个端口。
- **连接失败时自动回退本机 Agent。** 舍弃。用户会以为消息发到了远端，实际在本机执行，属于静默错误；必须保持远程目标并拒绝发送。
- **`/connect` 时销毁本机会话，`/disconnect` 时新建。** 舍弃。会丢本机 transcript 与排队状态；切换只改活动目标，本机会话保留。
- **把远端 `waitForTurn` 映射成新增 `wait-turn` 命令。** 舍弃。host 已有 `waitQueue(conversationId, queueId)`，且 `queueId === turnId`，新增命令只会扩大线协议而没有新语义。
- **controller 断线时直接 `closed`，让用户重新 `/connect`。** 舍弃。短时抖动会导致重复输入连接码；改为连接对象在 120 秒预算内自愈，超预算才 `closed`。
- **通过 `startAttempt` 的 `resync` 回调拉 snapshot。** 舍弃。该回调在 `setState("ready")` 之前执行，`connection.*` 会因未 ready 抛错；订阅 `onSession` 更稳。
- **让远端 `/sessions` 复用本机 workspaceRoot。** 舍弃。host 只服务自己的 workspace，查询不应携带本机路径。

## 后果与防回退

- 新增 slash 命令必须先在 `catalog.ts` 声明，并只通过 `dispatch.ts` 分派；不得在 `runTui.tsx` 里临时拦截。
- 目标切换必须先通过空闲检查；有运行或排队消息时拒绝切换，避免把 run 写到另一个目标。
- 本机会话的宿主仍由组合根创建与释放；`localTarget.dispose()` 不关闭 host，避免与 `codeCommand` 的 `finally` 重复释放。
- 远程目标关闭时必须依次解绑 snapshot/frame/live 订阅、关闭 `CodingSession`、`dispose` host；不得只关连接对象。
- 连接码不得进入 argv、transcript、日志或通知历史；`/connect` 只接受显式参数或隐藏输入。
- 远端模型设置只读写 host；本机 `@answra/credentials` 不保存远端 Key。
- 不得在 `@answra/remote` 之外复制重连、退避或断线状态机；CLI 只做 host/controller 适配。

## 验证

- `packages/remote/test/reconnectPolicy.test.ts`：档位用尽后仍返回 `retry`，120 秒预算可达。
- `apps/cli/test/remote/controller/remoteCodingSessionHost.test.ts`：`send`/`enqueue` 命令映射、`waitQueueStart`、断线后重试、远端 `listSessions` 丢弃本机 workspaceRoot、重连 snapshot 追平、重连后重放模型配置。
- `apps/cli/test/tui/targets/targetController.test.ts`：目标切换、忙时拒绝、激活失败回滚。
- `apps/cli/test/tui/commands/remoteHandler.test.ts`：`/connect` 参数与隐藏输入、`/disconnect` 有/无远程目标。
- `apps/cli/test/tui/targetSwitch.test.ts`：TUI 内 `/connect` 隐藏输入、消息路由到远端、`/disconnect` 回到本机。
- `apps/cli/test/remote/host/remoteHostAdapter.test.ts`：host 注入 catalog 后 `listSessions` 带 `scope: "coding"` 与 host workspace；未注入时不暴露该方法。
- 全量 `pnpm --filter @answra/cli test`、`pnpm --filter @answra/remote test`、`pnpm --filter @answra/remote-node test`。
- 实机：两台设备分别运行 `answra`，远端 `/remote` 生成连接码，本机 `/connect` 连接后收发消息、执行工具、Esc 打断，再 `/disconnect` 回到本机会话。

## 风险

- 远端发送期间网络抖动：连接在 120 秒预算内重试，期间发送被拒绝；用户需要等待或显式断开。
- 长 transcript 追平：重连后 snapshot + `readFrames` 可能产生一次较大的渲染，TUI 已有 live 批量与虚拟 transcript 兜底。
- 远端 host 未注入会话目录时 `/sessions` 不可用；这是能力边界，不是缺陷。
- 桌面 controller UI、手机 controller 不在本 Note 范围；协议已可复用，但入口与窗口生命周期需单独设计。
- 远端连接码等同远程 coding/shell 控制凭据；任何日志、通知或错误文本泄漏都构成授权泄漏。
