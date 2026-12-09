# Note：单次工具输出的统一字节预算

状态：已实施

## 问题

### 1. 每个工具两套互不相干的数字

工具 `metadata` 同时声明 `maxOutputBytes`（超过即失败）和 `resultBudget`（超过即截断），两套数字经常不一致：

| 工具 | 旧 `maxOutputBytes` | 旧 `resultBudget` | 工具内部另一套上限 |
| --- | ---: | ---: | --- |
| `workspace.read` | 256 KB | 256 KB chars | 25,000 token / 2,000 行 |
| `workspace.grep` | 原始输出 20 KB | 20 KB chars + bytes | 单行 500 chars |
| `workspace.glob` | 原始输出 20 KB | 20 KB chars + bytes | 匹配条数 |
| `workspace.edit` | 20 KB | 20 KB chars | — |
| `workspace.run-command` | 256 KB | 20 KB chars + bytes | 输入 `maxOutputLength` 100,000 chars |
| `web.search` / `web.fetch` | 字符数 × 4 + 包装 | 24,000 / 20,000 chars | 抓取字符数 |
| MCP | 64 KB | 32,000 chars + bytes | — |
| `browser.js` | 256 KB | 42,000 chars | — |

后果：

- `read` 的 256 KB 预算永远轮不到，工具自己在 25k token 就截断了；`ReadOutputTooLargeError` 与 `resultBudget` 是两套互不知情的保护。
- 同一个“输出太大”在 read 是“换 offset 再读”，在 grep 是“静默截断”，在 runCommand 是“截断并给退出码”，模型无法形成统一预期。
- 没有任何上界从 `ResolvedContextBudget` 派生。

### 2. 单条结果的上界不能只看单条

`MAX_TOOL_STEPS = 20`。如果单条结果上限是 50 KiB，20 条就是 1,000 KiB，约 256k token（英文）或 341k token（中文最坏），已经超过 `inputLimit = 216,000`。也就是说“统一 50 KiB”本身不构成稳健上界。

### 3. 写入点不止一处

新结果由 `executeToolCall` 的逐工具预算处理，旧条目和 SDK 自行结算的 `tool-result` 走 `TOOL_OUTPUT_FALLBACK_MAX_CHARS = 50,000` 的第二套字符上限。同一份“模型可见文本”有两个生产者、两个数字。

### 证据

真实会话 `43d45def-895c-4a15-8320-26b483fda3a8` 中，seq 480/481 的工具结果分别为 1,299,410 / 1,879,891 chars；provider 报 `prompt has 1244745 tokens`。根因与上一轮修复见 [工具输出预算与过期 measuredTokens](../bug-fix/2026-12-08-tool-output-budget-and-stale-measured-tokens.md)。

## 参考：Codex 的做法

对 `D:\apps\codex`（Rust 实现）的实际代码核对结果：

| 维度 | Codex 做法 | 位置 |
| --- | --- | --- |
| 截断位置 | 工具结果写入 history 时统一处理，不在各工具内部 | `core/src/context_manager/history.rs` `record_item_with_metadata` |
| 策略来源 | 模型元数据 `truncation_policy`，默认 10,000 bytes | `protocol/src/openai_models.rs:1237` |
| 序列化余量 | `with_serialization_allowance` = ×1.2 | `utils/output-truncation/src/lib.rs` |
| 截断形态 | 头尾各半，中间插 `…N chars truncated…`；另加 header 记录原始 token 数与总行数 | `utils/string/src/truncate.rs` |
| 是否落盘 | 不落盘，不生成文件指针 | 同上 |

本决定采用 Codex 的**形态**（写入点单次截断、头尾各半、不落盘），只调整数值与落点以适配我们以 `read` 为主的工具组合。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/core/tool/outputBound.ts`（新增）：唯一字节上界、头尾截断纯函数、硬捕获上限。
  - `apps/agent/src/core/tool/executor/executeToolCall.ts`：`formatModelContent` 之后应用唯一上界；不读取任何逐工具预算。
  - `apps/agent/src/core/tool/executor/resultBudget.ts`（删除）与其测试（删除）。
  - `apps/agent/src/core/tool/contracts.ts`：删除 `ToolResultBudget`、`ToolResultBudgetStrategy`、`resultBudget`、`maxOutputBytes`、`ToolSuccess.truncated`、`unsupported-budget`。
  - `apps/agent/src/core/tool/{builtin/*,mcp/entry.ts}`、`apps/agent/src/browser/tools/createBrowserJsTool.ts`、`apps/agent/src/interview/tools/profileReviewTool.ts`：移除逐工具预算声明，保留语义上限。
  - `apps/agent/src/core/tool/builtin/read/output.ts`、`tool.ts`：分页改用同一字节预算，返回续读 `offset`；删除 `READ_MAX_OUTPUT_TOKENS`、`ReadOutputTooLargeError` 与 token 估算。
  - `apps/agent/src/core/transcript/toolOutputText.ts`：旧条目 / SDK 结算结果复用同一 `boundToolOutput`。
- UI/进程/协议/持久化表面：
  - 模型可见文本改变（统一标记）；结构化 `output` 原样保留。
  - 不新增 schema 字段、不新增 IPC、不新增用户配置、不落盘、不改 transcript。
- 不在本决定范围：
  - 压缩触发点、压缩请求预算、provider 超限后的恢复阶梯，单独记录在 [上下文压缩与超限恢复的现状](./2026-12-08-context-overflow-and-compaction-failures.md)。
- 相关 Note：
  - [工具输出预算与过期 measuredTokens](../bug-fix/2026-12-08-tool-output-budget-and-stale-measured-tokens.md)
  - [256k 上下文预算与旧工具结果清理](2026-11-13-context-budget-and-tool-result-clearing.md)
  - [旧工具结果清理结果跨轮保留](2026-11-16-sticky-tool-result-pruning.md)

## 决定

### 0. 两条硬规则

1. **模型可见预算只有一个上界，落在“单次工具结果”这一层。** 不做 per-step 聚合，不做逐工具差异。
2. **截断只发生在写入点一次。** 旧条目和 SDK 结算结果复用同一函数，不维护第二份数字。

### 1. 唯一字节上界

`apps/agent/src/core/tool/outputBound.ts`：

```ts
/** 单次工具结果的模型可见字节上限；所有工具共用，不接受逐工具覆盖。 */
export const TOOL_OUTPUT_MAX_BYTES = 16 * 1024;

/** 执行器保护内存的硬上限；超过直接失败，不截断、不进入模型。 */
export const TOOL_OUTPUT_CAPTURE_BYTES = 16 * 1024 * 1024;

/** 超过上限时保留头尾各半并插入省略标记；标记本身计入上限。 */
export function boundToolOutput(text: string): string;
```

数字依据：

| 常量 | 值 | 依据 |
| --- | ---: | --- |
| `TOOL_OUTPUT_MAX_BYTES` | 16 KiB | 中文最坏 3 字节/字 → 约 5,462 token；Conversation/面试仍按 `MAX_TOOL_STEPS = 20` 计算时，工具结果部分最多 109k token，低于 `inputLimit = 216,000`；助理文本、系统提示与历史另计 |
| `TOOL_OUTPUT_CAPTURE_BYTES` | 16 MiB | 高于 `runCommand` 现有 10 MB 缓冲；只做内存硬保护，正常输出不会触发 |
| 头尾比例 | 50% / 50% | 长日志的错误在尾部；与 Codex 一致 |
| 回退上限 | 同 `TOOL_OUTPUT_MAX_BYTES` | 旧条目和 SDK 结果不再维护第二个数字 |

与 Codex（10,000 bytes）相比取 16 KiB，是因为我们以 `read` 为主要读取工具，需要一页能容纳约 400–600 行；与 50 KiB 相比减半以上，是因为按 20 步上限计算，50 KiB 会重新越过 `inputLimit`。

上述 20 步聚合上界只适用于仍安装工具步额度的领域。2026-12-09 起 Coding Agent 取消工具步数上限（见 [Coding Agent 取消工具步数硬上限](../bug-fix/2026-12-09-coding-agent-unbounded-tool-steps.md)），Coding 的上下文上界由每个 Step 的压缩与 `inputLimit` 保证；单条结果仍受本 Note 的 16 KiB 唯一上界约束。

**截断算法**：

- 文本 ≤ 上限：原样返回。
- 超过上限：按 UTF-8 字符边界取头部 50% 字节和尾部 50% 字节，中间插入：
  ```text
  …[输出过长，已省略中间部分：原始 56,789 行 / 217,088 字节]…
  ```
- 结果（含标记）保证 ≤ `TOOL_OUTPUT_MAX_BYTES`。
- 不做行数上限：字节上限已经约束 token，行数上限只会制造第二套单位。
- 不落盘：完整输出不保留，模型需要更多内容时用更精确的范围重新读取；尾部保留保证命令错误和退出码仍在。

**硬失败**：`formatModelContent` 结果超过 `TOOL_OUTPUT_CAPTURE_BYTES` 时返回 `output-too-large`，不截断、不进入模型。这是工具实现错误的信号，不是正常输出路径。

### 2. 删除逐工具预算

- `ToolMetadata` 不再有预算字段；`defineTool` 不接受预算；`executeToolCall` 是唯一应用点。
- 保留工具的**语义上限**，它们表达工具能力，不是模型预算：
  - `read`：一页按同一字节预算选取连续行，返回续读 `offset`；整文件扫描上限仍为 16 MiB，超过才失败。
  - `grep` / `glob`：保留匹配条数、单行 500 chars 与 ripgrep 原始捕获上限。
  - `runCommand`：保留 `maxOutputLength` 输入上限与 10 MB 进程缓冲。
  - `web.search` / `web.fetch`：保留抓取字符参数与单条摘要上限。
  - `skill`：保留 `SKILL_CONTENT_MAX_CHARS` 正文上限。
  - `mcp`：删除 64 KB / 32k 的模型上限，统一走执行器预算；传输层已有的消息上限不变。
- 旧条目和 SDK 结算结果：`boundedToolOutputText()` 改用 `boundToolOutput()`。

### 3. 数据流与所有权

```text
handler output
  → formatModelContent
  → boundToolOutput（唯一字节上界；硬捕获保护）
  → modelContent ──→ tool-execution-finished ──→ transcript item
  → output（结构化，供 UI；不进入模型投影）
                         │
                         ├─ 投影/估算/摘要只消费 modelContent
                         └─ 旧条目没有 modelContent 时按同一函数回退
```

| 事实 | 所有者 |
| --- | --- |
| 单次结果上限、截断标记 | `core/tool/outputBound.ts` + `executeToolCall` |
| 工具语义分页（`read` 的 offset） | `core/tool/builtin/read/` |
| 持久化字段 | `core/transcript`（不变） |
| UI 展示裁剪 | `packages/ui`（不变） |

### 4. 明确不做

- **不做 per-step 聚合预算。** 结果会依赖调用顺序。
- **不做落盘 / 文件指针。** 会引入目录注入、保留清理、schema 字段和路径泄露；头尾截断已保留错误尾部。
- **不做行数上限。** 单一字节单位已经足够。
- **不重做原始 `output` 的持久化。**
- **不新增用户配置项。**

## 模块边界

- `core/tool/outputBound.ts`：纯函数 + 常量；不读文件、不读 store、不依赖 `core/context`。UTF-8 前缀裁剪也在这里，`read` 单页复用同一实现。
- `core/tool/executor/executeToolCall.ts`：唯一应用点；不再出现任何逐工具字符/字节比较。
- `core/transcript/toolOutputText.ts`：只调用 `boundToolOutput`，不复制截断算法。
- `core/tool/builtin/read/`：只负责“读哪一页”，不定义模型总预算。

## 曾考虑的替代方案

- **保留 50 KiB（opencode 口径）：** 舍弃。20 步工具结果的中文最坏合计 341k token，仍会越过 `inputLimit`；它解决了“单条无界”，没有解决“单回合无界”。
- **采用 Codex 的 10,000 bytes：** 不采用其数值而采用其形态。`read` 一页只剩约 300 行，交互成本偏高；16 KiB 在同样稳健性下更符合以 `read` 为主的工具组合。
- **落盘 + 文件指针：** 舍弃。需要宿主目录注入、保留清理、可选 `outputPath` 字段和远程路径语义；头尾截断已经保留长日志的错误尾部，性价比不足。
- **per-step 聚合预算：** 舍弃。先执行的工具吃满预算，后执行的拿不到结果，模型无法预知。
- **保留逐工具 `resultBudget`：** 舍弃。碎片化本身就是缺陷源；继续保留只会让下一个工具再加一套数字。
- **按行数截断：** 舍弃。行数与 token 不成比例，单行超长文件依然会越界；字节是唯一稳定单位。

## 后果与防回退

- **模型可见文本统一。** 所有工具结果都带同一种省略标记，模型只需理解一套语义。
- **一页变小。** `read` 约 400–600 行，大文件需要更多次 `offset` 读取；换来的是单回合可计算的上界。
- **中间内容丢失。** 长日志中段不可见；标记给出原始行数与字节数，模型可以按需重新读取，错误尾部保留。
- **旧条目被截到 16 KiB。** 修复前写入的超大输出无法恢复完整内容；这是不做数据迁移的有意代价。
- **防回退约束：**
  - `ToolMetadata` 不再有预算字段，新增工具无法再声明第二套数字。
  - `executeToolCall` 是唯一应用点；`toolSet` 的 `toModelOutput` 只接受 `ModelToolExecution`，绕过执行器会抛 `ToolExecutionContractError`。
  - 旧条目与 SDK 结果必须调用 `boundedToolOutputText`，不得复制截断算法。
  - `outputBound.test.ts` 锁住字节上限、UTF-8 边界、头尾保留与确定性。
  - `builtinTools.test.ts` 锁住“大于 256 KiB 的文本文件必须分页而不是失败”。

## 验证

- `pnpm --filter @answra/agent typecheck`：通过。
- `apps/agent` 全量测试：152 个文件、1,206 个用例通过。
- 新增/更新用例：
  - `test/core/tool/outputBound.test.ts`：预算内原样、恰好等于上限、头尾保留、标记计入上限、CJK 边界无替换符、多字节尾部不被截断、确定性。
  - `test/core/tool/executeToolCall.test.ts`：唯一应用点、超限截断、CJK 安全、16 MiB 捕获硬失败、结构化 output 不参与判定。
  - `test/core/tool/readOutput.test.ts` + `read.test.ts` + `builtinTools.test.ts`：按字节分页、续读 offset 连续、单行超长行内截断、CJK 单行截断无替换符、大于 256 KiB 文件不再失败。
  - `test/core/transcript/toolOutputText.test.ts` + `projection.test.ts` + `sessionItemDrafts.test.ts`：旧条目与 SDK 结算结果走同一函数。
- `pnpm verify`：全包 lint、typecheck、db:check、vitest、Note 提示、架构守护与 tokens 检查通过。
- 未完成：真实 provider 长会话下的 CLI/desktop 实机复核（大文件读取、长命令、20 步工具回合）。这一步不改变实现，但发布前应补做，并记录实际模型可见字节数。

## 风险

- **16 MiB 扫描上限。** 超过时 `read` 失败而不是截断；需要根据实机输出调整时只改一个常量。
- **16 KiB 是按 256k 窗口校准的静态值。** `inputLimit` 会随模型窗口等比缩小（见 `core/context/budget.ts`）；在 32k 窗口下，20 步全为 CJK 工具结果的 109k token 仍可能越过输入上限。本决定只保证“单次结果有界”，不负责小窗口下的累计压力；真实的累计恢复必须由压缩/恢复机制承担，不能把 16 KiB 当作全窗口安全证明。
- **结构化 `output` 不参与字节判定。** 预算只约束模型可见的 `modelContent`；`output` 保留给 UI。现有工具的语义上限仍会约束 `output`，但如果新增工具返回巨大结构化对象且投影很小，需要在该工具内自证有界。
- **页面包装预留是启发式。** `read` 用 1,024 字节预留续读提示与文档提醒；已知文档元数据远小于该值，但没有用硬断言闭合。若未来文档摘要把前缀撑大，执行器仍会用头尾截断兜底，不会越限，只是页面提示可能被截掉。
- **图片不受影响。** 图片走观察数据通道，不经过文本预算。
- **累计历史仍可能超限。** 本决定只保证单次工具结果有界；多回合累计后的压缩与恢复由另一份 Note 负责，本决定不能替代它。
