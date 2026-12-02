# Note：移除 skill 白名单，扫描到即可见

状态：已实施

## 问题

skill 的可见性由两套硬编码名单控制：`ChatProfile.skills` 与 `CodingPolicy.skills`，`selectSkills` 在渲染索引前过滤。这带来三个问题：

1. 新增 skill 必须同时改代码、重启宿主，`~/.answra/skills` 与工作区 `.agents/skills` 的「用户可自助扩展」承诺只成立一半。
2. 面板与模型口径不一致：`/skills` 面板返回扫描全量，模型索引只含白名单条目。`.agents/skills` 下的 `lark-*` 显示在面板里，但模型不知道它们。
3. `Skill` 工具本身按完整 catalog 查表，白名单只是索引层的软约束——模型一旦从别处知道名字仍能加载，名单并没有形成真实边界。

Claude Code 不做按项目维护的 skill 白名单：扫描到的 skill 全部注册为可调用命令，靠 skill 自身的 `isEnabled` / `disableModelInvocation` 控制，而不是一份需要人工同步的名单。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/core/skill/guidance.ts`：删除 `selectSkills`；`renderSkillIndex` 只负责渲染。
  - `apps/agent/src/core/skill/index.ts`、`apps/agent/src/index.ts`：移除 `selectSkills` 导出。
  - `apps/agent/src/{bots/general/agent,bots/coding/agent}.ts`：索引改为 `renderSkillIndex(skills.list())`（旧 `conversation/agent.ts`、`coding/agent.ts` 副本随后已删除）。
  - `apps/agent/src/{coding/policy,bots/coding/policy}.ts`、`apps/agent/src/bots/general/profile.ts`：删除 `skills` 字段与取值。
  - `apps/agent/src/coding/host.ts`：`listSkills()` 返回扫描全量，不做过滤。
- 测试：`apps/agent/test/core/skill/{guidance,skillIndexIntegration,browserSkillBuiltin}.test.ts`、`apps/agent/test/coding/hostSkills.test.ts`。
- 相关 Note：[CLI 的 `/skills` 目录面板](../../implemented/feature/2026-11-24-skills-panel.md)、[Agent Skill 目录扫描与按需加载](../../proposed/architecture/2026-11-17-agent-skill-catalog-and-loading.md)。

## 决定

- 删除 `selectSkills` 与 `skills` 字段；扫描结果即模型可见目录，`CodingHost.listSkills()` 与模型索引用同一份数据。
- 上下文占用仍由既有预算控制：`SKILL_DESCRIPTION_MAX_CHARS`（500）与 `SKILL_INDEX_MAX_ENTRIES`（100），超限截断并显式告知模型。
- 不引入「按所需工具过滤」这类隐式规则：skill 正文声明的依赖由作者与宿主能力约定，宿主不再静态推断。

## 模块边界

- `core/skill` 只负责扫描、frontmatter 校验、索引渲染与按名查表；可见性由宿主注入的根目录决定，不由 profile/policy 名单决定。
- profile/policy 只声明各领域需要的工具与提示词，不再承载 skill 可见性字段。
- 模型索引与 `/skills` 面板消费同一份 `SkillCatalog`；两条投影不得各自过滤或截断到不同集合。

## 曾考虑的替代方案

- **保留白名单、只把面板改成同样过滤**：舍弃。用户需要为每个新 skill 改代码，且 `Skill` 工具仍能加载名单外条目，白名单只是显示层假象。
- **按 skill frontmatter 声明所需工具、运行时比对可用工具过滤**：未采用。需要新增 frontmatter 契约与宿主工具清单比对，收益是减少「加载了却用不了」的噪声，但会再次引入需要维护的元数据；当前优先与 Claude Code 对齐。
- **保留白名单但提供配置项让用户自己加**：舍弃。共享 `config.json` 是模型/TTS/ASR 的设置面，把 skill 授权塞进去会让 CLI 与桌面又多一套同步语义。

## 后果与防回退

- 任何被扫描到的 skill 都会进入模型索引与 `/skills` 面板；工作区里的 `.agents/skills` 不再需要登记。
- 依赖宿主未注册工具（例如飞书 MCP）的 skill 也会被索引，模型加载后可能发现没有对应工具。这是有意接受的代价，与 Claude Code 一致；不要在 `core/skill` 里重新加名单过滤。
- 需要限制可见性时，应通过「不注入该 skill 根目录」实现（宿主层），而不是在 agent 里按名字过滤。
- `renderSkillIndex` 的 100 条上限是唯一的截断点；新增来源时不要绕过它。

## 验证

- `pnpm --filter @answra/agent typecheck`、`pnpm --filter @answra/cli typecheck`：通过。
- `pnpm --filter @answra/agent exec vitest run test/coding test/core/skill`：74 项通过，覆盖扫描全量、索引渲染、截断与工作区切换。
- 实机验证（人工）：`/skills` 面板与模型索引都包含 `.agents/skills` 下的全部 skill（含 `lark-*`），不再需要改 policy。
