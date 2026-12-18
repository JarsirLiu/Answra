# Note：桌面端接入 WebSearch/WebFetch，并把 BrowserJS 更名为 BrowserUse

状态：已实施

> 2026-12-18 起用户真实浏览器改由 ComputerUse 屏幕操作，内置 Tencent BrowserSkill 已退役，见[退役决定](./2026-12-18-retire-tencent-browser-skill.md)。本 Note 中该 Skill 路由只代表历史实现。

## 问题

桌面 AI 对话此前只能操作内置浮窗浏览器（原 `BrowserJS`），没有 `WebSearch` / `WebFetch`：

- 查一条公开资料也要打开浏览器、渲染页面、写 JS 观察，慢且浪费上下文。
- 模型在桌面对话里看到 `browser-skill` 的描述写着「查公开资料用 WebFetch/WebSearch」，但桌面端并没有这两个工具，容易先加载 skill 再绕回浏览器。
- 三套能力的用途没有在工具描述里形成清晰的三方对照：内置浏览器、公开信息搜索、用户真实浏览器。

同时，`BrowserJS` 这个名字把「工具用途」写成了「实现方式」（JS 沙盒），用户和模型都难以从名字判断它是 Answra 内置浏览器。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/bots/general/profile.ts`：`general-chat` 授权 `web.search` / `web.fetch`；`BROWSER_CHAT_PROFILE` 继续在此之上追加 `browser.js`。
  - `apps/agent/src/core/tool/names.ts`：模型可见名从 `BrowserJS` 改为 `BrowserUse`；工具 id 仍为 `browser.js`。
  - `apps/agent/src/browser/tools/createBrowserJsTool.ts`：重写工具描述，明确「Answra 内置浏览器、不复用用户登录态、搜索用 WebSearch/WebFetch、用户真实浏览器用 browser-skill」。
  - `apps/agent/src/core/tool/builtin/web/tool.ts`：`WebSearch` / `WebFetch` 描述改为按宿主是否提供 BrowserUse 生成；桌面版点名 `BrowserUse`，CLI 版仍只指向 `browser-skill`。
  - `apps/agent/src/core/tool/builtin/index.ts`、`apps/agent/src/host.ts`：装配入口新增 `hasBrowserTool`，只影响描述路由提示。
  - `packages/skills/browser-skill/SKILL.md`：frontmatter 与「何时用、何时不用」改为只在操作**用户真实、已登录浏览器**时使用。
- UI/进程/协议/持久化表面：不改频道、事件、transcript 或持久化；工具 id 不变，已有会话与授权配置无需迁移。
- 相关 Note：
  - [浏览器改为单一 JS 工具](./2026-11-29-browser-js-tool.md)
  - [内置 BrowserSkill skill](./2026-11-30-browser-skill-integration.md)

## 影响表面

- **用户行为**：桌面端查公开资料时优先走 `WebSearch` / `WebFetch`，不再为了搜索打开内置浏览器；需要动态页面或点击/填写时用 `BrowserUse`；需要用户自己已登录的 Chrome/Edge 时才用 `browser-skill`。
- **Agent 行为**：桌面 profile 同时可见 `WebSearch`、`WebFetch`、`BrowserUse`；CLI coding 仍只有 `WebSearch` / `WebFetch`，没有 BrowserUse，描述不会点名不存在的工具。
- **工具名**：对话里工具卡片从「工具 BrowserJS」变为「工具 BrowserUse」；工具 id `browser.js` 不变，避免 UI 映射与既有配置迁移。
- **不触及**：不改内置浏览器实现、Worker 沙盒、CDP 端口、截图注入或浏览器 skill 的 bsk 协议。

## 决定

1. **桌面 `general-chat` 直接授权 `web.search` / `web.fetch`**：搜索与抓取是通用信息能力，不应只属于 CLI coding。桌面与 CLI 共用同一工具实现，不另写桌面搜索。
2. **`BrowserJS` 更名为 `BrowserUse`，id 保持 `browser.js`**：名字表达「用 Answra 内置浏览器办事」，而不是「写 JS」。工具名是模型调用的函数名，使用无空格的 `BrowserUse`；id 稳定，避免事件、UI 与配置迁移。
3. **三方分工写进各自描述**：
   - `WebSearch` / `WebFetch`：只取公开信息，不打开/操作页面。
   - `BrowserUse`：Answra 内置浏览器，处理动态页面、点击、填写、截图，不复用用户登录态。
   - `browser-skill`：只操作用户真实、已登录的 Chrome/Edge。
4. **描述按宿主生成，不引用不存在的工具**：`hasBrowserTool` 只决定 WebSearch/WebFetch 描述是否点名 `BrowserUse`；CLI 没有该工具时仍只指向 `browser-skill`。

## 曾考虑的替代方案

- **只改 system prompt 写清分工：** 舍弃。仓库已有测试锁定 system prompt 不出现工具名，工具场景说明的约定位置是工具描述；写进 system prompt 会破坏这条边界。
- **所有宿主统一在 WebSearch 描述里点名 BrowserUse：** 舍弃。CLI 没有 BrowserUse，描述会让模型尝试调用不存在的工具；按宿主生成描述更准确。
- **改工具 id 为 `browser.use`：** 舍弃。id 已进入事件、UI 映射与授权配置，改名收益低、迁移面大；用户可见名称与调用名才是本次要修的部分。
- **把 BrowserUse 合并进 browser-skill：** 舍弃。两者浏览器 profile、登录态和安全边界完全不同；合并会让「是否复用用户登录态」这个关键区别消失。

## 后果与防回退

- 桌面端现在有三条网页能力路径；模型必须靠描述区分，不能再靠「桌面只有浏览器」这一事实兜底。
- `WebSearch` / `WebFetch` 的描述必须保持宿主感知：新增宿主若没有 BrowserUse，不得在描述里点名它。
- `browser-skill` 的 frontmatter 是模型发现 skill 的唯一入口，必须继续写「只操作用户真实已登录浏览器」；不要把普通搜索或内置浏览器任务重新写回该 skill。
- 工具 id `browser.js` 是稳定契约；后续若要改 id，必须同时迁移事件、UI 映射与授权配置，并补 Note。

## 验证

- `apps/agent/test/browser/browserJsTool.test.ts`：工具名为 `BrowserUse`，描述包含内置浏览器、不复用登录态、`WebSearch`、`browser-skill`。
- `apps/agent/test/core/tool/web.test.ts`：`hasBrowserTool: true` 时 WebSearch/WebFetch 描述点名 `BrowserUse`；缺省时不出现 `BrowserUse`，仍包含 `browser-skill`。
- `apps/agent/test/core/skill/toolGuidance.test.ts`：system prompt 仍不出现工具名，工具描述承担场景说明。
- 待实机验证：桌面端问「查一下某公开资料」应优先出现 `WebSearch`；要求「打开这个页面点一下」应出现 `BrowserUse`；要求「用我的 Chrome」应加载 `browser-skill`。
