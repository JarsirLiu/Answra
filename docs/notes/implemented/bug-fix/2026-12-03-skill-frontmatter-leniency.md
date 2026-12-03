# Note：Skill frontmatter 解析放宽，接受嵌套与第三方写法

状态：已实施

## 问题

把飞书的 `lark-approval`、`lark-apps`、`lark-attendance` 放到 `.agents/skills` 后，CLI 每次启动都会告警：

```text
Skill 目录有问题，已跳过：
skill 文件缺少合法 frontmatter，已跳过：D:\apps\Answra\.agents\skills\lark-approval\SKILL.md
skill 文件缺少合法 frontmatter，已跳过：D:\apps\Answra\.agents\skills\lark-apps\SKILL.md
skill 文件缺少合法 frontmatter，已跳过：D:\apps\Answra\.agents\skills\lark-attendance\SKILL.md
```

这些 skill 本身是合法的（Agent Skills / Claude Code skill 规范只要求 `name` 与 `description`，其余键允许存在）。它们带 `metadata:` 嵌套映射：

```yaml
---
name: lark-attendance
version: 1.0.0
description: "飞书考勤打卡：查询自己的考勤打卡记录"
metadata:
  requires:
    bins: ["lark-cli"]
  cliHelp: "lark-cli attendance --help"
---
```

结果三个 skill 都不进索引、`/skills` 也看不到。用户侧的直观感受是「skill 太严格了」。

## 涉及范围

- 代码：
  - `apps/agent/src/core/skill/frontmatter.ts`：frontmatter 解析改用 `yaml`，失败时退回逐行顶层 `key: value`；支持块标量。
  - `apps/agent/src/core/skill/catalog.ts`：缺 `name` 时按位置推断；缺 `description` 时保留 skill 并告警。
  - `apps/agent/package.json`：新增 `yaml@2.9.1`。
- 测试：
  - `apps/agent/test/core/skill/frontmatter.test.ts`：嵌套 `metadata`、列表键、折叠块标量、非严格 YAML 的冒号。
  - `apps/agent/test/core/skill/catalog.test.ts`：目录名 / 文件名兜底、缺 description 仍注册。
- UI / 协议 / 持久化：不新增面板、命令或字段；唯一可见变化是这 3 个 skill 重新出现在索引与 `/skills`，以及 warning 文案。
- 相关 Note：
  - [Skill 发送前重扫与热重载](../feature/2026-12-03-skill-hot-reload.md)
  - [内置 skill 的发布前校验](../architecture/2026-12-03-bundled-skill-validation.md)
  - [Agent Skill 目录扫描与按需加载](../../proposed/architecture/2026-11-17-agent-skill-catalog-and-loading.md)

## 根因

- `FRONTMATTER_KEY_PATTERN` 只匹配行首的 `key: value`，且 frontmatter 里**任何一行**不匹配就让 `parseSkillDocument` 返回 `undefined`。`metadata:` 后面的 `  requires:` / `    bins: [...]` 立即失败。
- 名称兜底只在 `<root>/<name>.md` 生效；`<root>/<dir>/SKILL.md` 缺 `name` 直接跳过。
- 缺 `description` 直接跳过整份 skill。
- 三者叠加，等于把「我们自己能写的最小格式」当成了 skill 规范；外部 skill 只要多一个嵌套字段就整份消失。

## 修复

- **frontmatter 交给 YAML**：用 `yaml` 的 `failsafe` schema 解析，只读取 `name` / `description`；嵌套映射、列表、块标量、未知键都允许存在。
- **YAML 失败再兜底**：退回逐行读取顶层 `key: value`，保留 `description: 用途: 写简历` 这类未加引号冒号的旧写法，并支持 `|` / `>` 块标量。
- **缺 name 用位置推断**：`<root>/<dir>/SKILL.md` 用目录名，`<root>/<name>.md` 用文件名（与 OpenCode 一致）。
- **缺 description 不再跳过**：skill 仍注册，`description` 为空并产生一条 warning；模型只能按名称加载。
- 仍然拒绝：完全没有 frontmatter、`---` 不闭合、name 含路径分隔符。

## 决定

- **运行时宽松，发布前严格**：`pnpm skills:check` 继续要求内置 skill 有 `description`、`name` 与目录一致、零 warning；用户 / 工作区来源只保证「能加载、能提示」。
- **不复制 OpenCode 的 sanitize 逻辑**：它用 `gray-matter` + 一整套重写未加引号冒号的规则；我们只在解析失败时做一次轻量逐行兜底，避免维护第二种 YAML 方言。
- **不把 `metadata` 等字段纳入 `SkillInfo`**：模型只需要 name/description，其余字段原样留在文件里，不参与索引。

## 曾考虑的替代方案

- **手写一个兼容子集解析器（跳过嵌套 + 块标量），不加依赖**：约 60 行，仍要长期追 YAML 边缘语义，且这次问题就是手写解析器造成的。舍弃。
- **继续严格，要求第三方 skill 改写 frontmatter**：飞书 skill 由外部维护，升级会覆盖本地修改，用户侧不可行。舍弃。
- **没有 frontmatter 也用目录名兜底**：来源根下任意 `README.md` 都会变成 skill；frontmatter 是区分「这是 skill」的唯一信号。保留该要求。
- **缺 description 时用正文首段兜底**：描述语义由我们臆造，索引文案不可控。舍弃，改为空描述 + 告警。

## 后果与防回退

- 带 `metadata`、`allowed-tools`、多行描述等写法的第三方 skill 现在会正常进入索引与 `/skills`。
- 无 description 的 skill 会出现但无法被模型主动匹配；内置 skill 缺失 description 仍会让 `pnpm skills:check` 失败。
- 子目录形态不再强制 `name`；内置检查继续要求 `name` 与目录一致。
- 防回退测试必须覆盖：嵌套 `metadata`、列表键、折叠块标量、未加引号冒号、目录名兜底、缺 description 保留并告警。

## 验证

- `pnpm --filter @answra/agent exec vitest run test/core/skill`：7 files / 60 tests passed。
- 用真实 `.agents/skills` 扫描：7 个 skill 全部命中、0 warning（含 3 个飞书 skill，`lark-apps` 描述 619 字符按索引预算截断）。
- `pnpm --filter @answra/agent typecheck`、`pnpm --filter @answra/cli typecheck`：通过。
- `pnpm exec biome check`（本切片文件）：通过。
- `pnpm skills:check`：内置 skill 仍全部合法。
