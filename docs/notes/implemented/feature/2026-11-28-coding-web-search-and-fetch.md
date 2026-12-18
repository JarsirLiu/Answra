# Note：Coding 联网搜索与网页抓取工具（免 API Key）

状态：已实施

> 历史记录：此 Note 中的 browser-skill 路由于 2026-12-18 退役，当前能力收敛见[退役内置 Tencent BrowserSkill](./2026-12-18-retire-tencent-browser-skill.md)。

## 问题

CLI coding 领域只授权 `workspace.read`、`workspace.grep`、`workspace.edit`、`workspace.run-command` 四个工作区工具。模型遇到「最新版本是什么」「某个库的官方文档怎么写」这类问题时只能凭记忆回答，无法查证；用户也不希望为此再配一个搜索服务的 API Key。

用户明确要求：优先复用开放、免密钥的搜索能力；没有就算了。同时提出更远期的想法——让 AI 操作用户已登录的浏览器帮忙填表——但那属于另一类平台能力，不并入本次。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/core/tool/builtin/web/`（新增）：`http.ts`、`html.ts`、`tool.ts`；2026-11-30 增加 `encoding.ts`（响应体编码探测）与 `htmlMarkdown.ts`（HTML → Markdown 结构化渲染）。
  - `apps/agent/src/core/tool/{ids,names,index}.ts`：新增 `web.search` / `web.fetch` 静态 ID、`WebSearch` / `WebFetch` wire name 与公开工厂导出。
  - `apps/agent/src/core/tool/builtin/index.ts`：注册两个网络工具。
  - `apps/agent/src/coding/policy.ts`、`apps/agent/src/bots/coding/policy.ts`：两份 coding policy 同时授权两个工具。2026-11-30 晚删掉原先写在 system prompt 里的「用 WebSearch/WebFetch」指示，场景与退路改写在两个工具的 `description` 里（见下方「工具描述承载路由」）。
  - `packages/ui/src/tool-presentation/`：新增 `WebSearch` / `WebFetch` canonical name、别名与 presenter；`ToolPresentation` 增加搜索名词 `searchTerm`。
  - `packages/ui/src/components/tool-call/`：新增 `WebSearch` 搜索框 renderer 与 `ToolCallCard` 的 `search` variant。
  - `apps/cli/src/presentation/toolLabels.ts`、`toolSummary.ts`：补齐 CLI 标签与 `query:` 摘要。
- 测试：
  - `apps/agent/test/core/tool/web.test.ts`（新增）
  - `apps/agent/test/core/tool/builtinTools.test.ts`（扩展注册清单断言）
  - `apps/agent/test/coding/agent.test.ts`（扩展 coding 工具集断言）
  - `packages/ui/test/toolPresentation.test.ts`、`apps/cli/test/presentation/toolLine.test.ts`（扩展）
- UI/进程/协议/持久化表面：
  - 不新增 IPC 频道、不改 worker 线协议；复用既有 `tool-execution-started` / `tool-execution-finished` 事件。2026-11-30 起 `packages/shared/src/schema/conversation.ts` 的工具 part 增加可选 `durationMs`，只承载该事件已有的耗时，旧会话缺字段时降级显示。
  - 不新增环境变量、不读写 `config.json`、不访问 keychain、不落盘。
  - 依赖：2026-11-28 首版零新增依赖；2026-11-30 为保证结构与链接不丢失，新增唯一依赖 `htmlparser2@12.0.0`（理由见「决定 6」），仍不引入 cheerio/jsdom/turndown/readability。
- 相关 Note：
  - [2026-11-09 Agent 工具系统基础](../architecture/2026-11-09-agent-tool-system-foundation.md)
  - [2026-11-10 工作区 Edit 工具](2026-11-10-workspace-edit-tool.md)
  - [2026-10-20 产品方向与 Agent 底座](../../proposed/architecture/2026-10-20-product-direction-and-agent-foundation.md)

## 决定

### 1. 两个工具，职责分开

- `WebSearch`（`web.search`）：输入 `query`（必填，≤200 字符）与可选 `limit`（1–10，默认 5），请求 Bing 结果页，返回带编号的标题、链接与摘要。
- `WebFetch`（`web.fetch`）：输入 `url`（必填）与可选 `max_chars`（1000–20000，默认 8000），抓取公开网页并提取 Markdown 正文。
- 两者都是 `readOnly: true`、`destructive: false`、`concurrentSafe: true`、`sideEffectScope: "network"`，`exposeOutput: true`。超时 25s，结果按字符截断，不把原始 HTML 塞进模型上下文。
- 输出预算同时声明字符上限与字节上限（单字符按 4 字节预留 + 包装余量）。执行器按 UTF-8 字节先判 `output-too-large`，只按字符定预算会让长中文页面直接失败而不是截断；`skill.load` 已有同样处理，这里沿用。
- 只在 coding 领域授权；其他领域（面试、general chat）保持原有工具集，不受影响。

### 2. 为什么是 Bing 结果页

在用户机器上实测（2026-11-28）：

| 端点 | 结果 |
| --- | --- |
| `https://www.bing.com/search?q=...` | HTTP 200，稳定返回 `li.b_algo` 结果块 |
| `https://www.bing.com/search?...&format=rss` | HTTP 200，但响应版权声明明确限制「非个人非商业 RSS 聚合器之外的使用」，不采用 |
| DuckDuckGo HTML / lite、Wikipedia API、Google | 本机请求超时 |
| Tavily 免密钥模式（`X-Tavily-Access-Mode: keyless`） | 返回 `daily_cap_reached`，有日额度上限 |

对照 `D:\apps\opencode`：它的 `websearch` 没有本地公共搜索抓取器，所谓「免密」是 Tavily / TinyFish 等厂商授予的 keyless 模式；Exa / Firecrawl / Parallel 也只是未带 Key 时直连其 MCP。这类额度不受我们控制，因此首版不照搬。Bing 结果页是当时机器上唯一实测可用且无需任何凭据的公开搜索入口。

2026-11-30 复核决定部分翻转：Exa / Parallel / Firecrawl / TinyFish / Tavily 的免 Key 端点全部实测可用，现组成搜索后端组；Bing 结果页抓取已整体移除，不再是兜底。详见 [2026-11-30 WebSearch 接入免 Key 搜索后端组并移除 Bing 抓取](./2026-11-30-websearch-exa-keyless-provider.md)。

搜索端点现写死在各 provider 内（见新 Note），不进配置、不进环境变量；`createWebTools({ searchProviders, fetch })` 只用于测试注入。

### 3. 抓取的安全边界

`WebFetch` 不是任意 URL 读取器：

- 只接受 `http:` / `https:`，拒绝 URL 内嵌用户名密码。
- 拒绝 `localhost`、`.localhost`、所有 IPv6 字面量，以及 0/8、10/8、100.64/10、127/8、169.254/16、172.16/12、192.0.0.0/16、192.168/16、198.18/15、198.51.100/24、203.0.113/24、224/4、240/4。
- `fetch` 使用 `redirect: "manual"`，每个重定向目标重新过同一套检查，最多 5 跳。
- 响应体最多读 2 MiB，按流分块累计；非文本 `Content-Type` 直接失败。
- 只做文本投影：去掉 `script` / `style` / `noscript` / `iframe` / `svg` / `head` 与注释，解码常见 HTML 实体，按块级标签断行；不执行页面脚本，不携带 Cookie，不使用用户浏览器登录态。

DNS 重绑定不在本工具防御范围内：地址检查只看字面量，不解析域名。接受这一残余风险，因为工具是只读的，且响应不回写任何本地位置。

部分站点有反爬策略：实测抓取 `baike.baidu.com` 返回 HTTP 403，`example.com`、`nodejs.org`、`bing.com` 正常。403 会作为 `handler-failed` 返回给模型，由模型换来源或改用搜索摘要，不做 UA 军备竞赛。

### 4. 错误语义

工具内部用 `WebRequestError` 分类，再映射到既有 `ToolFailureCode`：

- 非法/内网 URL → `invalid-input`；
- 超时 → `timeout`；外部取消 → `aborted`；
- HTTP 非 2xx、不支持的内容类型、连接失败 → `handler-failed`。

业务失败返回给模型作工具结果文本，不抛成 AI SDK 执行异常；无搜索结果时明确返回「未找到」，不编造链接。

### 5. 搜索在界面上的呈现

对照 `D:\apps\claude-code` 的 `WebSearchTool/UI.tsx`：它把工具行渲染成 `Web Search("query")`，运行中显示 `Searching: query`，结束后显示 `Did N searches in Xms`。参考该分法，本仓库把「搜索」与「检索代码」在展示层分开：

- 桌面端 `WebSearch` 使用只读搜索框外观：整行是一条带放大镜、关键词与结果数的字段（`ToolCallCard` 的 `search` variant），展开后按条列出标题、链接与摘要。URL 只作为文本展示，不渲染 `<a>`，避免在 Electron 渲染进程里直接导航；点击行为仍是展开/收起。
- 不把搜索框做成可编辑输入：工具调用由 Agent 发起，可编辑框会暗示「输入即可重新搜索」，而重跑搜索需要新的会话动作和 IPC，超出本 Note 范围。
- TUI 沿用 `Label(target)` 格式，但把名词从 Grep 的 `pattern` 改为 `query`（`ToolPresentation.searchTerm`）：最初是 `Search(query: "node.js")`，2026-11-30 起改为 `Web Search("node.js")` 以对齐参考实现的工具名；结果行改为 `Did 1 search in 842ms`，耗时来自事件，缺失时不显示。Grep 的 `pattern:` 文案不变，避免为对齐参考实现而改动既有工具行。
- 解析失败时（Bing 改版或输出被截断）回退为原样文本面板，不猜结构、不生成假链接。

### 6. 文本质量升级：结构、链接与编码（2026-11-30）

背景：首版 `htmlToText()` 用正则去掉所有标签，包括 `<a href>`——模型读完页面拿不到任何目标链接，标题、列表、代码块与表格也被压平。同时 `new TextDecoder().decode()` 固定按 UTF-8 解码，国内常见的 GBK/GB2312 页面会成片乱码。对照 `D:\apps\opencode` 的 webfetch，它的 `html-markdown.ts` 用 `htmlparser2` 保留链接、标题、代码围栏、列表与表格，但**编码同样只支持 UTF-8**（不读 charset、不探 BOM）。因此本轮把它的渲染优势吸纳进来，编码做得比它更完整。

决定：

- **渲染**：新增 `htmlMarkdown.ts`，用 `htmlparser2` 解析 DOM 后渲染 Markdown。`WebFetch` 正文保留 h1–h6、Markdown 链接（锚文本与目标 URL）、相对链接按最终 URL 解析、`**`/`*`/`~~`、行内代码与带语言的代码围栏、嵌套有序/无序列表、引用、`---`、规整表格；`colspan`/`rowspan` 表格退回逐行文本，避免列错位。跳过 `script/style/noscript/iframe/object/embed/svg/head/template/meta/link`、`hidden`、`aria-hidden="true"` 与未展开的 `details`。`javascript:` / `data:` / `vbscript:` / `file:` 的 href 不生成链接，只保留锚文本；href 中的 `()`/`\` 转义、空白转 `%20`。
- **依赖翻转**：首版「不引入 htmlparser2」的决定在只做 Bing 结果块解析与纯文本投影时成立；当目标变成保留结构与链接，正则投影做不到，`htmlparser2` 是 OpenCode 已验证的最小可行选择。改用 `htmlparser2@12.0.0`（MIT、纯 JS、无原生依赖），仍拒绝 `cheerio`/`jsdom`（多余 DOM 与 bundle 成本）、`turndown`/`readability`（再叠一层策略且行为不透明）。`WebSearch` 仍用 `html.ts` 的固定结果块解析，两条路径不混。
- **编码**：新增 `encoding.ts`，候选顺序固定为 BOM（UTF-8/UTF-16LE/BE）→ HTTP `Content-Type` charset → HTML 前 1 KiB 的 `<meta charset>` / `http-equiv=content-type` → 严格 UTF-8 → GBK 回退。显式非 UTF-8 charset 直接采用；未声明或声明 UTF-8 但严格解码失败时回退 GBK，既避免误判 UTF-8 页面，也覆盖中文 Windows 常见页面。实际使用的编码标签作为 `WebFetchOutput.charset` 进入 UI 元数据，不进入模型文本。
- **字节与截断**：`WebFetchOutput.bytes` 改为网络响应原始字节数，不再是「解码后重新编码」的长度；`response.body === undefined` 的回退分支先把文本编码成字节再按字节切片。`max_chars` 截断改为按 Unicode 码点，避免把 emoji 代理对切一半。
- **不照搬**：`WebFetch` 仍无按站点授权弹窗、无 Cloudflare 挑战重试、无 robots/缓存、无 PDF 抽取。硬 URL 黑名单继续作为主要 SSRF 边界；加入这些会改变用户交互或扩大权限面，需另立 Note。

### 7. 上下文预算对齐与渲染收口（2026-11-30）

背景：第 6 轮把正文从纯文本升级成结构化 Markdown 后，单次结果体积变大；用户明确提出「看俩网页不能把上下文撑爆」。上下文预算在 `core/context/budget.ts`：256k 窗口下 `postCompactTarget=16000` token、`summaryMaxTokens=4000`，其他工具的模型输出 house budget 是 20k 字符。首版 `WebFetch` 默认 20000、上限 50000 字符，两次抓取就可能吃掉压缩后的全部目标，且渲染期没有预算、截断时 `Array.from(text)` 会为数百万码元建临时数组。

决定：

- **默认额度挂在预算上**：`WEB_FETCH_DEFAULT_MAX_CHARS = floor(postCompactTarget / 2)`（256k 下 8000 字符），硬上限 `postCompactTarget + summaryMaxTokens`（20000 字符，与其他工具 20k house budget 对齐）。中文按最坏 1 token/字折算，连续抓两个默认页面约占压缩后目标；模型仍可显式传更小的 `max_chars`。工具描述用常量插值生成，避免预算调整后文案过期。
- **渲染期提前停笔**：`htmlToMarkdown(html, baseUrl, maxChars)` 新增 UTF-16 码元工作预算（调用方传 `maxChars * 2 + 512`），由产出文本的 `renderText` / `renderCode` / `renderPre` 记账而非父子节点重复扣减；`renderNode` 在预算耗尽后直接停。模型可见长度仍由调用方按码点精确截断，两层职责不混。
- **码点截断不再建数组**：`truncateByChars` 改为 `codePointAt` 迭代，扫到第一个越界码点即返回，避免大页面渲染后的百万级临时数组与 GC 尖峰。
- **表格回退保留列边界**：`colspan` / `rowspan` 或列数不齐时，回退分支原来直接拼接子节点，实测把 `<th colspan=2>Head</th>` 与下一行的 `A` / `B` 粘成 `HeadAB`；改为逐行 `cells.join(" | ")`，并复用已渲染的 `rows`，不再二次遍历 DOM。
- **链接标签压成单行**：卡片式 `<a>` 里常有块级子元素，原输出会把链接锚文本写成跨空行的两行，不是合法 CommonMark link label；`renderLink` 在生成链接前把标签内的换行折叠为空格。
- **重复图片去重**：按 `(解析后的 src, alt)` 去重，同一张图标/跟踪像素只输出一次，重复项输出空串。
- **`<base href>` 参与相对链接解析**：`htmlparser2` 已建好的 DOM 里只扫顶层到 `<html>/<head>/<body>` 的直接子节点取 `<base href>`，不二次解析 HTML、不建第二棵 DOM，开销与顶层节点数线性。相对链接以它为基准（再按页面最终 URL 解析），非 http(s) 的 base 一律忽略并回退页面 URL。只修正已有链接的基准字符串，不新增链接、不发任何额外请求。
- **不做上下文感知的动态工具额度**：工具定义在 `createBuiltinToolRegistry()` 时创建，早于模型请求，拿不到当前端点的 `contextWindow`；为此改组合根签名会波及所有 host 与测试。用静态保守额度 + 模型可下调的 `max_chars` 代替。

### 8. 工具描述承载路由（2026-11-30 晚）

实机发现模型把「操作浏览器找招聘信息」误判成公开网页查询，回答「我没有浏览器能力」，没有加载已就绪的 browser-skill。根因是 coding policy 的 system prompt 写着「需要最新或公开网页信息时用 WebSearch 搜索、WebFetch 抓取正文」，而 WebFetch 描述只说「不访问需要登录的页面」、没给替代路径。

决定：**system prompt 不写任何工具名与用法**。`WebSearch` / `WebFetch` 的 `description` 补上「需要登录、点击或填写的站点用 Skill 工具加载 browser-skill」；`Skill` 工具描述补上「匹配即加载、返回正文即完整规程与环境准备步骤、不要先假设环境缺失就放弃」。两份 coding policy 的对应句子已删除，`toolGuidance.test.ts` 锁住这一边界。与 [browser-skill 实机路由失败与修正](./2026-11-30-browser-skill-integration.md#实机暴露的路由失败与修正2026-11-30-晚) 是同一次修正。

## 影响表面

- 用户行为：CLI coding 在需要最新公开信息时可以自己搜索并抓取正文；不需要配任何 Key。其他领域行为不变。
- 工具集：`registry.list()` 多两个条目；只有授权它们的 Agent 才会把工具 schema 发给模型。2026-12-09 起模型工具步数上限已移除，见 [移除所有模式的工具步数上限](../bug-fix/2026-12-09-remove-tool-step-limits.md)。
- UI/CLI：`WebSearch` 在桌面端渲染为搜索框并展开结果列表，在 TUI 渲染为 `Search(query: …)`；`WebFetch` 保持普通工具行。页面正文不进入摘要行。
- 后续更新（2026-11-30）：CLI 的 `WebSearch` / `WebFetch` 与桌面 `WebFetch` 按 Claude Code 的信息结构重做。`WebFetch` 工具输出新增结构化元数据（`status` / `statusText` / `bytes` / `text`），`formatModelContent` 仍生成原来的 `抓取 <url>：\n<body>`，模型可见文本逐字不变。CLI 变为 `Fetch(url)` → `Fetching…` → `Received 12.3KB (200 OK)`，`Web Search("query")` → `Searching: query` → `Did 1 search in 842ms`；正文默认折叠，按 Ctrl+O 展开。桌面新增 `WebFetch` 卡片（URL + HTTP 结果 + 展开正文），`WebSearch` 搜索框仍按本 Note 保留。联网工具使用独立的 `web` 折叠类别（action 仍是 `fetch` / `search`），不进入本地 Grep/Read 的 `search` / `read` / `list` 折叠组；多次 WebFetch / WebSearch 逐条显示，不会出现 `Searched N patterns`，与参考实现一致。`Searched N patterns` 只属于 Grep/Glob/Read/Bash 的读取搜索折叠组，不是联网工具文案；`bytes` 文案保持现状，不改成 `chars`。
- 网络：Agent 进程首次具备出站 HTTP 能力，仅由这两个工具触发；不经过 desktop，不做反向 RPC。

## 模块边界

- `builtin/web/http.ts`：只做 URL 判定、重定向、有界字节读取与解码调度；不知道 Bing，也不知道模型。
- `builtin/web/encoding.ts`：纯函数编码探测与解码；不联网、不判断页面语义。
- `builtin/web/html.ts`：实体/空白工具函数与搜索结果格式化；不联网（2026-11-30 移除 Bing 结果块解析）。
- `builtin/web/searchProviders.ts`（2026-11-30）：五家免 Key 搜索后端的 HTTP/JSON-RPC 调用与结构化结果转换；不决定模型可见长度，不做回退决策。
- `builtin/web/htmlMarkdown.ts`：DOM → Markdown 纯投影，含渲染工作预算、`<base href>` 基准修正与图片去重；不联网、不解析 HTTP 头、不决定模型可见长度。
- `builtin/web/tool.ts`：工具契约、输入校验与模型可见额度（从 `core/context/budget.ts` 的预算策略派生）；不发请求之外的策略判断。
- `packages/ui` / `apps/cli`：只做展示投影，不解析 HTML、不判断网络错误。

## 曾考虑的替代方案

- **照搬 opencode 的 Tavily / TinyFish keyless 模式：** 舍弃。本机实测 Tavily 免密额度已用完，额度由第三方控制，无法保证可用。
- **Bing RSS（`format=rss`）：** 舍弃。XML 结构比 HTML 好解析，但响应自带版权声明限制复用，不适合产品内长期调用。
- **DuckDuckGo HTML / lite、Wikipedia、Google：** 舍弃。本机全部超时；不把核心能力押在不通的端点上。
- **做成 desktop 侧平台工具，用键鼠/浏览器自动化代查：** 舍弃。与「Agent 工具在 Agent 进程执行、不通过反向 RPC 让 desktop 代执行」冲突，且需要用户已登录浏览器，权限面过大。
- **引入 cheerio / jsdom / turndown / readability：** 仍舍弃。需要的是可读 Markdown 而不是完整 DOM 或阅读器策略；这些库带来的 bundle 与行为不透明成本高于 `htmlparser2`。
- **首版坚持零依赖、只用正则保留结构：** 2026-11-30 已否决。正则无法可靠处理嵌套、隐藏子树、相对链接与表格；OpenCode 的实现证明 `htmlparser2` + 自写投影是更小的代价。
- **把搜索端点做成配置项 / 环境变量：** 舍弃。用户要求零配置；固定端点也让安全边界可审计。

## 后果与防回退

- `builtinTools.test.ts` 锁住注册清单顺序，新增工具必须显式更新断言；授权列表为空的测试锁住「注册 ≠ 暴露」。
- `test/coding/agent.test.ts` 锁住 coding 实际发出的模型工具集，注册了新工具却漏授权会在这一层失败。
- `web.test.ts` 覆盖搜索全失败不编造链接、实体解码、脚本剔除、`max_chars` 截断、长中文正文仍走截断而非 `output-too-large`、内网/IPv6/file/凭据 URL 阻断、超长 URL 拒绝、重定向二次校验、HTTP 失败、超时与取消的码映射；并锁住默认 8000 / 上限 20000 的预算常量，调整预算必须同步改断言。Bing 结果解析测试已随该路径移除。
- `webQuality.test.ts` 锁住 Markdown 结构与链接（含相对链接解析、`<base href>` 绝对与相对两种基准、不安全 base 回退、危险 href 不生成链接）、隐藏子树剔除、畸形 HTML 有界、码点安全截断、表格回退列边界、卡片链接单行标签、重复图片去重、超大页面渲染提前停笔；`webEncoding.test.ts` 锁住 BOM、HTTP charset、meta charset、UTF-8 失败回退 GBK 与未知标签降级。渲染或编码改动必须同步更新这些断言。
- 新依赖只能有 `htmlparser2`；再引入 cheerio/jsdom/turndown/readability 前必须先在 Note 中说明为什么 `htmlparser2` 不够。
- 两份 coding policy 必须同步：只改其中一份会让 CLI 与桌面 coding 的工具集分叉。
- 不在其他领域 policy 中加入 `web.*`：面试 intake 的 Note 明确要求「不 clone、不联网抓取」。
- 用户浏览器自动化（登录态、填表）明确不在本 Note 范围；需要另立产品方向与架构 Note，走扩展 + Native Messaging 或 desktop 独立能力流，不得伪装成普通 Agent 工具。

## 验证

- `pnpm --filter @answra/agent typecheck`、`pnpm --filter @answra/ui typecheck`、`pnpm --filter @answra/cli typecheck` 通过。
- `apps/agent`：`web.test.ts`、`webQuality.test.ts`、`webEncoding.test.ts` 共 33 个 web 测试通过（其中结构/链接 13 例、编码 6 例）；`builtinTools.test.ts` 与 `coding/agent.test.ts` 无回归，全包 945 个测试通过。
- `packages/ui`：`toolPresentation.test.ts` 覆盖 WebFetch 元数据结果行与 WebSearch 耗时，`toolCallRenderers.test.tsx` 覆盖搜索框、WebFetch 卡片折叠展开、空结果与原样回退，全包 458 个通过；`apps/cli`：`toolLine.test.ts` 与 `tui.toolPresentation.test.tsx` 覆盖 `Fetch(url)` / `Received … (200 OK) (ctrl+o to expand)` / `Web Search("query")` / `Did 1 search in 842ms` / `Searching: query` / `Fetching…`，全包 424 个通过。`web.test.ts` 另断言模型文本不变、结构化元数据为真值。
- 全量 `pnpm verify` EXIT=0（lint、全包 typecheck、`db:check`、vitest、`profiles:check`、架构守护、`tokens:check` 全绿）。`pnpm notes:check` 严格门禁通过。
- 实机连通性：在用户机器上直接 `fetch` Bing 结果页返回 200，结果块结构稳定；Tavily 免密模式返回 `daily_cap_reached`，DuckDuckGo / Wikipedia / Google 超时。
- 端到端冒烟：用真实 `createWebTools()` 调 `WebSearch` 得到 3 条带链接与摘要的结果；随后 `WebFetch` 抓取其中链接，对反爬站点正确返回 403 失败，`example.com` / `nodejs.org` / `bing.com` 返回可读正文并按 `max_chars` 截断。
