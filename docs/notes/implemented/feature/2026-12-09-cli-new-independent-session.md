# Note：CLI `/new` 创建独立会话

状态：已实施

## 问题

`/new` 有两层限制：命令声明为 `idleOnly("新建会话", "active")`，`TuiRunController.createNew` 又用 `runtime.runs.busy` 拒绝一次。即使放开闸门，实现仍调用活动会话的 `startNewConversation()`，然后删除旧 `conversationId` 的 runtime、把同一个 `CodingSession` 与队列改绑到新会话。结果是无法在活动会话运行时开第二个会话；强行放开会破坏后台 Turn、排队消息与等待者。

多会话并行的完整设计见 [CLI TUI 多会话并行](../../proposed/feature/2026-12-08-cli-multi-session-parallel.md)。本 Note 只记录其中第一个可独立交付的决定。

## 涉及范围

- 代码/模块：
  - `apps/cli/src/tui/runController.ts`：`createNew` 与新建会话的注册路径。
  - `apps/cli/src/tui/commands/catalog.ts`：`/new` 的运行中可用性。
  - `apps/cli/src/tui/app/viewStore.ts`：`reset` 的初始 phase。
- 测试：`apps/cli/test/tui/runController.test.ts`、`apps/cli/test/tui/commands/commands.test.ts`。
- UI/进程/协议/持久化表面：只改 CLI TUI；不修改 Agent、`SessionFrame`、远程协议、SQLite schema 或桌面端。
- 相关 Note：[CLI TUI 命令可用性策略](../../implemented/architecture/2026-11-17-cli-tui-command-access-policy.md)、[Turn steer 与 queue](../../implemented/architecture/2026-12-03-turn-steer-and-queue-inbox.md)。

## 决定

### 1. `/new` 建立独立 `CodingSession`

`TuiRunController` 新增私有 `createRegisteredSession(conversationId?)`：读取活动会话的 `modelConfig`、解析访问令牌、调用宿主注入的 `TuiSessionFactory`、`open()`，然后 `register()`。`activate` 的“创建未注册会话”分支与 `createNew` 共用这条路径：

```ts
async createNew(): Promise<void> {
  if (this.activeRuntime() === undefined) throw new Error("尚未配置模型。");
  if (this.store.getSnapshot().compactionActive) {
    throw new Error("正在压缩上下文，等压缩完成后再新建会话。");
  }
  const { runtime, snapshot } = await this.createRegisteredSession();
  this.store.reset(snapshot);
  this.sync(runtime);
}
```

- 旧 runtime 原样保留在 `runtimes` 中；不调用 `startNewConversation()`，不删除旧键，不改绑旧对象。
- 只保留压缩中拒绝；去掉 `runtime.runs.busy` 拒绝。活动会话的 Turn 与排队消息继续在后台执行。
- 没有注入 `createSession` 时显式报“当前 TUI 未提供会话创建器”，不回退到旧的自改写路径。
- `store.reset` 明确写 `phase: "idle"`：新会话以空闲视图开始，不继承旧会话的运行相位。

### 2. `/new` 在运行中可用

`catalog.ts` 的 `/new` 从 `idleOnly("新建会话", "active")` 改为 `ALWAYS_AVAILABLE`。命令执行边界仍只判一次 access；真正能否创建由控制器根据“是否压缩中”决定。

### 3. 不引入 presence 与通知

本步只保证“能开出第二个会话”。后台计数、`/sessions` 运行态、完成通知仍按提案的 Phase 1 剩余部分实施；本 Note 不提前声明这些行为。

## 影响表面

- 活动会话运行或排队时执行 `/new`，不再被拒绝；新会话成为活动 transcript，旧会话继续后台执行。
- 从新会话切回旧会话走已注册 runtime 的 `refresh()`，不重新创建会话。
- `/new` 的失败只剩三种：未配置模型、正在压缩上下文、宿主未提供会话工厂。
- 其余命令的 access、队列语义、活动视图折叠与历史持久化不变。

## 曾考虑的替代方案

- **继续复用 `startNewConversation()`，只去掉 busy 拒绝：** 舍弃。旧 runtime 会被从 Map 删除，同一个 `CodingSession`、队列与等待者被改绑到新 `conversationId`；后台 Turn 与旧视图必然错位。
- **在控制器里克隆当前 `CodingSession` 的内部状态：** 舍弃。需要复制 host、令牌、模型与队列，制造第二个会话事实源；工厂本来就是宿主的唯一创建入口。
- **保留 `idleOnly`，让用户先中断再 `/new`：** 舍弃。这等于没有多会话；用户需要的是“旧任务继续跑，我去开一个新会话”。
- **没有 `createSession` 时回退到 `startNewConversation()`：** 舍弃。两条创建路径会在不同宿主下产生不同语义，且测试无法覆盖真实 TUI 行为。
- **同时发布 presence 与后台计数：** 不在本步做。那是独立的状态所有权与帧 fan-out 变更，需要单独测试与验收，不能混进“新建会话”的提交。

## 后果与防回退

- `createNew` 不得再调用 `startNewConversation()`，也不得删除或改绑旧 runtime；该方法是 `/delete` 删除当前会话时的替代会话路径，不是 `/new` 的实现。
- `register` 只做“注册并激活”，不得为了新建而清理其他 runtime；多会话的内存治理在 Phase 3 统一处理。
- `/new` 的 access 必须保持 `ALWAYS_AVAILABLE`；不要在 handler 或面板里补第二套 busy 判断。能否创建只由 `TuiRunController.createNew` 的压缩检查决定。
- `store.reset` 必须重置 `phase` 与队列投影；新会话不能继承旧会话的 `running` / `cancelling`。
- 新建失败时（`open()` 抛错）不得留下半注册的 runtime；`register` 只在 `open()` 成功后调用。
- 后台会话的完成通知与计数未实现前，不得在 UI 上声称“后台任务已完成”；用户仍需手动切回查看。

## 验证

- `apps/cli/test/tui/runController.test.ts`：
  - 活动会话运行中 `createNew` 成功，新会话成为 active，旧会话切回后仍为 `running`，旧 Turn 结束后恢复 `idle`。
  - `createNew` 不调用 `startNewConversation`，新消息只进入新会话，旧会话不收到消息。
  - 切回旧会话只调用 `refresh`，证明旧 runtime 仍在 Map 中。
  - 未注入 `createSession` 时显式失败，活动会话不变。
  - `onConversationChange` 依次报告初始会话、恢复会话、新建会话与切回结果。
- `apps/cli/test/tui/commands/commands.test.ts`：`/new` 与只读命令同属 `whileRunning: "allow"`；`clear`/`delete` 仍为 `active` 范围的 idle-only。
- 命令结果：`pnpm --filter @answra/cli exec vitest run test/tui/runController.test.ts test/tui/commands/commands.test.ts` 通过（31 个用例）。
- 后续验收（Phase 1 剩余）：后台计数、完成通知、`/sessions` 运行态由提案 Note 的验收标准覆盖；本步不声称已具备。
