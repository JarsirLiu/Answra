# Note：多厂商模型配置的保存与切换

状态：提案

## 问题

现在 `model.local` 只有一份配置。用户在 NVIDIA、DeepSeek、通义千问之间切换时，只能改端点、重填模型 ID；切回去还得再填一次。当前 UI 的厂商下拉会清空模型输入（`applyPreset`），所以「切厂商」实际上等于「重新配置一家」。

Key 已经按 `model-api-key:<providerId>` 分 account 保存，切走不删、切回可用；缺的只是「每家记住自己的端点与模型」。用户明确要求：厂商条目不做删除动作，切走保留，想改就切回去改；清空配置本身即视为不再使用。

## 涉及范围

- 代码/模块：
  - `packages/config/src/{contracts,localModel,store,index}.ts`
  - `packages/shared/src/model/contracts.ts`
  - `apps/desktop/src/main/{conversation/modelSettings,conversation/modelIpc}.ts`
  - `packages/ui/src/{model/providerDraft,components/panels/ModelSettingsGroup}.tsx`
  - `apps/cli/src/model/settingsService.ts`
- 持久化表面：`config.json` 的 `model.saved`；不升 `CLIENT_CONFIG_VERSION`。
- 相关 Note：[桌面与 CLI 共用按厂商隔离的模型凭据](2026-12-01-unify-model-credentials-across-hosts.md)、[对话模型的厂商目录与按 provider 隔离 Key](../../implemented/architecture/2026-12-01-chat-model-provider-catalog.md)。

## 提案

### 数据模型

```ts
interface ClientModelConfig {
  readonly source: ModelSource;
  /** 当前生效的配置，形状不变。 */
  readonly local: LocalModelConfig;
  /** 其它已保存的配置，不含当前生效这份。 */
  readonly saved?: readonly LocalModelConfig[];
}
```

- 条目身份 = `providerId + baseUrl`；`custom` 例外，只有 `custom` 一个身份（见「自定义端点只保留一条」）。
- `saved` 不含当前生效条目，避免同一份配置出现两个副本后互相漂移。
- 空配置（`baseUrl` 与 `chatModel` 都为空）不进列表。
- **显式 `custom` 必须落盘。** 用户从某家厂商切到「自定义」时，表单会保留原端点；若此时不写 `providerId`，重新读盘会按端点反查回那家厂商，Key 就找错 account。规则：调用方给了 `providerId`（含 `custom`）就原样保留；只有完全没给时才按端点推断，推断结果为自定义则省略字段。

### 切换语义

`@answra/config` 新增纯函数，桌面与 CLI 共用：

```ts
activateLocalModel(model, source, nextLocal): ClientModelConfig
```

1. `next` 归一化后成为 `local`；
2. 旧 `local` 若非空且身份与新配置不同，按身份 upsert 进 `saved`（新条目在前）；
3. 新配置身份相同的条目从 `saved` 移除；
4. `saved` 为空时省略该字段。

桌面表单保存与 CLI `config set` 都走这一个函数，两端的「切走保留」语义不会分叉。

### 自定义端点只保留一条

所有自定义端点共用 `model-api-key:custom` 一把 Key，`providerId` 也统一收敛为 `custom`——自定义没有可区分的厂商名，account 无法按端点拆开。

因此不支持「同时保存多个自定义端点」：

- `localModelIdentity` 对 `custom` 只返回 `custom`，不带 `baseUrl`；
- 保存新的自定义端点等于替换上一条（与「要改就再改这个供应商」一致），列表里最多一条自定义；
- 读盘时已存在的多条自定义按身份去重，只留第一条；
- `activateSaved` 查找自定义条目时额外比对端点，避免激活成另一条。

如果以后确实要并存，得先给自定义端点加上「名称」并把它纳入 account 命名，这是另一套数据模型，不在本次范围。

### 桌面 IPC / UI

- 桌面设置页只保留厂商表单与保存/清除；不展示已保存列表，也不显示保存状态文字。
- 已保存配置的切回入口在「供应商」下拉：选中已保存厂商即按身份激活，模型 ID 与推理强度跟随该条目、Key 留空沿用；见 [桌面设置页从供应商下拉切回已保存配置](../../implemented/feature/2026-12-13-desktop-saved-provider-activation.md)。
- 保存仍复用 `model:save`：提交当前表单的 `providerId` / `baseUrl` / `model`，不带 `apiKey`（Key 已在对应 account）。
- 曾实现的「已保存」列表、`ModelSettingsView.saved` 与 `answra:model:activate-saved` 已于 2026-12-04 移除，原因见 [桌面模型设置移除已保存列表与状态文字](../../implemented/simplification/2026-12-04-remove-desktop-saved-model-list.md)。

### CLI

- `writeModel` 使用 `activateLocalModel`，CLI 换端点时旧配置也留在 `saved`。
- `/provider` 面板列出当前项与 `saved` 条目，Enter 切换；`a` 进入预设并复用 `/config` 预填端点、清空模型。
- 远程目标通过 host 的 `model-saved` 能力提供同一列表与切换；旧 host 不声明该能力时入口自动关闭。
- 实现细节见 [CLI `/provider` 厂商切换面板](../../implemented/feature/2026-12-03-cli-provider-switch-panel.md)。

### 兼容

不升版本：`saved` 是可选字段。旧版本读到新文件会忽略并丢弃它（Key 不受影响）；新版本读到旧文件，列表为空。

## 模块边界

- `shared` 只放视图契约与目录数据，不读写配置。
- `config` 拥有 `saved` 的解析、去重与 `activateLocalModel` 纯函数；不读凭据。
- `credentials` 只按 provider 标识拼 account，不认识「有几个配置」。
- desktop main 组合「配置 + keychain」，CLI 复用同一纯函数，二者互不 import。
- `ui` 桌面设置只渲染当前配置表单，不推断身份、不读盘；`saved` 列表由 CLI `/provider` 渲染。

## 曾考虑的替代方案

- **`providers[] + activeId`：** 舍弃。`local` 会退化为引用，要处理悬空 id，`ModelRouter`、CLI `resolve`、视图契约全部要改；`local + saved` 让这些消费方零改动。
- **按 `baseUrl` 短哈希给自定义端点分 account：** 舍弃。需要新增迁移与旧 account 回退，且仍要靠端点而不是用户可见的名字认配置；用户选择干脆只用一个自定义端点，成本更低。
- **`saved` 包含当前条目：** 舍弃。同一份配置存两处，任一写入方只更新其一就会漂移。
- **提供删除条目按钮：** 舍弃。用户明确不要；条目只在切换时使用，清空配置即等于不需要，删除反而要额外定义「删条目是否删 Key」。
- **每家企业一个配置文件：** 舍弃。`config.json` 是桌面与 CLI 的单一约定，拆文件会让 CLI、TTS、ASR 都要跟着改。
- **CLI 只保留单活动配置、不提供列表：** 曾按「终端只有一份活动配置」舍弃；用户后来要求 CLI 在远程目标下也能切换厂商，已改为 `/provider` 面板复用同一身份规则，见 [CLI `/provider` 厂商切换面板](../../implemented/feature/2026-12-03-cli-provider-switch-panel.md)。

## 验收标准

- 可观察结果：
  - CLI 依次配置 DeepSeek、通义千问，`/provider` 出现两条；切回 DeepSeek 时模型 ID 已填好；
  - 切换后发消息，使用对应厂商的 Key，不出现 401；
  - CLI `config set` 换到另一家后，`model.saved` 仍保留上一家；
  - `saved` 不含当前生效条目，重复保存同一家不产生重复条目。
- 自动化验证：
  - `config`：`activateLocalModel` 的 upsert / 去重 / 空配置不保存 / 身份变化 / 自定义端点收敛为一条；`parseClientConfig` 丢弃与 `local` 同身份的条目、重复的自定义条目与非法条目；
  - `cli`：`config set` 换端点后旧配置进入 `saved`；
  - `desktop`：保存、清除后 `tts` / `asr` / `answer` 不变，设置页不渲染已保存列表；
  - `ui`：设置页只保留表单，不出现「已保存」文字。
- 实机验证：两家各配 Key，来回切换各发一条消息；自定义端点换地址后旧条目被替换，切回目录厂商仍可用。

## 风险

- 旧版本读到新配置会丢掉 `saved`（Key 仍在 account 里，切回时只需重新填模型 ID）。这是不升版本换来的兼容代价。
- CLI `/provider` 没有删除入口，录错的条目会一直留在列表里；用户已确认接受，靠切换后修改配置来纠正。
- `custom` 只能保存一条：第二个自定义端点的模型名会被替换（它的 Key 本来也被共用覆盖，保留下来切过去也是错的凭据）。
- `saved` 的写入依赖 `activateLocalModel` 单一入口；任何绕过它、直接构造 `model` 的代码都会丢列表，测试需要覆盖桌面与 CLI 两条路径。
