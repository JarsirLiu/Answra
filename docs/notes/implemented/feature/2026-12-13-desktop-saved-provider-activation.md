# Note：桌面设置页从供应商下拉切回已保存配置

状态：已实施

## 问题

桌面「设置 → 模型」在 2026-12-04 移除了「已保存」列表后，只保留当前生效配置的厂商表单。用户从 DeepSeek 切到通义千问、再想切回 DeepSeek 时，供应商下拉会把模型 ID、推理强度与 Key 输入框全部清空，只能重新填写；而 CLI 的 `/provider` 会列出 `config.json` 的 `model.saved`，按 Enter 直接切回，模型 ID 与按厂商保存的 Key 都不用重填。

同一份数据两端行为相反：`model.saved` 仍由桌面保存维护，`model-api-key:<providerId>` 也仍留在系统凭据库，只是桌面没有任何入口读回来。用户若照着空表单重填一遍，保存时还会把该厂商原有的条目覆盖成新值。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/model/contracts.ts`：`ModelSettingsView.saved`。
  - `packages/shared/src/model/catalog.ts`：`normalizeModelEndpoint`，端点身份归一只有一份。
  - `packages/shared/src/channels/model.ts`、`packages/shared/src/bridge.ts`：`answra:model:activate-saved` 与 `activateModelSaved`。
  - `packages/config/src/modelPresets.ts`、`src/index.ts`：`savedModelSummary` 纯函数，桌面与 CLI 共用同一份摘要映射。
  - `apps/desktop/src/main/conversation/modelSettings.ts`、`conversation/modelRouter.ts`、`model/modelIpc.ts`：按身份激活、视图摘要与 IPC。
  - `apps/desktop/src/preload/index.ts`、`preload/answer.ts`：转发切换频道。
  - `packages/ui/src/model/providerDraft.ts`、`components/panels/{ModelSettingsGroup,ChatProviderForm}.tsx`：供应商下拉的切换入口。
  - `apps/cli/src/model/settingsService.ts`：改用它处的共享摘要函数，行为不变。
  - `apps/cli/src/model/ports.ts`、`src/model/selection.ts`、`src/tui/panelHandlers.ts`：保存时把表单的 `providerId` 一起提交；删除「自定义 + 目录官方端点」的拦截。
  - `packages/shared/src/schema/remote/modelSettings.ts`：`RemoteLocalModelInput.providerId` 可选字段，远程保存同样携带厂商身份。
- UI/进程/协议/持久化表面：
  - 桌面「供应商」下拉选择已保存的厂商即激活，模型 ID、推理强度与答题模型跟随该条目，Key 留空沿用；
  - 新增 `answra:model:activate-saved`；
  - 持久化仍是 `config.json` 的 `model.local` / `model.saved` 与 keychain 的 `model-api-key:<providerId>`，不升版本。
- 相关 Note：
  - [桌面模型设置移除已保存列表与状态文字](../simplification/2026-12-04-remove-desktop-saved-model-list.md)
  - [多厂商模型配置的保存与切换](../../proposed/architecture/2026-12-01-model-config-presets.md)
  - [CLI `/provider` 厂商切换面板](2026-12-03-cli-provider-switch-panel.md)

## 决定

- 不恢复表单下方的「已保存」列表，也不恢复保存状态文字。切换入口放进现有「供应商」下拉：选中已保存的厂商就等于 CLI 的 Enter 切换，避免两条并行的配置入口。
- `ModelSettingsView` 增加可选 `saved: SavedModelSummary[]`；缺省视为没有，旧宿主不会因为新字段解析失败。
- 新增 `answra:model:activate-saved`（请求 `SavedModelTarget`，响应 `ModelSettingsView`）。主进程用 `findSavedLocalModel` 按 `providerId + baseUrl` 在磁盘最新 `saved` 里定位，随后走 `activateLocalModel`；目标不存在时返回「未找到该模型配置，请重新填写并保存」。
- 视图摘要由 `@answra/config` 的 `savedModelSummary` 生成：目录外端点收敛到 `custom`，与 Key 的 account 规则一致。CLI 删除本地副本，两端只保留一份映射。
- UI 选择顺序固定：同一厂商（正在编辑）不动表单 → 当前生效厂商恢复磁盘配置 → 已保存厂商直接激活 → 其余厂商按目录清空表单。这样切走再切回当前厂商不会留下空表单，保存时也就不会覆盖原有配置。`custom` 只有一条、共用一把 Key，选中「自定义」同样直接激活已保存条目，端点由表单呈现。已保存列表只由支持激活的宿主返回，因此下拉不保留「只回填、不激活」的旧宿主分支。
- 激活只提交身份，不提交端点或 Key；Key 由主进程按目标 `providerId` 从 keychain 读取，切换后输入框留空并提示「留空沿用已保存的 Key」。
- 保存与 CLI `addLocal` 统一走 `mergeLocalModel`：`answerModel` 属于端点，端点变化且未显式提交时丢弃；同一端点内缺省时保留。桌面不再把上一家的答题模型带到新厂商。
- 切到云端只提交磁盘上的当前配置（`formOfView(view)`），不提交厂商下拉里的未保存草稿，避免端点与模型不成对或静默写入另一家配置。
- 已保存目标不存在的错误文案收敛为 `SAVED_MODEL_NOT_FOUND`，桌面与 CLI 只保留一份。
- CLI `/provider` 保存时携带表单里的 `providerId`（本地端口与远程协议各加一个可选字段）：显式 `custom` 原样落盘，可以指向任意端点（包括目录官方地址）并用自己的 Key。删除原来「该端点属于 X，请直接选择该厂商」的拦截——它只是补偿 CLI 不提交身份导致的 Key/配置错位，不是产品规则。

## 影响表面

- 已保存厂商：下拉选回即生效，不再重填模型 ID 与 Key，也不会触发「保存」覆盖。
- 未保存厂商：仍按目录清空模型 ID、推理强度与 Key，需要正常配置后保存。
- 当前厂商：从别的厂商切回时恢复磁盘上的端点、模型与推理强度。
- 打包版 `localAvailable=false`：与保存、清除一致，激活请求被拒绝。
- CLI、远程 host 与桌面继续共用同一份 `model.saved`；桌面激活后 CLI `/provider` 立即看到新的当前项。

## 曾考虑的替代方案

- **恢复表单下方的「已保存」列表：** 舍弃。那正是 2026-12-04 被用户移除的入口；同一页出现「表单 + 配置列表」两套切换方式，用户已经明确要求只保留表单。
- **只回填表单、不激活：** 舍弃。回填后当前生效厂商仍是上一家，`hasSavedKey` 判断不到目标厂商，Key 输入框仍提示重新粘贴；用户还要再点一次保存，切换语义与 CLI 不一致。
- **激活时提交表单里的端点与模型：** 舍弃。微软目录厂商的端点虽然固定，但 `answerModel` 只存在于目标条目，用表单拼一份会把它丢掉；自定义端点还可能被同 identity 的规则静默改写。
- **按 `providerId` 匹配所有厂商（含 `custom`）：** 舍弃。`custom` 只有一个身份、共用一把 Key，必须同时比对端点，否则选「自定义」会切到另一条端点却读到同一 account 的 Key。
- **把 `saved` 做成必填字段：** 舍弃。`ModelSettingsView.saved` 是跨进程视图，可选字段让旧宿主/旧测试夹具继续可用；缺省本来就等于「没有可切换条目」。

## 后果与防回退

- 供应商下拉是桌面唯一的厂商切换入口；不得再加表单下方的配置列表或独立状态词。
- 激活必须走 `findSavedLocalModel` + `activateLocalModel`，不得用 `save` 或表单值代替，否则会丢目标条目的 `answerModel`/端点并覆盖其它条目。
- `savedModelSummary` 只能保留一处定义；CLI 与桌面各自再写一份身份映射会重新出现「显示厂商与 Key account 不一致」。
- 端点归一只能走 `normalizeModelEndpoint`；再手写 `replace(/\/+$/, "")` 会让「已保存条目、Key account、激活目标」三处身份漂移。
- CLI 保存必须把表单 `providerId` 一路带到 `addLocal`：本地 `LocalModelInput` 与远程 `RemoteLocalModelInput` 都是可选字段，host 直接透传给 `mergeLocalModel`。丢掉身份后 `custom + 官方地址` 会被反查成目录厂商，而 Key 仍写在 `custom`，下一次请求必然 401——不要再用「拒绝保存」来掩盖这个错位。
- 远程 `RemoteLocalModelInput` 增加可选字段不升 `REMOTE_PROTOCOL_VERSION`：remote 尚未上线，按既有政策直接在 v1 上改线协议形状。
- `answerModel` 只能在端点不变或调用方显式提交时保留；换端点继续沿用旧值会让答题请求打到新厂商上一个不存在的模型。
- 切到云端不得提交厂商下拉的草稿；那会把未填完的厂商端点写进 `model.local`，并让 `baseUrl` 与 `chatModel` 不成对。
- 选择当前厂商必须恢复 `formOfView(view)`，不能清空；否则切走再切回后点保存会覆盖磁盘配置。
- `model.saved` 仍由 `activateLocalModel` 维护；桌面只是读取并激活，不新增删除入口。
- 防回退测试：
  - `packages/ui/test/FloatingBarApp.settings.test.tsx`：已保存厂商切换带出模型 ID 与 Key 提示、不调用保存；切走再切回当前厂商恢复模型 ID；切云端不提交另一家草稿。
  - `packages/ui/test/model/providerDraft.test.ts`：下拉按厂商匹配已保存条目，`custom` 不受表单端点限制。
  - `apps/desktop/test/modelSettings.test.ts`：按身份激活保留其它条目与目标 `answerModel`、换厂商保存丢弃旧 `answerModel`、未命中时报错。
  - `apps/desktop/test/modelRouter.test.ts`：切换目标只去空白（端点归一走 `findSavedLocalModel`）、缺厂商/端点与打包版拒绝。
  - `apps/cli/test/model/modelSettings.test.ts`：同端点保留 `answerModel`、换端点丢弃、显式提交时保留；显式 `custom` 落在目录官方端点时原样写盘。
  - `packages/remote/test/session.test.ts`：`providerId` 随 `settings-add-local` 原样过线到 host。
  - `apps/cli/test/tui/panelHandlers.test.ts`：保存携带表单 `providerId`；自定义厂商指向目录官方端点仍按 `custom` 落盘并写 `custom` 的 Key。
  - `packages/config/test/localModel.test.ts`：`mergeLocalModel` 的端点/答题模型规则；显式 `providerId` 在端点变化时优先于反查。
  - `packages/config/test/modelPresets.test.ts`：摘要身份与 Key account 一致。
  - `packages/shared/test/model/catalog.test.ts`：端点归一与反查使用同一形式。

## 验证

- `pnpm --filter @answra/config exec vitest run test/modelPresets.test.ts test/localModel.test.ts test/config.test.ts`
- `pnpm --filter @answra/shared exec vitest run test/model/catalog.test.ts`
- `pnpm --filter @answra/ui exec vitest run test/model/providerDraft.test.ts test/FloatingBarApp.settings.test.tsx`
- `pnpm --filter @answra/desktop exec vitest run test/modelSettings.test.ts test/modelRouter.test.ts test/conversationIpc.test.ts`
- `pnpm --filter @answra/cli exec vitest run test/model/modelSettings.test.ts test/tui/panelHandlers.test.ts`
- `pnpm --filter @answra/shared exec vitest run`、`pnpm --filter @answra/remote exec vitest run`（远程 `addLocal` 载荷新增可选字段）
- 门禁：`pnpm verify`、`pnpm notes:check`。
- 实机：在 CLI 配好 DeepSeek 与通义千问两家后打开桌面设置，用供应商下拉往返切换，确认模型 ID 自动带出、Key 留空可发消息、另一家配置未被改写。

## 风险

- 切换会立即写 `config.json`，和其它来源切换一样属于显式选择；若同时有 CLI 在改配置，激活按文件锁读到的最新内容进行，目标已被删除时返回明确错误。
- 表单只显示厂商名，不预览已保存条目的模型名；选中后由模型 ID 输入框呈现。若后续需要预览，应在同一入口内扩展标签，而不是新增列表。
