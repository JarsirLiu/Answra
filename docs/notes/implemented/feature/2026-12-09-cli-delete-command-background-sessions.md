# Note：`/delete` 与 `/sessions` 面板删除规则对齐

状态：已实施

## 问题

Phase 2 已把删除拆成两条路（后台/历史转发宿主，当前会话要求空闲），面板 `Ctrl+D` 也改成了 `ALWAYS_AVAILABLE`。但 `/delete <ID>` 仍是 `idleOnly("删除会话", "active")`：

- 活动会话在跑时，面板能删后台空闲会话，`/delete` 却先被命令 access 拦住，同一个能力出现两套规则。
- `PANEL_ACTION_ACCESS.deleteSession` 改为 `ALWAYS_AVAILABLE` 后，面板删除也不再经过压缩检查，而压缩附着在活动会话上；压缩期间删除当前会话会打断 `compact()`。

## 涉及范围

- `apps/cli/src/tui/commands/catalog.ts`：`/delete` access 与摘要文案。
- `apps/cli/src/tui/runController.ts`：当前会话删除路径补压缩守卫；运行中拒绝文案去掉面板专属的 `x`。
- 测试：`apps/cli/test/tui/commands/commands.test.ts`、`apps/cli/test/tui/runController.test.ts`。
- 表面：只改 CLI 命令 access 与控制器守卫；不改宿主 `deleteSession` 语义、远程协议与持久化。

## 决定

1. `/delete` 改 `ALWAYS_AVAILABLE`，摘要改为「删除后台或历史会话」。目标是否可删由控制器按会话判定，与面板共用同一条路径。
2. `TuiRunController.delete` 在判定目标是当前会话后检查 `compactionActive`，压缩中直接拒绝；后台/历史删除不检查，因为压缩只发生在活动会话上。
3. 运行中拒绝文案由「先按 x 停止再删除」改为「先停止再删除」——`x` 是面板快捷键，`/delete` 用户看不到。

## 影响表面

- 活动会话运行中也能用 `/delete <ID>` 删除后台或历史会话；当前会话仍要求空闲。
- 压缩进行中删除当前会话会被明确拒绝；后台删除不受压缩影响。
- 面板 `Ctrl+D` 与 `/delete` 共用同一套可删判定与拒绝文案。

## 曾考虑的替代方案

- **保留 `idleOnly`，让 `/delete` 继续只服务空闲场景：** 舍弃。用户无法只凭命令删除后台会话，且与面板行为矛盾。
- **在 `handleDelete` 里补压缩检查：** 舍弃。面板删除不走该 handler，会漏掉同一规则；守卫必须在控制器，唯一入口。
- **把压缩检查放进 `assertAccessAllowed`：** 舍弃。access 只看到一个全局 runtime，无法区分删除目标是不是活动会话。

## 后果与防回退

- `/delete` 的可用性不得再退回 `idleOnly`；运行中是否可删由目标会话决定。
- 压缩守卫只能放在控制器“目标是当前会话”的分支；后台删除不得被压缩状态阻断。
- 命令与面板必须共用 `TuiRunController.delete`，不得在 handler 里复制删除判定。

## 验证

- `apps/cli/test/tui/commands/commands.test.ts`：`/delete` 属于运行中仍可用的命令；`clear` 保持 `active` 范围的 `idleOnly`。
- `apps/cli/test/tui/runController.test.ts`：压缩中删除当前会话被拒绝且不调用宿主；压缩中删除后台会话照常转发 `deleteConversation`。
- 命令：`pnpm --filter @answra/cli typecheck`、`pnpm --filter @answra/cli test`、`pnpm verify`。
