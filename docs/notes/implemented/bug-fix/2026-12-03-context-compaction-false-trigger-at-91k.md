# Note：上下文压缩在 91k 误触发——全局比例校准把估算放大到 216k 以上

状态：已实施

## 问题

2026-12-03 的真实 CLI 会话（`e3482a02-d06a-46f9-9947-3b7055e1d5c8`，工作区 `D:\apps\sql_agent`）在状态栏显示 `ctx 91.0k/256k` 时触发了自动压缩。用户明确要求窗口就是 256k，因此“窗口设置太小”不是本次问题的解释。

时间线证明压缩发生在请求发出之前，不是 provider 报超限：

- 第一轮最后一步 provider 实报 input `91,050`；Turn 结束时 `finishReason: stop`，没有错误。
- 用户第二条消息 `08:56:58.484` 提交。
- 自动压缩 `08:56:58.592` 开始，间隔 108ms；`prepare` 在发送前完成压缩判定。
- 压缩后第一个请求实报 `51,663` input，正常成功，没有任何 `context_length_exceeded` / 413。

真正被拿去和 `compactAt = 216,000` 比较的，不是 91k，而是“本地估算 × 锚点比例”：

1. 第二轮请求包含第一轮 18 个工具结果（约 20 万字符），本地原始估算约 **8 万** token。
2. 乘上本轮锚点比例（同类请求实测约 **3.5 倍**）后约 **21 万–29 万**。
3. `>= 216,000`，压缩触发。
4. 而这份请求的真实大小只有约 **91k**。

即：窗口 256k 是对的，216k 触发点也是对的，**错的是用来和 216k 比较的那个数字**。

### 端点 usage 本身不稳定

为确认比例来源，直接对当前端点发最小请求读取 `usage.prompt_tokens`（`max_tokens: 1`）：

| 输入 | 字符数 | prompt_tokens |
| --- | ---: | ---: |
| `hi` | 2 | 4,387 |
| ASCII ×20 | 1,500 | 4,687 |
| ASCII ×40 | 3,000 | 4,987 |
| ASCII ×80 | 6,000 | 5,587 |
| 中文 ×15 | 435 | 11,120 |
| 中文 ×30 | 870 | 13,542 |
| 中文 ×60 | 1,740 | 15,287 |
| 中文 ×120 | 3,480 | 6,666 |

`hi` 两个字符报 4,387 token，说明端点很可能附加了隐藏 system prompt 或账号级缓存；中文 ×120 反而比 ×60 少，说明计数不是文本长度的单调函数，可能被路由到不同上游或缓存计法不同。**把这种字段当作稳定 tokenizer 比例，再乘到整份请求上，本身就不成立。**

## 涉及范围

- 代码/模块：
  - `apps/agent/src/core/context/tokenEstimate.ts`：`calibrateContextTokens` 的全局比例乘法。
  - `apps/agent/src/core/context/preparation.ts`：`prepare` 中 `estimate × anchor` 后交给 `compactor.prepare({ triggerTokens: budget.compactAt })`。
  - `apps/agent/src/core/context/usageAnchor.ts`：`stage` / `recordStepFinished` / `commit` 的锚点生命周期。
  - `apps/agent/src/core/transcript/contextState.ts`：`ContextUsageAnchor` 持久化形状。
  - `apps/agent/src/core/context/compaction/plan.ts`：`finalRequestTokens < triggerTokens` 的阈值判定。
- UI/进程/协议/持久化表面：
  - `packages/ui/src/app/contextCompaction.ts`：压缩文案；桌面与 CLI 共用。
  - `apps/cli/src/tui/app/App.tsx`、`apps/cli/src/tui/panels/StatusPanel.tsx`：压缩中提示与 `/status` 压缩行。
  - `ContextState` 存在 `sessions.state_json`，新增可选字段不需要 SQLite 迁移。
- 相关 Note：
  - [256k 上下文预算与旧工具结果清理](../../implemented/architecture/2026-11-13-context-budget-and-tool-result-clearing.md)：本提案修正其“第三阶段 usage 锚点”的比例校准做法，预算数值不变。
  - [上下文用量按单次请求计](./2026-11-24-context-usage-counts-request-not-step.md)：其“锚点取首个请求”的规则由本次“最近一次成功请求 + 前缀校验”取代，展示语义不变。

## 决定

### 1. 用“实报锚点 + 增量估算”替换全局比例乘法

删除 `calibrateContextTokens` 的“整份估算 × 比例”语义，改为：

- 锚点记录三件事：上一份成功请求的**实报 input token**、该请求覆盖的**模型消息数**、以及同一请求发送前的**原始估算**。
- 下一次 `prepare` 时，先按锚点消息数重算当前请求前缀（system、tools 与前 N 条消息）。前缀估算与锚点记录一致时，以锚点实报值作为基数，只对锚点之后新增的消息做字符估算：`finalRequestTokens = measured + tailEstimate`。
- 前缀不一致（消息被压缩/清理/裁剪、system 或 tools 变化、消息数变少）时，回退到 `rawEstimate + max(0, measured - anchorEstimate)`：固定偏移相当于锚点成立时那份请求的绝对差额，不再随 transcript 规模放大。
- 锚点取**最近一次成功请求**，Turn 成功收口时提交；provider 未报告 usage 时不覆盖已有锚点。

这与 opencode `SessionCompaction.estimatePrompt` 的结构一致：`measured` 来自 provider 实报，`estimated` 只覆盖锚点之后的增量。

### 2. 对不可信 usage 设结构闸门

- `inputTokens <= 0` 不提交锚点。
- 通用结构校验优先于数值猜测：前缀估算必须与锚点记录逐 token 相等才复用实报基数，否则不采用。
- 旧 `state_json` 锚点缺少消息边界时按失效处理，恢复即丢弃，不假设字段存在。

### 3. 压缩状态记录原因与三个数字

扩展 `ContextCompactionStatus`（`state_json` 内 JSON，可选字段，不需要迁移）：

- `reason: "threshold" | "provider-overflow" | "manual"`
- `estimatedTokens`（触发时的本地估算）
- `measuredTokens`（锚点实报；无锚点则为 `undefined`）
- `triggerTokens`（本次使用的 `compactAt`）

UI 在压缩中显示“上下文超限，正在压缩”或“本地估算 / 实报 / 阈值”，不再只显示上一次实报的 91k。

### 4. 窗口显式化，默认仍是 256k（后续变更）

- `LocalModelConfig` 增加可选 `contextWindow`，`/provider` 表单增加“上下文窗口”字段；未填时保持 256k 默认并在 UI 标注“未声明，按 256k”。
- 桌面云端 `context_window` 透传逻辑不变。
- 端点 `/models` 不返回上下文长度（已实测），因此不自动猜测；只允许用户显式设置或云端目录声明。
- 本次不改默认 256k 行为，该条留待独立变更；窗口始终取当前配置，不按模型名或端点自行放大。

### 5. 每一步都提交实报，判定不依赖 Turn 收口

- 状态行展示的是每次 provider 请求的实报；锚点如果只在 Turn 成功收口时提交，长 Turn 内的后续 step 读不到本 Turn 的实报，只能退回字符估算。
- `recordStepFinished` 现在每一步成功即写盘锚点（`commitLatest`），同一 Turn 的下一步 `prepare` 直接读到最新实报；Turn 结束时再提交一次，失败只丢弃未提交的待定值。
- `prepare` 的判定只读 usage 锚点：`finalRequestTokens = max(估算, 锚点实报 - 本轮清理节省量)`。
- 本轮清理过工具结果时不再整个丢弃下界，而是从实报里扣掉 `savedTokens`；展示用 `ContextUsage` 不参与判定，压缩后的 `source === "compaction"` 估算也不充作实报。
- 下界只修正“判定数字”，不改变窗口与阈值：仍是配置的 256k、216k。

明确不做：

- 不修改 256k / 216k / 172k / 40k 预算数值。
- 不把 provider 报错当作唯一触发条件；本地阈值继续保留。
- 不引入本地 tokenizer 依赖。
- 不按模型名、端点目录或“更大的窗口”调整上下文窗口。

## 根因

`calibrateContextTokens` 假设“实际/估算”是一个与请求内容无关的全局比例，并把它乘到整份请求估算上。

但锚点比例是在**本轮第一个请求**上测的：system prompt + 工具 schema + 一句用户消息，固定开销占绝对大头。把这个比例乘到包含大量工具结果的完整请求上，等于把固定开销的误差按 transcript 规模重复放大。本次原始估算约 8 万，比例约 2.6–3.6，得到 21 万–29 万，越过 216k；真实请求约 91k。

端点 usage 的固定偏移和跨请求不稳定（`hi` 报 4,387；中文 ×120 小于 ×60）进一步说明：这个比例不是可外推的 tokenizer 常数。

## 修复

1. `tokenEstimate.ts` 删除 `calibrateContextTokens` 的全局乘法，改为 `resolveContextTokenEstimate`：前缀一致时 `measured + tail`，失效时 `raw + 固定偏移`。
2. `usageAnchor.ts` 锚点形状改为 `{ inputTokens, estimatedTokens, coveredMessages, createdAt }`；`recordStepFinished` 记录每个 step 的实报并立即提交，同一 Turn 的下一步即可复用，Turn 成功收口时再确认。
3. `preparation.ts` 用锚点感知估算替换所有比例校准调用；压缩后重建路径仍用原始估算，下一次成功请求重新建立锚点。
4. `compactor.prepare` 的入参增加 `reason`、`estimatedTokens`、`measuredTokens`，写入 `ContextCompactionStatus`。
5. UI 展示压缩原因与估算/实报/阈值。
6. `sessionRecord.ts` / `restore.ts`：旧锚点缺 `coveredMessages` 时按失效丢弃，不需要 SQLite 迁移。
7. `preparation.ts` 用每步提交的锚点实报作为判定下界；清理工具结果时扣减本轮 `savedTokens`，不读取展示用 `ContextUsage`。

## 曾考虑的替代方案

- **保留比例校准，只加 clamp 或只对固定开销部分乘比例：** 舍弃。比例仍假设误差可按内容均匀分摊，而锚点是在固定开销主导的小请求上测的；端点 usage 又不稳定，clamp 只能把“28 万”压成另一个拍脑袋的数字。
- **引入本地 tokenizer（tiktoken / jina 等）：** 舍弃。无法确认这个中转端点实际使用的分词器，且实测存在隐藏固定开销和跨请求不一致；本地 tokenizer 仍会算错，还引入原生/WASM 依赖。实报锚点对同一端点天然更准。
- **只在 provider 报超限后压缩：** 舍弃。每次都要先失败一次，增加延迟和费用；opencode 也保留本地阈值 + overflow 兜底，而不是二选一。
- **只把阈值从 216k 调高（例如 240k）：** 舍弃。没有修正估算放大，只是把误触发点后移；真实请求仍可能远低于阈值，或反过来超过真实窗口。
- **按模型名或端点推断窗口：** 舍弃。窗口取当前配置（默认 256k），不按模型名、端点目录或请求是否成功自行放大。
- **只改窗口数值来消除这次压缩：** 舍弃。本次真实请求已超过 216k 触发点，问题在判定数字与展示数字口径不一致，不在 256k 配置本身。

## 后果与防回退

已实施的行为：

- `tokenEstimate.ts`：`resolveContextTokenEstimate` 用实报基数 + 增量；前缀失效时 `raw + 固定偏移`；`calibrateContextTokens` 已删除。
- `usageAnchor.ts` / `usageState.ts`：锚点记录每个 step 的 `{ inputTokens, estimatedTokens, coveredMessages }`，每一步成功即写盘（`commitLatest`），同一 Turn 的下一步直接复用；Turn 失败只丢弃未提交的待定值。
- `preparation.ts` / `trim.ts`：阈值、清理触发与硬上限裁剪统一使用锚点感知估算。
- `preparation.ts`：判定只读 usage 锚点；清理工具结果时扣减本轮 `savedTokens`。展示用 `ContextUsage` 不参与判定。
- `status.ts` / `lifecycle.ts` / `compactor.ts`：压缩状态写入 `reason`、`estimatedTokens`、`measuredTokens`、`triggerTokens`。
- CLI：压缩中展示原因与三个数字（`contextCompactionLabel`），`/status` 面板新增压缩行。

尚未实施：

- 第 4 项「上下文窗口显式配置」（`LocalModelConfig.contextWindow` 与 `/provider` 表单字段）留给后续变更，本次不改默认 256k 行为。

防回退约束：

- `prepare` 登记锚点时必须传**原始估算**（`estimateContextRequestTokens`）与最终消息数，不能传锚点估算值，否则前缀校验永远失败。
- 不得重新引入“整份估算 × 比例”的乘法；前缀一致性是复用实报值的唯一依据。
- 旧 `state_json` 锚点缺少 `coveredMessages` 时按失效处理，不能假设字段存在，也不需要 SQLite 迁移。
- 压缩成功后删除持久化锚点、由下一次成功请求重建，不得在压缩后继续沿用旧的实报基数。
- 不得把锚点提交重新收回 Turn 收口：长 Turn 内每一步都必须能读到上一步实报，否则判定会退回纯字符估算。
- 剪枝后不得直接丢弃实报下界，必须扣减本轮 `savedTokens` 后继续参与判定。
- 展示字段 `usage.usedTokens` 不得参与判定；判定只读 `usageAnchor`（实报 + 增量）。

风险与代价：

- 增量估算仍是字符级；单个超大工具结果可能被低估。保留 overflow 兜底和保守余量。
- 锚点在 system/tools/模型变化时失效，会有一轮回退到全量估算，可能偏保守。
- 端点 usage 若持续不稳定，锚点本身可能偏差；闸门只能降低概率，不能证明绝对准确。
- 浏览器截图在 `prepare` 之后追加，不计入本轮登记估算（约 2k 保守偏差，当前接受）。
- 窗口配置变化时，锚点的前缀校验会失效并回退一次全量估算；这属于预期的一轮保守，不是重复校准。

## 验证

- 自动化验证（本次实跑）：
  - `pnpm --filter @answra/agent exec vitest run test/core/context test/core/transcript/persistence/restore.test.ts`：13 个文件、137 个用例通过。
  - `preparation.test.ts` 43 个用例通过，新增“同一 Turn 的下一步复用上一步实报触发压缩”和“Turn 中止后保留已提交的 step 实报”两条回归。
  - 其中包含“实报 91k + 75k 旧工具结果不触发压缩”和“原始估算越过阈值但实报 + 增量未越过时不压缩”两条回归用例。
  - `tokenEstimate` 覆盖：实报基数 + 增量、前缀变化回退到固定偏移、system 变化失效、消息数变少失效、非法锚点不采用。
  - `plan` 覆盖阈值边界（215,999 不压、216,000 压）。
  - `pnpm --filter @answra/ui exec vitest run test/contextCompaction.test.ts test/contextUsage.test.ts`：6 个用例通过，覆盖压缩文案展示原因与三个数字。
  - `pnpm typecheck`（15 个包）、`pnpm db:check`、`pnpm test`、profiles/architecture/tokens 检查通过；biome 对本次 21 个改动文件通过。
- 待实机验证：
  - 用当前 CLI 恢复该会话，继续发消息，确认 `ctx` 约 91k 且不压缩。
  - 构造一个超过 216k 的多 step Turn，确认第二个及后续 step 在 `prepare` 时读取上一步实报并触发压缩，而不是等到 provider 报超限。
  - 确认剪枝后的 step 仍使用扣减 `savedTokens` 的下界，不再因为 `prunedCount > 0` 整个跳过。
