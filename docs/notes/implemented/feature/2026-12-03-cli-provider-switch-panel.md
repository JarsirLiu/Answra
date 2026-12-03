# Note：CLI `/provider` 厂商切换面板

状态：已实施

## 问题

CLI 已经会把换下来的模型配置写进 `config.json` 的 `model.saved`，但没有入口读回来：`/config` 只能编辑当前生效的一份配置，`/model` 只替换模型 ID。用户从 DeepSeek 切到通义千问后，想切回 DeepSeek 只能重新填端点和模型；Key 虽然还留在 `model-api-key:deepseek`，却用不上。

桌面已有「已保存」列表；CLI 在连接远程 host 后，新建会话、发送和模型设置都在 host 上执行，如果只做本机切换，用户还得 `/disconnect` 回本机改配置，行为与「远程目标是当前唯一执行面」不一致。

## 涉及范围

- 代码/模块：
  - `packages/config/src/{modelPresets,index}.ts`
  - `packages/shared/src/schema/remote/{modelSettings,commands,capabilities,index}.ts`
  - `packages/shared/src/model/catalog.ts`
  - `packages/remote/src/host/{hostPort,remoteHostSession,capabilities}.ts`
  - `packages/remote/src/controller/remoteControllerSession.ts`
  - `packages/remote/src/reconnect/remoteControllerConnection.ts`
  - `packages/remote/src/testing/fakeHostCommandPort.ts`
  - `apps/cli/src/model/{ports,settingsService}.ts`
  - `apps/cli/src/remote/host/commandPort.ts`
  - `apps/cli/src/remote/controller/modelSettings.ts`
  - `apps/cli/src/cli/remoteSessionCommands.ts`
  - `apps/cli/src/tui/{panelHandlers,runTui}.tsx`
  - `apps/cli/src/tui/app/{App,viewStore}.tsx`
  - `apps/cli/src/tui/panels/{ProviderPicker,ProviderRowList,providerPresentation,panel,configForm,ConfigPanel}.ts*`
  - `apps/cli/src/tui/commands/{catalog,access,dispatch,handlers/model}.ts`
  - `apps/desktop/src/main/conversation/modelSettings.ts`（仅复用共享身份匹配）
- UI/进程/协议/持久化表面：
  - TUI 新命令 `/provider`（别名 `/providers`）与厂商面板；
  - 远程协议新增 `settings-saved`、`settings-activate-saved` 命令与 `model-saved` 能力；
  - 持久化仍是 `config.json` 的 `model.local` / `model.saved`，不升版本；
  - 远程 host 的模型 Key 改为每次发送时按当前 `providerId` 解析。
- 相关 Note：[多厂商模型配置的保存与切换](../../proposed/architecture/2026-12-01-model-config-presets.md)、[对话模型的厂商目录与按 provider 隔离 Key](../architecture/2026-12-01-chat-model-provider-catalog.md)。

## 决定

### 命令与面板

- 新增 `/provider`（别名 `/providers`），`availability: "any"`，`requires: "model-saved"`。本机能力集包含该能力；远程目标只有 host 显式声明时才开放。
- 面板一次列出全部厂商：当前项优先，其次是已保存项，最后补齐 `CHAT_PROVIDER_CATALOG` 里尚未配置的厂商与自定义入口；同一 provider 只出现一行。`↑/↓` 选择，Enter 切换或进入配置，Esc 关闭。这样只有一家配置时也不会看起来「只有一个厂商」。
- 当前项不产生切换目标；`saved` 行提交 `{ providerId, baseUrl }`，不带 Key。
- 未配置行（含 `custom`）直接打开现有 `/config` 表单，预填目录端点、清空模型并聚焦 Chat 模型（`custom` 焦点在 Base URL）。不再有独立的「添加厂商」阶段，也不用先按 `a`。
- 不提供删除入口；切走即保留，清空配置才等于不再使用。v1 不做 `/provider <id>` 参数形式。

### 端口与远程协议

- CLI `ModelSettings` 增加 `savedModels()` 与 `activateSaved(target)`。本地实现读 `config.model.saved`，用 `findSavedLocalModel` 按 `providerId + baseUrl` 匹配后走 `activateLocalModel`。
- 远程不把 `saved` 塞进 `RemoteModelSettingsView`：该 view 是 `strictObject`，新增字段会让旧 controller 解析新 host 的 welcome 失败。改为两条新命令 `settings-saved` / `settings-activate-saved`，返回新的 `RemoteSavedModelList`。
- 新能力 `model-saved` 由 `HostModelSettingsPort.saved` 与 `activateSaved` 同时存在才派生；旧 host 不声明，新 controller 自动关闭 `/provider`，旧 controller 丢弃未知能力。
- 远程 Key 只留在 host：controller 不读、不传；本地切完配置后才按新 `providerId` 读 keychain。

### host 的 Key 解析

`createRemoteCodingHost` 从固定 `accessToken` 改为 `resolveAccessToken()`，`createConversation` / `send` / `compactConversation` 每次调用时解析当前 `providerId` 的 Key。否则在 host 上切厂商后，配置和端点切了，下一轮请求仍用 host 启动时那家厂商的 Key。

## 影响表面

- `/provider` 有本机与远程两个入口；远程入口取决于 host 是否声明 `model-saved`。
- 切换后当前会话立即应用新端点/模型；本地缺 Key 时仍完成切换，并打开 `/config` 聚焦 API Key 行。
- 远程只切换 host 的配置；Key 是否已配置由 host 决定，controller 不展示逐条 Key 状态。
- 旧版 CLI host 不支持 `/provider`，提示缺少 `model-saved` 能力；桌面远程 host 没有模型设置端口，和 `/config` 一样不开放。

## 曾考虑的替代方案

- **只做本机 `/provider`，远程维持现状：** 舍弃。远程目标下所有会话都在 host，切换还要先回本机改配置，和 `/config`、`/model` 已有的远程能力不一致。
- **把 `saved` 直接加进 `RemoteModelSettingsView`：** 舍弃。`strictObject` 会破坏旧 controller 对 welcome 的解析；新命令能把兼容边界收在能力声明上。
- **远程切换复用 `settings-add-local`：** 舍弃。`addLocal` 只收 `baseUrl`/`chatModel`，会按端点重新推断 `providerId`；桌面写入的条目若显式带着另一家 `providerId`，会落到错误的 keychain account。`activateSaved` 必须按目标身份提交。
- **给凭据端口加 `readFor(providerId)`：** 舍弃。现有 `read()` 已按当前配置解析 provider，切换时先写配置再读即可；新增按条目读 Key 会把「哪些条目有 Key」带进 UI，超出本次范围。
- **只列当前项与已保存项、另设「添加厂商」阶段：** 舍弃。用户只有一家配置时面板看起来只有一家厂商，误以为目录里没有其它选项；把未配置厂商直接放进主列表更直观，也省掉一层按键。
- **保持 host 启动时的固定 Key：** 舍弃。切厂商后必然拿旧厂商的 Key 发请求，功能表面可用、实际 401。
- **面板逐条标记「缺 Key」：** 舍弃。没有按条目读凭据的端口；标记会引出新的凭据接口和远端 Key 存在性协议，v1 只在切换后检查当前项。

## 后果与防回退

- `ModelSettings` 的两个新方法是必需实现；`withLocalProviderProfiles`、`runTui` 的活动目标代理、远程 controller 适配都必须转发，不能退回只实现旧五方法。
- `model-saved` 必须由 `saved` 与 `activateSaved` 同时存在才声明；只实现一半会让面板打开后点击报 `invalid-command`。
- 不要把 `saved` 加进 `RemoteModelSettingsView`；兼容方案固定为新命令 + 新能力。
- host 不得重新缓存启动时的 Key；`resolveAccessToken` 必须在 create/send/compact 时调用。
- 面板不提供删除与参数形式；需要脚本化切换时另加命令，不改变现有切换身份规则。
- 恢复上一个进程遗留的 queued Turn 时，token 来自会话创建/上一次发送；正常发送路径每次都会重新解析。

## 验证

- `packages/config`：`findSavedLocalModel` 覆盖目录厂商、`custom` 按端点、未命中与未知 provider 收敛。
- `packages/shared`：两条新命令、`model-saved` 能力与 summary 拒绝 Key 字段。
- `packages/remote`：host 能力派生、fake host 的 `saved`/`activateSaved` 往返、未实现时拒绝。
- `apps/cli`：本地 `savedModels`/`activateSaved`；面板一次列出全部厂商、当前/已保存/未配置三种行、未配置行打开 `/config`、失败保留；`/config` 预填与焦点；handler 的「先写配置再读 Key」「缺 Key 打开 `/config`」「远程不读本机 Key」；host 每次 send 解析 Key；`/provider` 命令元数据与能力门禁。
- 门禁：`pnpm verify`、`pnpm notes:check`。
- 实机：在本机配置两家 Key 后执行 `/provider` 往返切换并各发一条消息；远程 host 同样验证切换后下一轮使用新厂商 Key。
