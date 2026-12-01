# Note：远程重连预算与链路存活检测——§7.1 首版验收项未落地

状态：提案

> 实施进度（2026-12-01）：A 段第 1 条“重连预算改为时间预算唯一终态”已落地，见 [CLI TUI 内 `/connect` 远程 controller](../../implemented/feature/2026-12-01-cli-tui-remote-controller-connect.md)。应用层心跳、ICE `disconnected` 自愈计时与唤醒重建仍未实现；本 Note 其余内容继续作为提案。

## 问题

用户在远程 TUI 里操作家里 host，网络抖动十秒、或 host 所在电脑休眠十几秒之后，控制器直接进入 `remote-unreachable` 并永久关闭；即使对端已经恢复，也必须退出重进、重建连接对象才能继续。

这不是边缘场景。Windows 笔记本合盖即睡，台式机默认也可能在十几分钟无操作后进入睡眠；系统睡眠期间网络栈直接断开，PeerConnection 必然失效。

问题不在于"断线"，而在于**当前实现与仓库已经写下的首版验收标准不一致**。[远程 CLI 控制——信令与 P2P 直连数据面](../architecture/2026-11-13-remote-control-p2p-signaling.md) 的 §7.1 与验收标准要求：

| 文档位置 | 要求 |
| --- | --- |
| 第 337 行 | L2 数据面：先等 15 秒 ICE 自愈，连续 3 次重建失败或 120 秒才 `remote-unreachable` |
| 第 340、525 行 | 应用层 `ping` / `pong`，5 秒间隔，连续 3 次丢失进入 `interrupted` |
| 第 523 行 | 网络切换或 15 秒内短时断网后，controller 自动回到 `open` |
| 第 524 行 | 信令断开后指数退避重连，120 秒内恢复不销毁房间 |
| 第 349 行 | 唤醒后先重建信令和 WebRTC |
| 第 477 行 | 阶段 4.5 弱网恢复"是首版验收项，不是可选的后续增强" |

逐条对照当前代码，实际行为如下。

### 1. L1 的 120 秒预算不存在

`packages/remote/src/reconnect/policy.ts` 同时声明两个预算：

```ts
export const REMOTE_RECONNECT_BASE_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
export const REMOTE_RECONNECT_MAX_ELAPSED_MS = 120_000;
export const REMOTE_RECONNECT_MAX_ATTEMPTS = 3;
```

而 `next()` 先判次数：

```ts
if (this.attempts >= this.maxAttempts || elapsedMs >= this.maxElapsedMs) {
  return { kind: "exhausted", attempts: this.attempts, elapsedMs };
}
```

前 3 档退避是 1 + 2 + 4 秒，因此约 7 秒（±20% 抖动，5.6–8.4 秒）后必然 `exhausted`，`elapsedMs` 永远到不了 120 秒。`8/16/30` 三档和"总预算 120 秒"都是不可达分支。

注释与常量互相矛盾：注释写"最多 30 秒""总预算 120 秒"，行为是"7 秒放弃"。

### 2. L1 与 L2 两个语义不同的预算被合并成一个

文档里两者职责不同：L1 是信令 WebSocket 的退避重连（1/2/4/8/16/30 秒，120 秒预算），L2 是数据面重建（3 次）。代码只有一个 `RemoteReconnectPolicy` 实例，于是"L2 最多 3 次重建"被执行成"L1 最多 3 次重试"。

同时，代码里没有"保留信令、只重建 peer"的路径：每次重试都经 `createAttempt()` 重新换 ticket、重新 `join`。信令协商本身也按文档第 280 行只允许一次 offer/answer，第二次直接拒绝。因此文档描述的 L2 在当前实现里完全不存在。

### 3. 没有应用层心跳

`packages/shared/src/schema/remote/` 内没有任何 `ping` / `pong` / `heartbeat` 帧。`packages/remote-node/src/nodeWebRtcLink.ts` 的失联检测只有四条：

```ts
this.peer.onStateChange((state) => {
  if (state === "failed" || state === "closed") this.close(`peer-${state}`);
});
channel.onClosed(() => this.close("channel-closed"));
channel.onError(() => this.close("channel-error"));
// send 抛错时 close("send-failed")
```

系统睡眠、NAT 半开、运营商中间设备静默丢包时，这些事件可能长时间不触发。用户会看到"已连接"，实际对面已经不可达，直到下一次发送才暴露。

### 4. 没有 ICE 自愈等待

`nodeWebRtcLink` 收到 `failed` 立即 `close()`，没有文档要求的 15 秒等待。`disconnected` 状态完全未处理——这一半符合"先等"的意图，但没有计时器去判定"等够了"。

### 5. 终态不可恢复

`packages/remote/src/reconnect/remoteControllerConnection.ts` 的 `fail()`：

```ts
private fail(error: unknown): void {
  ...
  this.closed = true;
  this.setState("closed");
}
```

`connect()` 见到 `this.closed` 立即拒绝。唯一出路是在组合根构造新的连接对象，而桌面 main、CLI 和移动端都没有唤醒/回前台后重建的钩子。

### 影响范围

- **当前生产影响为零**：文档第 394 行已记录 `RemoteControllerConnection` / `RemoteControllerSession` 目前只有测试与移动端骨架类型引用，没有真实消费者。
- **修复窗口就是现在**：`apps/mobile/src/transport/` 目前只有 `timers.ts`，真实 WebRTC 适配尚未接入。若在这个状态下接入，缺陷会被固化进新宿主，并且移动端最需要的恰恰是"切后台再回来"。
- 对用户可观察的后果：短时网络抖动与系统睡眠都表现为"连接彻底断开，需要手动重连"。

## 涉及范围

- 代码/模块：
  - `packages/remote/src/reconnect/policy.ts`、`remoteControllerConnection.ts`、`remoteHostConnection.ts`：拆预算、终态语义、唤醒后重建入口。
  - `packages/shared/src/schema/remote/frames.ts`（或相邻文件）：新增心跳帧。
  - `packages/remote/src/liveness/`（新增）：与传输无关的心跳状态机；只依赖 `RemoteLink` 端口与注入计时器。
  - `packages/remote/src/index.ts`：导出新类型。
  - `packages/remote-node/src/nodeWebRtcLink.ts`：`disconnected` 自愈计时接线，不新增判定逻辑。
  - `apps/desktop/src/main/remote/`：`powerMonitor.on("resume")` 后重建 controller 连接。
  - `apps/mobile/src/transport/`、`apps/mobile/src/core/controller/`：`AppState` 回前台重建（随后接真实链路的同一轮）。
  - `apps/cli/src/remote/`：只为 L1 长尾行为补实机验证，不新增进程级唤醒钩子。
- UI/进程/协议/持久化表面：
  - 协议：新增双向心跳帧；不改变现有命令、事件、snapshot 与 `requestId` 语义。
  - 进程：不新增监听；仍只有出站信令与 WebRTC。
  - 状态：`RemoteControllerConnection` 的状态词汇不变（`connecting | interrupted | reconnecting | ready | closed`），只改变各状态的停留预算。
  - 持久化：不涉及；本轮不承诺 host 重启恢复。
- 相关 Note：
  - [远程 CLI 控制——信令与 P2P 直连数据面](../architecture/2026-11-13-remote-control-p2p-signaling.md)
  - [移动端远程 controller（P2P）](../architecture/2026-11-21-mobile-remote-controller-p2p.md)
  - [远程会话历史契约](../architecture/2026-11-21-remote-session-history-contract.md)

## 提案

分两段。本轮只做 A 段；B 段需要改信令服务端契约，另立 Note。

### A 段：让已文档化的 L1 行为真正成立（本 Note 范围）

**1. 退避策略按"次数 + 时间"双预算，且时间预算可达。**

`RemoteReconnectPolicy.next()` 改为：

- 先判 `elapsedMs >= maxElapsedMs`，再判次数。
- 次数上限由退避档位长度推导，而不是写死 3：默认 `min(maxAttempts ?? delays.length, delays.length)`。
- 次数用尽后不再 `exhausted`，改用最后一档（30 秒）继续，直到 120 秒预算耗尽。

结果：`1/2/4/8/16/30` 六次约 61 秒，之后每 30 秒一次，到 120 秒才 `remote-unreachable`。这与文档第 524 行一致，也覆盖"电脑睡了 30 秒又被唤醒"。

`L2` 的"3 次重建"语义在本轮不实现（见 B 段），因此不引入第二个 policy 实例，避免造出没有实现支撑的抽象。

**2. 应用层心跳，放在 `packages/remote/src/liveness/`。**

- 新增双向帧：`{ type: "ping" | "pong", nonce, sentAt }`，不携带业务语义，不参与 `requestId` 关联。
- host 与 controller 各自每 5 秒发一次 `ping`，收到任意对端帧即视为存活；连续 3 次未收到 `pong`（15 秒）判定链路丢失，进入 `interrupted` 并触发 A 段第 1 条的退避。
- 心跳状态机只依赖 `RemoteLink` 与注入的 `RemoteSignalingTimers`，不 import WebRTC、Electron 或 Node 内置；与 `RemoteSignalingSession` 采用同一依赖注入形态。
- 判定"链路丢失"不等于"关闭链路"：先进入 `interrupted`，由现有重连协调器决定何时 `close`。

**3. ICE `disconnected` 的 15 秒自愈计时放在链路层，判定放在领域层。**

`NodeWebRtcLink` 只在 `disconnected` 时上报状态，不自行 `close`；`failed` / `closed` 仍立即 `close`（这两者是终局，等 15 秒没有意义）。15 秒的判定归 `RemoteLink` 上的状态观察者，由 `RemoteControllerConnection` 按注入计时器抛出。

`react-native-webrtc` 接入时复用同一条判定，不另写一套。

**4. 唤醒与回前台重建，由组合根执行，不改终态语义。**

- 保持 `fail()` 的终态：不在已 `closed` 的对象上复活状态，符合"状态单写者"。
- 桌面 main 监听 `powerMonitor.on("resume")`，若当前连接处于 `closed` / `remote-unreachable`，新建 `RemoteControllerConnection` 并重连；若仍处于 `interrupted`，只触发一次 `reconnectNow()`。
- 移动端由 `AppState` 从 `background` 回到 `active` 触发同一入口。
- CLI 没有跨平台 resume 事件，不伪造：依赖 A 段第 1 条的长尾自然恢复，并在文档里写明这是 CLI 的已知差异。

**5. 明确不做。**

- 不改成无限重试：与文档第 349、522 行"host 进程若已退出，controller 直接报 `remote-disconnected`，不做无限重试"冲突，且会让"host 已死"表现为长时间假重连。
- 不引入 TURN / relay 兜底：与本 Note 无关，维持文档第 354 行的既有取舍。
- 不在本轮实现 L2 同信令重建（`connectionId` + 多次 offer/answer）：需要信令服务端支持多代协商，属独立决策。

### B 段：L2 同信令重建（另立 Note，不在本轮）

文档第 337、342 行描述的"保留信令、用新 `connectionId` 重新 offer/answer、丢弃旧代际 SDP/ICE"要求服务端从"每个房间一次 offer/answer"改为"可按代际重启"。这同时影响 `RemoteSignalingNegotiation`（当前显式拒绝第二次 offer/answer）与 AnswraSite 的路由规则。在本轮先做 L1 + 心跳，可以让"电脑睡几十秒"这一主场景恢复；L2 只影响"信令仍在但 peer 已死"的窄场景，代价与收益需要单独评审。

## 根因

1. **两个独立预算被压成一个常量组**：`maxAttempts = 3` 与 `maxElapsedMs = 120_000` 同时存在且前者先触发，导致时间预算成为死代码。根因是缺少"预算由档位推导、次数用尽后降频"的规则。
2. **链路存活没有协议层事实**：只依赖 WebRTC 自身的状态事件，而半开连接在协议上是"既没关闭也没数据"，必须靠应用层心跳才能确定性判定。
3. **唤醒被当成普通断线**：系统睡眠不是网络切换，恢复时对端可能已经换 IP、ICE 候选全部失效，需要显式重建入口；当前没有任何宿主监听系统唤醒。
4. **终态设计正确，但缺少终态之后的入口**：`fail()` 一次性关闭本身是对的（避免状态复活），缺的是组合根在唤醒时新建对象的调用点。

## 修复

- 改 `RemoteReconnectPolicy`：双预算判定顺序、次数由档位推导、次数用尽后降频到 30 秒直至 120 秒。
- 新增 `packages/remote/src/liveness/`：`RemoteHeartbeat`，5 秒间隔、3 次丢失、只依赖端口与注入计时器。
- `packages/shared/src/schema/remote/`：新增心跳帧与对其的版本兼容处理（未知帧按现有 `invalid-frame` 处理，不影响旧端）。
- `NodeWebRtcLink`：`disconnected` 上报而非 `close`；`failed` / `closed` 行为不变。
- `RemoteControllerConnection` / `RemoteHostConnection`：接心跳判定与 15 秒自愈计时，状态词汇不变。
- `apps/desktop/src/main/remote/`：`powerMonitor` 唤醒重建；`apps/mobile` 由 `AppState` 触发同一入口。
- 补测试：见验收标准。

## 曾考虑的替代方案

- **把 `maxAttempts` 直接提到 999，让它自然撞上 120 秒预算。** 舍弃。虽然最省事，但 3 档之后的 30 秒长尾会把"host 已退出"也拖到 120 秒才报错，与文档第 349、522 行要求的"host 进程已退出就直接报 `remote-disconnected`"冲突。次数用尽后降频、但保留 host 侧显式退出信号，才能同时满足两者。
- **只加心跳，不改预算。** 舍弃。心跳只解决"假在线"，7 秒终态仍然存在；网络抖动 10 秒依旧永久断开，用户问题不收敛。
- **只改预算，不加心跳。** 舍弃。系统睡眠时链路可能既不触发 `close` 也不送帧，改预算会让控制器在"看起来还连着"的状态下空转 120 秒。
- **在 `fail()` 里把 `closed` 改回 `false`，让同一个对象复活。** 舍弃。违反"状态单写者"，且会让"已终止"和"可重试"两个语义挤在同一个字段上；由组合根新建对象更干净。
- **把心跳放进 `NodeWebRtcLink`。** 舍弃。心跳是传输无关的存活判定，放进 Node 适配会让移动端重写一遍；放在 `@answra/remote` 才能两端一份。
- **用 WebRTC 自带的 `onIceConnectionStateChange` 超时替代应用层心跳。** 舍弃。文档第 340 行已明确说明半开连接可能既不触发 close 也不送帧，ICE 状态不足以判定业务链路可用。
- **本轮连 L2 一起做。** 舍弃。需要改信令服务端契约与 `RemoteSignalingNegotiation` 的"只允许一次 offer/answer"假设，属于独立决策；先做 L1 + 心跳已覆盖系统睡眠与短时切网这两个主场景。
- **给 CLI 伪造唤醒事件（轮询系统时间跳变）。** 舍弃。不可靠且会产生新的时序 bug；CLI 用长尾重连自然恢复，差异写进文档即可。

## 验收标准

- 可观察结果：
  - 断开 10 秒后恢复：控制器在 `interrupted` 停留，恢复后回到 `ready`，全程不出现 `remote-unreachable`。
  - 断开 130 秒：`remote-unreachable`，且不再自行重试。
  - 链路半开（对端停止发送但连接未关闭）：15 秒内进入 `interrupted`，不依赖 `onClosed`。
  - host 进程被杀死：控制器在首次重连失败后显式报 `remote-disconnected`，不进入长轮。
  - Windows 实机：休眠 30 秒后唤醒，控制器自动回到 `ready`；休眠 1 小时（host 进程仍存活）后唤醒同样恢复。
- 自动化验证：
  - `packages/remote/test/reconnectPolicy.test.ts`：次数用尽后仍返回 `retry`（30 秒档），直到 `elapsedMs >= 120_000` 才 `exhausted`；断言 120 秒预算可达。
  - `packages/remote/test/`：新增心跳用例——收到 `pong` 保持 `ready`；连续 3 次丢失在 15 秒内触发 `interrupted`；心跳帧不进入命令 `requestId` 关联。
  - `packages/remote/test/reconnectController.test.ts`：断线 10 秒恢复的完整路径 `ready → interrupted → reconnecting → ready`；130 秒后 `closed`。
  - `packages/remote-node/test/nodeWebRtcLink.test.ts`：`disconnected` 不触发 `close`，`failed` 仍触发。
  - 架构检查：`packages/remote/src/liveness/` 不 import Electron / Node 内置 / WebRTC 库。
- 需要的实机验证：
  - Windows：笔记本合盖 30 秒与 1 小时后唤醒各一次，记录恢复耗时与是否出现 `remote-unreachable`。
  - macOS：`caffeinate` 关闭状态下的系统睡眠/唤醒一次。
  - 移动端：Android 切后台 2 分钟回前台；iOS 切后台 30 秒回前台。两者都要记录"回前台到 `ready`"的耗时。

## 风险

- **唤醒时双端同时重建**：host 与 controller 可能同时换 ticket、同时 `join`，触发 `room-conflict`（终态）。依赖服务端 120 秒房间宽限期与"新连接替换旧连接"的既有规则；实机验证必须覆盖。
- **心跳误判**：主线程长阻塞（大 transcript 渲染、GC）可能让 `pong` 延迟超过 15 秒，造成假断线。首次实现把丢失阈值定为 3 次，并在实机验证中记录误判率；若偏高，先放宽到 4 次而不是改间隔。
- **长尾重连负载**：120 秒内每 30 秒一次，单用户可忽略；同时掉线的用户群依赖现有 ±20% 抖动与服务端配额。
- **心跳帧的兼容性**：旧端收到未知帧会返回 `invalid-frame`。必须确认帧处理在版本协商之内、且不会因一次未知帧关闭连接；这需要一条显式测试，否则新老混跑会断连。
- **CLI 与桌面行为不一致**：CLI 没有唤醒钩子，唤醒后最坏要等一个退避档位（30 秒）。这是有意接受的差异，必须写进文档，不能让用户以为是两个 bug。
- **文档与代码再次漂移**：本 Note 修完后，`2026-11-13` Note 的 §7.1 与本 Note 会同时描述 L1；实施迁移到 `implemented/` 时必须把 §7.1 的状态段一并改写，避免出现两份互相矛盾的预算说明。
