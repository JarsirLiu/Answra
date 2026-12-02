# Note：CLI 命令作用域与远程能力契约

状态：已实施

## 问题

CLI 已经能在 TUI 内 `/connect` 到另一台 CLI，但“命令作用在谁身上”不是数据，而是闭包。`apps/cli/src/tui/runTui.tsx` 把 `getSession`、`deleteSession`、`compactConversation` 全部接到 `targetController.controller`，命令本身不知道自己作用于本机还是远端，任何作用域判断都只能靠 handler 自觉。

能力声明同样不可信，而且已经漂移：

- `apps/cli/src/remote/host/commandPort.ts` 手写 `CAPABILITIES = ["coding", "model-settings"]`，但 `listSessions` 已实现，`sessions` 没声明。
- `apps/desktop/src/main/remote/host/commandPort.ts` 手写另一份 `["conversation", "sessions"]`，并用 `settings()` / `applyModel` 抛错的 stub 冒充“不支持模型设置”。

两份手写表、两种错法，说明“声明”和“实现”之间没有机械约束。

后果已经可见：

- `/delete`、`/compact` 在远程下报“当前宿主不支持会话历史 / 手动压缩”。
- `/skills` 在远程下静默返回空列表（`CodingSession.listSkills()` 的 `?? Promise.resolve([])`），用户以为远端没有 skill。
- `/sessions` 现在能用，但 host 没声明 `sessions`；一旦客户端按能力做门禁，它会立刻断。

同时，`remoteCapabilitySchema` 是闭合 `z.enum`，嵌在 `strictObject` 的 hello/welcome 里。新增一个能力值会让仍在运行的旧 controller 解析 welcome 失败，所以此前不敢加 `model-catalog`。这使“补能力”与“不破坏旧客户端”被人为对立。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/schema/remote/capabilities.ts`：能力枚举与开放解析。
  - `packages/remote/src/host/hostPort.ts`、`capabilities.ts`：能力派生与端口形状。
  - `packages/remote/src/host/remoteHostSession.ts`：命令路由与缺能力兜底。
  - `apps/cli/src/tui/commands/catalog.ts`、`dispatch.ts`、`ports.ts`：入口可用性与命令族端口。
  - `apps/cli/src/tui/targets/target.ts`、`localTarget.ts`、`remoteTarget.ts`：目标暴露能力集。
  - `apps/cli/src/session/codingSession.ts`：`listSkills` 的静默兜底。
  - `apps/cli/src/remote/host/commandPort.ts`、`apps/desktop/src/main/remote/host/commandPort.ts`：删除手写能力表。
- UI/进程/协议/持久化表面：
  - 协议：能力数组的解析方式；新增 `delete-session`、`compact-conversation`、`list-skills` 命令。
  - UI：远程下 `/delete`、`/compact`、`/skills` 的可用性与拒绝文案。
  - 进程：不新增进程。
  - 持久化：不涉及。
- 相关 Note：
  - [远程 controller 的命令作用域与桌面远程会话面板](../../proposed/architecture/2026-12-01-remote-controller-scope-and-desktop-panel.md)
  - [CLI TUI 内 `/connect` 远程 controller](../feature/2026-12-01-cli-tui-remote-controller-connect.md)
  - [CLI 远程目标的模型目录与 Key 边界](../feature/2026-12-02-cli-remote-model-catalog.md)
  - [移动端远程 controller 与 P2P](../../proposed/architecture/2026-11-21-mobile-remote-controller-p2p.md)

## 决定

### 1. 归属判定：哪些进包，哪些留在端

先回答“作用域放 package 下是否合理”。答案是拆开，判定规则三条，按顺序使用：

| 关注点 | 唯一事实来源 | 归属 | 判定依据 |
| --- | --- | --- | --- |
| 远程能力词汇、能力数组解析 | `remoteCapabilitySchema` | `packages/shared` | 两个 host（CLI、desktop）已在消费，mobile controller 将消费 |
| host 能力派生 | `HostCommandPort` 形状 | `packages/remote` | 与宿主无关的协议事实，不依赖终端 |
| 命令可用性 `availability` | `TuiCommandSpec` | `apps/cli` | 只有 slash 入口存在，单消费者 |
| 命令依赖 `requires` | `TuiCommandSpec` | `apps/cli` | 声明“这条命令需要什么”，属入口策略 |
| 命令族窄端口 | `TuiCommandDeps` 拆分 | `apps/cli` | TUI 的依赖注入形态，desktop 面板不用 |

规则：

1. **第二消费者决定归属。** 第二个端真实复用才上提；只有一个端用的一律留在端内。
2. **变化原因决定边界。** 随远程协议变的进包，随 CLI 交互变的留端；变化频率与原因不同就不该同包。
3. **依赖方向不可逆。** 作用域进包会让 `@answra/remote` 认识“命令”，把 slash 概念泄漏给 desktop 与 mobile，违反既有的“remote 包不 import 客户端概念”。

必须同时划清一条容易误伤的边界：**“命令依赖哪个能力”的声明留在各端入口，不等于各端维护支持表。** 声明的是“我需要什么”，事实仍然是 host 的 `capabilities`。CLI 写 `/delete → session-delete`，桌面写“删除入口 → session-delete”，两行声明共享一个事实源。被禁止的是两端各自维护“host 支持 / 不支持”的清单。

### 2. 能力：从实现派生，不手写

`packages/shared` 把能力数组改成开放解析、领域类型保持闭合：

```ts
export const remoteCapabilitiesSchema = z
  .array(z.string())
  .transform((values) => values.filter(isRemoteCapability));
```

- 新 host 发新能力，旧 controller 解析成功并丢弃未知值，`includes` 为 false，入口保持关闭。这是正确降级。
- 加能力不再需要协议版本升级，也不需要两端同时发版。
- 必须配一条测试：含未知能力的 welcome 在旧解析路径下不抛错且被过滤。

`packages/remote` 新增纯函数 `hostCapabilities(port)`，能力由端口形状直接推出：

| 能力 | 派生条件 |
| --- | --- |
| `conversation` | `send` 存在 |
| `sessions` | `listSessions` 存在 |
| `session-delete` | `deleteSession` 存在 |
| `compaction` | `compactConversation` 存在 |
| `skills` | `listSkills` 存在 |
| `multi-bot` | `listBots` 与 `selectBot` 同时存在 |
| `team`、`handoff` | 由 `send` 支持的 selection 决定 |
| `model-settings` | `settings` 存在 |

配套约束：

- `HostCommandPort.settings`、`applyModel` 改为可选，删除 desktop 的抛错 stub。stub 是“声明未实现”的另一种说法，正是本次要消灭的形态。
- 完备性测试遍历 `remoteCapabilitySchema.options`，断言每个值都有派生规则，且反向不产生未知值。这样“加了方法忘了声明”“声明了没实现”两类 bug 同时消失。
- `coding` 不派生。它是 host 的产品角色（是不是 CLI coding host），不是可执行操作；角色与能力混在同一枚举是已知债务，本轮保留显式声明，避免重开协议字段。
- `team`、`handoff` 当前没有任何 host 实现，派生规则固定为 `false`；将来接入团队远程时必须改成显式角色标记，不得放宽为“有 send 就声明”。

### 3. 入口可用性：一个字段、一个纯函数

```ts
export type TuiCommandAvailability = "any" | "local" | "remote";
```

只加 `availability`，不加 `scope` + `mode` 双字段：两者语义重叠，而只有一个是强制的，另一个必然退化成注释，形成双真相源。

| 命令 | availability | requires |
| --- | --- | --- |
| `/connect` | `local` | — |
| `/disconnect` | `remote` | — |
| `/remote`、`/login`、`/logout`、`/status` | `local` | — |
| `/help`、`/exit` | `any` | — |
| `/sessions`、`/resume` | `any` | `sessions` |
| `/delete` | `any` | `session-delete` |
| `/compact` | `any` | `compaction` |
| `/skills` | `any` | `skills` |
| `/model`、`/config` | `any` | `model-settings` |
| 消息、图片、Esc、`/new`、`/clear` | target 内执行 | — |

账号三件套与 host 生命周期固定 `local`：登录态和 host key 都属于 controller 本机，远程 host 的账号不由 controller 管理；`/remote` 只能操作本机 host。`/exit` 是 `any`，但语义始终只退出本机 TUI，远端 host 与会话保留。

`TuiTarget` 增加 `capabilities: ReadonlySet<RemoteCapability>`；本机目标返回全集常量，分派层没有 local/remote 分支。

唯一谓词与固定顺序：

```ts
availabilityDenial(spec, targetKind)   // 入口可用性
accessDenial(spec.access, runtime)     // 运行状态
capabilityDenial(spec.requires, target.capabilities)  // 执行能力
```

返回第一个非空文案。`dispatch.ts` 文件头写明顺序；6 条命令 × 2 种目标做真值表测试。

帮助当前是单一列表，本轮不分组，也不预留 `helpGroup` 字段——没有第二个展示消费者之前不加纯装饰字段。需要分组时再按展示需求单独加，且不得参与任何判定。

### 4. 作用域的类型强制：按命令族切窄端口

`TuiCommandDeps` 当前是 20 多个可选字段的聚合接口，任何 handler 都能拿到 `connectRemote`，作用域只能靠自觉。按命令族切成语义端口：

```ts
interface CommandDepsBase { store; runtime; }
interface TargetDeps extends CommandDepsBase { getSession; activateSession; ... }
interface RemoteDeps extends CommandDepsBase { connectRemote; disconnectRemote; activeRemoteTarget; }
interface HostDeps   extends CommandDepsBase { startRemoteHost; activeRemote; }
```

`handleConnect(deps: RemoteDeps)` 看不到 `getSession`，就不可能作用在错误目标上。约束从“运行时声明”升级为“编译期保证”，`dispatch` 只剩按 kind 的窄分派。

增量实施，不必一次拆完：先按命令族分组，再逐族收窄类型。

### 5. 远端补齐：固定链路，缺能力 fail-closed

落层顺序不可乱：`commands.ts` → `hostPort.ts` → `remoteHostSession` 的 `require*` → controller → `remoteCodingSessionHost` → `commandPort`。三条命令各自独立提交、独立往返测试。

必须同时修掉 fail-open：`CodingSession.listSkills()` 的 `?? Promise.resolve([])` 改为抛明确错误。远端未声明 `skills` 时，面板显示“远端不支持 skill 目录”，而不是空列表。

错误码不再新增。`remoteErrorCodeSchema` 同为闭合枚举，新增 `unsupported-capability` 会破坏旧 controller 的 `command-error` 解析；能力预检已在客户端拦住，host 侧继续用 `invalid-command` 做防御纵深。

### 6. 实施进度

- 批次 1（能力契约）已实施：能力数组开放解析、`hostCapabilities(port)` 派生、删除两个 host 的手写常量与 desktop 的抛错 stub、CLI host 开始声明 `sessions`。
- 批次 2（CLI 入口作用域）已实施：
  - 能力词汇补齐 `session-delete`、`compaction`、`skills`，`HostCommandPort` 增加三个可选方法声明，派生规则同步加上；两个 host 都尚未实现，因此远程默认关闭这三条命令。
  - `TuiTarget.capabilities` 落地：本机取协议全集，远程取 welcome 能力集。
  - `catalog.ts` 增加 `availability` 与 `requires`；`dispatch.ts` 固定为 availability → access → capability → handler，并使用 `switch + assertNever`。
  - `ports.ts` 按命令族拆成 session/model/account/host/remote/meta/skill 窄端口，handler 在编译期拿不到本族以外的依赖。
  - 新增 `availability × target` 真值表、作用域拒绝与缺能力不调用 handler 的测试。
- 批次 3（远端 `/delete`、`/compact`、`/skills`）已实施：
  - 协议新增 `delete-session`、`compact-conversation`、`list-skills` 与压缩结果 schema。
  - `remoteHostSession` 用 `require*` 路由，缺方法返回 `invalid-command`，不伪造成功。
  - controller session 与 connection 转发三条命令；CLI host 实现删除、压缩和 skill 目录。
  - `CodingSession.listSkills()` 在宿主缺能力时抛错，面板显示“不支持”而不是空列表。
  - 新增三条命令的往返测试与缺能力拒绝测试。

## 模块边界

- `packages/shared`：只放能力词汇、开放解析、远程命令与结果 schema；不 import UI、终端或 CLI 命令概念。
- `packages/remote`：放能力派生、host 端口形状、命令路由；不 import 客户端命令目录，不判断“某条 slash 命令是否可用”。
- `packages/remote-node`：不感知能力语义，只承载连接。
- `apps/cli`：拥有 `availability`、`requires` 与命令族端口；不复制“host 支持什么”的清单。
- `apps/desktop`：拥有面板入口与能力消费；不得保留手写 `CAPABILITIES` 常量，也不得用抛错 stub 表示不支持。
- 任何客户端都只做 `capabilities.has(x)`，不按命令名猜能力。

## 后果与防回退

- 能力派生与客户端门禁必须同批上线：先加门禁后派生会让 `/sessions` 立刻中断，先加派生后门禁会让旧 host 被误拒。本次按“能力派生 + CLI 门禁”同批提交。
- 新增能力值不再升协议版本；旧 controller 丢弃未知值，入口保持关闭。禁止在客户端用命令名猜能力或伪造支持。
- `CodingSession.listSkills()` 不再返回空数组兜底；任何宿主缺 `listSkills` 都必须显式报“不支持”，防止把缺失伪装成空目录。
- `apps/cli` 与 `apps/desktop` 不得重新引入手写能力表；能力只能来自 `hostCapabilities(port)`。
- 三个远端命令的落层顺序固定：`commands.ts` → `hostPort.ts` → `require*` → controller → `remoteCodingSessionHost` → `commandPort`。

## 曾考虑的替代方案

- **把整个命令作用域放进 `packages/shared` 或 `packages/remote`。** 舍弃。slash 只有 CLI 有，desktop 没有对应入口；进包会把 TUI 概念泄漏给其他端，并让宿主无关的 `remote` 包认识命令目录。
- **`scope` + `mode` 双字段。** 舍弃。两个字段语义重叠，只有 `mode` 被强制，`scope` 会退化成注释，违反“每个字段答得出谁写、从哪来、何时失效”。
- **CLI 与 desktop 各自维护支持的远程命令表。** 舍弃。两端已经各写了一份 `CAPABILITIES` 并已漂移，再加一份命令表会把漂移面扩大一倍。
- **新增 `unsupported-capability` 错误码。** 舍弃。闭合枚举会让旧 controller 解析 `command-error` 失败，收益只是文案更准；能力预检已覆盖用户路径。
- **保持能力枚举闭合，加能力时升协议版本。** 舍弃。每加一个能力都要两端同时发版，代价与收益倒挂。
- **一次性把 `HostCommandPort` 拆成能力子端口。** 本轮不做。改动面覆盖两个 host、fake 与全部往返测试，先用 `settings`/`applyModel` 可选 + 派生表拿到同等正确性；待 mobile controller 真正按能力门禁时再拆，届时以“子端口存在即能力”彻底删除派生表。
- **从方法存在推导 `coding`。** 舍弃。desktop host 也能 `send`，但它是 conversation host 而非 coding host；角色不是能力。

## 验收标准

- 可观察结果：
  - 远端补齐后，`/delete`、`/compact`、`/skills` 在远程模式下可用；host 未实现时显示“远端不支持”，不返回空列表、不抛通用错误。
  - `/connect` 在远程模式下被分派层拒绝，`/disconnect` 在本机模式下被拒绝，文案唯一。
  - `/sessions` 在远端可用，且 host 声明中包含 `sessions`。
- 自动化验证：
  - `packages/shared`：含未知能力的 welcome 解析成功并过滤。
  - `packages/remote`：能力派生完备性测试；三条新命令的往返测试；缺能力返回 `invalid-command`。
  - `apps/cli`：`availability × target` 真值表；`requires` 缺能力时拒绝且不调用命令；`listSkills` 缺能力时抛错。
  - `apps/desktop`：`CAPABILITIES` 常量消失，能力仍包含 `conversation`、`sessions`。
- 需要的实机验证：两台 CLI 互连，远端执行删除 / 压缩 / 查看 skill，断线重连后状态一致。

## 验证

- `pnpm verify` 通过：shared 102、remote 64、cli 487、desktop 465、agent 967、ui 468、config 41、tts 60、remote-node 11、mobile 6。
- 真值表：`apps/cli/test/tui/commands/availability.test.ts` 覆盖 17 条命令 × 本机/远程。
- 作用域与能力拒绝：`apps/cli/test/tui/commands/dispatchScope.test.ts` 覆盖 `/connect` 远程拒绝、`/disconnect` 本机拒绝、缺能力不调用 handler。
- 远端往返：`packages/remote/test/session.test.ts` 覆盖删除、压缩、skill 目录与缺方法返回 `invalid-command`。
- fail-closed：`apps/cli/test/session/codingSession.test.ts` 断言宿主缺 `listSkills` 时抛错。
- 实机：两台 CLI 互连后远端删除、压缩、查看 skill，断线重连状态一致（待实机执行）。

## 风险

- 开放解析会丢弃未知能力，旧客户端看不到新能力；这是有意降级，不做兼容层，也不在日志里伪造支持。
- 能力派生与 `sessions` 门禁必须同批上线。先加门禁后派生，会让当前可用的 `/sessions` 立刻中断。
- 三处手写能力表删除前，派生结果可能与既有行为不同（CLI 会多出 `sessions`，desktop 会少掉不对应的声明）；需要逐端核对并补测试，不能只看编译通过。
- `coding` 角色与能力混用是已知债务，本轮不拆协议字段；将来若要按角色做更多门禁，必须先把角色从能力枚举中分离。
- 窄端口拆分会让 `ports.ts` 短暂出现两套形态；必须在一个 PR 内完成单族迁移，避免长期并发。
