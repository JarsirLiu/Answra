# Note：面试演练只在引导完成后自动开场

状态：已实施

> 后续修订：本 Note 的「引导完成后 `open()` 自动开场」已被 [面试演练改为显式开场，清空保留会话身份](./2026-12-04-interview-explicit-rehearsal-begin-and-clear-identity.md) 取代。现在打开演练/辅助只恢复事实，开场只能由 `beginSession()`（麦克风或「开始面试演练」）触发；`profileReady` 门禁继续作用于这次显式开场。下文保留当时的根因与取舍，不再代表当前打开行为。

## 问题

打开面试演练面板就看到空白 + 转圈：系统立刻发了一次模型请求，但用户还没输入任何内容。引导没走完时也一样，而且模型回复「无法读取候选人画像文件」。用户明确要求：**引导流程没走完就不该自动发起请求，应该等用户发消息**。

## 涉及范围

- `apps/agent/src/interview/application.ts`：`open()` 增加画像就绪门禁。
- `apps/agent/src/interview/rehearsal/profile.ts`、`apps/agent/src/interview/agent.ts`：补上演练缺失的首次开场提示。
- `apps/agent/src/worker/protocol.ts`：`interview-context` 命令新增 `profileReady`。
- `apps/agent/src/host.ts`：把就绪事实分发给演练与辅助，制作分身不受影响。
- `apps/desktop/src/main/agent/agentService.ts`、`index.ts`：从引导状态计算并下发就绪事实。
- 测试：`apps/agent/test/interview/application.test.ts`、`apps/desktop/test/agentService.test.ts`。
- 相关 Note：[面试打开不再触发模型门禁](../bug-fix/2026-11-27-interview-open-without-model-gate.md)、[面试制作分身到演练阶段](../feature/2026-11-28-interview-preparation-stage.md)。

## 根因

`InterviewApplication.open()` 对空会话无条件启动一次 `source: opening` 的 Turn，意图是让面试官主动开场。但「引导是否完成」这个事实从未传给 Agent：桌面只下发画像目录与种子，Agent 只按会话是否为空决定要不要开场。于是引导没走完、画像还不存在时也照样发请求。

雪上加霜的是 `interview.rehearsal` Agent 没有 `openingPrompt`（`intake` 与 `coach` 都有），这次请求只有 system prompt、`messages` 为空，模型行为不可预期：空转、乱回，或声称读不到画像。

## 决定

1. **引导未完成不自动请求**（时机已于 2026-12-04 改为显式 begin）：打开空会话只恢复页面，等用户发消息后再走发送路径调用模型。
2. **引导完成（`completed` / `skipped`）或存在交接任务时才自动开场**（2026-12-04 后：只有显式 begin 才会开场，交接仍直接开场）。交接是演练结束后的内部阶段切换，即使就绪标志为假也必须开场，否则画像交接会断链。
3. **制作分身阶段不受影响**：`interview.intake` 本身就是引导阶段的对话，仍保留主动开场；门禁只作用于演练与辅助。
4. **就绪事实显式下发**：不靠模型配置是否下发来推断——配置是幂等且持久的，重开引导后旧配置仍在，推断会失真。`interview-context` 增加 `profileReady: boolean`，由桌面从 `wizard.json` 的 `status` 计算。
5. **默认值为 `true`**：桌面未注入读取端口时保持既有行为，避免老客户端回归；生产组合根必须注入真实读取器。

## 修复

- `InterviewApplication` 新增 `setProfileReady`；`open()` 在「已有消息」判断之后增加 `if (!hasHandoff && !this.profileReady) return { snapshot }`。
- worker 线协议 `interview-context` 增加必填 `profileReady`，`host.ts` 只给演练和辅助设置，制作分身不设置。
- `AgentService` 新增 `isInterviewProfileReady` 端口，下发到 `interview-context`。
- 桌面组合根注入真实读取器：`status === "completed" || status === "skipped"` 视为就绪。
- 给 `interview.rehearsal` 补上缺失的 `openingPrompt`：引导完成后的自动开场现在带一条明确的 user 指令，要求先读画像再问第一个岗位相关问题，画像不存在时直接问目标岗位，不再只发一条空 `messages` 的请求。
- 测试：新增「未就绪时打开不产生 Turn」「未就绪时用户消息仍正常回复」「桌面正确下发 profileReady=false」「演练首次开场携带明确提示且不写 transcript」。

## 曾考虑的替代方案

- **只靠 `resolveModelIfReady()` 是否下发配置判断**：舍弃。`ensureConfigured` 按 fingerprint 幂等，引导重开后旧配置仍在 Agent 进程里，`hasChatEndpoint()` 依旧为真，会误判成就绪。
- **让 Agent 自己去 `stat` 画像文件**：舍弃。`profileContext` 明确不做文件读写，而且文件存在与引导状态不是一回事（跳过引导时没有画像但状态是完成）。
- **用 seed 是否为空判断**：舍弃。`skip()` 状态的 seed 为空但引导已走完，会误挡；引导只填了目标岗位时 seed 非空但画像可能还没落盘。
- **取消自动开场**：舍弃。用户要求的是「引导完成后才自动发起一个请求」，不是永远不自动开场。
- **只给演练 Agent 补 `openingPrompt`**：舍弃。那会让引导未完成时照样发请求，正是这次要修的问题；prompt 解决的是请求内容，不是请求时机。

## 后果与防回退

- 演练/辅助的开场现在是显式动作（2026-12-04 后）：`beginSession()` 仍受「模型端点可用 + 画像就绪」两个门禁；交接任务绕过第二个门禁。
- 新增从桌面到 Agent 的领域事实时走 `interview-context`，不要在 renderer 推断引导状态。
- `profileReady` 默认 `true` 只为兼容未注入端口的老调用方；生产组合根漏注入会让门禁失效，组合根改动时要检查这条注入链。
- 制作分身打开的自动开场不得被 `profileReady` 门禁挡住，否则引导阶段的 AI 首问会消失。

## 验证

- `apps/agent/test/interview/application.test.ts`：未就绪时 `open()` 无 Turn、无消息；未就绪时 `sendText()` 仍产生一次 `source: reply` 的 Turn；既有就绪开场、交接开场、无端点开场用例保持通过。
- `apps/desktop/test/agentService.test.ts`：断言 `interview-context` 下发 `profileReady: false`。
- 全量 `pnpm verify` 与 `pnpm notes:check` 结果见提交记录。

## 风险

- 引导「跳过」状态被视为就绪，此时没有画像文件，自动开场仍可能读不到画像；这是既有 skip 语义，本轮不改，后续若要区分需引入独立的就绪等级。
- 引导完成后的自动开场会主动问第一个岗位相关问题；如果产品上希望面试官不主动提问，需要同时调整 `INTERVIEW_REHEARSAL_OPENING_PROMPT` 与 `open()` 的自动开场门禁，不能只改其中一处。
- `profileReady` 是每次打开会话时重新计算并下发的；引导状态在面板打开期间变化不会自动刷新，需要重新打开面板。
