# Note：退役内置 Tencent BrowserSkill

状态：已实施

## 问题

内置 Tencent BrowserSkill 会让 Agent 在已有 ComputerUse 的情况下多出一条真实浏览器自动化路线，且旧工具说明持续把已登录浏览器任务路由到 `bsk` Skill。用户决定仅用 ComputerUse 进行屏幕级电脑操作，不再保留该 Skill。

## 涉及范围

- `packages/skills/browser-skill/` 内置纯内容。
- `apps/desktop/resources/skills/browser-skill/` 开发/构建使用的本地资源副本。
- BrowserSkill 专项测试及 Agent 工具描述中的 Skill 路由文本。
- 用户级 `.codex/skills`、`.agents/skills` 安装位置检查。

## 影响表面

- Agent skill catalog 不再扫描到 Tencent BrowserSkill 内容。
- BrowserJS、WebSearch、WebFetch 的模型可见描述将真实浏览器交互路由到 ComputerUse。
- Answra 内置 BrowserUse、公开网页检索/读取和 computer-use 工具本身仍保留。

## 决定

删除源码与 desktop 资源中的 `browser-skill`，删除验证其内置发现的专项测试，并将相关 BrowserJS、WebSearch、WebFetch 文案改为 ComputerUse 路由。当前在检查过的用户级 Codex 与 Agents skill 目录中没有名为 `browser-skill` 的副本，因此没有额外本机目录需要删除。历史 Note 保留作为决策记录，不再作为运行时能力说明。

## 曾考虑的替代方案

- **只从 Agent 工具说明中隐藏 Skill，保留文件：** 舍弃。仍可被扫描和加载，且资源包继续携带已退役能力。
- **将其替换为仓库特定的 Skill 屏蔽规则：** 舍弃。删除能力内容和路由即可，不新增运行时例外机制。

## 后果与防回退

真实浏览器操作改由 ComputerUse 在屏幕上完成。公开网页搜索与读取仍使用现有 WebSearch/WebFetch，Answra 内置浏览器继续使用 BrowserUse。不要恢复该 Skill 的资源、扫描注册或工具推荐。

## 验证

- 全仓运行时代码与内置 skill/resource 中不再引用 `browser-skill`。
- Agent ComputerUse、BrowserUse、WebSearch/WebFetch 路由测试通过。
- `pnpm --filter @answra/cli test -- bundledSkills.test.ts` 通过，确认内置目录扫描不再包含该 skill；`pnpm verify` 全量门禁通过。
- 用户级 `.codex/skills` 和 `.agents/skills` 已检查，没有额外安装副本。
