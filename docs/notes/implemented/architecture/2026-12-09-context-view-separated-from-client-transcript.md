# Note：拆分模型上下文视图与客户端 transcript

状态：已实施

## 问题

工具结果同时带两份内容：结构化 `output` 与执行器预算过的模型可见文本 `modelContent`。这两份内容此前共用同一个 `ConversationMessage` 类型，客户端快照、durable 帧、Agent 的上下文重建、token 估算和摘要压缩全都读它，于是出现三个后果：

1. `modelContent` 随每个快照与条目帧发给客户端，而客户端从不读取它；大输出（单条上限 16KB）在远程连接上被重复传输。
2. 模型上下文与 compaction 的输入是「客户端视图」类型。任何为展示而改的视图字段，都会顺带改变模型请求与预算；反过来，模型侧需要的字段也被迫进入客户端契约。
3. 想删掉 `modelContent` 时，没有第二条数据通路可接——Agent 的上下文重建只有客户端视图这一条输入。

这不是某个工具的缺陷，而是「一份类型同时承担两种用途」的结构问题。

## 涉及范围

- 契约：`packages/shared/src/schema/conversation.ts`（客户端视图）、`packages/shared/src/schema/session/{item,fold,frame}.ts`（条目与帧）
- Agent：`apps/agent/src/core/transcript/{contextMessage,contextTranscript,projection,memoryStore}.ts`、`apps/agent/src/core/context/{projection,tokenEstimate}.ts`、`apps/agent/src/core/context/compaction/*`
- 宿主：`apps/agent/src/coding/context.ts`、`conversation/turn/modelMessages.ts`、`interview/agentFactory.ts`
- 测试：`packages/shared/test/{sessionItems,sessionFrame}.test.ts`、`apps/agent/test/core/transcript/{contextTranscript,projection}.test.ts`、`apps/agent/test/core/context/preparation.test.ts`
- UI / 远程 / 移动端行为不变：它们本来就不读 `modelContent`

## 决定

**条目是唯一事实源，但模型侧与客户端各自持有自己的视图类型。**

- `SessionItem.payload`（`tool-result`）继续保存 `modelContent`：它是 Agent 的持久事实，重启后重建上下文必须用它，不能用 `boundedToolOutputText(output)` 现算（自定义 `formatModelContent` 的工具会得到不同文本）。
- `ConversationMessage` / `conversationMessagePartSchema` 不再有 `modelContent`。客户端视图只有结构化 `output`、`errorText` 与状态。
- Agent 新增 `ContextMessage` / `ContextMessagePart` / `SequencedContextMessage`（`core/transcript/contextMessage.ts`），在折叠之后按 `toolCallId` 把条目里的 `modelContent` 挂回工具 part。只有 `ContextTranscript` 会做这一步。
- `projection.ts`、`tokenEstimate.ts`、`compaction/{view,plan,summaryInput,transcript}.ts` 的输入从 `ConversationMessage` 改为 `ContextMessage`。
- durable 帧在出口投影：`toSessionItemFrame` 用 `clientSessionItem` 去掉 `modelContent`。存储与回放仍读完整条目，客户端拿不到模型文本。
- `MemoryConversationStore` 不再把 `modelContent` 写进内存视图的消息 part。

## 模块边界

| 层 | 类型 | 携带 `modelContent` | 读取方 |
| --- | --- | --- | --- |
| 持久化条目 `SessionItem` | `tool-result` payload | 是（唯一存储处） | Agent 的 `ContextTranscript` |
| 模型上下文 `ContextMessage` | Agent 私有视图 | 是（由条目挂回） | 投影、token 估算、摘要压缩 |
| 客户端视图 `ConversationMessage` | 共享快照契约 | 否 | CLI / 桌面 / remote / mobile / UI |
| durable 帧 `SessionFrame` | 传输投影 | 否（出口剥离） | 客户端增量折叠 |

规则：条目是事实，模型侧与客户端各自投影；共享 schema 只描述客户端能看到的形状。

## 曾考虑的替代方案

- **只从 `conversation.ts` 删字段、让投影回退到 `boundedToolOutputText(output)`：** 舍弃。会改变自定义 `formatModelContent` 工具的模型上下文文本，属于静默行为变化。
- **保留 `modelContent` 在客户端视图、只加注释「UI 不要读」：** 舍弃。这正是当前的耦合；注释不能阻止下一处代码依赖它。
- **把 `modelContent` 从条目里也删掉：** 舍弃。没有它就无法在重启后还原模型实际看过的文本，且会破坏预算边界。
- **客户端拿条目帧后自己剥字段：** 舍弃。每个客户端都要重复一次，且远程带宽没有省下。
- **让 `SessionFrame` 使用另一套「客户端条目」schema：** 暂不采用。当前用出口投影即可，等确有第二个消费者需要不同形状时再拆协议。

## 影响表面

- 客户端（CLI / 桌面 / remote / mobile）收到的快照与 durable 帧不再含 `modelContent`；结构化 `output`、`errorText`、状态字段不变，UI 行为不变。
- Agent 的模型上下文、token 估算、摘要压缩仍使用预算过的 `modelContent`；旧条目缺少该字段时仍回退 `boundedToolOutputText(output)`。
- 远程版本错配：新客户端解析旧 host 的快照会因 `strictObject` 拒绝多余的 `modelContent`。当前 host 与 controller 同装同发，移动端尚未发布；跨版本连接需要 host 先行升级。

## 后果与防回退

- 客户端视图类型（`ConversationMessage`）不得再出现任何「只给模型看」的字段；需要模型文本时加在 `ContextMessage` 上。
- 条目折叠（`foldSessionItems`）保持纯视图语义：它不认识 `modelContent`，模型侧扩展只在 `attachModelContent` 一处发生。
- durable 帧出口必须继续剥离模型文本；新增工具结果字段时先判断它属于客户端还是模型侧。
- 旧 JSON 会话导入不受影响：`modelContent` 在 SQLite 条目化（2026-11-23）之后才进入会话视图，早于该时间的遗留文件不会包含它。

## 验证

- `packages/shared`：`sessionItems.test.ts` 断言折叠不再带 `modelContent`；`sessionFrame.test.ts` 断言帧投影剥离该字段。
- `apps/agent`：`contextTranscript.test.ts` 断言 `contextView` 的工具 part 仍能从条目拿到 `modelContent`；`projection.test.ts` 用 `ContextMessage` 继续验证模型文本优先于原始输出。
- 命令：`pnpm --filter @answra/{shared,agent,ui,cli,desktop,remote,mobile} typecheck`；`apps/agent` 全量 1250 tests、`packages/ui` 543 tests、`packages/shared`、`packages/remote` 与 `apps/cli` transcript / session 用例。
