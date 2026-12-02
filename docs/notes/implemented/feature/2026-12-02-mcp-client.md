# Note：MCP 客户端（Phase 1）

状态：已实施

## 问题

仓库此前没有 MCP 客户端能力。唯一相关实现是 `apps/agent/src/core/tool/builtin/web/searchProviders.ts`：它直接向 Exa / Parallel / Firecrawl / TinyFish 的公开端点 POST `tools/call`，不发送 `initialize`、不发现工具、不维护 session，也不进入 `ToolRegistry`。`docs/notes/implemented/feature/2026-11-30-websearch-exa-keyless-provider.md` 已明确这不算 MCP 客户端。

同时，skill 体系已经默认「宿主可能注册 MCP 工具」：`docs/notes/implemented/architecture/2026-12-01-skill-availability-without-allowlist.md` 写明依赖飞书 MCP 的 skill 会被索引，但模型加载后可能发现没有对应工具。本切片补齐这个缺口：让 Answra 作为 MCP 客户端接入外部 server，并把发现的 tools 注册进现有工具契约。

MCP server 角色（外部客户端调用 Answra）不在本切片内，另见[提案 Note](../../proposed/architecture/2026-12-02-mcp-server-role.md)。

## 涉及范围

- 代码/模块：
  - 新增 `packages/mcp/`：Node-only、宿主无关的 MCP 协议适配（JSON-RPC、stdio、Streamable HTTP、client 生命周期）。
  - 新增 `apps/agent/src/core/tool/mcp/`：MCP tool → `ToolEntry` 映射、命名冲突处理、连接目录与结果投影。
  - 新增 `packages/shared/src/schema/mcp.ts`：MCP 文档契约、逐条诊断、两层合并、已解析定义与 `${env:NAME}` 解析的唯一契约。
  - `packages/config/src/mcpStore.ts`、`paths.ts`：全局 `mcp.json` 与项目 `.answra/mcp.json` 的路径与读取；`config.json` 不再承载 MCP。
  - `apps/agent/src/core/tool/ids.ts`、`registry.ts`、`apps/agent/src/bots/{coding,general}/`：`mcp:*` 工具组与显式可选组声明。
  - `apps/agent/src/coding/host.ts`、`apps/cli/src/main.ts`、`apps/cli/src/adapters/mcpTools.ts`、`apps/cli/src/remote/host/commandPort.ts`：CLI 组合根接线。
  - `scripts/architecture/architecture-check.mjs`：允许 `packages/mcp/src/` 使用 Node 内置模块。
- UI/进程/协议/持久化表面：
  - 新增独立 `mcp.json`：全局在共享配置目录，项目级在 `<project root>/.answra/mcp.json`；不写 secret，env/header 的值只接受 `${env:NAME}` 引用。
  - 工具事件与 transcript 结构不变；MCP 工具复用现有 `tool-call` / `tool-result`。
  - CLI 按工作区惰性建立 MCP 连接，TUI host 与 remote host 共用同一份工具条目；退出时统一关闭。
  - 桌面端本切片未接线，见「后果与防回退」。
- 相关 Note：
  - `docs/notes/implemented/architecture/2026-10-17-local-listener-forbidden.md`
  - `docs/notes/implemented/feature/2026-11-30-websearch-exa-keyless-provider.md`
  - `docs/notes/proposed/architecture/2026-11-16-tool-runtime-portability-and-directory-contract.md`
  - `docs/notes/implemented/architecture/2026-12-01-skill-availability-without-allowlist.md`

## 决定

### 协议层 `@answra/mcp`

- 手写 JSON-RPC 2.0 与两种传输，不引入官方 `@modelcontextprotocol/sdk`。
- 实现 `initialize` / `notifications/initialized`、`tools/list`（含 `cursor` 分页）与 `tools/call`；协议版本按 `2025-06-18` 发送与校验。
- stdio：`spawn` 子进程，换行分隔 UTF-8 JSON-RPC；stderr 只作为宿主状态日志，不进入模型结果；单条消息有大小上限。
- Streamable HTTP：单 URL POST JSON-RPC；同时接受 `application/json` 与 `text/event-stream` 响应；`initialize` 响应里的 `Mcp-Session-Id` 在后续请求回传；关闭时发 `DELETE`；每个请求独立超时。
- 每个请求有独立超时；子进程退出、HTTP 断连或超时都会 reject 对应请求，不留悬挂 Promise。
- 不实现 sampling、roots、elicitation、resources、prompts、completions；server 发起的请求统一回 `-32601`。
- 不建立 GET SSE 长连接；`notifications/tools/list_changed` 在 v1 不消费，工具目录在连接建立时取一次。

### Agent 适配层

- `ToolId` 固定为 `mcp:<serverId>:<toolName>`；模型名固定为 `mcp_<serverId>_<toolName>`，非法字符替换为 `_`，超过 64 字符截断，冲突时追加 `_2`、`_3`。
- 元数据：
  - `readOnly` 取 `annotations.readOnlyHint ?? false`。
  - `destructive` 取 `annotations.destructiveHint ?? true`；缺失时按保守值处理。
  - `concurrentSafe` 固定 `false`，不根据 `readOnlyHint` 推断。
  - 超时 60s、模型可见文本 32k 字符 / 64 KiB，独立于 shell 工具。
- `tools/call` 结果：
  - `text` 内容块按顺序拼接为模型文本。
  - 没有文本块时序列化 `structuredContent`。
  - 图片、音频、资源链接与嵌入资源只输出明确的占位描述，不把二进制塞进模型上下文。
  - `isError: true` 映射为 `handler-failed`；客户端超时映射为 `timeout`，不让 AI SDK 把它当成执行异常。
- 连接失败、`tools/list` 失败或单个 server 崩溃只影响该 server：目录跳过它并输出一行状态，不阻止 host 启动。
- `allowedTools` 存在时只注册列出的工具；配置中列出但 server 未提供的工具会输出状态，不静默忽略。

### 配置与授权

- MCP 配置独立于模型配置，落两份 `mcp.json`：全局 `<config dir>/mcp.json` 与项目 `<project root>/.answra/mcp.json`；项目根沿用 `findProjectRoot` 的 `.git` 规则。
- `servers` 是以名字为键的记录（`Record<name, Server>`），`id` 由键注入；条目里的 `null` 表示在项目层删除同名全局 server。
- 解析逐条进行：坏条目只产生诊断并被跳过，不使整份文件失效；只有非对象、版本不符、缺少 `servers` 对象是结构性错误。解析失败的单份文件只跳过该层，不阻塞 CLI 启动，也不影响 `config.json`。
- 合并规则：按 server 名合并，项目覆盖全局；未覆盖项保持全局顺序，新项追加在后。
- 示例（全局或项目文件同一结构）：
  ```json
  {
    "version": 1,
    "servers": {
      "files": {
        "enabled": true,
        "transport": "stdio",
        "command": "npx",
        "args": ["-y", "@modelcontextprotocol/server-filesystem", "D:/work"],
        "env": { "TOKEN": "${env:MCP_TOKEN}" }
      },
      "docs": {
        "enabled": true,
        "transport": "http",
        "url": "https://mcp.example.com/mcp",
        "headers": { "Authorization": "${env:MCP_DOCS_TOKEN}" }
      }
    }
  }
  ```
- 两种传输都由 CLI 直接支持：`stdio` 拉起本地子进程，`http` 走 Streamable HTTP（`POST` + `Mcp-Session-Id` 回传）。远端 server 不需要本地命令，改 `transport` 即可切换。
- 不存 secret：env/header 的值必须是 `${env:NAME}`，缺失变量让该 server 禁用并输出原因，不启动半配置进程。
- 授权仍由 profile/policy 声明：coding 与 general-chat 增加 `mcp:*`，并在 `optionalGroups` 中显式声明它允许为空。`ToolRegistry.authorize` 把 `mcp:*` 展开为当前已注册的 MCP 工具；未声明的空组仍按授权配置错误失败。
- renderer 不参与 MCP 配置或工具授权；CLI 与桌面只把宿主解析后的定义注入 Agent。
- CLI 在工作区根确定后惰性加载 MCP 条目，按工作区缓存；TUI host 与 remote host 共用同一批条目，避免重复拉起同一 server。

### 明确不做

- 不做 MCP 市场、自动安装 server、自动信任第三方命令。
- 不做 OAuth 授权流程；HTTP server 的鉴权头只来自 `${env:NAME}`。
- 不把 MCP 工具默认授权给所有 Bot；只有显式声明 `mcp:*` 的 profile 可见。
- 不做 server 发起的 sampling/roots/elicitation。
- 不做本地监听、TURN/relay 或网络代理。

## 影响表面

- 新增 `@answra/mcp` workspace 包，Node-only；`packages/shared` 新增 MCP 文档契约与合并规则；`packages/config` 新增独立 `mcp.json` 读取，不再解析 `config.json` 的 `mcp` 段。
- `apps/agent` 工具注册表支持带显式 `optionalGroups` 的组展开；coding 与 general-chat 的静态授权清单各增加一项。
- CLI 启动流程多一步按工作区的可选 MCP 目录初始化；没有 `mcp.json` 时行为与今天完全一致。
- 桌面 worker、renderer 和 UI 没有变化。

## 曾考虑的替代方案

- **直接使用官方 `@modelcontextprotocol/sdk`：** 暂不采用。SDK 会引入自己的 zod/transport 版本约束与额外运行时依赖；本仓已有 `asr`、`tts`、`remote` 手写协议适配的先例，而 v1 只需要 `initialize`、`tools/list`、`tools/call` 与两种传输。若后续需要 OAuth、sampling 或完整 SSE 恢复，再评估换 SDK。
- **把 MCP 工具默认注册并默认授权给所有 profile：** 舍弃。授权必须显式，第三方 server 的能力边界不能靠「反正用户装了」来推断。
- **把 env/header 明文写进共享配置：** 舍弃。违反共享配置只存非 secret 的约束；改为 `${env:NAME}` 引用，缺失即禁用该 server。
- **把 MCP 配置写进 `config.json`：** 舍弃。MCP 条目是可执行命令与网络端点，不是模型偏好；共用一个文件会让坏 MCP 条目连带模型配置不可读，旧客户端原子重写时也会抹掉未知段。改为独立 `mcp.json` + 项目级覆盖。
- **`servers` 用数组并内嵌 `id`：** 舍弃。数组无法按名字稳定覆盖，重复 id 只能靠运行时去重；改用名字为键的记录，重复在 JSON 层就不可能，项目覆盖也只需同名键。
- **在 `ToolRegistry` 里硬编码 `mcp:*` 空组特例：** 舍弃。注册表不应认识具体业务组；改为 profile 显式声明 `optionalGroups`，其他空组仍 fail-fast。
- **在 `apps/agent` 内直接实现 MCP，不建独立包：** 舍弃。后续 server 角色与 CLI 入口也需要同一套 JSON-RPC 类型，独立包避免 agent 与 CLI 各写一份。
- **桌面端在 Phase 1 同步接线：** 暂缓。worker 是独立 utility process，MCP 连接应建在 worker 内；需要新增启动参数或初始化命令通道，并与 worker 生命周期对齐。先让 CLI 路径稳定，再单独做桌面接线与实机验证。

## 验收标准

- 可观察结果：
  - CLI 配置一个 stdio MCP server 后，模型可见 `mcp_<server>_<tool>` 工具并能调用；server 崩溃或超时只让该工具失败，不终止会话。
  - 配置一个 Streamable HTTP MCP server 后同样可用；`Mcp-Session-Id` 在后续请求中回传。
  - 未配置 MCP 时行为与今天完全一致。
- 自动化验证：
  - `packages/mcp` 用假 stdio 子进程与假 HTTP server 覆盖握手、分页、调用、超时、进程退出、SSE 响应与 session header。
  - `apps/agent` 覆盖命名冲突、`mcp:*` 展开、错误映射、单 server 失败隔离。
  - `packages/config` 覆盖 `mcp.json` 解析、逐条诊断、项目覆盖与 `null` 删除、缺失环境变量禁用，以及坏 MCP 文件不影响模型配置。
- 需要的实机验证：
  - 至少一个真实 stdio server（如 filesystem server）与一个真实 HTTP server 的端到端调用；本切片尚未执行，列入后续验证。

## 后果与防回退

- MCP 规范仍在演进；v1 只承诺 `2025-06-18` 的工具子集，不做版本回退协商之外的兼容。
- 不消费 `notifications/tools/list_changed`，长驻 server 新增工具要重连后才可见。
- Streamable HTTP 的 session 过期（server 返回 404）/断线不自动重建：本次工具目录失效后需要重新加载会话；v1 先把失败收敛到单次调用，不做后台重连。
- 图片/音频内容只给占位，模型看不到原图；需要多模态时另立契约。
- Windows 下 stdio 子进程的进程树清理目前只做 `kill` + 关闭宽限；若实测发现孙进程残留，再补进程树收敛。
- 桌面端暂未接线；在桌面接线完成前，不得声称桌面会话可用 MCP 工具。
- MCP 工具只通过 `mcp:*` 组授权；不得改成默认授权，也不得让 renderer 注入 server 配置或工具实现。
- `mcp.json` 与 `config.json` 的读写路径必须保持独立：任何 MCP 解析失败都只能降级为「本次没有 MCP 工具」，不得让模型配置读取或写入失败。
- 项目级配置只覆盖同名 server，不隐式继承父目录或全局的其它字段；新增字段必须同时更新解析器与合并规则，不能靠旧客户端静默保留。
- 项目级 `mcp.json` 是仓库内容，等价于仓库声明的可执行命令与网络端点；v1 不做交互式信任确认，只应在信任的工作区启用。后续若增加信任门禁，必须先更新本 Note 与配置契约。

## 验证

- `pnpm --filter @answra/mcp typecheck`
- `pnpm --filter @answra/mcp test`
- `pnpm --filter @answra/shared test`
- `pnpm --filter @answra/config test`
- `pnpm --filter @answra/agent exec vitest run test/core/tool`
- `pnpm --filter @answra/cli test`
- `pnpm architecture:check`
