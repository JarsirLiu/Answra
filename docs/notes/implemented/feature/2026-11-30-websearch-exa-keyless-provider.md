# Note：WebSearch 接入免 Key 搜索后端组并移除 Bing 抓取

状态：已实施

## 问题

CLI coding 里用户搜索「Boss直聘 AI Agent 工程师 大模型应用开发 招聘」等岗位信息时，模型连续三次 WebSearch 都只拿到 BOSS直聘平台首页/登录页、AI 工具导航站或百度百科词条，最后告诉用户「搜不到岗位」。

对照实测（工具真实 handler，参数与线上一致）确认两件事：

1. 工具解析没坏——Bing 结果页里的链接是真实的；短查询「大模型应用开发 招聘」能拿到 DataHub 岗位专题、猎聘、具体岗位详情页。
2. `www.bing.com/search` 会被 301 到 `cn.bing.com`：长查询里堆品牌名+多个限定词时，结果被品牌首页/百科/教程占据，`site:` 语法被忽略；另有约 1/4 的请求返回 `200 + text/html + 0 字节`，旧代码把它当成「没结果」，回复「请换关键词重试」，直接诱导模型反复换词重试。

[首版联网 Note](./2026-11-28-coding-web-search-and-fetch.md) 曾否决厂商 keyless 方案（当时 Tavily 额度用完、DDG/Google 超时），于是选了 Bing 结果页。本次重新核对：五家免 Key 后端全部可用，Bing 抓取路径整体移除。

## 涉及范围

- 代码：
  - 新增 `apps/agent/src/core/tool/builtin/web/searchProviders.ts`：五家免 Key provider、统一 HTTP POST / JSON-RPC 解析与结果转换。
  - `apps/agent/src/core/tool/builtin/web/tool.ts`：provider 列表逐个尝试；全部失败返回明确失败；摘要按码点截断；工具描述带当前年份与查询写法引导；删除 `searchEndpoint` 与 Bing 请求路径。
  - `apps/agent/src/core/tool/builtin/web/html.ts`：删除 `parseBingResults` / `htmlToText` / Bing 结果块正则；保留实体工具与结果格式化，`WebSearchHit` 增加可选 `published`。
  - `apps/agent/src/core/tool/builtin/web/http.ts`：删除不再使用的 `empty-response` 错误码，保留 `invalid-response`。
- 测试：`apps/agent/test/core/tool/webExa.test.ts`、`apps/agent/test/core/tool/webSearchProviders.test.ts`（新增），`apps/agent/test/core/tool/web.test.ts`（改为验证全失败路径）。
- 不变：工具 ID / wire name / 入参 `{query, limit}`；UI 展示与折叠类别；WebFetch 路径；不新增依赖、不新增环境变量、不读写配置或凭据、不改 IPC 与权限流程。桌面浮窗浏览器新标签页自带的 Bing 搜索框属于另一功能，不在本次范围。

## 决定

### 1. 五家免 Key 后端全部实测可用

对照 OpenCode 的 `plugin/websearch/*` 后逐个实测（2026-11-30，本机、不带任何 Key，同一查询「大模型应用开发 招聘」）：

| provider | 端点 | 实测 |
| --- | --- | --- |
| Exa | `https://mcp.exa.ai/mcp` | 200，顺丰/荔枝岗位 JD，`Published` 字段可用 |
| Parallel | `https://search.parallel.ai/mcp` | 200，`structuredContent.results` 10 条，带 `excerpts` 与 `publish_date` |
| Firecrawl | `https://mcp.firecrawl.dev/v2/mcp` | 200，content 内 JSON `data.web`，带标题与描述 |
| TinyFish | `https://agent.tinyfish.ai/mcp` | 200，需 `X-TinyFish-Access-Mode: keyless`，返回猎聘岗位 |
| Tavily | `https://api.tavily.com/search` | 200，需 `X-Tavily-Access-Mode: keyless`，返回猎聘岗位正文；首版记录的 `daily_cap_reached` 已恢复 |

OpenCode 仓库内**没有 Bing provider**，也没有 HTML 抓取兜底；它的免 Key 方案就是这几类：未带 Key 直连 MCP（Exa / Firecrawl / Parallel / TinyFish）和厂商 keyless 模式（Tavily）。DuckDuckGo / Google 本机仍超时，Bing RSS 有版权限制，均不采用。

固定优先级 `exa → parallel → firecrawl → tinyfish → tavily`。`createWebTools({ searchProviders })` 仅供测试注入，传空数组可验证全失败路径。

### 2. 这里只用 MCP 的线协议，不给产品加 MCP 支持

公开端点暴露的是 JSON-RPC 2.0 over HTTP：POST 一个固定的 `tools/call` body，从 SSE 的 `data:` 行或直接 JSON 里取 `result.content[0].text` / `structuredContent`。这正是 OpenCode `websearch/mcp.ts` 里 `call()` 的做法——一个几十行的局部辅助函数，不是它通用的 MCP 客户端框架。

因此本仓库**不引入 MCP SDK、不做工具发现、不发 `initialize` 握手、不维护 session、不把外部 server 注册进 Agent 工具注册表**。工具名和参数写死在 provider 里；HTTP、超时、字节上限沿用 WebFetch 已有的注入。若某端点将来要求 `initialize`/session（TinyFish 的 keyed 模式就是这样，keyless 目前不需要），该 provider 会失败并自动被下一家接管。

> 2026-12-02 补充：仓库后来新增了独立的 MCP 客户端切片（[Note](./2026-12-02-mcp-client.md)）。本条只约束 WebSearch provider 自身不依赖 MCP 客户端；WebSearch 仍然直接 POST `tools/call`，不经过 `ToolRegistry` 的 MCP 目录。

### 3. 不再抓 Bing，全失败就显式失败

`executeWebSearch` 依次尝试 provider：HTTP 非 2xx、JSON-RPC `error`、响应无法解析或无可用结果块时静默换下一家；用户取消时立即收口；全部失败则返回 `handler-failed`「所有搜索服务均不可用，请稍后重试」。

舍弃 Bing 兜底的理由：

- OpenCode 没有 Bing 兜底；它全失败就报 ToolFailure。我们不需要比它多留一个降级源。
- 实测 Bing 在用户真实查询上返回平台首页/百科，`site:` 失效，约 1/4 请求是 0 字节空响应。留着它只会让模型拿到低质结果后得出「搜不到」的结论，还多耗几个 step，并不比显式失败更有用。
- 删掉 Bing 后可以移除 `b_algo` 正则解析、`htmlToText`、`empty-response` 错误码和 `searchEndpoint` 注入点，少一份需要随第三方页面改版维护的脆弱代码。
- WebFetch 路径不依赖 Bing，CLI 也不需要桌面浏览器；本工具从头到尾只有 HTTP `fetch`。

### 4. 结果预算与呈现

各 provider 返回的正文摘要按码点截到 `SEARCH_SNIPPET_MAX_CHARS = 1200` 并附 `[摘要已截断]`，仍受 `WEB_SEARCH_MAX_MODEL_CHARS = 24000` 与执行器字节预算兜底。发布时间以「发布时间：…」单独一行进入模型文本；`N/A` 不输出。

工具描述补充当前年份（对齐 OpenCode），并明确写短关键词、避免堆品牌词与 `site:`，减少模型把长查询堆在一起。

### 5. 超时预算分层：挂起也要能故障转移

工具级超时与单 provider 超时必须分开。WebSearch 工具 `metadata.timeoutMs = 45000`，单个 provider 请求 `timeoutMs = 8000`（WebFetch 仍为 25000，它只发一次请求）。`executeWebSearch` 的取消判断**只看外层 `context.signal`**（用户取消或 executor 的 45s 兜底）；provider 的 8s 超时由内层 `catch` 静默吞掉并继续下一家。

原因是两者若同为 25s，第一家「连上但不响应」时 executor 的整体超时会与 provider 超时同时触发，`context.signal.aborted` 变 true，内层 `catch` 把它当成用户取消直接抛出，后四家根本不会被尝试——这违背「失败静默换下一家」的承诺。45s > 5 × 8s 给五家留足串行预算；只有五家全部挂起（极端情况）时兜底超时才可能抢先，而那时失败本就是正确结果。

`createWebTools({ searchProviderTimeoutMs })` 仅供测试注入，用 60ms 验证挂起转移。

## 影响表面

- 用户：岗位类查询走结构化 API，带发布时间与 JD 摘要；不需要配置任何 Key。五家全不可用时搜索明确失败，不再返回低质 Bing 结果。
- 工具集与 UI：ID、名称、入参、卡片渲染、折叠类别均不变；provider 之间切换时用户看不出差异。
- 网络：Agent 出站搜索请求的目标从 `cn.bing.com` 变为上述五个公开端点，按顺序使用；不携带用户凭据或 Cookie，不复用浏览器登录态。
- 上下文：单条摘要有上限，整体仍受既有模型输出预算约束，不会因 JD 正文变长而爆上下文。
- 延迟：单家挂起最多 8s 即切换；五家全挂起时最多 40s 后给出明确失败（工具兜底 45s）。

## 曾考虑的替代方案

- **保留 Bing 作为最后兜底：** 舍弃。理由见「决定 3」：低质结果不如显式失败，且多一份易碎解析代码。
- **要求用户配置搜索 API Key：** 舍弃。用户明确表示不会配 Key，坚持零配置。
- **继续只抓 Bing：** 舍弃。实测长查询与 `site:` 在 `cn.bing.com` 上失效，且空响应会误导模型反复重试。
- **DuckDuckGo HTML / lite、Wikipedia、Google：** 舍弃。本机超时。
- **Bing RSS（`format=rss`）：** 舍弃。响应自带版权声明限制复用。
- **接成真正的 MCP 客户端 / 接进 Agent 工具注册表：** 舍弃。用户不需要配置外部 server，也不要求模型动态发现工具；只需要一个结构化搜索结果。
- **一次查询聚合多家结果：** 舍弃。会让单次工具输出翻倍、延迟叠加，且与「失败才换下一家」的兜底目标冲突；需要时可用 WebFetch 抓具体链接。
- **工具与 provider 沿用同一个 25s 超时：** 舍弃。挂起时故障转移失效，见「决定 5」。

## 后果与防回退

- 第三方结果格式（`Highlights:` / `structuredContent` / `data.web` / `results`）可能改版；解析只做宽松匹配，任一步失败都换下一家，不会输出编造链接。测试锁住五家解析、keyless 头、失败转移与全失败报错。
- 新增 provider 时不要改工具入参或 UI：provider 是 `builtin/web` 内部实现细节，按固定顺序加入 `SEARCH_PROVIDERS` 即可。**同时必须保证 `WEB_SEARCH_TOOL_TIMEOUT_MS > WEB_PROVIDER_TIMEOUT_MS × provider 数`，否则新增的 provider 永远轮不到。**
- **不把 provider 失败写进会话状态**：每次查询都从固定顺序重新尝试，用户隔很久回来时已恢复的服务会立刻被用上。若将来加 429 冷却，必须是带 TTL 的内存态且不跨会话持久化，否则会出现「过时失败判定长期禁用可用服务」的问题。
- 五家同时不可用时搜索功能不可用，这是显式且可感知的失败，不是静默降级；模型可选择缩短关键词重试或用 WebFetch 抓取用户已给出的 URL。
- 请求头 `USER_AGENT` 是 `OpenCode-User/1.0; +https://opencode.ai`：五家 keyless 额度按这个 UA 放行，换成 Answra 自己的 UA 会失去免费额度。若 provider 将来按 UA 审计或收紧，需重新实测并考虑申请自有额度；改动 UA 前必须跑通五家真实请求。

## 验证

- 真实请求（不带 Key）：五家全部返回 200 与真实岗位结果；`numResults` / `limit` 生效。
- 端到端工具调用：截图中的两条失败查询现在返回具体岗位详情页，带摘要与发布时间，摘要按预期截断。
- 全失败路径：五家均失败时返回 `handler-failed`，且不发出任何 Bing 请求（测试断言）。
- 故障转移：第一家永不响应时按 60ms 注入超时切换到第二家并返回其结果（测试断言）。
- `apps/agent` 全量测试、`pnpm notes:check`、`git diff --check`、所改文件的 lint / typecheck 通过（提交前复核）。
