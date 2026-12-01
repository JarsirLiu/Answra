# Note：删除重复的 coding Bot 定义，只保留 `bots/coding`

状态：已实施

## 问题

`2026-11-20-bot-registry-refactoring.md` 计划把 coding Bot 从 `coding/` 移到 `bots/coding/`，实际执行成了复制：`apps/agent/src/coding/{agent,bot,policy}.ts` 与 `apps/agent/src/bots/coding/{agent,bot,policy}.ts` 同时存在，内容除 import 路径、函数名和注释外逐行相同。

生产代码只走 `bots/coding`（`composition.ts` 与 `coding/host.ts` 都从这里导入），`coding/*` 的三份只剩测试在引用。两份定义各自可编译、测试也都通过，因此不会立刻报错；但改 prompt、工具授权或 skill 索引时只改一份，另一份会静默漂移，测试还可能继续用旧定义通过。

2026-12-01 移除 skill 白名单后，两份 `CODING_POLICY` 已完全一致，不再有任何差异可供辨认，重复定义只剩维护风险。

## 涉及范围

- 代码/模块：
  - 删除 `apps/agent/src/coding/agent.ts`、`apps/agent/src/coding/bot.ts`、`apps/agent/src/coding/policy.ts`
  - `apps/agent/src/coding/application.ts`、`apps/agent/src/coding/stepBinding.ts`：`CodingAgentInput` / `CodingBot` 改为从 `../bots/coding/*` 导入
  - `apps/agent/src/index.ts`：目录分层注释改为「`bots/` 持有 Bot 定义，`coding/` 只放会话用例与宿主装配」
- 测试：
  - `apps/agent/test/coding/agent.test.ts`、`apps/agent/test/coding/application.test.ts`
  - `apps/agent/test/core/skill/skillIndexIntegration.test.ts`
  - `apps/agent/test/core/skill/toolGuidance.test.ts`：原先分别引用两份 policy 做比对，合并后只引用一份
- UI/进程/协议/持久化表面：无变化，只是内部模块收敛
- 相关 Note：[Bot 注册中心架构重构](../../proposed/architecture/2026-11-20-bot-registry-refactoring.md)、[清理无引用导出并合并重复的聊天 profile](../../implemented/simplification/2026-11-29-dead-export-cleanup-and-profile-unification.md)

## 决定

- coding Bot 的身份、Agent 定义、prompt/policy 与工厂只保留在 `apps/agent/src/bots/coding/`；`coding/` 只保留 `application.ts`、`host.ts`、`context.ts`、`stepBinding.ts` 这些会话用例与宿主装配。
- 不留 re-export shim：删除旧路径后所有引用直接改指 `bots/coding`，避免再出现第二条可再次分叉的导入路径。
- 沿用既有命名约定：模块内导出 `createAgentDefinition`，在 `composition.ts` 边界再别名为 `createCodingAgentDefinition`；测试同样在导入处别名，不改模块导出名。

## 移除内容

- `apps/agent/src/coding/agent.ts`：`CODING_AGENT_ID`、`CODING_IDENTITY`、`CODING_DISCOVERY`、`CodingAgentInput`、`createCodingAgentDefinition` 的重复定义。
- `apps/agent/src/coding/bot.ts`：`CodingBot` 与 `createCodingBot` 的重复定义。
- `apps/agent/src/coding/policy.ts`：`CodingPolicy` 与 `CODING_POLICY` 的重复定义。

## 重新引入条件

- `coding/{agent,bot,policy}.ts` 不得重建。若确实需要从 `coding/` 暴露这些符号，先说明为什么不能直接导入 `bots/coding/*`。
- 新增 coding 相关的 prompt、工具授权或 Bot 装配，只改 `apps/agent/src/bots/coding/`；测试直接引用该路径，不再复制一份。

## 曾考虑的替代方案

- **保留 `coding/*` 作为 `bots/coding/*` 的 re-export shim**：舍弃。能消除重复定义，但会留下第二条导入路径，未来仍可能再次各自演进；仓库内引用点只有 6 处，直接改指更干净。
- **反向合并：把 Bot 定义留在 `coding/`，删除 `bots/coding/`**：舍弃。`bots/` 是 `2026-11-20` 提案确定的统一注册中心，`composition.ts`、`coding/host.ts` 和桌面侧都已指向 `bots/coding`；反向移动会再次扩大改动面，且与 `bots/general` 的结构不一致。
- **顺手合并 `conversation/agent.ts` 与 `bots/general/agent.ts`、`conversation/bots/create.ts` 与 `bots/general/bot.ts`**：舍弃。它们仍有生产代码引用（`conversation/application.ts`、`conversation/bots/index.ts`），不是纯测试残留，需要单独判断适配层是否还有存在价值；不在本轮机械清理范围内。

## 后果与防回退

- coding Bot 的 prompt、工具授权、身份与工厂现在只有一处定义；新增或修改必须改 `apps/agent/src/bots/coding/`。
- `apps/agent/src/coding/` 不再定义 Bot；若在此目录看到 `createCodingBot`、`CODING_POLICY` 或 `CODING_AGENT_ID` 的新定义，说明重复又被引入。
- `2026-11-20-bot-registry-refactoring.md` 的 coding 部分至此完成；`conversation/agent.ts` 与 `bots/general/agent.ts` 的重复仍未处理，不能把本 Note 当作该提案整体完成的证据。

## 验证

- `pnpm --filter @answra/agent typecheck`：通过。
- `pnpm --filter @answra/agent exec vitest run test/coding test/core/skill test/core/instruction`：13 个文件、80 项通过，覆盖 coding Agent 定义、单 Bot 会话用例、skill 索引与 AGENTS.md 注入。
- `pnpm verify`：lint、全包 typecheck、db:check、全部单测、profiles、架构检查、tokens 全通过。
