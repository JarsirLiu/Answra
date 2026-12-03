# Note：内置 skill 的发布前校验

状态：已实施

## 问题

内置 skill 此前只有 `mcp-config` 的 JSON 示例有针对性测试；其余内容是否可被运行时索引、`name` 是否与目录一致、`description` 是否超预算，没有统一校验。坏内容会被扫描器静默跳过，模型索引少一条而无人知道，直到用户发现能力缺失。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/index.ts`：公开 `SKILL_CONTENT_MAX_CHARS` / `SKILL_DESCRIPTION_MAX_CHARS`，让校验复用运行时预算而不是另写一份。
  - `apps/cli/test/skills/bundledSkills.test.ts`（新增）：用运行时同一个 `scanSkills` 校验 `packages/skills`。
  - 根 `package.json`：新增 `skills:check` 快捷命令；`pnpm test` 已包含该测试。
- UI/进程/协议/持久化表面：无变化。不改扫描实现、工具、面板、宿主生命周期与 skill 内容。
- 相关 Note：
  - [Skill 发送前重扫与热重载](../feature/2026-12-03-skill-hot-reload.md)
  - [Agent Skill 目录扫描与按需加载](../../proposed/architecture/2026-11-17-agent-skill-catalog-and-loading.md)
  - [移除 skill 白名单，扫描到即可见](./2026-12-01-skill-availability-without-allowlist.md)

## 决定

- skill 保留内置 / 用户 / 工作区三类来源，不收缩来源。内置只是基线；本仓库的 `.agents/skills/answra-*` 与用户自定义都依赖工作区 / 用户来源。
- 内置 skill 统一使用 `<目录>/SKILL.md`，并由运行时同一个扫描器与预算校验：
  - 每个顶层目录都必须能解析出 `SKILL.md`；
  - frontmatter 必须给出 `description`，子目录形态必须给出 `name` 且与目录名一致；
  - `description` ≤ 500 字符、正文 ≤ 40,000 字符；
  - 扫描不得产生任何 warning（缺字段、超大、名称非法、软链接逃逸都会失败）；
  - 扫描结果必须与目录一一对应，重名会被合并从而暴露。
- `pnpm skills:check` 只跑这一项测试；`pnpm test` 也会执行，因此 `pnpm verify` 自动覆盖。
- 不新增运行期写保护。通用 `workspace.edit` / `run-command` 不受工作区限制，工具层硬拦截可被 shell 绕过；加一个能被绕过的白名单只会制造「已禁止」的假象。运行期遇到坏 skill 时扫描器跳过并告警，不会让会话崩掉。
- skill 写入后的生效时机由 [Skill 发送前重扫与热重载](../feature/2026-12-03-skill-hot-reload.md) 决定：发送前重扫，下一轮生效；本 Note 只负责「发布出去的内容本身是合法的」。

## 模块边界

- 校验测试放在 CLI：它是同时依赖 `@answra/agent`（扫描器）与 `@answra/skills`（内容包）的消费者；agent 不 import `@answra/skills`，内容包也不含运行时代码。
- `@answra/agent` 只额外公开两个预算常量，不新增校验 API、不改扫描语义。
- 运行时扫描仍是唯一实现；测试不复制 frontmatter 解析或大小判断，避免两套规则漂移。

## 曾考虑的替代方案

- **只靠人工评审，不加自动校验**：坏 frontmatter 会被静默跳过，模型索引少一条而无人知道；发布后才发现。舍弃。
- **在 `packages/skills` 里另写一份 Markdown 校验脚本**：需要复制 frontmatter 解析与预算常量，规则必然与运行时漂移。舍弃。
- **只保留内置来源，删掉用户 / 工作区来源**：会破坏本仓库 dogfood 的 `answra-*` skill 与用户自助扩展能力，收益不抵代价。舍弃。
- **在工具层禁止写 skill 路径**：`run-command` 可绕过，且与「workspace 只是默认根目录，不是安全边界」的既有约定冲突；造成虚假安全感。舍弃。

## 验收标准

- 可观察结果：
  - 内置 skill 全部合法时 `pnpm skills:check` 通过。
  - 新增一个缺 `description`、`name` 与目录不一致或超出预算的内置 skill 时检查失败，输出包含对应文件路径。
- 自动化验证：
  - `apps/cli/test/skills/bundledSkills.test.ts` 覆盖目录 / 索引一一对应、扫描零 warning、`name` 与目录一致、`description` 与正文预算。
  - 该测试在 `pnpm test` 中执行，`pnpm verify` 自动覆盖。

## 后果与防回退

- 校验只覆盖结构、预算与可扫描性，不保证正文指令正确；行为质量仍需人工评审或后续评测。
- 模型 / 用户改写 skill 的生效与风险由 [Skill 发送前重扫与热重载](../feature/2026-12-03-skill-hot-reload.md) 约束：变化有通知，坏文件只跳过，不静默清空目录。
- 不要为了「更宽松」放开预算或允许无 `description` 的内置 skill；预览与索引依赖这些字段。
- 用户 / 工作区 skill 的信任边界不变：与 `AGENTS.md` 同属本地可信内容，来源不是网络或 renderer。

## 验证

- `pnpm skills:check`：2 passed。
- `pnpm --filter @answra/agent typecheck`：通过。
- `pnpm exec biome check apps/agent/src/index.ts apps/cli/test/skills/bundledSkills.test.ts package.json`：通过。
