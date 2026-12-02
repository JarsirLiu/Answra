# Note：MCP server 角色（Phase 2）

状态：提案

## 问题

Phase 1 已让 Answra 作为 MCP 客户端使用外部 server。反向能力仍缺失：Claude Desktop、Cursor、MCP Inspector 等外部客户端无法把 Answra 的工作区工具当作 MCP server 调用。用户要求两个方向都支持，且不允许为 MCP server 角色新开本地监听。

## 涉及范围

- 代码/模块：
  - `packages/mcp/src/server/`：stdio JSON-RPC server 循环、请求分派与工具端口。
  - `apps/cli/src/cli/`、`apps/cli/src/mcp/`：`answra mcp serve --workspace <dir>` 命令与工具装配。
  - `apps/agent/src/core/tool/`：复用 `createBuiltinToolRegistry` 与 `executeToolCall`，不新建工具实现。
- UI/进程/协议/持久化表面：
  - 新增一个 CLI 进程入口，只走 stdin/stdout；不新增端口、不新增常驻桌面服务。
  - 不新增持久化；会话边界就是进程生命周期。
- 相关 Note：
  - `docs/notes/implemented/architecture/2026-10-17-local-listener-forbidden.md`
  - `docs/notes/implemented/feature/2026-12-02-mcp-client.md`

## 提案

- `answra mcp serve --workspace <dir>` 使用 stdio，暴露 `Read` / `Grep` / `Edit` / `RunCommand` 四个工具。
- server 循环实现 `initialize`、`notifications/initialized`、`ping`、`tools/list`、`tools/call`；不实现 resources、prompts、sampling、roots、elicitation。
- 工具执行复用 `executeToolCall`，`workspaceRoot` 固定为 `--workspace` 解析后的目录；没有额外账号鉴权，进程边界就是信任边界。
- 工具失败按 MCP 约定返回 `isError: true` 的结果，而不是 JSON-RPC 错误；未知工具、非法参数才返回协议错误。
- stdin 关闭或收到终止信号时 abort 活动调用并退出。
- 桌面端 v1 不作为 MCP server：没有常驻 stdio 入口，最多生成指向 CLI 的客户端配置。
- 不新增本地监听、TURN/relay 或网络代理。

## 模块边界

- `packages/mcp/src/server/` 只依赖协议类型与 Node 内置流，不 import Agent、CLI、desktop、config、UI。
- CLI 组合根负责把 `ToolRegistry` 条目映射成 server 工具端口，并固定 workspace；不复制工具实现或 workspace 边界判断。
- 桌面端不参与 server 进程生命周期。

## 曾考虑的替代方案

- **桌面端监听本地端口当 MCP server：** 舍弃。与 `2026-10-17-local-listener-forbidden.md` 冲突，也会暴露给同机进程与页面。
- **在 CLI 里复制一份工具实现：** 舍弃。`Read` / `Grep` / `Edit` / `RunCommand` 已有 workspace 边界与结果预算，复制会产生两套语义。
- **首版同时支持 HTTP server 传输：** 舍弃。stdio 已覆盖本地客户端场景，且不需要监听；HTTP 需要鉴权与端口生命周期，另立提案。

## 验收标准

- 可观察结果：
  - MCP Inspector 或 Claude Desktop 可完成 `initialize`、`tools/list`、`tools/call`。
  - `Read` 不能读取 `--workspace` 之外的路径；`RunCommand` 的工作目录固定在 workspace。
  - stdin 关闭后进程退出，不残留子进程。
- 自动化验证：
  - `packages/mcp` 用内存流覆盖握手、初始化前拒绝、未知方法、未知工具、工具失败与关闭。
  - CLI 覆盖参数解析、workspace 校验与工具过滤。
- 需要的实机验证：
  - 至少用 MCP Inspector 和 Claude Desktop 各跑一次真实调用。

## 风险

- 外部客户端可能发送未实现的 capabilities 或请求；server 必须回明确错误，不能假装支持。
- `RunCommand` 暴露给外部客户端后，信任边界完全依赖 `--workspace` 和启动进程的用户；文档必须写清楚。
- 长任务在 stdin 关闭时需要 abort，否则客户端退出后可能留下子进程。
