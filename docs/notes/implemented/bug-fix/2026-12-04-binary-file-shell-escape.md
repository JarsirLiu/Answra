# Note：二进制文件被 Read 拒绝后，模型改用 shell 读取原始字节

状态：已实施

## 问题

真实会话中，模型对 `.opf`（KEPServerEX 工程文件）先调用 `Read`，得到二进制错误后，没有转向文本搜索，而是连续调用 `RunCommand`（PowerShell）：

```powershell
$p = '...\xxx.opf'; $b = [IO.File]::ReadAllBytes($p); ...
```

然后把十六进制和零散字符串打印出来。它确实“看到”了部分内容，但：

1. 绕过了 `Grep` 的 `text` 能力，等于把已经实现并测试过的二进制文本搜索闲置；
2. shell 字节转储没有行号、没有匹配高亮、没有 `head_limit`/字节预算，输出形态对模型极不友好；
3. 用户看到的是“工具报错之后模型自己想办法”，而不是“按工具契约继续”。

## 根因

1. **Read 的错误只说“不能做”，没说“能做什么”。** 文案是“检测到二进制内容……请改用支持二进制文本搜索的方式”，模型无法判断当前授权里哪个入口具备该能力。
2. **Read 的描述缺白名单。** 只写了 “unsupported binary returns an error”，没有明确列出支持范围，模型也没有依据预判 `.opf` 不该用 Read。
3. **Grep 的描述没有承担“二进制搜索入口”这一首要场景。** `text` 只是参数列表中的一条，模型在失败后不会自然联想到它。
4. **RunCommand 没有声明“不适用”边界。** 工具描述只讲能执行命令，没有阻止用 shell 做二进制解码。现有解耦原则只约束 Bot 系统提示词，不覆盖工具描述。

## 涉及范围

- `apps/agent/src/core/tool/builtin/read/tool.ts`：工具描述白名单、二进制错误文案。
- `apps/agent/src/core/tool/builtin/grep/prompt.ts`：二进制搜索的适用场景与“优先于 shell 字节转储”。
- `apps/agent/src/core/tool/builtin/runCommand/environment.ts`：RunCommand 的“不适用”边界。
- `apps/agent/test/core/tool/builtinTools.test.ts`：描述与错误文案断言。
- 相关 Note：
  - `2026-12-04-read-binary-failure-path.md`（Read 先判二进制与错误归一）
  - `../feature/2026-12-04-grep-search-contract-strengthening.md`（`text` 能力）
  - `../architecture/2026-12-04-tool-capability-guidance-boundary.md`（能力引导归工具描述）

## 决定

- Read 的描述改成显式白名单/黑名单结构：
  - Supported：UTF-8/UTF-16 纯文本（任意扩展名）、PDF（文本层）、DOC、DOCX（正文）。
  - Not supported：`.opf`、`.xlsx`、`.db`、`.zip`、`.psd`、`.exe`、归档和媒体等二进制/私有格式，以及无文本层的扫描 PDF。
  - 明确 `offset`/`limit` 重试同样失败，并给出两条出路：二进制模式文本搜索、源软件导出。
  - 明确 Read 不是搜索工具，只返回整文件或范围内容。
- Read 二进制错误文案补充：支持范围、重试无效、改用带 `text` 模式的文本搜索、**不要用 shell 读取或打印原始字节**。
- Grep 描述首句承担“包括 Read 拒绝为二进制的文件”，并把 `text: true` 搬到“二进制/私有格式与无换行文件”的适用场景，明确优先于 shell 字节转储；参数细节仍留在 schema，避免两处重复。
- RunCommand 描述新增“不适用”边界：不要用 shell 读取/解码二进制或私有文件，改用二进制模式文本搜索。
- 不在代码层拦截 shell 字节读取：命令是任意脚本，静态拦截既不可靠也会误伤正常运维命令；本次只修工具契约的表达。

## 修复

- `read/tool.ts`：`READ_TOOL_DESCRIPTION` 改为“作用域 + 支持白名单 + 不支持清单 + 失败后出路”四段；`BINARY_READ_MESSAGE` 追加支持范围、`offset/limit` 重试无效、改用 `text` 模式文本搜索、不要用 shell 读字节。
- `grep/prompt.ts`：首句声明“包括 Read 拒绝为二进制的文件”；把 `text` 绑定到二进制/无换行文件，并声明优先于 shell 字节转储；删除与 schema 重复的参数语义。
- `runCommand/environment.ts`：新增“不适用于读取/解码二进制或私有文件”的边界说明。
- 不新增代码层拦截；改动只影响模型可见文案。

## 曾考虑的替代方案

- **在 Read 错误里直接点名 `Grep`：** 舍弃。工具可能未授权或改名，文案会指向不存在的入口；用“带 `text` 模式的文本搜索”表达能力，既精确又不绑定 id。
- **按扩展名黑名单在 Read 入口直接拒绝 `.opf`：** 舍弃。既有 Note 已明确禁止用扩展名预筛二进制；`.opf` 也可能被未来版本导出为文本，真正判据是内容而不是后缀。
- **在 RunCommand 层禁止 `ReadAllBytes`/`Get-Content -Encoding Byte`：** 舍弃。PowerShell 等价的字节读取写法无穷多，静态匹配必然漏；且会误伤合法的构建、hash、编码转换命令。
- **让 Read 对二进制做 lossy 解码返回片段：** 舍弃。会让 Read 变成第二个搜索入口，职责蔓延，且上下文会被长行撑大。
- **只改 Read 错误文案，不改工具描述：** 舍弃。模型在失败前就会先选 Read；描述里的白名单才是减少无效尝试的第一道闸。

## 后果与防回退

- 正面后果：模型在选工具前就知道 Read 的边界；失败文案同时给出“别重试、别用 shell、去文本搜索”三条明确指令；Grep 的 `text` 从参数细节升级为首要使用场景。
- 代价：Read 描述变长，需要与支持的文档格式保持同步；新增可读文档格式时必须同时更新描述与白名单用例。
- 防回退：
  - 不得把 Read 描述改回只写 “unsupported binary returns an error” 而不列支持范围。
  - Read 二进制错误不得只陈述限制，必须包含“重试无效 + 文本搜索 + 不要 shell 读字节”。
  - Grep 描述必须继续把 `text` 与“二进制/无换行文件”绑定；不得退化成只列参数。
  - RunCommand 描述必须保留“不适用二进制解码”的边界。
  - 不得在 Read 错误或描述里写死其他工具 id。

## 验证

- `pnpm --filter @answra/agent exec vitest run test/core/tool/builtinTools.test.ts`：
  - 断言 Read 描述包含 `Supported inputs`、`Not supported`、`.opf`、`do not dump raw bytes`。
  - 断言 `.opf` 二进制错误包含“只支持纯文本”与 `offset/limit`，且不含 `Grep`。
- 真实 `.opf` 验证（2026-12-04）：`Read` 返回二进制错误；同一文件 `Grep text:true` 命中 `FNJC-L13-CHJ-01`、`13线01`、`Siemens TCP/IP Ethernet`、`10.51.72.161`。证明“Read 拒绝 → 文本搜索可继续”的契约真实成立。
- 真实会话复测（待补）：桌面/CLI 中对同一 `.opf` 触发 `Read` 失败后，模型应转向 `Grep` + `text: true`，不再调用 PowerShell 读取字节。
