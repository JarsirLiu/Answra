# Note：答题推理强度按厂商配置

状态：已实施

> 2026-12-08 起由[聊天与答题统一推理强度](2026-12-08-unified-reasoning-level.md)取代：存储字段改为 `model.reasoning`，聊天与答题共用一个值，未设置时不再默认 `low`。本 Note 保留当时的决策与迁移依据；与现行实现冲突处，以新 Note 为准。

## 问题

截图答题为了不长时间思考已经固定发送 `reasoning_effort: "low"`，但各厂商并不都认这个字段：DeepSeek 用 `thinking` 开关，通义千问用 `enable_thinking` / `thinking_budget`，Moonshot 的 K3 用 `reasoning_effort`、K2.6 用 `thinking`，MiniMax 用 `thinking`，NVIDIA NIM 用 `chat_template_kwargs`。只发 `reasoning_effort` 时，这些端点的思考时长不受控，图推等题仍可能超时。

此前唯一入口是手改 `config.json` 的 `answer.providerOptions`，需要用户自己记住每家字段；设置页也没有可见、可校验的选项。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/model/{reasoning,contracts,index}.ts`（当时为 `answerReasoning.ts`）
  - `packages/config/src/{contracts,store}.ts`
  - `apps/desktop/src/main/conversation/{modelSettings,modelRouter}.ts`
  - `packages/ui/src/model/providerDraft.ts`、`packages/ui/src/components/panels/ChatProviderForm.tsx`
  - `apps/agent/src/answer/agent.ts`
  - CLI 不参与：`apps/cli` 未新增字段、端口或适配器。
- UI/进程/协议/持久化表面：
  - 共享 `config.json` 的 `answer` 段新增 `reasoning`；
  - 渲染层 `ModelSettings` / `ModelSettingsView` 新增 `answerReasoning`；
  - 不新增 IPC 频道、远程命令或能力位。
- 相关 Note：[答题提示词收敛内部推理](2026-11-01-answer-prompt-concise-reasoning.md)、[答题本地扩展请求参数](2026-11-18-answer-provider-options.md)。

## 决定

- 共同档位只有 `off | minimal | low | medium | high | xhigh | max`；每个 provider 只展示自己文档支持的子集，未配置时按 `low` 处理（2026-12-08 起改为不发参数，由厂商决定）。
- 档位按当前 `providerId` 翻译成请求字段：

| 厂商 | 关闭 | 低 / 中 / 高 / 最高 |
| --- | --- | --- |
| OpenAI / 自定义 | `reasoningEffort: "none"` | `reasoningEffort` |
| DeepSeek | `thinking: { type: "disabled" }` | `reasoningEffort: low/high/max` |
| 通义千问 | `enable_thinking: false` | `enable_thinking: true` + `thinking_budget`（4096 / 16384 / 65536） |
| Moonshot | `thinking: { type: "disabled" }` | `reasoningEffort`（K3） |
| MiniMax | `thinking: { type: "disabled" }` | `reasoningEffort` |
| NVIDIA NIM | `chat_template_kwargs.enable_thinking: false` | `reasoningEffort` |

- 只作用于截图答题；`chat` 端点不加任何推理参数（2026-12-08 起聊天端点同样注入同一个档位）。答题在桌面执行，本地端点按当前厂商翻译，云端端点固定按 OpenAI 兼容字段映射同一档位（缺省 low）。
- 手工 `answer.providerOptions` 保留为高级逃生口，并覆盖按档位生成的字段；清空档位不会删除手工参数。
- 答题 Agent 不再固定发 `openaiCompatible.reasoningEffort: "low"`：统一由端点参数提供，避免「关闭思考」与固定 low 同时出现。
- 桌面设置是唯一入口。截图答题是桌面专有能力，CLI 没有答题入口，`/config` 不增加该行；CLI 只读取共享配置里的模型端点，不读写 `answer.reasoning`。
- `packages/config` 只做形状校验：非法档位丢弃，不因一个坏字段拒绝整份配置。

## 影响表面

- 用户：设置 →「模型」的本地分支出现「推理强度」；云端订阅沿用同一档位，按 OpenAI 兼容字段发送，不额外提供厂商选择。
- 请求：只改变 `answer` 端点的请求体字段，`chat` 与语音域名不变。
- CLI：`/config` 行不变，仍是 Base URL / API Key / Chat 模型 / Answer 模型。
- 兼容：旧配置没有 `answer.reasoning` 时按 low 处理，与改动前行为一致（2026-12-08 起读 `model.reasoning ?? answer.reasoning`，未设置时不发送参数）。

## 曾考虑的替代方案

- **继续只用手写 `answer.providerOptions`：** 舍弃。用户必须自己记每家的字段名和取值范围，选错档位会 400，设置页也无法提示。
- **全厂商统一四档（关闭/低/中/高）：** 舍弃。DeepSeek 没有 medium，Qwen 的 medium/high 语义与 OpenAI 不同，统一菜单会展示实际不存在的档位。
- **按模型名自动识别字段：** 舍弃。模型 ID 迭代快，同一厂商的 K3 与 K2.6、M3 与 M3.1-Flash 使用互斥字段，猜错会直接 400；选项按 provider 收敛，型号匹配交给用户。
- **在 CLI `/config` 增加答题推理行：** 舍弃。截图答题是桌面专有能力，CLI 没有答题入口；加这一行会让人误以为 CLI 也能改答题行为，还会引入「连远程 host 时写哪台配置」的额外歧义。
- **把 `reasoning_effort` 直接塞进 `answra` 的未知字段：** 舍弃。`@ai-sdk/openai-compatible` 会用 `compatibleOptions.reasoningEffort` 覆盖同名请求体字段；必须用 camelCase 的 `reasoningEffort` 才会被 SDK 读取。

## 后果与防回退

- 厂商/型号差异仍然存在：Moonshot 选「关闭思考」只适用于 K2.x，选强度只适用于 K3；MiniMax M3.1-Flash 拒绝关闭思考；NVIDIA 不同模型的可用档位由模型决定。客户端不按模型名兜底，选错时以厂商 400 为准。
- 不支持思考字段的模型（如部分非思考型 Qwen/OpenAI 模型）可能忽略或拒绝这些参数；答题默认仍按 low 发送，需要完全沿用厂商默认时只能手工 `providerOptions` 覆盖。
- 切到不支持当前档位的厂商后，保存会丢弃旧档位并回到默认 low，不会把上一家的档位静默套到新厂商。
- 未配置档位必须按 low 发送，不能退回厂商默认（多数厂商默认 high 或 max）。该条已由 2026-12-08 Note 撤销：现行实现未设置即不发送参数。
- 新增 provider 时必须同时补 `reasoningOptions` 与 `reasoningProviderOptions`，不能只加选项不翻译字段。
- 手工 `answer.providerOptions` 的优先级高于档位；不要在保存设置时重建 `answer` 段而丢掉它。
- 答题 Agent 不得重新硬编码 `reasoning_effort`，否则「关闭思考」会被固定 low 抵消。
- `chat` 端点不得另立一套档位字段；2026-12-08 起聊天与答题共用 `model.reasoning`。
- 不得恢复 `answer.reasoning` 字段：CLI 的 `/effort` 也写同一个 `model.reasoning`，不再区分聊天与答题。

## 验证

- `packages/shared`：各厂商选项集合、默认 low、非法档位回落、关闭/强度的字段映射。
- `packages/config`：`answer.reasoning` 写入、读取、非法值丢弃，并与 `providerOptions` 共存。
- `apps/desktop`：`ModelRouter` 默认注入 low、按 provider 注入 `thinking`、手工参数覆盖、`chat` 不受影响；`ModelSettingsStore` 保存档位时保留手工参数，清空档位后仍保留参数。
- `packages/ui`：DeepSeek 不展示「中」、选择「关闭思考」后保存 `reasoning: "off"`。
- `apps/cli`：无相关改动；现有 `/config` 测试保持通过，确认没有多出答题推理行。
- 门禁：`pnpm lint`、`pnpm typecheck`、`pnpm db:check`、`pnpm profiles:check`、`pnpm tokens:check`、`pnpm architecture:check`、`pnpm notes:check` 均通过；各包测试分别通过（desktop 63 文件 468 用例、cli 79 文件 555 用例、ui 63 文件 469 用例、agent 129 文件 986 用例）。`pnpm verify` 整包并行运行时曾出现 desktop 测试 worker 启动超时（环境资源），单包复跑通过。
- 实机待验证：分别用 OpenAI / DeepSeek / 千问各跑一次截图答题，确认请求体字段正确、首字符与耗时符合预期；再验证「关闭思考」不会返回 400（型号支持时）。
