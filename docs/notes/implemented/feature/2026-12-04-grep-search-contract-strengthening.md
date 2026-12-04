# Note：Grep 搜索契约强化（二进制文本、字面量、整词、忽略规则开关）

状态：已实施

## 问题

模型当前的搜索能力与真实检索需求之间存在四个缺口，其中一个不是"缺参数"而是"解析缺陷"：

1. **无法搜索二进制/无换行文件。** `.opf`（KEPServerEX 工程文件）、导出的配置、部分日志既不是合法 UTF-8，也不按行组织。模型只能退回 shell 硬解，或直接放弃。
2. **JSON 解析会静默丢弃非 UTF-8 行。** ripgrep 的 `--json` 对一行内容是二选一：合法 UTF-8 给 `lines.text`，非法 UTF-8 给 `lines.bytes`（base64）。旧解析只读 `lines.text`，`lines.bytes` 行直接跳过。因此"只加 `--text`"是假修复——匹配到了也会在解析阶段消失。
3. **缺少字面量搜索（`-F`）。** 模型在 pattern 含 `[](){}.*+?|\` 等字符时，反复在"正则转义"和"想按字面找"之间出错。
4. **缺少整词（`-w`）与忽略规则开关（`--no-ignore`）。** 找标识符时 `cat` 命中 `concatenate`；需要搜索被 `.gitignore` 排除的构建产物时没有入口。

方向已确定为：搜索收敛到 `Grep` 一个契约，`rg` 只作为实现基础，不向 shell 暴露第二入口。

## 涉及范围

- `apps/agent/src/core/tool/builtin/grep/schema.ts`：新增 `text`、`fixed_strings`、`word`、`no_ignore` 输入字段与 JSON schema 描述。
- `apps/agent/src/core/tool/builtin/grep/ripgrep/args.ts`：新增四个 ripgrep 参数投影；不再使用对 `--json` 无效的列上限参数。
- `apps/agent/src/core/tool/builtin/grep/output.ts`：`RipgrepJsonEvent` 支持 `lines.bytes` 与 submatch `bytes`，新增 base64 解码、BOM 识别与控制字符转义；不盲猜无 BOM 的 UTF-16。
- `apps/agent/src/core/tool/text/encoding.ts`：导出 `detectTextBom`、`decodeBomText`、`sanitizeControlCharacters`，供文本工具与 Grep 共用，消除 BOM 常量与清洗逻辑的重复。
- `apps/agent/src/core/tool/builtin/grep/prompt.ts`：模型可见的能力与适用场景；与 schema 的参数语义去重。
- `apps/agent/src/core/tool/builtin/grep/ripgrep/boundedOutput.ts`：新增有界输出收集器，超过 16 MiB 后丢弃剩余块并标记 `overflow`。
- `apps/agent/src/core/tool/builtin/grep/ripgrep/runner.ts`、`builtin/grep/worker.ts`：进程内与 worker 两条路径共用有界收集，`RipgrepResult` 携带 `overflow`。
- `apps/agent/test/core/tool/grep.test.ts`：新增二进制文本、`lines.bytes` 直接解析、控制字符、字面量、整词、忽略规则、输出溢出用例。
- 相关 Note：
  - `2026-11-09-grep-ripgrep-tool.md`（Grep 接入 WASI ripgrep 的既有决定与防回退项）
  - `../architecture/2026-12-04-tool-capability-guidance-boundary.md`（能力引导写入工具描述而非系统提示词）
  - `../bug-fix/2026-12-04-read-binary-failure-path.md`（Read 失败后指向二进制文本搜索）

## 影响表面

- 模型可见的 Grep schema 新增 `text`、`fixed_strings`、`word`、`no_ignore` 四个可选布尔字段，默认 `false`；不使用新字段时行为与之前一致。
- `text: true` 时，原本因二进制被跳过的文件可被搜索；带 BOM 的 UTF-16 内容可正确显示，无 BOM 的未知编码以 UTF-8 lossy 保留替换符与可读 ASCII，不伪造文本。
- `fixed_strings: true` 时 pattern 按字面量匹配；`word: true` 只匹配整词；`no_ignore: true` 把被 `.gitignore`/`.ignore` 排除的文件纳入搜索。
- 输出仍为 `content`/`files_with_matches`/`count` 三态，仍受 20,000 字节预算、`head_limit`、`offset`、worker 隔离与超时约束。
- 不新增 shell 入口、不改变工具授权面、不引入原生 ripgrep 二进制。

## 决定

- 解析层先修：`readEventText` 优先取 `text`，缺失时取 `bytes` 并 base64 解码。BOM 由 `text/encoding.ts` 的 `detectTextBom` 统一识别，UTF-8/UTF-16LE/UTF-16BE 按 BOM 解码。
- 无 BOM 的未知编码只做 UTF-8 lossy，不用 U+FFFD/控制字符打分去猜 UTF-16。原因：任意偶数长度二进制都会被 UTF-16“干净地”解成看似正常的中文乱码，反而破坏可读的 ASCII 片段；保留替换符才能如实表达“无法解码”。
- 解码结果（含 `lines.text`）统一经 `sanitizeControlCharacters` 把 NUL、C0 控制字符与 DEL 替换为 `.`，保留制表与换行，保证模型可见内容稳定。
- 参数投影：
  - `text` → `--text`。不传 `--max-columns`/`--max-columns-preview`：这两个参数对 `--json` 输出无效，行长度由 `output.ts` 的 `truncateLine` 统一截断。
  - `fixed_strings` → `--fixed-strings`；`word` → `--word-regexp`；`no_ignore` → `--no-ignore`。
- 模型引导全部写入 `grep/prompt.ts` 与 schema description，不改任何 Bot 的 `systemPrompt`（见架构 Note）。
  - `prompt.ts` 只讲“何时用”：搜索入口、`text` 的二进制/无换行场景、优先于 shell 字节转储。
  - 参数语义（`fixed_strings`/`word`/`no_ignore` 等）只留在 `inputSchema.description`，避免两处措辞漂移。
- `text` 只返回匹配片段，不解析二进制结构；`no_ignore` 仍依赖 `head_limit` 与字节预算兜底。
- 原始输出有界：进程内与 worker 路径都用 `createRipgrepOutputCollector` 只保留前 16 MiB，超限时 `executeGrep` 抛 `output-too-large` 并提示用 `path`/`glob`/`head_limit` 缩小范围。无换行的大二进制文件会生成单个巨大 JSON 事件，没有这层上限时会在截断前把整行解进内存。

## 曾考虑的替代方案

- **只给 `args.ts` 加 `--text`，不改解析器：** 舍弃。`--text` 让 ripgrep 在二进制里匹配，但非 UTF-8 行走 `lines.bytes`，旧解析器会丢弃，最终仍拿不到结果。
- **关闭 `--json`，让 `text` 模式走 raw 文本输出：** 舍弃。会破坏结构化输出、分页与统一投影，让模型重新承担解析责任。
- **把 raw `rg` 装进 shell/PATH：** 舍弃。多一个无预算、无权限面、跨平台行为不一致的入口。
- **引入原生 `rg.exe`（约 4 MB/平台）作为后端：** 本轮舍弃。体积不是主要问题，但会引入多平台打包与升级维护；若将来启动延迟或 PCRE2 成为真实瓶颈，应替换 Grep 的**后端实现**，而不是暴露 shell。
- **让模型显式传 `encoding`：** 舍弃。模型通常不知道文件编码，BOM 能识别的自动识别，其余按 UTF-8 lossy。
- **用 `--max-columns` / `--max-columns-preview` 限制长行：** 舍弃。实测两者对 `--json` 输出无效（3000 字符的匹配行在加不加参数时输出长度一致），是假修复；行长度只能在投影层截断。
- **用“最少乱码”打分猜无 BOM 的 UTF-16：** 舍弃。偶数长度二进制按 UTF-16 解码几乎总能得到零 U+FFFD、零控制字符的伪中文，分数必然优于 UTF-8 lossy，会系统性制造虚假可读文本。
- **超限时只返回已解析的前缀、不报错：** 舍弃。溢出可能截断在 JSON 行中间，模型会把“不完整结果”当成“没有更多匹配”；明确失败并提示缩小范围更诚实。
- **把原始输出上限做成流式中断：** 本轮未做。WASI ripgrep 的 `stdout` 流只能丢弃、不能从收集器反向终止搜索；当前实现限制的是内存与后续解析，不限制已启动搜索的 CPU。
- **把多路径 `path: string[]` 一起加入：** 本轮舍弃。`glob` + 目录已覆盖绝大多数多根需求。

## 后果与防回退

- 正面后果：Grep 能覆盖二进制/工程文件里的字符串搜索、字面量、整词与被忽略文件；Read 失败后模型有可执行的下一步。
- 代价：`text` 解码是"可读近似"而非精确解析；混合编码文件可能局部乱码；`no_ignore` 可能扫到依赖目录与产物，输出量依赖预算兜底。
- 防回退：
  - 不得只保留 `--text` 而删除 `lines.bytes` 解析；两者必须同时存在。
  - 不得在 `--json` 模式下重新加入 `--max-columns`/`--max-columns-preview` 来充当行上限；它们不生效。
  - 不得对无 BOM 内容盲猜 UTF-16；BOM 之外只允许 UTF-8 lossy。
  - 不得把 `no_ignore`、`text` 等能力写进 Bot 系统提示词，只能写在工具描述。
  - 不得在 shell 中新增 `rg` 入口来"替代" Grep。
  - `head_limit`、`offset` 与 20,000 字节预算必须继续对 `text` 模式生效。
  - 不得把二进制匹配输出描述成"完整配置解析"。
  - 不得绕过 `createRipgrepOutputCollector` 直接 `buffer: true` 收集原始输出；溢出必须显式失败，不能静默返回不完整结果。
  - 不得把参数语义重新抄回 `prompt.ts`；`prompt.ts` 只讲适用场景。

## 验证

- `pnpm --filter @answra/agent exec vitest run test/core/tool/grep.test.ts`：38 个测试通过，新增覆盖：
  - 有界收集器截断到上限并标记 `overflow`；worker 报告 `overflow` 时 `executeGrep` 返回 `output-too-large`。
  - 含 NUL 的二进制文件：不带 `text` 无结果，带 `text` 返回可读匹配行。
  - 带 BOM 的 UTF-16LE 文件经 ripgrep 读取，以及 `lines.bytes` 直接解析。
  - GBK 等无 BOM 未知编码保留 ASCII 与 U+FFFD，不伪造中文。
  - 仅匹配模式下 `submatch.bytes` 也能解码。
  - `lines.text` 中的 NUL/控制字符被替换为 `.`。
  - `fixed_strings` 只命中字面量，不命中正则等价串。
  - `word` 只命中整词。
  - `no_ignore` 能搜到被 `.gitignore` 覆盖的文件，默认搜不到。
- `pnpm --filter @answra/agent typecheck`：通过。
- `pnpm --filter @answra/agent test`：135 个测试文件、1073 个测试通过，无回归。
- 真实 `.opf` 验证（2026-12-04）：对 `C:\Users\341596\Downloads\层压机工艺参数增加后20261126 -包含北区层压机&奥特维串焊机.opf` 调用 `executeGrep`，`text: true` + `output_mode: "content"`，pattern `FNJC|Siemens|10\.51\.72`，命中 `FNJC-L13-CHJ-01`、`13线01`、`Siemens TCP/IP Ethernet`、`10.51.72.161` 等行；行号连续、未触发 16 MiB 溢出。证明二进制行经 `lines.bytes` 路径可读，且搜索可直接回答“13线1串焊机”的定位需求。
