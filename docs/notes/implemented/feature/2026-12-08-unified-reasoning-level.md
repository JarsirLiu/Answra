# Note：聊天与答题统一推理强度，CLI 增加 `/effort`

状态：已实施

## 问题

推理强度此前只服务桌面截图答题：存储字段是 `answer.reasoning`，`agent`/`modelRouter` 只给 `answer` 端点注入参数，聊天端点永远不发任何强度参数。这带来三个问题：

1. 用户想在普通对话里降低/提高思考量，没有任何入口；只有答题能调。
2. 未设置档位时固定按 `low` 发送，等于替所有厂商决定默认值。多数厂商的默认其实更高，用户无法回到「厂商决定」。
3. CLI 完全没有这行设置，且它和桌面共用同一份 `config.json`，读写语义分叉。

## 涉及范围

- 共享契约：`packages/shared/src/model/reasoning.ts`（原 `answerReasoning.ts`）、`index.ts`、`channels/conversation.ts` 的 `providerOptions` 注释
- 配置：`packages/config/src/contracts.ts`、`store.ts`、`modelPresets.ts`
- 桌面 main：`apps/desktop/src/main/conversation/modelSettings.ts`、`modelRouter.ts`
- UI：`packages/ui/src/model/providerDraft.ts`、`components/panels/ChatProviderForm.tsx`
- CLI：`apps/cli/src/model/{ports,precedence,settingsService,reasoning}.ts`、`tui/commands/{catalog,dispatch}.ts`、`tui/commands/handlers/model.ts`、`tui/chrome/StatusLine.tsx`、`tui/app/{viewStore,App}.tsx`、`tui/{targets/localTarget,targets/remoteTarget,panelHandlers,runTui}.tsx`、`remote/controller/modelSettings.ts`
- 持久化表面：`config.json` 的 `model.reasoning`；不新增 IPC 频道、远程命令或能力位
- 相关 Note：[答题推理强度按厂商配置](2026-12-03-answer-reasoning-level.md)、[对话模型多厂商目录与本地模型表单](../architecture/2026-12-01-chat-model-provider-catalog.md)、[推理强度使用原生 select](../bug-fix/2026-12-06-native-select-dropdown-mismatch.md)

## 决定

### 1. 一个值，两种能力共用

- `ClientModelConfig.reasoning?: ReasoningLevel` 是唯一存储位置；聊天、答题、本地端点、云端订阅共用一个值。
- `ClientAnswerConfig.reasoning` 删除；`answer.providerOptions` 保留，仅作为答题的手工逃生口。
- 旧配置读取时取 `model.reasoning ?? answer.reasoning`；写回只写 `model.reasoning`，不升 `CLIENT_CONFIG_VERSION`。旧字段在下次写入时自然消失，不做一次性迁移文件。
- `model` 段的其它字段（`source` / `local` / `saved`）语义不变。

### 2. 未设置就是不发送

- 删除 `ANSWER_REASONING_DEFAULT = "low"`。未设置、或存储值不被当前厂商支持时，`reasoningProviderOptions` 返回 `undefined`，端点不携带任何推理字段，由厂商决定默认强度。
- 不做「就近映射」：切到不支持的厂商时，旧档位清空为未设置并提示用户，不把 `medium` 悄悄写成 `high`。

### 3. 档位仍然是 shared 的唯一事实

- 函数改名去掉 answer 语义：`ReasoningLevel` / `ReasoningOption` / `reasoningOptions` / `reasoningForProvider` / `reasoningProviderOptions` / `normalizeReasoningLevel` / `reasoningLabel` / `hasExplicitReasoningPolicy`。
- 每家 provider 的档位与请求字段仍在 `PROVIDER_LEVELS` 和 `reasoningProviderOptions` 里显式声明；目录新增厂商漏配时由覆盖守卫直接失败。
- 类型层面禁止隐式默认：`reasoningProviderOptions` 只返回 `Record<string, unknown> | undefined`，调用方必须处理「不发参数」。

### 4. 桌面：两个端点都注入

- `ModelRouter.resolve` 给 `chat` 和 `answer` 都按当前 provider 注入 `providerOptions`。
- 答题手工 `answer.providerOptions` 仍然只覆盖 `answer`，合并在档位生成的字段之后；清空档位不会删掉手工参数。

### 5. CLI：`/effort` 只在本机目标

- 命令 `/effort` 的候选项来自 `reasoningOptions(providerId)`，CLI 不维护第二份档位列表；`/effort default` 恢复为未设置。
- `ModelSettings` 端口新增 `setReasoning`；写入共享 `config.json` 时按当前厂商归一，切厂商不支持旧档位时清空。
- `/effort` 声明 `availability: "local"`：远程 host 目前不暴露推理强度，`createRemoteModelSettings().setReasoning` 抛出明确错误，而不是静默写本地配置。
- 状态行在 `bot · model` 后追加有效档位（如 `高`）；远程目标清空该展示，避免用 controller 本地值冒充 host 状态。
- 切换厂商/模型后，若旧档位不再生效，通知里明确「已恢复默认（不发送参数）」。

## 影响表面

- 用户：设置 →「模型」的「推理强度」同时影响聊天与截图答题；空值项文案从「默认（低）」改为「默认（厂商决定）」。CLI 新增 `/effort`，并可在状态行看到当前档位。
- 请求：聊天端点现在也会带推理参数；未设置时两端点都不带。
- 兼容：旧 `answer.reasoning` 在新版本第一次写入前继续生效；桌面与 CLI 读写同一字段，不会出现一边改、另一边看不到。
- 远程：CLI 连接远程 host 时 `/effort` 不可用，状态行不显示档位。

## 曾考虑的替代方案

- **保留 `answer.reasoning`，另加 `model.reasoning` 给聊天：** 舍弃。同一个概念两套字段，用户要在两个地方设同一个值，切厂商还要分别清理；与「一个值」的产品预期冲突。
- **把 `model.reasoning` 设为必填并默认 `low`：** 舍弃。等于继续替厂商决定默认值，也违背「未设置 = 不发参数」；旧配置还会被无感改写。
- **切厂商时做就近映射（`medium` → `high`）：** 舍弃。各家的档位语义并不对齐，映射会把用户的明确选择变成另一个强度，且难以解释；清空并提示更诚实。
- **CLI 自己维护一份 `low/medium/high` 列表：** 舍弃。厂商档位随时变化，第二份列表必然与 shared 漂移，最终把不支持的档位发给端点。
- **把档位写进 `answer.providerOptions` 由用户手填：** 舍弃。需要用户记住每家字段名，选错直接 400；手工参数应只作为逃生口。
- **为远程 host 顺手加一个推理强度命令：** 本轮不做。远程协议没有该能力位，先保证「不可用且明确报错」，而不是半接线后产生远端/本机状态不一致。

## 后果与防回退

- 不允许恢复任何隐式默认档位；`reasoningProviderOptions` 未命中厂商或档位时必须返回 `undefined`。
- 新增 chat provider 时必须同时补 `PROVIDER_LEVELS` 与字段映射；覆盖守卫会遍历 `CHAT_PROVIDER_CATALOG`，漏一家即失败。
- CLI 不得写死档位列表或自行推断厂商：厂商身份统一走 `providerId ?? inferChatProviderId(baseUrl)`。
- `/effort` 不得改成 `availability: "any"`；远程 host 未暴露该能力前，远程目标必须拒绝并提示。
- 桌面 `chat` 与 `answer` 的注入必须共用同一个 `model.reasoning`；不要给某一端单独再读旧 `answer` 段。
- 手工 `answer.providerOptions` 优先级高于档位字段；保存设置时不得重建 `answer` 段而丢掉它。
- 切换厂商清空档位是有意行为：不要为了「保留用户选择」把旧值写进新厂商。

## 验证

- `pnpm typecheck`：全包 0 错误。
- `packages/shared`：档位集合、按 provider 收敛、`reasoningProviderOptions` 对未设置/不支持返回 `undefined`、厂商覆盖守卫（128 用例通过）。
- `packages/config`：旧 `answer.reasoning` 读时迁移、`model.reasoning` 写入、`activateLocalModel` 保留全局值（63 用例通过）。
- `apps/desktop`：`ModelRouter` 给 chat/answer 同时注入、手工 answer 参数只覆盖 answer（66 个文件、526 用例通过，1 跳过）。
- `packages/ui`：DeepSeek 不展示「中」、空值项为「默认（厂商决定）」、保存载荷带 `reasoning`（84 个文件、539 用例通过）。
- `apps/cli`：`/effort` 目录/帮助/补全/可用性、`setReasoning` 持久化与拒绝不支持档位、切厂商清空、状态行展示（84 个文件、614 用例通过）。
- 命令与可用性：`/effort` 计入本机命令、空闲才可执行、需要 `model-settings` 能力；远程目标拒绝。
- 待实机验证：Windows 11 桌面分别用 DeepSeek / 智谱 / OpenCode Go 各切换一次档位，确认聊天与答题请求体字段正确；CLI 在真实 Key 下 `/effort` 一次并观察状态行。
