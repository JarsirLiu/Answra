# Note：推理强度按模型存储，答题固定低强度，CLI 增加 `/effort` 面板

状态：已实施

> 2026-12-08 首版把推理强度做成「聊天与答题共用的全局标量」；同日根据产品确认调整为
> **按模型独立、答题固定 `low`**。本 Note 记录最终语义；[答题推理强度按厂商配置](2026-12-03-answer-reasoning-level.md)
> 的字段映射仍然有效，但存储与默认值以本 Note 为准。

## 问题

推理强度最初只服务桌面截图答题（`answer.reasoning`），聊天端点永远不发强度参数。首版把它改成
全局标量后暴露了三个新问题：

1. 同一配置里切换聊天模型（如 `deepseek-chat` ↔ `deepseek-reasoner`）会共用同一个档位，
   用户为 A 模型选的强度会静默作用到 B 模型。
2. 答题需要稳定、低延迟的强度，但全局档位让「为聊天调高」同时拖慢答题，且用户无法单独固定。
3. CLI 与桌面共用 `config.json`，CLI 没有任何入口查看或修改档位，状态行也看不到当前生效值。

## 涉及范围

- 共享契约：`packages/shared/src/model/reasoning.ts`（档位表、`ANSWER_REASONING_LEVEL`）、
  `packages/shared/src/channels/conversation.ts` 的 `providerOptions` 注释
- 配置：`packages/config/src/contracts.ts`、`store.ts`、`modelPresets.ts`、`index.ts`
- 桌面 main：`apps/desktop/src/main/conversation/modelSettings.ts`、`modelRouter.ts`
- 桌面 UI：`packages/ui/src/model/providerDraft.ts`、`components/panels/ChatProviderForm.tsx`
- CLI：`apps/cli/src/model/{ports,precedence,settingsService,reasoning}.ts`、
  `tui/commands/{catalog,access}.ts`、`tui/commands/handlers/model.ts`、
  `tui/panels/{panel.ts,EffortPicker.tsx}`、`tui/panelHandlers.ts`、`tui/app/App.tsx`
- 持久化表面：`config.json` 的 `model.reasoning`（映射）；不新增 IPC 频道、远程命令或能力位
- 相关 Note：[答题推理强度按厂商配置](2026-12-03-answer-reasoning-level.md)、
  [对话模型多厂商目录与本地模型表单](../architecture/2026-12-01-chat-model-provider-catalog.md)、
  [推理强度使用原生 select](../bug-fix/2026-12-06-native-select-dropdown-mismatch.md)

## 决定

### 1. 档位属于模型，不属于会话或厂商

- `ClientModelConfig.reasoning?: Record<string, ReasoningLevel>` 是唯一存储位置。
- 键为 `providerId/model`：`providerId` 先按现有规则归一，目录外端点与自定义端点统一收敛到
  `custom`，因此同一端点下每个模型各有一条独立记录。
- 键的生成、读取、写入只在 `packages/config/src/modelPresets.ts` 的
  `reasoningKey` / `localModelReasoningKey` / `modelReasoning` / `withModelReasoning` 实现；
  桌面与 CLI 不得另写匹配规则。
- 写入一个模型只改它自己的键；切模型、切厂商、切已保存条目都不清空或搬运其它模型的记录。

### 2. 聊天：没有记录就不发送

- 聊天端点读取**当前 chat 模型**自己的记录；未设置、或旧记录不被当前厂商支持时，
  `reasoningProviderOptions` 返回 `undefined`，请求不携带任何推理字段。
- 云端来源没有本地厂商身份：聊天按 OpenAI 兼容字段翻译当前配置条目的档位；答题同样固定 `low`。
- 不做「就近映射」：不把 `medium` 悄悄写成 `high`，也不按模型名猜能力。
- 请求字段仍按 `reasoningProviderOptions` 的厂商映射生成，新增厂商必须同时补档位与字段映射。

### 3. 答题：固定 `low`，不读取用户设置

- `packages/shared/src/model/reasoning.ts` 只定义一次 `ANSWER_REASONING_LEVEL = "low"`；
  桌面答题端点与 CLI 都读取它。
- 答题不再读 `model.reasoning`，也不读旧 `answer.reasoning`；旧字段在解析时直接丢弃。
- `answer.providerOptions` 保留为手工逃生口，优先于固定 `low` 生成的字段；清空用户档位不会删掉它。
- 对 Qwen 而言 `low` 会翻译成 `enable_thinking: true + thinking_budget: 4096`，即答题会思考；
  如果答题模型不支持思考，只能通过 `answer.providerOptions` 手工关闭。这是「固定 low」的明确后果，
  不在客户端按模型名兜底。

### 4. 旧数据迁移

- 旧版 `model.reasoning` 是全局标量：读取时迁到**当前 chat 模型**的键；不写回文件、不升
  `CLIENT_CONFIG_VERSION`。
- 旧版 `answer.reasoning` 直接丢弃（答题固定 `low`），不迁移到任何模型的键。
- 映射里非字符串、空键或非法档位逐条丢弃，不因为一条坏数据拒绝整份配置。

### 5. 桌面表单：切换模型/厂商就回到默认

- 表单打开时展示当前模型自己的档位；保存时只写表单里当前模型 ID 对应的键。
- 切换厂商、切到自定义、或修改模型 ID 时，表单的推理强度回到「默认（厂商决定）」，
  不把上一个模型的档位带进新键。
- `applyPreset` / `selectCustom` / `withModelId` 是这条规则的唯一实现点；组件不各自重置。
- 已知限制：表单内修改模型 ID 后，下拉不会实时回读新模型已保存的档位；保存后重新打开即可看到。

### 6. CLI：`/effort` 面板与状态行

- `/effort` 无参打开 `EffortPicker`：首行「默认（厂商决定，不发送参数）」，其余候选只来自
  `reasoningOptions(providerId)`；支持 ↑/↓、Enter 应用、Esc 取消，当前档位打勾，
  「存了档位但当前厂商不支持」单独提示。
- `/effort <档位>` 仍直接保存；`/effort default` 恢复未设置（删除当前模型的键）。
- 状态行档位每次从 `modelSettings.snapshot()` 派生：切模型（`/model`、面板选择）、
  切厂商、应用档位都重新计算，不沿用上一个模型的展示值。
- 只有「目标模型确实存了档位、但当前厂商不支持」才提示兼容性问题；
  目标模型没有记录属于正常默认，不误报。
- `/effort` 仍是 `availability: "local"`；远程目标拒绝，不写 controller 本地配置。

## 影响表面

- 用户：设置 →「模型」的推理强度只影响当前模型；CLI `/effort` 面板与状态行展示同一份数据。
- 请求：聊天按当前模型记录注入；答题固定按 `low` 注入；两端都保留手工 `providerOptions` 覆盖。
- 兼容：旧全局标量读时落到当前 chat 模型；旧 `answer.reasoning` 被忽略；文件版本不变。
- 远程：CLI 连接远程 host 时 `/effort` 不可用，状态行不显示档位。

## 曾考虑的替代方案

- **继续用全局标量（聊天与答题共用）：** 舍弃。切换模型会串档位，且无法同时满足「聊天可调」与「答题固定低」。
- **保留 `answer.reasoning` 并新增 `model.reasoning`：** 舍弃。同一概念两套字段，用户要在两处设置，切模型还要分别清理。
- **按 `baseUrl + model` 做键：** 舍弃。Key 的 account 与厂商身份已经按 `providerId` 收敛，自定义端点只有一把 Key；把 baseUrl 放进键会出现「同一把 Key 两条记录」。
- **切厂商时做就近映射或清空全局值：** 舍弃。各家的档位语义并不对齐，映射会把用户选择变成另一个强度；按模型存之后也不需要清空别人的记录。
- **表单切换厂商时保留旧档位：** 舍弃。那等于替目标模型猜一个用户没选过的强度，保存后还会覆盖它自己的记录。
- **CLI 自己维护一份档位列表：** 舍弃。厂商档位随时变化，第二份列表必然与 shared 漂移。
- **为远程 host 顺手加推理强度命令：** 本轮不做。远程协议没有该能力位，先保证「不可用且明确报错」。

## 后果与防回退

- 不允许恢复隐式默认档位：聊天未设置或不被支持时必须不发送参数。
- 答题必须读取 `ANSWER_REASONING_LEVEL`，不得再读 `model.reasoning` 或 `answer.reasoning`。
- 不得把档位写回全局标量或 `answer` 段；`model.reasoning` 必须是按模型键的映射。
- 桌面与 CLI 的键规则必须复用 `packages/config` 的 helper；不得各自拼接 `providerId/model`。
- 切换模型/厂商后必须按新模型重新派生状态行档位；不得沿用上一个模型的展示值。
- 目标模型没有档位不是兼容性错误，不得提示「厂商不支持」。
- 桌面表单切换厂商/模型必须回到默认档位；不要为了「记住用户选择」把旧值写进新键。
- 手工 `answer.providerOptions` 的优先级高于固定 `low`；保存设置时不得重建 `answer` 段而丢掉它。
- `/effort` 不得改成 `availability: "any"`；远程 host 未暴露该能力前必须拒绝。

## 验证

- `pnpm typecheck`：全包 0 错误。
- `packages/shared`：档位集合、按 provider 收敛、未设置/不支持返回 `undefined`、厂商覆盖守卫。
- `packages/config`：映射解析、旧标量迁移到当前模型键、旧 `answer.reasoning` 丢弃、逐条坏数据过滤。
- `apps/desktop`：chat 用当前模型档位、answer 固定 low、手工参数只覆盖 answer、按模型键独立保存。
- `packages/ui`：切换厂商/修改模型 ID 后档位回到默认，保存载荷不带旧档位。
- `apps/cli`：`/effort` 面板交互、带参写入与 `default`、按模型键持久化、切模型/厂商后状态行重算、
  不支持档位才提示。
- 命令与可用性：`/effort` 计入本机命令、空闲才可执行、需要 `model-settings` 能力；远程目标拒绝。
- 待实机验证：Windows 11 桌面分别用 DeepSeek / 智谱 / OpenCode Go 各切换一次档位，
  确认聊天请求体带当前模型的档位、答题固定 `low`；CLI 在真实 Key 下打开 `/effort` 面板并观察状态行。
