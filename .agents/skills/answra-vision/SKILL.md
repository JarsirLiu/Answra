---
name: answra-vision
description: Answra 产品方向与 Agent 底座的北极星速查。规划或评估新功能、新增能力域、设计工具/打断/存储等跨域能力、判断某需求该落在哪一层时使用，防止实现偏离产品总体方向。
---

# Answra 产品方向与 Agent 底座速查

本 skill 是入口索引；完整提案与决策记录见
`docs/notes/proposed/architecture/2026-10-20-product-direction-and-agent-foundation.md`
（实施后于 implemented/ 跟进）。任何能力域决策都应回到对应 Note 确认最新状态。

## 产品定位

Windows 桌面屏幕 AI 助手：围绕"屏幕上看到的、正在听的、正在写的"提供实时辅助。

五条产品支柱（全部经悬浮导航统一交互表面呈现）：

1. **屏幕问答**（截图答题、读文件问答）——已上线
2. **实时语音辅助**（面试官语音 → 建议回复；候选人麦克风 → 上下文）——在途
3. **会议助理**（实时纪要、材料整理、辅助回复）——未来
4. **文档共创**（多轮对话改写 Word 简历等）——未来
5. **跨应用微功能**（快捷键补全等）——未来

支柱之间不共享业务上下文与 profile，只共享底座机制。五条支柱的交付状态以 `docs/roadmap/` 的 RM-0001–RM-0005 为准；本 skill 只描述方向，不重复维护进度。

## 架构组织（apps/agent 内部）

```text
src/
  host.ts        Conversation/Interview worker 组合根：路由命令并连接领域模块
  worker/        AgentCommand / AgentFrame 线协议类型（唯一跨进程契约）
  core/          跨领域底座：静态 Agent 注册、模型执行器、Run 生命周期
  conversation/  多轮对话 + 一次性答题（已有）
  interview/     采集→VAD→ASR→turn→可打断回答（在途，按 10-19 Note 分阶段）
  voice/ meeting/ inline/ document/   领域平级加入；voice 未来从 interview 提升
```

依赖铁律：`domains → core`；core 不导入领域；领域之间禁止互导（`voice` 例外但只暴露端口）。`src/host.ts` 负责接线，`worker/` 只定义进程边界协议，领域专属投影和适配留在对应领域。Agent 工具由 Agent 静态注册并在 Agent 进程执行；desktop 可注入获准上下文（如工作区根目录），不得代执行 Agent 工具。采集、键鼠、窗口、密钥等桌面平台能力留在 desktop。

`core/agent` 只执行领域启动时静态注册的 Agent 定义，持有模型调用、HTTP 重试、run 生命周期和唯一 AgentEventEnvelope 写入；领域定义 prompt、上下文和工具授权，并消费同一事件更新自己的 transcript。

## 新需求落位判断（改代码前先过一遍）

1. **属于已有领域的行为变化？** → 在该域内改，先查该域 Note 的边界与防回退条款。
2. **全新场景？** → 平级加领域目录 + 组合根 + 投影 + Note；问自己能否通过"新 profile + 新命令 + 新投影"接入，而不是改 core 或别的域。
3. **需要 AI 执行工具？** → Agent 静态注册 + profile 授权，工具实现在 Agent 进程执行。desktop 只注入上下文或凭据；renderer 永不注入。
4. **需要打断/取消？** → 统一用 Run 生命周期：runId + AbortController + 过期结果丢弃，不新造取消机制。
5. **高频媒体流？** → 沿用 bounded queue + credit 窗口的 ingress 模式与 PcmFrame 约定。
6. **需要新存储？** → 每域独立 store 端口；实现必须保持原子认领语义（见 answer-run-claim-race Note）。
7. **是个大功能？** → 先写 `proposed/` Note 走 answra-change 流程，再动代码。

## 防回退红线（一旦违反即偏离方向）

- 不引入 Pi、独立 Node sidecar 或通用插件/DI 框架（rejected 2026-10-11 Pi Note）。
- Session/Turn/Step 已成为稳定运行边界的场景，由项目拥有请求间 loop：每个项目 Step 只对应一次模型响应；TurnExecutor 决定继续、结束或 handoff。AI SDK `streamText` 只负责单次模型请求、provider 适配和流解析，不得在项目 Step 内执行本地工具后自动再请求模型。工具执行仍复用静态授权的 ToolRegistry 与 `executeToolCall`，不自研 provider/SSE 协议、不引入 Pi。此决定由 [项目控制的逐次模型请求提案](../../../docs/notes/proposed/architecture/2026-11-24-project-controlled-model-request-loop.md) 及 AI SDK 6.0.303 mock-model 实验支撑。实施中要把当前 Turn 尚未结束的 assistant 消息与成对工具结果投影到下一 Step；若只过滤已完成消息，模型会看不到刚完成的工具并重复调用。
- 不用会话 ID 推断区分场景；每能力显式 profile + 命令类型（10-18）。
- 不让 `runtime.ts` 长成多领域万能 service；不把算法/产品分支写进 worker 投影（10-19）。
- 不做 renderer 可注入 prompt/工具的"灵活性"；不做绕过白名单的万能 RPC 通道。
- 工具生态未成形前不预支记忆压缩、多 agent 编排等未来复杂度。
