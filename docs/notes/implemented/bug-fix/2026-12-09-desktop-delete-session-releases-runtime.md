# Note：桌面删除会话后释放领域运行时

状态：已实施

## 问题

桌面删除会话只删了持久化条目，agent worker 内的运行时状态没有释放：

- `host.ts` 的 `session-delete` 只调用 `catalog.delete`，`ConversationApplication` 与三个面试 `InterviewApplication` 的 `SessionRuntime`/`TokenMap`/`SessionRecoveryCoordinator` 全部残留。
- `interview-session-delete` 只多删了宿主自己的 `interviewRoles`，scheduler、恢复标记、朗读序号与交接状态仍在。
- 残留 scheduler 持有 `turns: TurnProjection[]`（含用户输入正文）与 `finishedTurns`（含 `errorText`）；同一 `conversationId` 删除后重建会复用旧投影，与重建条目的 `seq` 不一致。
- 删除入口直接捅 `catalog`，绕过了领域 Application，导致「删库」和「释放运行时」长期是两条不同的路径。

与 CLI 已修的 `2026-09-cli-delete-session-releases-runtime` 同类，但桌面 worker 当时没有配套的删除组合入口。

## 根因

- 删除是一个跨「持久化 + 领域运行时」的生命周期操作，组合根只做了持久化那一半。
- 领域的释放能力只存在于 `CodingApplication`，`ConversationApplication` / `InterviewApplication` 没有暴露。
- 两条删除命令各自拼步骤：通用删除只删库，面试删除只删角色登记；没有任何单点保证顺序或覆盖面。

## 涉及范围

- 代码/模块：
  - 新增 `apps/agent/src/sessionDeletion.ts`：删除顺序、scope/mode 路由与宿主残留清理的唯一组合点。
  - `apps/agent/src/conversation/application.ts`：新增 `releaseConversation`。
  - `apps/agent/src/interview/application.ts`：新增 `releaseConversation`。
  - `apps/agent/src/host.ts`：`session-delete` 与 `interview-session-delete` 收敛到同一个 `deleteSession`。
- 测试：`test/sessionDeletion.test.ts`、`test/worker/host.test.ts`、`test/conversation/sessionRuntimeIntegration.test.ts`、`test/interview/application.test.ts`。
- 表面：只改 agent worker 的删除语义。不改 Agent 事件、`SessionFrame`、远程协议或 SQLite schema；桌面 IPC 与 UI 不感知。

## 决定

### 1. 删除收敛到唯一组合入口

`createSessionDeletion({ catalog, resolve, onReleased })` 固定下面的顺序：

1. `catalog.getSession` 读持久化事实，并校验调用方预期（scope / mode）；
2. `catalog.delete`：`busy` 守卫必须先于取消，否则释放会绕过「当前回复尚未完成，不能删除会话」；
3. `resolve(summary).releaseConversation`：领域只丢自己持有的内存状态；
4. `onReleased`：清理宿主自有、不在 Application 内的会话级残留（面试角色、朗读序号、交接请求）。

顺序不能颠倒：先释放会取消活动 Turn，等于绕过 `catalog.delete` 的未完成守卫，并让取消产生的终态写入已删会话。

### 2. scope/mode 路由是纯函数

`resolveWorkerSessionReleaser` 只做映射：

- `conversation` → `ConversationApplication`；
- `interview` + `assist` / `intake` → 对应实例，其余按演练兼容旧记录；
- `coding` → `undefined`（由 CLI 宿主持有）；
- `answer` → `undefined`（没有持久化历史）。

面试一个 scope 三种模式，各自持有独立的 `SessionRuntime`；按持久化 `mode` 选错实例就释放不到真正的 scheduler。

### 3. 领域各自释放，不抽通用流程

`ConversationApplication.releaseConversation` 清 scheduler、令牌、恢复标记；`InterviewApplication.releaseConversation` 清 scheduler、恢复标记、`pendingHandoffs` 与 `handoffTurns`。两者残留本来就不同，硬抽成一个通用函数反而要猜领域状态。

`AnswerApplication` 不新增释放方法：它没有持久化历史，`catalog.getSession` 也读不到 answer 会话，删除路径永远不会选中它。

### 4. 两条命令都走同一个入口

- `session-delete`：通用删除，按持久化 scope 路由；
- `interview-session-delete`：携带 `expected { scope: "interview", mode: role }`，先校验持久化模式再删除。

`session-delete` 删除非持久化 ID、或删除当前 worker 不持有的 scope 时显式失败，不再静默只删库。

## 修复

- 新增 `createSessionDeletion` 与 `resolveWorkerSessionReleaser`，把「删库 → 释放领域 → 清宿主残留」固化成一个用例。
- `ConversationApplication` / `InterviewApplication` 增加 `releaseConversation`，与 `CodingApplication` 保持同一语义：只丢内存，不写 store。
- `host.ts` 的两条删除命令改为调用同一 `deleteSession`；`onReleased` 清理 `interviewRoles`、`ttsSequences`、`profileReviewRequests`。
- 面试删除的模式不匹配错误统一为「会话不存在或不属于当前 scope」。

## 曾考虑的替代方案

- **只给 `ConversationApplication` 加 `releaseConversation`，在 switch 里补一行：** 舍掉。只是补丁，面试删除仍不释放，宿主残留也没人清。
- **让领域 Application 注入会话历史目录并自己删除：** 舍掉。`ConversationSessionCatalog` 是历史/删除端口，领域运行时不应拥有删除事实；组合根已经同时持有目录与各领域，放在这里才不扩大依赖。
- **直接复用 CLI `CodingHost.deleteConversation` 的实现：** 舍掉。coding host 只有单领域，且当前不校验会话是否存在；强行统一会改变 CLI 已有语义与测试，收益只有两行。
- **先释放再删条目：** 舍掉。会绕过 `catalog.delete` 的未完成回复守卫，并给已删会话补写 aborted 记录（与 CLI Note 的结论一致）。
- **用空闲回收替代删除释放：** 舍掉。回收是「暂时不驻留」，删除是「移除身份」；删除后同 ID 重建必须从空投影开始，不能等下一次压力。

## 后果与防回退

- 删除任意会话后，该会话的 scheduler、transcript 正文副本、令牌、恢复标记与宿主级残留不再驻留。
- 删除顺序是契约：必须先 `catalog.delete`，再 `releaseConversation`；不得为了省一次调用把顺序颠倒。
- 面试必须按持久化 `mode` 选 Application；不要把三个模式合并到一个释放入口。
- `session-delete` 现在要求会话存在且 scope 被当前宿主支持；桌面 `sessionIpc` 仍保留「只允许 conversation 列表内会话」的 IPC 守卫。
- `answer` 与 `coding` 不在该 worker 的删除范围；将来若接入，只扩 `resolveWorkerSessionReleaser`，不复制删除流程。
- 释放失败时条目已删除，`onReleased` 仍在 `finally` 中执行，避免宿主残留继续累积。

## 验证

- `apps/agent/test/sessionDeletion.test.ts`：
  - 「deletes persisted rows before releasing the routed runtime」断言删除与释放的顺序；
  - 「passes the persisted summary to the resolver」断言路由拿到真实的 scope/mode；
  - 「maps worker scopes and interview modes to their own releasers」覆盖 conversation、面试三种模式与 coding/answer 的拒绝；
  - 「rejects a session whose persisted identity does not match the expectation」覆盖 scope/mode 不匹配时不删不释放；
  - 「rejects an unknown session before touching persistence」与「refuses a scope the host does not own before deleting」覆盖删除前拒绝；
  - 「clears host-owned residue even when the domain release fails」与「keeps host-owned residue when persistence deletion fails」覆盖 `finally` 与 busy 守卫。
- `apps/agent/test/worker/host.test.ts`：
  - 「deletes persisted rows before releasing the conversation runtime」；
  - 「refuses to delete a scope this worker does not host」；
  - 「lists and deletes interview sessions by persisted role only」保留模式守卫。
- `apps/agent/test/conversation/sessionRuntimeIntegration.test.ts`：「releases a conversation by aborting its active turn」证明释放会中止活动 Turn 并收口为 interrupted。
- `apps/agent/test/interview/application.test.ts`：「releases a conversation by aborting its active reply」证明面试释放同样中止活动回复。
- 命令：`pnpm --filter @answra/agent typecheck`、`pnpm --filter @answra/agent test`。
