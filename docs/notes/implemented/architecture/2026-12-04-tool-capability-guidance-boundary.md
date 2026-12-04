# Note：工具能力引导归工具描述，系统提示词保持工具无关

状态：已实施

## 问题

工具能力的第一手说明应该由工具自己持有，但此前没有任何机制阻止它漂移到 Bot 的系统提示词里：

1. **有反例可循。** codex 在系统提示词里写 "prefer `rg`"，把系统提示词和一个具体命令绑定。换命令、加工具、或工具未授权时，系统提示词仍在描述一个不存在的入口。Answra 不应重复这个模式。
2. **存在多个提示词来源。** `bots/general/profile.ts` 与 `bots/coding/policy.ts` 各自维护一份 `systemPrompt`。若搜索/读取/命令的用法写进系统提示词，两套文案会漂移。
3. **工具授权是动态的，系统提示词是静态的。** 工具是否出现取决于 profile 的 `tools`、`optionalGroups`、宿主注入（如浏览器工具、MCP）。把工具用法写进系统提示词，会在工具未授权时误导模型，也会在工具参数升级后过期。
4. **缺少防回退约束。** "系统提示词只写通用原则"此前只是默契，没有测试守住。

本次 Grep 强化（见 `../feature/2026-12-04-grep-search-contract-strengthening.md`）新增 `text`/`fixed_strings`/`word`/`no_ignore`，正好需要明确这些用法写在哪里。

## 涉及范围

- `apps/agent/src/bots/coding/policy.ts`：coding `systemPrompt`。
- `apps/agent/src/bots/general/profile.ts`：general/浏览器 profile 的 `systemPrompt`。
- `apps/agent/src/core/tool/builtin/*/prompt.ts` 与各工具 `inputSchema.description`：工具能力的唯一归属。
- `apps/agent/src/core/tool/contracts.ts`、`registry.ts`：授权与执行，不含文案。
- `apps/agent/test/core/agent/systemPromptToolBoundary.test.ts`：新增守卫测试。
- 相关 Note：
  - `../feature/2026-12-04-grep-search-contract-strengthening.md`
  - `../feature/2026-11-09-grep-ripgrep-tool.md`

## 模块边界

| 层 | 持有 | 不持有 |
|---|---|---|
| Bot 系统提示词（`bots/*/policy.ts`、`bots/general/profile.ts`） | 角色、跨工具通用行为原则 | 工具名、参数、shell 命令、搜索/读取/命令的具体策略 |
| 工具描述（`core/tool/builtin/<tool>/prompt.ts` + `inputSchema.description`） | 该工具能力、参数语义、适用/不适用、代价、错误边界 | 跨工具或跨领域角色原则 |
| `core/tool` registry / contracts | 授权、执行、预算、事件、超时 | 模型可见文案 |
| 宿主注入上下文（`AGENTS.md`、skill 索引、环境信息） | 工作区事实与可用能力 | 工具契约定义 |

依赖方向保持单向：Bot 提示词不引用具体工具实现；工具描述不反向依赖 Bot 策略。工具是否出现在模型上下文由 `ToolRegistry.authorize` 决定。

## 决定

- Bot 系统提示词只写与具体工具无关的行为原则：角色、先读后改、改后验证、遵守 `AGENTS.md`、失败继续修、最终回复要求等。
- 工具能力、参数语义、适用/不适用场景与代价，只写在工具自己的 `prompt.ts` 与 `inputSchema.description`。
- 新增或强化工具时只改工具描述与测试，不改任何 Bot 的 `systemPrompt`。
- 守卫测试从 `createBuiltinToolRegistry().list()` 派生已注册工具名，加上 `Skill` 与 shell 命令名（`rg`、`grep`、`bash`、`powershell`、`pwsh`、`cmd`），断言三份 profile 的 `systemPrompt` 都不包含这些 token。
- 匹配按整词（`\b`）并区分大小写，避免 `rg` 误伤 `large`/`target`/`argument` 这类普通英文词；反向用例同时验证“普通英文词不误报”与 `prefer rg` 会失败。
- 守卫不把中文行为动词算作违规（"先读取相关文件"里的"读取"不是工具名 `Read`）。
- 工作区注入的 `AGENTS.md`、skill 索引、环境上下文不属于 Bot `systemPrompt` 常量，不受此约束。

## 曾考虑的替代方案

- **在系统提示词里写"优先使用 Grep/rg"（codex 式）：** 舍弃。把静态提示词和动态工具授权绑定，工具未授权时误导模型，工具升级参数后文案过期。
- **把工具描述拼接进系统提示词：** 舍弃。会与 `tools` 参数里的 schema/description 重复，破坏工具契约的单一来源。
- **只靠评审约定和文档，不加自动化守卫：** 舍弃。没有测试约束时，下一次新增工具仍会顺手往系统提示词加一句。
- **用全局 lint 正则禁止工具名出现在任何 prompt 字符串：** 部分舍弃。全局禁词会误伤文档、注释和行为动词；改为只断言 Bot `systemPrompt` 常量。
- **让每个工具向系统提示词注册一段说明：** 舍弃。等于把工具描述重新耦合进系统提示词，还引入注册顺序、授权态和去重问题。
- **维持现状（两处都写，以系统提示词为准）：** 舍弃。同一能力出现两个来源，正是本 Note 要消除的漂移。

## 后果与防回退

- 正面后果：系统提示词不随工具增删改名而漂移；工具未授权时不会出现"提示了一个不可用工具"；Grep 新参数只在一处解释。
- 代价：守卫 token 列表依赖 registry 与 shell 命令清单，新增 shell 类能力时需要同步维护；工具描述承担更多说明，需保持精炼。
- 防回退：
  - 不得在 `bots/*/policy.ts` 或 `bots/general/profile.ts` 的 `systemPrompt` 中出现已注册工具名或 shell 命令名。
  - 不得删除 `systemPromptToolBoundary.test.ts`，或让它只覆盖部分 profile。
  - 新增工具时必须进入 registry，使守卫自动纳入；新增 shell 命令要在测试 token 清单里补齐。
  - 工具描述不得反向写跨领域角色原则。

## 验证

- `pnpm --filter @answra/agent exec vitest run test/core/agent/systemPromptToolBoundary.test.ts`：5 个测试通过（general-chat、browser-chat、coding 三份提示词 + 违规反向用例 + 普通英文词不误报用例）。
- 反向用例：`prefer rg` 与 `优先使用 Grep` 均失败；`a large target argument` 通过，证明守卫按整词匹配而不是裸子串。
- `pnpm --filter @answra/agent typecheck`：通过。
- `pnpm --filter @answra/agent test`：135 个测试文件、1073 个测试通过。
