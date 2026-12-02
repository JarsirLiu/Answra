# Note：CLI 远程目标的模型目录与 Key 边界

状态：已实施

## 问题

CLI 已经可以在 TUI 内 `/connect` 到另一台 CLI host，但远程目标下的模型相关命令是半坏的：

- `/model` 打开模型选择面板时，远程目标的 `ModelCatalog` 是 `EMPTY_MODEL_CATALOG`，列表永远为空，也不报错。用户无法知道远端有哪些模型。
- `/config` 沿用本机面板，能编辑 API Key；但远程目标的 `ModelCredentialStore.write()` 明确抛错，用户填完 Key 保存才看到“远程会话不保存本机模型 Key”。

根因不是作用域错了，而是远端协议只开放了模型设置的读写，没有开放模型目录查询。远端模型的 Key 在 host 的 keychain 里，controller 拿不到也不该拿，所以模型目录必须由 host 用自己的 Key 拉取。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/schema/remote/commands.ts`：新增 `list-models` 命令。
  - `packages/shared/src/schema/remote/results.ts`、`index.ts`：新增 `remoteModelListSchema`。
  - `packages/remote/src/host/hostPort.ts`、`remoteHostSession.ts`：`HostCommandPort.listModels?()` 与命令路由。
  - `packages/remote/src/controller/remoteControllerSession.ts`、`reconnect/remoteControllerConnection.ts`：controller 侧 `listModels()`。
  - `packages/remote/src/testing/fakeHostCommandPort.ts`、`packages/remote/test/session.test.ts`：fake 与往返测试。
  - `apps/cli/src/remote/host/commandPort.ts`：host 用本机 `ModelCatalog` + `ModelCredentialStore` 实现 `listModels`。
  - `apps/cli/src/cli/remoteSessionCommands.ts`：host 装配时注入模型目录与凭据端口。
  - `apps/cli/src/tui/targets/remoteTarget.ts`：远程 `ModelCatalog` 改为调用 `connection.listModels()`。
  - `apps/cli/src/tui/panels/configForm.ts`、`configPresentation.ts`、`ConfigPanel.tsx`、`ConfigList.tsx`、`panelHandlers.ts`、`runTui.tsx`：远程目标隐藏 API Key 行并提示 Key 由 host 管理。
- UI/进程/协议/持久化表面：
  - UI：`/model` 在远程目标下显示 host 返回的真实模型列表；`/config` 在远程目标下不显示 API Key 行，底部提示在 host 机器上配置。
  - 进程：不新增进程；模型目录查询走现有 controller/host 链路。
  - 协议：新增一条命令，不新增 capability 值，不改协议版本。
  - 持久化：远端 Key 不离开 host；controller 只保存连接码。
- 相关 Note：
  - [CLI TUI 内 `/connect` 远程 controller](./2026-12-01-cli-tui-remote-controller-connect.md)
  - [远程 controller 的命令作用域与桌面远程会话面板](../../proposed/architecture/2026-12-01-remote-controller-scope-and-desktop-panel.md)

## 决定

- 远程模型的完整命令面是 `/model`（列表 + 切换）和 `/config`（远端 baseUrl / chatModel），不是本机模型配置的镜像。
- 模型目录由 host 应答：
  - `list-models` 只在 host 进程内执行，读取 host 的 `ModelSettings` 与 `ModelCredentialStore`，用远端 Key 调当前端点的 `/models`。
  - controller 只收到 `string[]`，永远不接收 baseUrl、Key 或凭据。
- `HostCommandPort.listModels` 是可选能力：
  - 未实现时 `remoteHostSession` 返回稳定错误 `invalid-command`。
  - 不得返回空数组冒充“没有模型”，否则 UI 无法区分“远端未配置”和“远端不支持”。
- `RemoteCapability` 不新增 `model-catalog`：
  - 现有 `model-settings` 已表示 host 能提供模型设置；列模型是它的子能力。
  - 新增枚举值会让仍在运行的旧 controller 在解析 welcome 时失败，属于不必要的协议破坏。
- `/config` 在远程目标下隐藏 API Key 行：
  - Key 只能由 host 本机的 keychain 管理，controller 不提供写入入口。
  - 面板底部提示“API Key 由 host 管理，请在 host 机器上运行 /config 配置”。
  - baseUrl、chatModel、answerModel 仍可修改，因为它们是远端模型设置的一部分。

## 影响表面

- 远程目标下 `/model` 面板显示 host 返回的真实模型列表；空列表不再代表“远端没有模型”，而是明确的错误或空数据。
- `/model <ID>` 仍然直接切换远端 chat 模型，不依赖列表是否成功。
- 远程 `/config` 保留 baseUrl、chatModel、answerModel，隐藏 API Key 行，并提示到 host 机器配置。
- 本机目标的 `/config`、`/model` 行为不变。
- host 未实现 `listModels` 时，远程 `/model` 显示稳定错误，而不是静默空列表。

## 曾考虑的替代方案

- **新增 `model-catalog` capability。** 舍弃。语义已被 `model-settings` 覆盖，新增枚举值会破坏旧 controller 的 welcome 解析，收益低于兼容成本。
- **controller 用远端 baseUrl 自己请求 `/models`。** 舍弃。请求需要 API Key，而 Key 只在 host；把 Key 发给 controller 等于扩大授权面。
- **远程 `/config` 整面板禁用。** 舍弃。远端 baseUrl 与模型 ID 仍需要调整；只禁用 Key 行即可，不需要把整个设置面板关掉。
- **`listModels` 缺省时返回空数组。** 舍弃。空数组会被 UI 显示为“没有可用模型”，掩盖 host 不支持该命令的事实；必须返回稳定错误。
- **把模型目录并入 `settings-snapshot`。** 舍弃。模型目录是可能超时和失败的端点请求，不该拖慢每次握手；独立命令可按需查询并独立报错。

## 后果与防回退

- 远端 API Key 只能存在于 host 进程；`list-models` 的返回值不得包含 baseUrl、Key、认证头或供应商响应体。
- `HostCommandPort.listModels` 未实现时必须报 `invalid-command`；新增 host 不得用空列表兜底。
- 新增远程模型能力优先扩展 `list-models` 或 `model-settings` 的方法，不新增 `RemoteCapability` 枚举值；确需新增时必须同时决定协议版本或前向兼容解析。
- 远程 `/config` 不得重新暴露 API Key 输入；如需支持远端 Key，只能另设 host 侧写入流程，并明确授权语义。
- `ModelCredentialStore` 在远程目标下仍是 fail-closed：`write`/`clear` 抛错，防止调用方误以为在改本机 Key。

## 验证

- `packages/remote/test/session.test.ts`：
  - `lists models through the host port`：controller 经 `list-models` 拿到 host 返回的模型列表。
  - `rejects the model catalog when the host does not expose it`：host 未实现时返回 `invalid-command`。
- `apps/cli/test/remote/host/remoteHostAdapter.test.ts`：
  - `lists models with the host's own key without exposing it`：host 用 `ModelCredentialStore` 的 Key 调用 `ModelCatalog`，入参为远端 `baseUrl` 与 Key。
- `apps/cli/test/tui/panels/configPresentation.test.ts`：`hideApiKey` 时排除 `apiKey` 行。
- `apps/cli/test/tui/panels/configPanel.test.tsx`：远程数据下不显示 API Key 行，显示 host 管理提示。
- 全量 `pnpm --filter @answra/remote test`、`pnpm --filter @answra/cli test`。

## 风险

- 远端模型的 `/models` 请求可能较慢；面板已经异步加载，失败时显示错误而不是空列表。
- 若 host 的模型端点不支持 `/models`，`/model` 列表会报错，但 `/model <ID>` 直接切换仍然可用。
- 桌面端远程面板尚未实现；将来复用时必须继续遵守“Key 只在 host”的边界，不得把 `list-models` 改成返回凭据。
