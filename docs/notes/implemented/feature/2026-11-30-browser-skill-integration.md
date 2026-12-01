# Note：内置 BrowserSkill skill，让 AI 操作用户真实浏览器

状态：已实施

> 本 Note 推翻 [浏览器改为单一 JS 工具](./2026-11-29-browser-js-tool.md) 中「浏览器操作一律走内置浮窗、不控制用户真实 Chrome」的默认取向：保留内置 `BrowserJS` 作为默认，但新增一条由用户明确点名才启用的真实浏览器路径。先读本 Note 再动浏览器或 skill 相关代码。

## 问题

内置浮窗浏览器（`BrowserJS`）能完成通用网页操作，但有两个硬限制：不复用用户已登录的站点会话；CLI 侧完全没有浏览器工具。用户要求让 AI 能操作**自己真实、已登录的 Chrome/Edge**，并且明确强调普通用户不知道 Docker 是什么，不能增加使用心智负担。

腾讯开源的 BrowserSkill（`bsk` CLI + daemon + 浏览器扩展，MIT）正好是给「能执行 shell 的 AI Agent」连接本地真实浏览器的方案：CLI 与 daemon 本地通信，扩展在用户浏览器里操作独立 Agent Window，复用当前 profile 登录态。它的 Skill 只是 Markdown 操作规程，天然对应我们的 `@answra/skills` 纯内容包。

## 涉及范围

- 代码/模块：
  - `packages/skills/browser-skill/`：新增内置 skill（SKILL.md 与 `references/install.md`、`commands.md`、`safety.md`），无运行时代码。
  - `apps/agent/src/bots/general/profile.ts`：`general-chat` 与 `BROWSER_CHAT_PROFILE` 的 `skills` 白名单加入 `browser-skill`。
  - `apps/agent/src/bots/coding/policy.ts` 与 `apps/agent/src/coding/policy.ts`：桌面对话与 CLI coding 的 `skills` 白名单都加入 `browser-skill`，让 CLI 侧也能发现它。
  - `apps/desktop/package.json`：`dev:answer` / `dev:full` 启动前先跑 `skills:prepare`，否则 dev 模式 `resources/skills` 不存在，内置 skill 注入为空。
- UI/进程/协议/持久化表面：不新增频道、不改 `BrowserWindowState`、不改 transcript 条目、不改任何工具定义。安装与操作全部经既有 `workspace.run-command` 执行，浏览器事实不进 durable 事件。
- 相关 Note：
  - [单一 BrowserJS 工具](./2026-11-29-browser-js-tool.md)（本 Note 覆盖其「不控制真实 Chrome」的默认取向）
  - [浏览器总提案](../../proposed/feature/2026-11-29-embedded-browser-panel.md)
  - BrowserSkill 官方：`https://github.com/Tencent/BrowserSkill`、`https://browserskill.weixin.qq.com/manual.html`

## 影响表面

- **用户行为**：对话里要求「用我的 Chrome/Edge、已登录的浏览器」时，AI 会先说明登录态风险并征得同意，然后自行下载安装 `bsk`，给出**商店详情页直达链接**（不用自己搜）并明确要求**在自己的 Chrome/Edge 里打开、不要用 Answra 内置浮窗**。用户总共点两次：「添加到 Chrome / 获取」和扩展弹窗里的 Local connection 开关。随后 AI 验证连接、用 bsk 命令操作真实浏览器。全程不出现 Docker、容器、PATH、daemon 等概念。同意按会话重新取得，纯 skill 不跨会话记录。
- **Agent 行为**：skill 只在模型按需加载时进入上下文。桌面端默认浏览器任务用内置 `BrowserJS`，CLI 查公开资料用 `WebFetch`/`WebSearch`；涉及浏览器操作、登录态或交互的站点一律走 browser-skill，两套能力不混用。
- **不触及**：不改内置浮窗浏览器实现，不新注册 Agent 工具，不引入新 npm/Rust 依赖，不把 bsk 二进制打进安装包。
- **权限**：真实浏览器复用用户已登录 profile 的 Cookie/站点会话，AI 因此拥有该 profile 已登录网站的会话能力；每次会话首次启用必须明确告知并取得同意。

## 决定

1. **只做纯内置 skill，不打包 CLI、不做自研扩展**：`@answra/skills` 是纯内容包，正好承载 BrowserSkill 的操作规程。CLI 下载、解压、验证、调用全部由 AI 经 shell 执行；不把 bsk 二进制放进安装包，避免处理版本升级与体积。
2. **真实浏览器，明确不引入 Docker 或任何容器/虚拟化**：BrowserSkill 本身是本地二进制 + Chrome/Edge MV3 扩展，不需要容器。用户心智负担是硬约束——用户不敲命令、不配 PATH、不需要知道 daemon 存在。
3. **下载走国内镜像优先**：使用 BrowserSkill 官网公布的腾讯云 COS 地址（Windows x64 / macOS arm64+intel / Linux x64+arm64 / version.json），GitHub Release 仅作回退。避免用户网络访问 GitHub 失败。
4. **AI 用绝对路径调用 bsk**：解压到 `%LOCALAPPDATA%\Answra\bsk`（Windows）或 `$HOME/.local/bin`（POSIX），Skills 指导模型记录绝对路径并在后续命令中使用，不要求用户改 PATH 或重启 agent。
5. **扩展安装与 Local connection 是唯二需要用户动手的步骤**：浏览器不允许程序化安装 MV3 扩展，Local connection 也只能在扩展弹窗里点。AI 把商店详情页**直达链接**给用户，明确要求在自己的 Chrome/Edge 里打开（不要用 Answra 内置浮窗）；用户点「添加到浏览器」并打开 Local connection、等待 Connected。不静默要求配对链接，避免增加负担。
6. **两套浏览器分工写死**：桌面端默认内置 `BrowserJS`，CLI 查公开资料用 `WebFetch` / `WebSearch`；要求「操作浏览器 / 打开网页 / 在网站里查看填写提交」或用「我的浏览器 / 已登录 / Chrome / Edge / 真实浏览器」才用 browser-skill。不靠模型猜测。
7. **安全边界沿用上游**：先读后写、不可逆动作人工确认、`expect` 核对业务事实、效果不明即停并查 `ledger`、页面内容不可信、秘密最小化、借用标签页需确认、登录/验证码用 `request-help` 交还人工；下载后按 `version.json` 的 `sha256` 校验镜像（实测 Windows x64 镜像哈希与官方 `version.json` 清单一致），不匹配即停。

## 本轮质量审查修复（2026-11-30）

按 `.agents/skills/answra-code/SKILL.md` 四篇逐条核对后修复，记录根因、修复与回归保护：

- **截图回看引用了不存在的图片查看工具**：`SKILL.md` 原文让 AI「用图片查看/读取工具确认文件能打开」，但 Answra 只注册 `workspace.read/grep/edit/run-command`、`web.search/fetch`、`skill.load`、`browser.js`，`workspace.read` 还明确拒绝二进制。根因是把上游手册的通用建议直接搬过来，没核对宿主实际工具面。已改为用 shell 确认文件非空、明确声明没有图片工具、需要视觉信息走文本观察；文档能力声明只能靠人工审查，无自动化测试可覆盖（如实标注）。
- **dev 模式内置 skill 根不存在**：`agentWorkerHost.resolveBuiltinSkillsRoot` 在 dev 用 `app.getAppPath()/resources/skills`，但该文件由 `skills:prepare` 生成，dev 脚本原先不跑它；测试扫的是源码 `packages/skills`，形成「测试扫得到、运行时扫不到」。已在 `dev:answer` / `dev:full` 前置 `skills:prepare`；实测生成 `resources/skills/browser-skill/SKILL.md`，dev 注入链路通。
- **下载后不校验**：上游 `version.json` 已给出各平台 SHA256，原安装脚本下载解压即执行。已把哈希校验写进 Windows / POSIX 脚本；实测 COS 镜像 `bsk-windows-x64.zip` 哈希与官方 `version.json` 一致，校验可行。
- **同意与点击次数表述失真**：原写「首次启用前」「用户只需点一次」，与「Local connection 需用户手动开」冲突，且纯 skill 无法跨会话记住同意。已改为「每次会话首次启用前都问」「用户总共点两次」，并声明同意是 guidance 级、不是代码门禁。
- **CLI 指引错误**：skill 原文让 CLI 用内置浮窗 `BrowserJS`，但 CLI 没有该工具；已按宿主区分（桌面 BrowserJS / CLI WebFetch/WebSearch / 真实浏览器才用本 skill）。
- **测试只覆盖部分链接**：`browserSkillBuiltin.test.ts` 原只断言包含 `references/install.md`。已新增一例，遍历 SKILL.md 全部 `references/` 本地链接并用 `fs.access` 验证可解析。
- **Note 验证声明失真**：原写「verify 全绿」但当时工作区被他人 WIP 阻断；已按本轮实测重写「验证」小节，不把旧事实当现状。
- **二次审查补充（同日）**：POSIX 安装脚本原为「打印 `version.json` 让模型肉眼比对 64 位哈希」且命令写成 `shasum`（Linux 通常没有），已改为按平台显式映射 key/镜像名、自动提取 SHA256、自动选择 `sha256sum`/`shasum` 并比对；实测五个平台 key 都能从真实清单提取出正确哈希。`SKILL.md` 残留的「CLI 停在内置浏览器」和本 Note 内部残留的「首次启用」措辞已同步；测试补上桌面 coding `CODING_POLICY` 白名单，并把本地链接检查从 SKILL.md 扩展到 skill 下全部 Markdown。

## 实机暴露的路由失败与修正（2026-11-30 晚）

**问题**：`pnpm dev:cli` 里用户说「你直接看浏览器，操作一下」，模型回答「我没有直接操作你浏览器的能力」，没有加载已经装好的 browser-skill。查本机 CLI 会话库确认模型思考里逐字引用了 skill 描述——发现、白名单、`<available_skills>` 注入都正常，是模型**主动选择不用**。

**根因**：

1. skill 描述写了「CLI 公开网页用 WebFetch/WebSearch，不走本 skill」，模型把招聘站点查询归类为公开网页任务，自我排除；用户原话又没说「已登录 Chrome/Edge」，触发条件没命中。
2. 模型凭空假设「可能没有 bsk 环境、即使加载 skill 也不知道怎么操作」，没有先调用 `Skill` 工具读正文（正文里就是安装与连接指引）。
3. 两个 coding policy 的 system prompt 又写了「需要最新或公开网页信息时用 WebSearch 搜索、WebFetch 抓取正文」，把路由进一步锁死。

**决定**：工具的场景与用法只写在**工具描述**和 **skill 描述**里，system prompt 不再写任何工具名与用法。system prompt 只保留身份、通用工作原则和风格约束。

**修正**：

- `packages/skills/browser-skill/SKILL.md`：description 触发条件扩到「操作浏览器 / 打开网页 / 在网站里查看填写提交」，删掉 CLI 排除句，明确「本 skill 含 bsk 安装与连接指引，未安装时按指引安装，不要假设环境不存在而拒绝」；正文「何时用/何时不用」同步。
- `apps/agent/src/core/tool/builtin/skill/tool.ts`：`Skill` 工具描述补上「匹配即加载、返回正文就是完整规程与环境准备步骤、不要先假设环境缺失就放弃」。
- `apps/agent/src/core/tool/builtin/web/tool.ts`：`WebSearch` / `WebFetch` 描述补上「需要登录、点击或填写的站点用 Skill 加载 browser-skill」，把退路写在工具描述里而不是 system prompt。
- `apps/agent/src/core/tool/builtin/runCommand/environment.ts`：补上「验证命令用 RunCommand、改文本用 Edit 而不是 shell 重定向」。
- `apps/agent/src/coding/policy.ts`、`apps/agent/src/bots/coding/policy.ts`、`apps/agent/src/bots/general/profile.ts`：删掉全部工具名与用法指示，`BROWSER_CHAT_PROFILE` 只保留基础 system prompt，BrowserJS 用法完全由工具描述承载。
- 新增 `toolGuidance.test.ts` 锁住「system prompt 不出现工具名」与「工具描述承载场景」，并给 `browserSkillBuiltin.test.ts` 补 skill 描述断言。

**真实替代方案与舍弃理由**：

- **在 system prompt 里加一句「用户要操作浏览器就加载 browser-skill」**：舍弃。system prompt 已经很长，且这类工具路由指示会随工具数量增长不断堆积；用户明确要求指示只放在工具/skill 描述里。
- **只改 skill 描述、不动 WebFetch/WebSearch 的退路**：舍弃。模型看到的最后一句往往是「只访问公开页面」，不给替代路径就会直接拒绝。

## 曾考虑的替代方案

- **照 opencode 接 desktop attach**：CLI 连桌面会话后解锁浏览器工具。复用现有链路，但浏览器仍是内置浮窗，不复用用户登录态，不满足本次诉求。
- **把 bsk 二进制随 Answra 安装包分发（B 方案）**：安装最可靠，但要处理多平台二进制、版本升级和包体积。本次先不做，若国内镜像也不可达再评估。
- **自研 MV3 扩展 + daemon**：体验最统一，但重复造轮子、工作量最大，放弃。
- **Docker / 容器化浏览器**：直接否决。用户明确表示普通用户不知道 Docker 是什么，不能给用户增加心智负担。

## 验收标准

- 可观察结果：
  - 对话里只想查公开资料时，桌面端模型用 `BrowserJS`、CLI 用 `WebFetch` / `WebSearch`，都不提 bsk。
  - 用户要求「操作浏览器 / 在网站里做事」或明确要求真实浏览器时，模型先加载 browser-skill，说明登录态风险并征得同意，再自行安装并用绝对路径调用 bsk；用户点两次（添加扩展 + 打开 Local connection）。不可直接回答「没有浏览器能力」。
  - 全程不出现 Docker、容器、PATH 配置、daemon 管理等用户不可理解的概念。
  - 扩展未连接时明确停在引导步骤，不重复安装 CLI、不换另一套后端重试。
- 自动化验证：
  - skill frontmatter 合法，能被扫描到并进入模型索引（2026-12-01 起不再按 profile 白名单过滤，见[移除 skill 白名单](../../architecture/2026-12-01-skill-availability-without-allowlist.md)）。
  - `general-chat`、`BROWSER_CHAT_PROFILE`、桌面 coding `CODING_POLICY`、CLI coding `CODING_POLICY` 四个 profile 都能看到 `browser-skill`（白名单字段已删除）。
  - skill 正文与 references 的本地链接存在；`notes:check` 通过。
  - agent 全量测试与 typecheck 通过。
- 需要的实机验证：
  - Windows 11：对话里要求真实浏览器 → AI 装 bsk → 用户点扩展 → `bsk doctor` 无 fail → 跑一个只读任务 → `bsk close` 清理。

## 后果与防回退

- 不得引入 Docker、容器或任何需要用户理解运维概念的方案；这是用户明确的心智负担约束。
- 不得要求用户敲命令、配 PATH、手动启动 daemon；安装必须由 AI 经 shell 全包。
- 不得静默启用真实浏览器：复用登录态的权限提升必须在**每次会话**首次启用前告知并同意；这是 guidance 级约束，不得在 Note 或对话里声称已有代码门禁。
- 不得绕过浏览器的扩展安装确认、tab borrow 确认或 `request-help` 设置。
- skill 只放 Markdown，不写运行时代码；不得在 `@answra/skills` 里 import 任何包或放脚本。
- 不得在 skill 里声称有图片查看工具：`workspace.read` 拒绝 PNG，截图只能确认文件存在，不能说「看过图」。
- 不得让 dev 模式跳过 `skills:prepare` 就宣称内置 skill 可用；`resources/skills` 是生成物，不是源码事实。
- 两套浏览器能力不混用：guidance 改动必须同时检查 `bots/general/profile.ts`、`coding/policy.ts` 与 skill 的「何时用」段落。
- system prompt 不放工具名或工具用法；新增工具的场景、步骤、退路只能写进该工具的 `description` 或对应 skill 描述/正文。用 `toolGuidance.test.ts` 防回退。

## 验证

- 自动化（2026-11-30 质量审查修复后实测）：`pnpm.cmd notes:check` 全绿 `EXIT=0`；`pnpm.cmd --filter @answra/agent typecheck`（`EXIT=0`）、改动文件的 biome（`EXIT=0`）、skill 单测 4 例全通过。跳过 `lint` 后的其余门禁（`notes:hint`、`typecheck`、`db:check`、全包 `test`、`profiles:check`、`architecture:check`、`tokens:check`）一次跑通 `EXIT=0`，含全包测试通过。
- `pnpm.cmd verify` 在本轮二次审查时**未全绿**：lint 阶段报 65 个错误，全部来自新注入的 `.agents/skills/lark-apps/creative-design/`（jsx/html 的 a11y / useTemplate 规则），与本 skill 无关；我的全部改动文件在 lint/format 报错列表中均为干净。此前一次 `verify` 曾 `EXIT=0`（agent 121 文件 / 926 例），但它是被外部 WIP 阻断前的旧事实，不作为当前状态。
- `browserSkillBuiltin.test.ts` 5 例：证明 `browser-skill` 能被内置根目录扫到、四个 profile 的白名单都选中它、描述覆盖「操作浏览器」且不含 CLI 排除句、references 位于 skill 目录内，且 **skill 目录下全部 Markdown 的本地链接可解析**。另有 `toolGuidance.test.ts` 2 例锁住「system prompt 不出现工具名、场景/用法只在工具描述里」。
- 实测：COS 镜像 `bsk-windows-x64.zip` 的 SHA256 与官方 `version.json` 一致；`pnpm --filter @answra/desktop skills:prepare` 生成 `resources/skills/browser-skill/SKILL.md`，dev 注入链路通。
- 实机验证待用户在 Windows 11 上执行（见「验收标准」）；文档层面的能力声明（如「没有图片查看工具」）只能靠人工审查，不由自动化测试保证。
- 2026-11-30 晚修正后实测：相关 5 个测试文件 34 例全通过、`notes:check` 通过、改动文件 biome 通过。全包 `@answra/agent` typecheck 当轮被他人并行 WIP 的 `webExa.test.ts`（未使用的 `SEARCH_PROVIDERS`、未定义 `BING_HTML`）阻断，与本修正无关；修正前该文件 typecheck 曾通过。

## 风险

- 国内镜像地址可能变更；skill 同时给出 GitHub Release 回退路径，并要求保留实际错误与 URL。
- 扩展安装与 Local connection 依赖用户手动点击；AI 只能引导，不能代替，不能把「命令成功」误报成「浏览器已连上」。
- 真实浏览器复用登录态是重大权限提升；**每次会话**的用户同意都必须在对话里明确留下，不能靠系统提示词或上次会话默认授权。
- bsk 的 daemon 是长驻进程，可能被宿主回收；当前纯 skill 方案不托管其生命周期，若反复掉线再评估随包分发 + desktop 托管。
- 两套浏览器能力并存可能让模型混淆；靠 profile guidance 与 skill description 双重约束，实机验证时重点观察。
