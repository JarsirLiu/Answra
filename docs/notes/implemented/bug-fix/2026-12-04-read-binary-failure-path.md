# Note：Read 二进制失败路径修正（先判二进制，再给可执行出路）

状态：已实施

## 问题

模型对任何文件都倾向先 `Read`。这本身是正确行为：大多数目标是纯文本，先读一次成本最低。缺陷在**失败路径**：大二进制文件（如 3.36 MB 的 `.opf`）会让模型连续做 2–3 次无效 `Read`，并得到互相矛盾、没有出路的错误。

修复前的完整链路：

1. 不带 `offset`/`limit` 时，`executeRead` 先做大小检查（`READ_FILE_MAX_BYTES = 256 KiB`），报 `文件 3360876 字节，超过单次读取上限 262144 字节`。模型据此推断"文件太大，分段就能读"。
2. 带 `limit` 时改走 `READ_SCAN_MAX_BYTES = 16 MiB`，读入全量字节，随后 `decodeEditableText` 的 `looksLikeBinary` 命中（`byte === 0` 直接返回 true，`.opf` 43% 是 NUL），抛 `Agent 仅支持 UTF-8/UTF-16 纯文本文件`。
3. 模型再换 `offset` 重试，命中同一个二进制错误。最终放弃或退回 shell 硬解。

问题不在"先 Read"，而在：二进制文件被先伪装成"太大"，且真正的二进制错误只说"我不支持"，不告诉模型这是什么、还能怎么继续。

## 涉及范围

- `apps/agent/src/core/tool/builtin/read/tool.ts`：大小检查与解码的判定顺序、二进制错误归一、工具描述。
- `apps/agent/src/core/tool/text/encoding.ts`：导出 `BINARY_TEXT_UNSUPPORTED_MESSAGE`、`BinaryTextUnsupportedError` 与头部嗅探 `sniffBinaryContent`，统一两处二进制文案。
- `apps/agent/src/core/tool/workspace/textFile.ts`：新增 `isLikelyBinaryFile` 头部窗口嗅探。
- `apps/agent/src/core/tool/workspace/limits.ts`：新增 `BINARY_SNIFF_BYTES = 64 KiB`。
- `apps/agent/src/core/tool/builtin/read/output.ts`：`ReadOutputTooLargeError` 与部分视图提示中硬编码的 "Grep" 改为中性能力类别。
- `apps/agent/test/core/tool/builtinTools.test.ts`：新增大二进制、大文本与错误文案用例。
- `packages/ui/src/components/tool-call/`：失败展示与 Read 渲染器；`toolCallPresentation.ts` 新增失败前缀剥离。
- `packages/ui/src/tool-presentation/`：`failure.ts` 持有唯一的前缀剥离规则，`presentToolCall` 统一归一化 `errorText`。
- `apps/cli/src/presentation/toolLine.ts`：非 TTY 工具行同样剥离前缀。
- `packages/ui/test/toolCallRenderers.test.tsx`、`toolPresentation.test.ts`、`apps/cli/test/presentation/toolLine.test.ts`：Read 失败展开原因、前缀剥离断言。
- 相关 Note：
  - `../feature/2026-11-09-read-tool-text-quality.md`（Read 文本子集与 256 KiB/16 MiB 上限）
  - `../feature/2026-12-04-grep-search-contract-strengthening.md`（二进制文本搜索能力）
  - `../architecture/2026-12-04-tool-capability-guidance-boundary.md`（工具描述不硬绑定其他工具）

## 根因

1. **判定顺序错误。** `executeRead` 先比较 `stat.sizeBytes` 与上限，再做二进制嗅探。对大二进制文件，"太大"是第一个、也是误导性最强的信号；模型没有理由怀疑它是二进制。
2. **错误文案只陈述限制。** `decodeEditableText` 抛出的 `Agent 仅支持 UTF-8/UTF-16 纯文本文件` 没有包含"检测到二进制内容"这一诊断，也没有给出下一步可执行的路径类别。
3. **描述没有阻止"反复分段"。** `READ_TOOL_DESCRIPTION` 写了"unsupported binary returns an error"，但没告诉模型遇到疑似二进制文件不要继续用 `offset`/`limit` 试。
4. **既有提示耦合具体工具名。** `ReadOutputTooLargeError` 与部分视图提示写死"或使用 Grep 定位"，把 Read 的恢复路径绑定到某个工具 id，和解耦原则不一致。

## 决定

- 超过 `READ_FILE_MAX_BYTES` 的文件，在大小报错前先读 64 KiB 头部做二进制嗅探；明显二进制直接返回二进制错误，不再先报"文件太大"。
- 头部嗅探只用于"快速判二进制"：UTF-16 正文含 NUL 不按同一规则判；UTF-8 BOM 只剥离标记，正文仍要检查。完整文本仍走原有严格解码，混合文件不会漏判。
- 二进制错误改为"诊断 + 能力类别出路"：说明检测到 NUL/控制字节或非法编码，并指向"二进制文本搜索"或"源软件导出为文本"，**不点名具体工具 id**。
- `READ_TOOL_DESCRIPTION` 增加：疑似二进制文件不要用 `offset`/`limit` 反复试读。
- `READ_TOOL_DESCRIPTION` 同时列出 Read 的作用域与格式白名单：它是读取工具而非搜索工具；支持 UTF-8/UTF-16 纯文本、PDF/DOC/DOCX；不支持 `.opf` 等二进制私有格式；失败后用二进制模式文本搜索或源软件导出，不要用 shell 转储字节。
- 成功读取的语义、25k token 与 256 KiB 上限、`offset`/`limit` 分段全部不变。
- 失败在 UI 上与其它工具一致：状态词固定为“失败”，展开后显示失败原因；展示层剥离执行器写给模型的 `工具调用失败（code）：` 前缀，避免看起来像异常堆栈。

## 修复

- `encoding.ts` 新增并导出 `BINARY_TEXT_UNSUPPORTED_MESSAGE` 与 `BinaryTextUnsupportedError`，`decodeText` 抛出类型化错误；`decodeEditableText` 仍抛 `ToolExecutionError`；新增 `sniffBinaryContent(bytes)`：UTF-16 直接放行，UTF-8 BOM 剥离后检查正文，无 BOM 复用 `looksLikeBinary`。
- `decodeText`/`decodeEditableText` 的 BOM 分支也走同一正文判定，避免“大文件被判二进制、小文件却按文本读出 NUL”的不一致。
- `textFile.ts` 新增 `isLikelyBinaryFile(target)`：`fs.open` 读取 `BINARY_SNIFF_BYTES` 窗口后交给 `sniffBinaryContent`，并在 `finally` 关闭句柄。
- `read/tool.ts` 在 `stat` 之后、大小检查之前插入：
  - 当 `sizeBytes > READ_FILE_MAX_BYTES` 且 `isLikelyBinaryFile` 为真，抛 `invalid-input` + `BINARY_READ_MESSAGE`；
  - `catch` 用 `error instanceof BinaryTextUnsupportedError`（不比较 message 字符串）把 `decodeText` 的失败归一到 `BINARY_READ_MESSAGE`，保证小二进制与大二进制文案一致。
- `read/output.ts` 三处"或使用 Grep 定位"改为"或改用文本搜索定位"。
- `packages/ui/src/components/tool-call/toolCallPresentation.ts` 新增 `toolFailureText`，剥离 `工具调用失败（<code>）：` / `工具调用失败：`。
- 剥离规则只保留一份，放到 `packages/ui/src/tool-presentation/failure.ts`；`presentToolCall` 对输入 `errorText` 统一归一化，桌面卡片、CLI TUI 与非 TTY 工具行都消费同一结果。
- Read、Grep、Edit、RunCommand、WebSearch、WebFetch 与 fallback 的失败详情统一走 `toolFailureText`；Read 失败新增可展开的“错误”详情，与其它工具一致。

## 曾考虑的替代方案

- **阻止模型先 Read，或按扩展名预筛二进制：** 舍弃。大多数目标仍是文本，先 Read 成本最低；扩展名白名单是既有 Note 明确禁止的回退项，且无法覆盖无扩展名和自定义后缀。
- **只改错误文案，不改判定顺序：** 舍弃。"太大"仍会先出现，模型仍会先尝试分段，文案再好也救不回前两次无效调用。
- **让 Read 对二进制 lossy 解码并返回片段：** 舍弃。会让 Read 承担 Grep `text` 的职责，职责蔓延，且存在上下文膨胀风险。
- **在错误文案里点名 `Grep`：** 舍弃。会把 Read 与特定工具 id 硬绑定，工具改名/未授权时文案失效；改为能力类别描述。
- **把头部嗅探做成"文本判定"并跳过完整解码：** 舍弃。前段像文本不代表全文是文本，混合文件会漏判；嗅探只能用于快速判二进制。
- **大文件一律直接拒绝，不提供分段：** 舍弃。正常大文本需要 `offset`/`limit` 分段读取，不能让二进制优化误伤它。

## 后果与防回退

- 正面后果：大二进制文件第一次 `Read` 就得到准确诊断与可执行出路；模型不再在"文件太大/分段读取"上打转；Read 的恢复提示不再绑定具体工具。
- 代价：超过 256 KiB 的文件多一次 64 KiB 头部读取；头部嗅探对无 BOM 的 UTF-16 仍判二进制，与既有 `decodeEditableText` 行为一致。
- 防回退：
  - 不得把二进制嗅探放回大小检查之后；否则大二进制会重新被误报为"文件太大"。
  - 不得在 Read 的二进制错误或截断提示中写死其他工具 id；只描述能力类别。
  - 不得用头部嗅探替代完整解码，也不得据此跳过 `decodeText` 的严格校验。
  - 不得用错误 message 字符串识别二进制失败；必须用 `BinaryTextUnsupportedError` 类型。
  - UI 失败状态固定为“失败”，原因在展开详情里展示；不得把 `工具调用失败（code）：` 前缀当正文渲染。
  - 不得通过扩展名白名单预筛来"避免"读二进制；描述里的白名单是告知，不是拒绝依据。
  - Read 描述必须保留支持范围与“不是搜索工具”的定位；不得退化成只写 "unsupported binary returns an error"。
  - 成功读取必须继续受 25k token 与 256 KiB 双上限约束。

## 验证

- `pnpm --filter @answra/agent exec vitest run test/core/tool/builtinTools.test.ts`：16 个测试通过。
  - 新增大二进制用例：300 KiB 全 NUL 文件，不带 `offset`/`limit` 与带 `limit` 都返回"二进制内容"，且不含"超过单次读取上限"、不含 "Grep"，并包含"只支持纯文本"与 `offset/limit` 提示。
  - 新增大文本用例：`line\n` 重复约 400 KiB，仍报"超过单次读取上限"，证明没有误伤正常大文本。
  - 新增描述用例：断言 `Supported inputs`、`Not supported`、`.opf`、`do not dump raw bytes` 存在。
  - 新增 UTF-8 BOM + NUL 正文用例：小文件也按二进制拒绝，证明 BOM 分支与头部嗅探判定一致。
  - 既有两个小二进制断言（`document.bin` 仍报含 "UTF-8" 的二进制错误）继续通过。
- `pnpm --filter @answra/agent typecheck`：通过。
- `pnpm --filter @answra/ui exec vitest run test/toolCallRenderers.test.tsx test/ToolCallCard.test.tsx test/MessageTimeline.test.tsx`：42 个测试通过；Read 失败用例断言状态为“失败”、默认不显示原因、展开后显示剥离前缀的原因。
- `pnpm --filter @answra/ui exec vitest run test/toolPresentation.test.ts test/toolCallRenderers.test.tsx`：50 个测试通过，含 `presentToolCall` 前缀归一化。
- `pnpm --filter @answra/cli exec vitest run test/presentation/toolLine.test.ts`：5 个测试通过，非 TTY 工具行不再带前缀。
- 真实 `.opf` 验证（2026-12-04）：`Read` 对该文件返回二进制错误；同一文件用 `Grep text:true` 命中 `FNJC-L13-CHJ-01`、`13线01`、`Siemens TCP/IP Ethernet`、`10.51.72.161`。失败路径与“下一步可执行”同时成立。模型是否稳定按新文案转向 Grep（而不是 shell）仍需在真实会话中复测。
