# Note：清理无引用导出并合并重复的聊天 profile

状态：已实施

2026-11-29 对全仓 TS/TSX 做了一次重复与死代码扫描（1074 个文件，归一化注释与空白后比对文件、代码块与导出引用，候选再全仓 grep 并查 Note 复核）。本 Note 记录该轮清理的范围与边界。

## 问题

AI 生成的仓库里积累了两类结构性问题：

1. 无调用方的导出：26 个导出在全仓代码中只出现在定义处，其中既有真正的遗留 helper，也有公共契约常量和 Phase 0 骨架端口，不能一刀切删除。
2. 半完成的模块移动：`apps/agent/src/bots/general/profile.ts` 与 `apps/agent/src/conversation/profiles/registry.ts` 逐字节相同（各 30 行，含 `ChatProfile`、`CHAT_PROFILES`、`ChatProfileId`），且两边都有生产代码与测试在引用。`docs/notes/proposed/architecture/2026-11-20-bot-registry-refactoring.md` 提案"移动"该目录，实际执行成了复制，旧文件被留下。提示词或工具白名单改一份、另一份不会跟随。

## 涉及范围

- 删除无引用导出：
  - `apps/agent/src/core/tool/ids.ts`（4 个工具 ID；同文件另 3 个仍在用的 ID 保留）
  - `apps/agent/src/core/context/tokenEstimate.ts`
  - `apps/agent/src/core/session/contracts.ts`
  - `apps/cli/src/remote/host/hostAccessKey.ts`
  - `packages/ui/src/tool-presentation/value.ts`
  - `packages/ui/src/components/tool-call/toolCallPresentation.ts`（2 个上限常量、2 个格式化函数）
- 合并 profile：
  - 删除 `apps/agent/src/conversation/profiles/registry.ts`
  - `apps/agent/src/conversation/agent.ts`、`apps/agent/src/conversation/application.ts`：引用改指 `../bots/general/profile`
  - `apps/agent/test/conversation/{botSelection,sessionRuntimeIntegration,stepBinding,teamHandoff}.test.ts`：引用改指 `../../src/bots/general/profile`
- 未改动的相邻发现：
  - `packages/ui/src/components/panels/message-actions/`
  - `apps/agent/src/interview/**`
  - `apps/mobile/src/core/**`、`apps/mobile/src/state/viewState.ts`
  - `packages/shared/src/schema/session/item.ts`、`packages/shared/src/tts/contracts.ts`
  - `packages/ui/src/app/conversationView.ts`

## 决定

1. 删除 12 个经全仓复核确认无任何引用的导出。判断标准是"符号名在整个仓库只出现于自身定义"，并排除文档提及造成的假阳性。
2. profile 以 `apps/agent/src/bots/general/profile.ts` 为唯一来源，删除逐字节重复的 `conversation/profiles/registry.ts`，6 处引用全部改为直接导入该路径；不留转发 shim，避免出现第二条可再次分叉的路径。
3. 明确保留的类别：
   - 公共入口导出：`conversationOfFrame`、`sequenceOf`（`@answra/ui/conversation-view`）、`SessionItemKind`（shared schema）、`TTS_CONTRACT_VERSION` 与 `isTtsStrategyId`（shared TTS 契约）。它们虽无内部调用，但属于对外 API，删除是破坏性变更。
   - Phase 0 骨架：`ControllerRuntime`、`ControllerRuntimeDependencies`、`Clock`、`HostSummaryStore`、`INITIAL_APP_VIEW_STATE`，AGENTS.md 明确移动端首版只落端口与占位。
   - 在途改动：`InterviewCoachInput`、`InterviewIntakeInput` 所在的面试域有并发未提交改动，本轮不碰。
   - 待判断的持久化 helper：`parseStoredMessage`、`mergeDraftMessage` 可能服务于恢复流程，本轮保留，等恢复链路确认后再定。
4. 不删除 `packages/ui/src/components/panels/message-actions/`：多份既有 Note 已确认它是带表情选择器的在做变体，且 `tokens:check` 对其显式白名单；它被隔离是刻意决定，不是死代码。

## 移除内容

- `core/tool/ids.ts`：4 个无调用方的工具 ID 常量。
- `tokenEstimate.ts` 的 `estimateMessagesTokens`、`session/contracts.ts` 的 `StepProjection`。
- `hostAccessKey.ts` 的 `formatCreatedHostAccessKey`、`value.ts` 的 `booleanField`。
- `toolCallPresentation.ts` 的 `MAX_TOOL_STREAM_CHARS`、`MAX_TOOL_PREVIEW_LINES`、`formatExitCode`、`sessionStatusLabel`。
- `conversation/profiles/registry.ts`：与 `bots/general/profile.ts` 逐字节重复的整个模块，连同 6 处引用改指唯一来源。

## 重新引入条件

- 只有当某符号重新出现真实调用方，或成为新公共入口的一部分时，才重新引入对应导出；不得因为"以后可能用"就先声明。
- `conversation/profiles/registry.ts` 不得重建；若确实需要旧路径，先说明为什么不能直接导入 `bots/general/profile`，并同步更新 `2026-11-20-bot-registry-refactoring.md` 的完成状态。
- `core/tool/ids.ts` 保留的 3 个 ID 仍被使用；新增工具 ID 只在有消费方时加入。
- `panels/message-actions/` 与 Phase 0 端口不属于本 Note 的移除范围，重新引入条件见对应既有 Note，不适用本 Note。

## 曾考虑的替代方案

- **把 26 个无引用导出全部删除**：舍弃。其中 9 个是公共契约或 Phase 0 骨架端口，2 个处在面试域的在途改动中，3 个用途未定；全删会把"清理"变成破坏性 API 变更。
- **保留 `conversation/profiles/registry.ts` 作为 re-export shim**：舍弃。虽然能消除重复定义，但会留下第二条导入路径，未来仍可能再次各自演进；本轮 repo 内 6 个引用点全部可控，直接改指更干净。
- **顺手删除 `panels/message-actions/` 变体**：舍弃。`2026-10-19-chat-parts-token-unification.md`、`2026-10-28-ui-token-contract-first-pass.md`、`2026-10-28-design-token-governance.md` 均明确不删，删除会丢掉表情选择器等能力并推翻既有决定。
- **本轮同时收编 `toolCallPresentation.ts` 与 `tool-presentation/value.ts` 的重叠 helper**：舍弃。两者各有调用方且行为已分叉（前者 `formatToolValue` 不截断，后者按 `TOOL_JSON_MAX_CHARS` 截断），合并属于行为变化，应单独评估，不在机械清理范围内。

## 后果与防回退

- 聊天 profile 的 system prompt 与工具白名单现在只有一处定义；新增或修改 profile 必须改 `bots/general/profile.ts`。
- 不要恢复 `conversation/profiles/registry.ts`；若未来有消费方需要旧路径，应显式说明为什么不能直接用 `bots/general/profile`。
- `Bot 注册中心架构重构` Note 仍处提案状态，但目录迁移已完成：`conversation/agent.ts` 与 `conversation/bots/{create,general}.ts` 已在[修复 Bot 装配层丢弃宿主注入的 profile](../../implemented/bug-fix/2026-12-02-browser-profile-dropped-in-bot-registry.md) 中删除；本 Note 只负责 profile 与死导出的收敛。
- `panels/message-actions/` 继续保持隔离；扫描脚本放在临时目录，不进仓库。后续再跑同类扫描时应先排除该目录与 Phase 0 端口，避免重复误报。

## 验证

- `pnpm verify`：lint、notes hint、全包 typecheck、db:check、全部单测、profiles、架构检查、tokens 全通过。
- `pnpm notes:check` 严格模式通过。
- 扫描复核：26 个候选逐项全仓 grep；重复 profile 的两份文件逐字节比对；`panels/message-actions/` 的保留决定查到 4 份既有 Note。
