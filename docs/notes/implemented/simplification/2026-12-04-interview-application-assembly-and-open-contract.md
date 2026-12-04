# Note：面试 Application 装配抽离与显式开场契约

状态：已实施

## 问题

`InterviewApplication` 同时承担两件事：用例编排与 Session 底座装配。constructor 里直接构造 `ContextCompactor`、`ContextPreparation`、`SessionItemRecorder`、`ProviderStepRunner`、`SessionRuntime`、`SessionRecoveryCoordinator`，把「应用做什么」和「应用由什么组成」混在一个 400+ 行文件里，测试替换任一依赖都必须穿过构造函数。

同一轮分层审查还暴露了三个契约瑕疵：

- `open()` 在存在交接时会主动开场，「打开视图」仍隐含执行副作用；
- `beginSession()` 对辅助模式静默 no-op，命令名与行为不一致；
- 引导页「开始面试演练」用 `.catch(() => undefined)` 吞掉失败，用户看不到原因。

## 涉及范围

- `apps/agent/src/interview/sessionAssembly.ts`（新增）：Session 底座装配。
- `apps/agent/src/interview/application.ts`：只保留用例与回复循环接线。
- `apps/agent/src/host.ts`：资料整理打开改走 `openWithOpening()`。
- `packages/ui/src/app/InterviewFeaturePanel.tsx`：显式开场失败写入提示。
- `packages/ui/src/interview/chat/InterviewTextChatPanel.tsx`：承接并展示启动提示。
- 测试：`apps/agent/test/interview/application.test.ts`、`packages/ui/test/InterviewOnboardingPanel.test.tsx`。

## 决定

- 新增 `assembleInterviewSession()`，一次性装配上下文、条目、收件箱、Scheduler、恢复与 StepRunner；`InterviewApplication` 只接收装配结果并创建 `InterviewReplyLoop`。
- `open()` 严格只读：只 `createConversation` 并返回快照，永不提交模型请求。
- 新增 `openWithOpening()`：资料整理在引导阶段的开场与待消费交接从这条显式入口兑现；演练不使用它。
- `beginSession()` 保持演练与资料整理的显式开场；辅助模式直接抛「面试辅助不支持主动开场」，不再静默返回。
- 引导页显式开场失败时把错误写入 `startupNotice`，聊天面板用现有 `role="status"` 提示条展示，可点「知道了」关闭；阶段事实不回退，用户仍可点麦克风重试。

## 移除内容

- `InterviewApplication` 内的 `SessionItemRecorder` / `ProviderStepRunner` / `SessionRuntime` / `SessionRecoveryCoordinator` / `ContextPreparation` 装配代码，以及只服务于装配的 `contextCompactor`、`sessionFrames` 字段。
- `open()` 的交接判断与开场分支。
- `beginSession()` 对辅助模式的静默 `return`。
- UI 中吞掉开场错误的 `.catch(() => undefined)`。

## 重新引入条件

- 若未来出现第二种「打开即开场」的领域，必须新增独立的显式入口，不得把副作用塞回 `open()`。
- 若装配再次膨胀，应继续拆工厂或按依赖分组，而不是把更多构造逻辑塞回 application。
- 提示条复用现有通知位置；若要改成可重试动作，需要重新设计错误呈现，不要只在 UI 里吞错。

## 曾考虑的替代方案

- **保留 `openForHandoff()`：** 舍弃。名字仍围绕「交接」而不是「允许开场」，且资料整理的引导开场并不依赖交接任务。
- **让 host 按 role 决定调 `beginSession`：** 舍弃。host 只是组合根，不应替领域判断是否应该开场。
- **把装配直接放进 host：** 舍弃。host 已同时装配三个 application，继续堆叠会让三个领域的差异互相污染。
- **开场失败回滚阶段：** 舍弃。阶段已是持久化事实，回滚会与 onboarding 状态机打架。

## 后果与防回退

- `open()` 不再产生任何模型副作用；演练开场只能经 `beginSession()`，资料整理引导开场只能经 `openWithOpening()`，辅助永不自动开场。
- `beginSession()` 被误用于辅助时会显式失败，而不是留下「看起来成功、其实没开场」的状态。
- 开场失败不再静默；用户会看到原因，并可在面板内重试。
- 防回退测试：
  - `application.test.ts` 断言 `open()` 不启动模型、资料整理 `openWithOpening()` 会开场、辅助 `beginSession()` 抛错、交接只兑现一次。
  - `InterviewOnboardingPanel.test.tsx` 断言 begin 失败后仍进入演练面板并显示失败文案。

## 验证

- `pnpm --filter @answra/agent typecheck`
- `pnpm --filter @answra/ui typecheck`
- `pnpm --filter @answra/agent exec vitest run test/interview/application.test.ts test/interview/sessionIntegration.test.ts test/worker/host.test.ts`（42 passed）
- `pnpm --filter @answra/ui exec vitest run test/InterviewOnboardingPanel.test.tsx test/interview/RehearsalMicrophone.test.tsx test/InterviewDualMode.test.tsx`（34 passed）
- `pnpm lint`、`pnpm notes:check`、`pnpm verify`
