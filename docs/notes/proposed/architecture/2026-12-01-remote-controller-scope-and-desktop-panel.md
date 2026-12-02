# Note：远程 controller 的命令作用域与桌面远程会话面板

状态：提案

## 问题

CLI 已经在普通 TUI 内支持 `/remote`、`/connect`、`/disconnect`，但命令目录只有运行状态策略，没有“本地 / 远程 / host”作用域。结果是：

- `/remote`、`/login`、`/logout`、`/status` 在远程模式下仍然可执行，却没有说明只作用于本机；
- `/connect` 只能靠运行时抛错拒绝重复连接；
- `/delete`、`/compact`、`/skills` 在远程目标下失败或静默返回空列表；
- `/exit` 的语义没有写清：退出本机 CLI 会不会影响远端 host、远端会话还能不能恢复。

桌面端目前只有远程 host 的 IPC（`apps/desktop/src/main/remote/remoteIpc.ts`、`RemoteHostChannels`），没有 controller。若直接把本机 chat 面板切换成远程目标，会把本机 workspace、会话、模型配置、skill 和本地工具入口混进远程会话；若桌面再实现一套远程重连、凭据和命令判断，又会与 CLI 漂移。

需要明确一条边界：**作用域与入口策略归各客户端，远程能力与执行语义归共享层和 host。**

## 涉及范围

- 代码/模块：
  - CLI 命令表面：`apps/cli/src/tui/commands/catalog.ts`、`dispatch.ts`、`handlers/remote.ts`。
  - CLI 目标切换：`apps/cli/src/tui/targets/`、`apps/cli/src/remote/controller/remoteCodingSessionHost.ts`。
  - 远程协议与能力：`packages/shared/src/schema/remote/capabilities.ts`、`commands.ts`、`errors.ts`。
  - controller 状态机：`packages/remote/src/reconnect/`、`packages/remote-node/src/startRemoteController.ts`。
  - CLI host 端口：`apps/cli/src/remote/host/commandPort.ts`、`packages/remote/src/host/hostPort.ts`。
  - 桌面 main：`apps/desktop/src/main/remote/`、`packages/shared/src/channels/remote.ts`。
  - 桌面 UI：`packages/ui/src/app/ChatFeaturePanel.tsx`、`useChatSessions.ts`、`useConversationChat.ts`，以及新的远程会话面板。
- UI/进程/协议/持久化表面：
  - CLI slash 命令目录、帮助分组、远程模式下的拒绝文案。
  - 桌面独立远程会话面板、连接表单、连接状态、transcript、图片附件、取消。
  - 桌面 controller IPC 与 `safeStorage` 连接码。
  - 远程能力声明、远程命令错误码、重连与恢复。
- 相关 Note：
  - [CLI TUI 内 `/connect` 远程 controller](../../implemented/feature/2026-12-01-cli-tui-remote-controller-connect.md)
  - [远程控制 P2P 信令](./2026-11-13-remote-control-p2p-signaling.md)
  - [远程重连预算与链路存活检测](../bug-fix/2026-12-01-remote-reconnect-budget-and-link-liveness.md)

## 提案

### 总原则

> 能力归协议，入口归各端；共享事实，不共享界面策略。

- **共享层**只回答“远程能做什么、怎么连、怎么重连、帧是什么”。
- **CLI** 决定 slash 命令怎么分组、什么模式下可用、错误怎么呈现。
- **桌面**决定远程面板长什么样、哪些区块显示、连接码怎么输入。
- 任何客户端都不得自己维护“远程支持 /delete”的硬编码表。

### 分层

| 层 | 负责 | 不负责 |
| --- | --- | --- |
| `packages/shared` | 远程帧、命令、错误码、`RemoteCapability`、桌面 controller IPC 频道 | UI、连接生命周期、Electron |
| `@answra/remote` | controller/host 协议、重连状态机、凭据记录格式 | 命令目录、窗口、UI |
| `@answra/remote-node` | 信令、WebRTC、`startRemoteHost` / `startRemoteController` | UI、领域 prompt、工具 |
| 远端 host | 实际执行 coding、工具、会话、模型能力 | 客户端命令表面 |
| CLI | slash 目录、作用域、目标切换、隐藏输入 | 远程协议、重连算法 |
| desktop main | controller 生命周期、`safeStorage`、IPC | 面板布局、slash 命令 |
| desktop UI | 远程会话面板、连接表单、状态展示 | 连接对象、密钥、远程命令语义 |

### 共享能力

> 能力解析与派生的最终设计见 [CLI 命令作用域与远程能力契约](../../implemented/architecture/2026-12-02-cli-command-scope-and-capability-contract.md)：能力数组改为开放解析，能力由 host 端口形状派生，不再手写常量。

`RemoteCapability` 是远程能力的唯一事实来源。现有值包括 `conversation`、`coding`、`multi-bot`、`team`、`handoff`、`model-settings`、`sessions`。

后续按实际实现增加，且只有 host 真正实现后才声明：

| 能力 | 覆盖 |
| --- | --- |
| `sessions` | 远端会话列表、恢复；已有 |
| `session-delete` | 远端删除会话 |
| `compaction` | 远端手动压缩 |
| `skills` | 远端 skill 目录 |
| `model-catalog` | 远端模型列表 |

客户端只做 `capabilities.includes(...)`，不根据命令名猜能力。远程命令缺失时，host 返回稳定错误码；不得返回空数组让 UI 误以为“没有数据”。若现有 `invalid-command` 不足以表达，新增 `unsupported-capability`，由 host 端口统一返回。

新增能力值会改变 `remoteCapabilitiesSchema` 的枚举。如果旧 controller 仍在运行，新增值会导致 welcome 解析失败；实施时必须同步决定协议版本升级或前向兼容的能力解析，不得默认旧客户端能读新 host。

### CLI 命令作用域

> 本节为初版草案，已被 [CLI 命令作用域与远程能力契约](../../implemented/architecture/2026-12-02-cli-command-scope-and-capability-contract.md) 细化：只保留 `availability` 一个判定字段，`scope`/`mode` 双字段被否决。以下保留以便对照。

给 `TuiCommandSpec` 增加两个客户端元数据：

```ts
type TuiCommandScope = "local" | "target" | "host";
type TuiCommandMode = "any" | "local" | "remote";
```

- `scope: "local"`：只操作本机，与活动目标无关。
- `scope: "host"`：本机 host 生命周期。
- `scope: "target"`：跟随活动目标，本地或远端执行。
- `mode`：仅用于切换类命令，分派前检查当前目标。

| 命令 | scope | mode | 说明 |
| --- | --- | --- | --- |
| `/help` | local | any | 本机帮助 |
| `/exit` `/quit` | local | any | 退出本机 CLI；远端 host 与会话保留 |
| `/login` `/status` | local | any | 本机账号与登录状态 |
| `/logout` | local | local | 远程模式先 `/disconnect` |
| `/remote` | host | any | 在本机开启 host、显示连接码 |
| `/remote revoke` | host | any | 撤销连接码并停止本机 host |
| `/remote status` | host | any | 查看本机 host 状态 |
| `/connect` | local | local | 用连接码进入远程模式 |
| `/disconnect` | local | remote | 关闭远程连接，回本机 |
| 消息、图片、Esc | target | any | 跟随活动目标 |
| `/new` `/clear` | target | any | 跟随活动目标 |
| `/sessions` `/resume` | target | any | 需要 `sessions` 能力 |
| `/config` `/model` | target | any | 远端模型设置 |
| `/delete` `/compact` `/skills` | target | any | 远端缺能力时明确报不支持 |

分派顺序固定为：先检查 `mode`，再检查运行状态 `access`，最后执行 handler。`/disconnect` 和 `/exit` 应使用 `ALWAYS_AVAILABLE`，避免远程 run 卡住时用户被“运行中”困在远程模式。

`/exit` 的语义必须固定：

- 退出本机 CLI；
- 远端 host、远端会话、transcript 不删除、不停止；
- 本机 controller 连接随进程退出；
- 下次 `/connect` 恢复上次远端会话，而不是新建空会话；
- 本机 `/remote` 开启的 host 随本机进程退出。

### CLI controller 生命周期（已实施，2026-12-02）

- `/remote revoke`：本机 host 生命周期命令，`availability: "local"`，运行中不可执行。先撤销 connection-code key，再停止 host；停止失败时恢复活动 host 引用，允许重试（key 已撤销仍按成功处理）。
- `/connect` 恢复上次远端会话：按 `hostId → conversationId` 写入 `remote/controller-state.json`（非 secret，0o600）。握手后先按记录的 id 打开会话；`/new`、`/resume`、删除当前会话时更新记录。没有记录时新建；读写失败只提示，不阻断会话。
- 状态归属：`TuiRunController.onConversationChange` 是唯一通知点，`connectRemoteTarget` 负责串行持久化；会话事实仍以 host snapshot 为准，不用本地缓存猜状态。
- `/exit` 语义不变：只退出本机，远端 host、会话与 transcript 保留。

### 桌面远程会话面板

桌面端新增**独立**远程会话面板，不把本机 chat 面板切换目标。

原因：本机 chat 依赖 `ChatFeaturePanel`、`useChatSessions`、`useConversationChat` 和本机 `DesktopBridge`，其会话状态、workspace、模型配置、skill 和工具入口都属于本机。直接复用会出现两套状态 owner，并可能把本机数据带进远程会话。

v1 只做“薄对话端”：

| 能力 | v1 |
| --- | --- |
| 粘贴连接码、连接/断开 | 做 |
| host 名称、workspace、连接状态 | 做 |
| 文本消息 | 做 |
| 粘贴或选择图片发送 | 做 |
| 取消当前 run | 做 |
| 断线重连、离线拒绝发送 | 做 |
| 显示远端工具卡片 | 做，只渲染，不执行 |
| 远端会话列表、新建、恢复 | 需要 `sessions` 能力，放 v1.1 |
| 本地 workspace、文件树、本地工具 | 不做 |
| 本地模型 Key、`/config` 等价入口 | 不做 |
| 本地 skill、AGENTS.md | 不做 |

桌面 main 新增 `DesktopRemoteControllerService`，与现有 host 服务并列：

- 使用 `startRemoteController` 建立连接；
- 连接码只存 `safeStorage`，不进入 renderer、localStorage、日志或本地聊天历史；
- 首次无保存码时，面板隐藏输入；
- 保存码失效时（本地过期、`key-expired`、`key-revoked`、`unauthorized`）清除并回到连接表单；
- 断线时保留面板与远程目标，发送被拒绝，不静默回退本机；
- 关闭面板/窗口是否断开连接由产品明确；默认保持连接，用户显式断开。

桌面 transcript 使用独立 store：

- key 为 `hostId + conversationId`；
- 不复用本机 `answra.chat.activeConversationId`；
- 不复用本机会话列表；
- 重连后按 host snapshot 追平；
- 远程工具卡片只消费 `SessionFrame` / `LiveFrame`，不在本地执行工具。

### 桌面 IPC 草案

新增 `RemoteControllerChannels`，与 `RemoteHostChannels` 并列：

```ts
interface RemoteControllerChannelMap {
  Connect: {
    request: { code?: string };
    response: RemoteControllerStatus;
  };
  Disconnect: { request: undefined; response: RemoteControllerStatus };
  GetStatus: { request: undefined; response: RemoteControllerStatus };
  Send: {
    request: {
      conversationId: string;
      text: string;
      images: readonly RemoteImage[];
    };
    response: ConversationSendResult;
  };
  Cancel: { request: { conversationId: string; turnId: string }; response: undefined };
  ListSessions?: { request: { cursor?: string; limit?: number }; response: ConversationSessionPage };
  Status: { request: undefined; response: RemoteControllerStatus };
  Snapshot: { request: undefined; response: ConversationSnapshot };
  Frame: { request: undefined; response: SessionFrame };
}
```

约束：

- renderer 只拿到状态、消息和帧，不拿到 `RemoteControllerConnection`；
- `Connect` 不接收任意 host/room/secret 字段，只接收连接码或读取已保存码；
- IPC handler 仍用 `isWindowFromSender` 校验来源；
- 频道常量与类型映射只写在 `packages/shared/src/channels/`；
- 不提供本地文件读取、workspace 查询、工具执行或模型 Key 通道。

### 实施顺序

1. CLI 作用域与分派拦截；`/remote revoke`；连接码生命周期；失效清码与重新输入；`/connect` 按 host 恢复上次会话。（CLI 部分已实施，见“CLI controller 生命周期”）
2. 共享层补 `RemoteControllerChannels`；仅在实现远程能力时增加对应 `RemoteCapability`，并处理协议兼容。
3. desktop main 增加 controller service，覆盖连接、凭据、重连、发送、取消、snapshot/frame 事件。
4. `packages/ui` 增加独立远程会话面板，先做文本、图片、取消、状态。
5. 按 `sessions` 能力补远端会话列表与恢复。
6. 再评估远程模型设置、远端 skill 浏览等高级能力；不在本轮范围。
7. 移动端后续复用同一协议、能力和 controller 语义，但保留自己的界面策略。

## 模块边界

- `packages/shared`：只放跨端类型、协议、能力与 IPC 频道；不依赖 UI、Electron、Node、Agent。
- `@answra/remote`：只放平台无关协议与状态机；不 import Electron、React、Ink、CLI、desktop。
- `@answra/remote-node`：只放 Node 侧信令与 WebRTC 适配；CLI 与 desktop main 共用，不复制重连策略。
- 远端 host：能力与执行的唯一事实来源；CLI 和桌面不得各自硬编码支持列表。
- CLI：命令目录与目标切换只属于 TUI；不把 slash 概念放进 shared，不把 CLI `CodingSessionHost` 强加给桌面。
- desktop main：拥有连接生命周期与 `safeStorage`；不得把连接对象、密钥原语暴露给 renderer。
- desktop UI：只依赖窄 controller IPC 与展示类型；不得 import `@answra/remote-node`、Electron 或 Node 模块，不创建 peer。
- 远程 Agent 只能看到远端 workspace；本地桌面不提供反向文件读取或反向工具执行通道。

## 曾考虑的替代方案

- **把命令作用域放到后端 Agent：** 舍弃。Agent 不应知道 `/exit`、`/login`、`/remote` 等客户端 UI 概念，也不该为每个客户端维护命令表。
- **CLI 与桌面各自维护远程能力清单：** 舍弃。两端会漂移，且新增能力需要改多处；能力必须由 host 声明，客户端只消费。
- **桌面直接复用本机 `ChatFeaturePanel` 并切换目标：** 舍弃。本机会话、workspace、模型配置和工具入口会与远程状态混用，容易把本地数据带进远程会话。
- **CLI 与桌面共享一份 slash 命令目录：** 舍弃。桌面没有 slash 入口，强行共享会把 TUI 概念泄漏到桌面，并限制两端交互。
- **现在抽一个统一的“命令策略框架”：** 舍弃。CLI 是 slash，桌面是面板，形态不同；共享协议和能力足够，过早抽象会增加耦合。
- **桌面远程面板直接做成独立 BrowserWindow：** 暂缓。先作为现有窗口内的独立 surface/panel，减少窗口生命周期和 IPC 复杂度；需要独立窗口时再单独设计。

## 验收标准

- CLI 命令目录能区分 `local` / `target` / `host` 与 `local` / `remote` 模式；`/connect`、`/disconnect` 在错误模式下被分派层拒绝，文案唯一。
- `/exit` 在远程模式下的行为与文案一致：退出本机 CLI，远端 host 与会话保留；再次 `/connect` 恢复上次远端会话。
- `/disconnect` 和 `/exit` 在远程 run 卡住时仍可执行，不因 `idleOnly` 被困在远程模式。
- `/remote revoke` 能撤销 connection-code key、停止 host，并使当前 controller 断开；旧码再次连接得到 `key-revoked`。
- 保存码失效时，CLI 和桌面都会清除保存码并要求重新输入，不反复使用失效码。
- 远程缺能力时，`/delete`、`/compact`、`/skills` 与桌面入口返回明确“远端不支持”，不静默空列表。
- 桌面远程面板不显示本机 workspace、文件树、本地工具、本地模型 Key 或本地 skill；只发送文本与显式图片。
- 桌面 controller 连接码只存在 main 进程与 `safeStorage`，renderer 日志、localStorage 和聊天历史中不出现明文。
- 自动化验证：
  - CLI：命令作用域、分派拒绝、`/exit`、`/remote revoke`、失效清码、远端能力缺省提示。
  - desktop main：连接状态、`safeStorage` 读写、失效清码、重连后 snapshot 追平。
  - desktop UI：连接表单、状态、transcript、图片发送、取消、能力隐藏。
  - shared/remote：能力声明、协议兼容、错误码。
- 实机：两台设备分别运行 CLI/桌面 controller，远端执行工具、粘贴图片、断线重连、退出后重新连接并恢复会话。

### 验证证据（CLI 部分，2026-12-02）

- `pnpm --filter @answra/cli typecheck` 通过。
- `pnpm --filter @answra/cli test` 通过：74 个测试文件、498 个用例；新增 state store、按 host 恢复会话、`onConversationChange` 通知和 `/remote revoke` 用例。
- `pnpm exec biome check` 通过（本次改动 17 个文件）。
- 未验证：两台真实 CLI 互连后的断线重连、host 重启恢复，仍待实机执行。

## 风险

- 新增 `RemoteCapability` 值会改变 welcome 枚举；旧 controller 可能拒绝新 host。实施时必须同步升级协议版本或做前向兼容解析，不能默认兼容。
- 桌面若复制 CLI 的 `remoteCodingSessionHost`，会形成第二套会话适配；应优先直接使用 `RemoteControllerConnection` 的会话命令，只有确需复用时再抽共享适配。
- “薄对话端”可能被认为是功能倒退；远端会话列表、模型设置、skill 浏览要按能力和阶段补，不应一次性塞进 v1。
- 关闭桌面面板/窗口但保持连接，需要有明确的产品语义；否则用户会误以为已断开，或在后台留下不可见连接。
- 连接码等同远程 shell 控制凭据；任何日志、通知、错误文本、截图或 IPC 回显泄漏都构成授权泄漏。
- 远程 Agent 访问远端文件系统是产品目标；本地桌面只允许显式文本/图片上传，不得为了“方便”增加本地文件代理。
- 远程 run 在本地退出后仍可能在 host 继续执行；重新连接时必须以 host snapshot 为准，不能根据本地缓存猜测状态。
