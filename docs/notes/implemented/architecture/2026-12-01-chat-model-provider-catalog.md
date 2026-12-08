# Note：对话模型多厂商目录与本地模型表单

状态：已实施

## 问题

设置页的「模型」分组只提供一个 OpenAI 兼容端点表单（地址 + 模型 ID + API Key），与「语音合成」「语音识别」的 provider 表单不一致：没有厂商目录、没有品牌图标、没有「获取 API Key」直达入口。用户要手动查每家厂商的端点，容易填错，也看不出当前用的是哪家服务。

同时，模型设置一直挂在对话域下（`answra:conversation:*` + `ConversationModelSettings*` DTO），而模型是独立能力层，TTS/ASR 早已各自成域。

用户约束：模型名迭代快，目录不写死模型 ID；「本地模型」这个叫法保留；界面不要堆说明文字。

## 涉及范围

- 共享契约：`packages/shared/src/model/contracts.ts`（`ModelSource` / `ModelSettings` / `ModelSettingsView`）、`packages/shared/src/model/catalog.ts`（新增）、`packages/shared/src/channels/model.ts`（新增）、`packages/shared/src/channels/conversation.ts`（移除模型设置）、`packages/shared/src/bridge.ts`
- 配置：`packages/config/src/contracts.ts`、`store.ts`、`localModel.ts`（`model.local.providerId`）
- 凭据：`packages/credentials/src/index.ts`（`model-api-key:<providerId>`）
- 桌面 main：`apps/desktop/src/main/model/modelIpc.ts`（新增）、`conversation/modelSettings.ts`、`conversation/conversationIpc.ts`、`index.ts`
- 桌面 preload：`apps/desktop/src/preload/index.ts`、`answer.ts`
- UI：`packages/ui/src/model/providerDraft.ts`（新增）、`components/panels/ChatProviderForm.tsx`（新增）、`ModelSettingsGroup.tsx`（新增）、`SettingsPanel.tsx`、`SettingsPanel.css`、`providerIcons.tsx`
- 依赖：`@answra/ui` 新增 `simple-icons`
- 持久化表面：`config.json:model.local.providerId`；OS keychain 的模型 Key account
- 相关 Note：[云端 ASR 多协议 provider 架构与用户自带模型配置](../../proposed/architecture/2026-11-11-cloud-asr-provider.md)

## 决定

### 1. 模型设置先拆成独立域

- 频道 `answra:model:*`（`GetConfig` / `Configure` / `GetApiKey` / `ClearConfig`），IPC handler 独立在 `main/model/modelIpc.ts`，由 `registerModelIpc(modelRouter)` 注册。
- DTO 改为 `ModelSource` / `ModelSettings` / `ModelSettingsView`，`MODEL_REQUIRED_NOTICE`、`isModelRequiredError` 一起迁到 `model/contracts.ts`。
- `ConversationModelConfig`、`DesktopCapability`、`AUTH_REQUIRED_*` 仍留在对话域：它们是运行时能力与登录失败契约，不是设置。
- bridge 方法改名为 `getModelSettings` / `saveModelSettings` / `revealModelApiKey` / `clearModelSettings`。

先拆域再改表单，避免把新目录接进对话域的旧结构后再整体搬一次。

### 2. 保留「模型来源」，只改造「本地模型」分支

「模型来源」仍是 `本地模型` / `云端订阅` 二选一（`ModelSource = "local" | "cloud"` 不变），不把整栏改成单一 BYO 表单，否则会删掉订阅入口。`local` 分支改为与 TTS/ASR 同形的厂商表单：供应商下拉（带品牌图标）→ 模型 ID → API Key（含「获取 API Key」直达）；选「自定义」才展开端点地址。界面不再保留描述性说明段落。

### 3. 目录只锁端点与 Key 页面

```ts
export interface ChatProviderPreset {
  readonly id: string;        // 目录 id，同时作为 keychain account 后缀
  readonly label: string;
  readonly baseUrl: string;   // 已核对的 OpenAI 兼容端点
  readonly apiKeyUrl: string; // 厂商控制台 API Key 页面
}
```

`providerId` 由 `normalizeChatProviderId` 收敛：命中目录才保留，其余一律落到 `custom`。

首批目录（2026-12-01 实测可达）：

| id | label | baseUrl | apiKeyUrl |
| --- | --- | --- | --- |
| `nvidia` | NVIDIA NIM | `https://integrate.api.nvidia.com/v1` | `https://build.nvidia.com/settings/api-keys` |
| `openai` | OpenAI | `https://api.openai.com/v1` | `https://platform.openai.com/api-keys` |
| `deepseek` | DeepSeek | `https://api.deepseek.com/v1` | `https://platform.deepseek.com/api_keys` |
| `qwen` | 通义千问 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `https://bailian.console.aliyun.com/?apiKey=1` |
| `zhipu` | 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` | `https://bigmodel.cn/usercenter/apikeys` |
| `moonshot` | Moonshot Kimi | `https://api.moonshot.cn/v1` | `https://platform.kimi.com/console/api-keys` |
| `minimax` | MiniMax | `https://api.minimax.io/v1` | `https://platform.minimax.io/console/keys` |
| `mimo` | MiMo | `https://api.xiaomimimo.com/v1` | `https://platform.xiaomimimo.com/#/console/api-keys` |
| `opencode` | OpenCode Go | `https://opencode.ai/inference/go/openai/v1` | `https://opencode.ai/console` |

Moonshot 的旧 Key 页面 `platform.moonshot.cn/console/api-keys` 已 301 到 `platform.kimi.com`，目录直接写新域名；MiniMax 写 keys 页而不是提案里的套餐页。

2026-12-08 扩充智谱与 MiMo：两家端点都用未带 Key 的 `POST /chat/completions` 实测存在（返回 401 鉴权错误），不是照抄文档。`mimo` 与语音目录里的 `mimo` 同名，但两者是不同目录、不同 keychain 前缀（`model-api-key:` / `tts-api-key:` / `asr-api-key:`），互不影响。对话模型目录此前没有 MiMo，桌面设置里看到的 MiMo 属于「语音合成」目录，不是对话模型供应商。

OpenCode 有两条计费通道，base URL 不同：按量付费（Console Models）走 `https://opencode.ai/inference/openai/v1`，只需要 Bearer Key；Go 订阅走 `https://opencode.ai/inference/go/openai/v1`，且**必须**带 `x-opencode-session`（缺头返回 400 `MissingSessionID`）。目录收 Go 通道；匹配规则在 `packages/shared/src/model/providerProfiles.ts`，CLI 与桌面共用，User-Agent 由宿主注入（`answra-cli/<version>` / `Answra/<version>`）。按量付费用户可把 `https://opencode.ai/inference/openai/v1` 填成自定义端点。

### 4. 品牌图标

仓库唯一的图标库 `lucide-react` 不含品牌 logo，原有的 MiniMax / 小米 / OpenAI 图标是从 opencode（MIT）手抄的内联 SVG。本轮新增 `simple-icons`（CC0）覆盖 NVIDIA、DeepSeek、Qwen、Kimi；Moonshot 用它的 `kimi` slug，MiniMax 与 OpenAI 沿用现有手绘图标。2026-12-08 补智谱图标，仍取自 opencode（MIT）的 `zhipuai.svg`。`providerIcons.tsx` 仍是唯一映射表，TTS/ASR/模型三处共用。

图标形状统一用 `fill="currentColor"`，颜色不由 SVG 自带，而是由 `SettingsPanel.css` 按 `data-vendor-icon` 绑定：

- 五家有辨识色相的品牌取 `--brand-*`（NVIDIA `#76B900`、DeepSeek `#5786FE`、Qwen `#6950EF`、MiniMax `#E73562`、小米 `#FF6900`，取自 `simple-icons` 的 `hex` 数据）。
- OpenAI 与 Kimi 的品牌本身就是黑色单色标，固定黑会在深色面板上消失，因此跟随 `--ink`。智谱暂未核对到官方品牌色，同样跟随 `--ink`，不猜色值。OpenCode 的品牌标本身也是单色，跟随 `--ink`。
- 自定义与未收录供应商保持 `--icon` 中性灰。

品牌色只用于「这是哪家」，不承担强调或状态语义；原始色写在 `tokens.css` 的 `--brand-*-tint`，感知层 `--brand-*` 同样乘 `--fade`，否则用户把透明度滑杆调低时只有 logo 保持实色。

### 5. 配置与凭据

- `LocalModelConfig` 增加可选 `providerId?`，不升 `CLIENT_CONFIG_VERSION`；旧配置没有该字段照常读取（视为自定义）。
- Key 按 provider 隔离：`model-api-key:<providerId>`，自定义用 `model-api-key:custom`；换 provider 保存时清理旧 provider 的 account，避免旧 Key 残留。
- 旧 account `local-model-api-key` 与旧 safeStorage 密文只在首次加载时复制到当前 provider 的 account；已有 Key 不被覆盖，迁移失败保留旧文件。
- CLI 与桌面共用 `model-api-key:<providerId>` account：CLI 按配置里的 `providerId` 取 Key，旧 `local-model-api-key` 只作读取回退。见 `../proposed/architecture/2026-12-01-unify-model-credentials-across-hosts.md`。

### 6. 推理档位必须逐家显式

2026-12-08 起档位表迁到 `shared/model/reasoning.ts`，改名为 `reasoningOptions` / `reasoningForProvider` / `reasoningProviderOptions` / `hasExplicitReasoningPolicy`，聊天与答题共用（见 [统一推理强度](../feature/2026-12-08-unified-reasoning-level.md)）。该更新之前档位表只有首批六家；新增 `zhipu` / `mimo` / `opencode` 后若不补，`reasoningOptions` 会静默回落到 `custom` 的全档位，把厂商不接受的档位发给上游：

- `zhipu`：只展示 `low / high / max`。GLM-5.x 的 `reasoning_effort` 只认这三档，其它值回落 `max`；`off` 需要 `thinking.type=disabled`，未逐档位验证，先不展示，旧配置里的 `off` 会被 `reasoningForProvider` 丢弃，按未设置处理（不发参数）。
- `mimo`：展示 `off / low / medium / high`。`off` 走 `thinking.type=disabled`，其余走 `reasoning_effort`；MiMo 的 `reasoning_effort` 只接受 `low / medium / high`，`none` 返回 400、`minimal` 返回 500。
- `opencode`：显式列出全部七档。OpenCode Go 网关实测 `none / minimal / low / xhigh / max` 均返回 200，`off` 映射成 `none` 可接受。

`hasExplicitReasoningPolicy` 供测试遍历 `CHAT_PROVIDER_CATALOG`，新增供应商漏配档位时直接失败，不再依赖“别处也这么写”。

证据边界：智谱与 MiMo 的对话链路已由用户在 CLI 内用真实 Key 发消息实测通过（端到端可用）；两家的答题推理档位仍按厂商文档与第三方对真实端点的探测收敛，未逐档位实测 `off` / 边界值，因此智谱暂不展示 `off`、MiMo 的 `off` 走厂商原生 `thinking.type=disabled`，而不是 `reasoning_effort`。

## 模块边界

- `shared/model/catalog.ts` 只是设置页的选项与初值，不是运行时解析源；保存后配置里是具体 `providerId + baseUrl + model`，目录改名或下线条目不影响已保存配置。
- `config` 只存非 secret 字段；Key 只经 `credentials` 进 OS keychain，不落 `config.json`、不进 argv/env/日志。
- `ui` 只负责选择与展示，不决定运行时路由；`ModelRouter` 与 Agent 侧只消费 `ModelSettingsView`，不感知目录。
- `providerIcons.tsx` 是唯一品牌图标映射，三个设置域共用；新增厂商只改一处。

## 曾考虑的替代方案

- **目录里预填每家厂商的模型 ID（照搬 TTS/ASR 的 `model` 字段）：** 舍弃。模型名迭代快、跨厂商不通用，预填值会迅速过时；用户明确要求自己填。目录只锁稳定事实（端点、Key 页面）。
- **保存多个 provider 列表、可随时切换：** 舍弃。与 TTS/ASR「单次只保存当前 provider」不一致，需要列表 UI、多份 Key、增删与迁移，收益不足以支撑复杂度。
- **继续用单一 `local-model-api-key` account：** 舍弃。换厂商后留空 Key 会沿用上一家 Key，产生隐蔽 401；按 provider 隔离与语音两栏一致。
- **保留在对话域、只加 `providerId` 字段：** 舍弃。模型设置与对话编排没有耦合，长期挂在 `answra:conversation:*` 会让域边界继续模糊；先拆域再一次改到位的返工成本更低。
- **手抄新厂商 SVG 而不加依赖：** 舍弃。五家厂商逐个找图、逐个核对许可不可持续，且后续新增厂商仍要人工搬运。
- **把品牌色直接写进组件 CSS（`color: #76B900`）：** 舍弃。组件 CSS 不得出现颜色字面量（`tokens:check` 强制），且写死色值不乘 `--fade`，透明度滑杆调低时 logo 会独自保持实色。

## 后果与防回退

- 换 provider 必须重新填 Key（旧 Key 已清），这是有意的：沿用上一家的 Key 只会得到隐蔽 401。
- `ModelSettingsView` 增加 `providerId`，任何新增的 bridge 假件与测试快照都要同步，否则渲染层会因缺字段退回自定义分支。
- 目录条目的 `baseUrl`/`apiKeyUrl` 变化必须实测后再改，不把猜测值写进发布目录。
- 品牌图标用 `simple-icons` 的 `path` 数据渲染，不与厂商官方素材混用；新增图标优先走同一库。
- 品牌色是第三方标识，不是设计系统强调色：新增厂商只加 `--brand-*-tint` / `--brand-*` 与一条 `data-vendor-icon` 选择器，不得拿品牌色去做按钮、选中态或状态提示。
- 纯黑品牌标一律走 `--ink`：写死 `#000` 在深色主题下面板是 `#1A1F23`，logo 会直接消失。
- 模型字段填的是 `/models` 返回的 `id`，不是列表里的展示名。Go 网关的 `deepseek-v4.1-flash` 展示名是「DeepSeek V4.1 Flash 1017」，把展示名当 ID 填会返回 400 `isn't included in OpenCode Go`；CLI `/model` 从 `id` 选不会踩到，桌面是自由文本输入，只能靠用户自己照抄 `id`。
- `opencode` 这个 id 在目录里改指 Go 通道后，旧配置若显式写了 `providerId: "opencode"` 但 `baseUrl` 仍是按量付费端点，`providerLabel` 会显示成「OpenCode Go」。不迁移这个 id：改 id 会让 keychain account 对不上、老用户丢 Key；旧配置在表单重新保存时会按端点反查落回 `custom`，属可接受的展示偏差。
- `withChatProviderProfile` 把空白 `sessionHeader` 当作未声明并补上 Go 默认头：Agent 侧 `requestHeadersFor` 对 trim 后空串返回 `undefined`，两边若不一致会让 Go 端点静默缺头。

## 验证

- 类型与测试：`shared` / `config` / `credentials` / `ui` / `desktop` / `cli` typecheck 全绿；`shared` 99、`config` 27、`ui` 466、`desktop` 457、`cli` 全过。
- 单测覆盖：目录唯一性与 https 端点、未知 id 收敛到 custom、按 provider 隔离 Key、换 provider 清旧 Key、旧 keychain account 与旧密文迁移、`toView` 的 `providerId` 回落。
- UI 测试：选择 DeepSeek 后端点锁定、模型清空、「获取 API Key」跳转、保存载荷带 `providerId`。
- 主题守卫（`packages/ui/test/themeCss.test.ts`）：五家品牌标必须绑定 `--brand-*`，OpenAI/Kimi/智谱/OpenCode 必须走 `--ink`，且每个感知令牌都由 `tokens.css` 的原始色按 `--fade` 合成。
- 2026-12-08 扩充：`shared` 目录精确列表、CLI `/provider` 的行顺序与「未配置」行数（9 家目录 + 自定义）同步更新；新增 `zhipu` / `mimo` 与 Go 通道的 `opencode` 后两端仍读同一份 `CHAT_PROVIDER_CATALOG`。
- 覆盖守卫（`packages/shared/test/model/reasoning.test.ts`）：遍历目录断言每家都有显式档位策略，并断言 `zhipu` / `mimo` / `opencode` 的档位与 `off` 映射；`zhipu` 的 `off`/`medium` 视为未设置、不发送参数。
- 覆盖守卫（`packages/ui/test/guards/providerCoverage.test.ts`）：遍历目录断言每家都有品牌图标与 `data-vendor-icon` 颜色规则，缺一家即失败。
- 2026-12-08：智谱与 MiMo 在 CLI 内用真实 Key 发消息实测通过，对话链路端到端可用。
- 门禁：`architecture:check`、`tokens:check`、`notes:check` 通过。
- 待实机验证：至少用 NVIDIA NIM 与另一家真实端点各发一条对话，确认流式与非流式都通，且换厂商后不会误用旧 Key。
