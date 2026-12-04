# Note：Session 底座共享装配与面试开场契约

状态：已实施

## 问题

`ConversationApplication`、`InterviewApplication`、`CodingApplication` 各自在 constructor 里复制同一段约 90 行的 Session 底座装配：`ContextCompactor → ContextPreparation → SessionItemRecorder → ProviderStepRunner → SessionStepExecutor → SessionTurnExecutor → SessionRuntime → SessionRecoveryCoordinator`。三个消费者已经存在，装配顺序却是三份手写副本，任何一处顺序或观察口变化都要同时改三处；面试还把这套装配塞在 400+ 行 application 内。

同一轮分层审查还暴露了三个契约瑕疵：

- `open()` 在存在交接时会主动开场，「打开视图」仍隐含执行副作用；
- `beginSession()` 对辅助模式静默 no-op，命令名与行为不一致；
- 引导页「开始面试演练」用 `.catch(() => undefined)` 吞掉失败，用户看不到原因。

## 涉及范围

- `apps/agent/src/core/session/sessionAssembly.ts`（新增）：跨领域 Session 底座装配。
- `apps/agent/src/conversation/application.ts`、`apps/agent/src/coding/application.ts`、`apps/agent/src/interview/application.ts`：改为消费装配结果，只保留领域差异。
- `apps/agent/src/interview/sessionAssembly.ts`（删除）：装配上提后不再需要领域内副本。
- `apps/agent/src/host.ts`：资料整理打开改走 `beginSession()`。
- `packages/ui/src/app/InterviewFeaturePanel.tsx`：显式开场失败写入提示。
- `packages/ui/src/interview/chat/InterviewTextChatPanel.tsx`：承接并展示启动提示。
- 测试：`apps/agent/test/interview/application.test.ts`、`packages/ui/test/InterviewOnboardingPanel.test.tsx`。
- `.agents/skills/answra-arch/topology.md`：更新装配与开场入口说明。

## 决定

- 新增 `assembleSession()`，按唯一顺序装配上下文、条目、收件箱、Step/Turn 执行、Scheduler、恢复与 `pushSnapshot`；三个领域只注入 `prepare`、`defaults`、压缩入口和观察口。
- `pushSnapshot` 由装配拥有：统一「读权威快照 → 交给宿主」，领域不再各写一份 `pushSnapshot` / `pushSnapshotValue`。
- `InterviewApplication` 只保留两个入口：`open()` 只恢复、不开场；`beginSession()` 是唯一的开场入口（演练与资料整理引导开场都走它），辅助模式直接抛「面试辅助不支持主动开场」。
- 资料整理的引导开场与待消费交接不再需要第三个入口，host 的 `interview-intake-open` 直接调 `beginSession()`。
- coding 的「step 结束后立即刷新用量快照」作为装配选项 `refreshSnapshotAfterStep` 显式传入，其余领域保持原行为。
- 引导页显式开场失败时把错误写入 `startupNotice`，聊天面板用现有 `role="status"` 提示条展示，可点「知道了」关闭；阶段事实不回退，用户仍可点麦克风重试。

## 移除内容

- `apps/agent/src/interview/sessionAssembly.ts`，以及三个 application 里的三份装配副本。
- `ConversationApplication` / `CodingApplication` 的 `contextCompactor`、`sessionFrames`、`onSnapshot` 字段与 `pushSnapshot` / `pushSnapshotValue` 私有方法。
- `openWithOpening()` 及其辅助模式分支；`open()` 的交接判断与开场分支。
- `beginSession()` 对辅助模式的静默 `return`。
- UI 中吞掉开场错误的 `.catch(() => undefined)`。

## 重新引入条件

- 新领域需要 Session 底座时直接调用 `assembleSession()`，不得再复制装配顺序；领域差异只能通过选项注入。
- 开场副作用只能挂在 `beginSession()`；不要新增第三种「打开即开场」入口，也不要把副作用塞回 `open()`。
- 手动压缩等能力通过 `compactor` 选项接入，不要在 application 内重新构造 `ContextPreparation`。
- 若 `assembleSession()` 继续膨胀，按依赖组拆内部工厂；拆分点留在本文件，不要让领域重新持有装配。

## 曾考虑的替代方案

- **保留面试专用的 `assembleInterviewSession()`：** 舍弃。三个消费者已经存在，继续按领域各留一份只是把重复搬家。
- **把装配放进各领域目录：** 舍弃。装配是跨 Conversation / Interview / Coding 的底座，放回领域会让第二个消费者再次复制。
- **保留 `openWithOpening()`：** 舍弃。资料整理的行为与 `beginSession()` 完全一致，第三个入口只增加契约歧义。
- **让 host 按 role 决定调 `open` 还是 `beginSession`：** 舍弃。host 只是组合根，不应替领域判断是否应该开场。
- **把 `ProviderStepRunner` 移进 `core/session`：** 暂缓。它依赖 `core/agent` 的模型请求类型，迁移属于独立变更；本次只在装配层接受这唯一的跨子系统 import。
- **开场失败回滚阶段：** 舍弃。阶段已是持久化事实，回滚会与 onboarding 状态机打架。

## 后果与防回退

- Session 底座只有一个装配入口；三个领域的差异全部显式出现在调用点，不再靠复制保持同步。
- `open()` 不再产生任何模型副作用；`beginSession()` 是唯一开场入口；辅助模式误调时显式失败。
- 开场失败不再静默；用户会看到原因，并可在面板内重试。
- 防回退测试：
  - `application.test.ts` 断言 `open()` 不启动模型、资料整理 `beginSession()` 会开场、辅助 `beginSession()` 抛错、交接只兑现一次、已有消息不重复开场。
  - `InterviewOnboardingPanel.test.tsx` 断言 begin 失败后仍进入演练面板并显示失败文案。
  - conversation / coding 的既有测试覆盖装配行为（快照推送、用量记录、手动压缩、恢复）。

## 验证

- `pnpm --filter @answra/agent typecheck`
- `pnpm --filter @answra/ui typecheck`
- `pnpm --filter @answra/agent exec vitest run test/interview test/conversation test/coding test/worker/host.test.ts`（32 files / 208 passed）
- `pnpm --filter @answra/ui exec vitest run test/InterviewOnboardingPanel.test.tsx test/interview/RehearsalMicrophone.test.tsx test/InterviewDualMode.test.tsx`
- `pnpm lint`、`pnpm notes:check`、`pnpm verify`
