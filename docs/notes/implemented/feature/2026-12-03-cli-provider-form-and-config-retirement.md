# Note：CLI `/provider` 统一厂商表单与 `/config` 门户退役

状态：已实施

## 问题

2026-12-03 的 `/provider` 面板只负责切换和改 Key，模型与端点仍在 `/config` 里编辑。`/config` 的 Base URL 是可写字段，保存时走 `addLocal({ baseUrl, ... })`，由 `inferChatProviderId` 按端点反查 `providerId`：

- 把目录厂商的端点改成代理地址或改错一个字符，`providerId` 会变成 `custom`；随后按 `model-api-key:<providerId>` 读 Key，原来那家的 Key 读不到，看起来像「Key 丢了」。
- 旧配置会以新身份进入 `model.saved`，列表里出现两条只差端点的同厂商条目。
- 模型和 Key 分散在 `/config` 与 `/provider` 两个入口，`/provider` 的 `e` 只改 Key，改模型还要回到 `/config`。

根因不是某个字段写错，而是「端点可编辑 + 按端点反查身份」这两个设计叠在一起。要消除这类误操作，必须让目录厂商的端点没有编辑入口，并把模型、Key、端点收敛到同一个表单。

## 涉及范围

- 代码/模块：
  - `apps/cli/src/tui/panels/provider/providerFormModel.ts`（新增：表单值、字段顺序、校验、Key 更新意图、展示值）
  - `apps/cli/src/tui/panels/provider/ProviderForm.tsx`（新增：行内编辑端点、Chat 模型与 Key）
  - `apps/cli/src/tui/panels/provider/ProviderPicker.tsx`（改为列表 + 表单两态）
  - `apps/cli/src/tui/panels/provider/ProviderRowList.tsx`、`providerPresentation.ts`
  - `apps/cli/src/tui/panels/panel.ts`（移除 `loadConfig`/`saveConfig`/`addProviderPreset`/`editProviderKey`，新增 `loadProviderForm`/`saveProvider`）
  - `apps/cli/src/tui/panelHandlers.ts`
  - `apps/cli/src/tui/app/{App,viewStore}.ts*`（移除 `configDraft` 与 `openConfigWithDraft`）
  - `apps/cli/src/tui/commands/{catalog,access,handlers/model}.ts`
  - `apps/cli/src/tui/panels/ModelPicker.tsx`（文案）
  - 删除：`ConfigPanel.tsx`、`ConfigList.tsx`、`configForm.ts`、`configPresentation.ts`、`ProviderKeyEditor.tsx`
- UI/进程/协议/持久化表面：
  - `/config` 命令整体删除（不保留别名）；配置厂商、模型与 Key 统一只走 `/provider`。
  - `/provider` 列表：当前项 Enter 打开表单；已保存项 Enter 切换、`e` 打开表单（编辑即切换）；未配置项 Enter 打开新增表单。
  - 表单字段：Base URL（仅自定义厂商可编辑）、Chat 模型、API Key（远程目标不显示）。Answer 模型属于桌面截图答题，CLI 不展示。
  - 持久化仍写 `config.json` 的 `model.local`，Key 仍写 `model-api-key:<providerId>`；不新增协议字段。
- 相关 Note：[CLI `/provider` 厂商切换面板](2026-12-03-cli-provider-switch-panel.md)、[对话模型的厂商目录与按 provider 隔离 Key](../architecture/2026-12-01-chat-model-provider-catalog.md)。

## 决定

### `/config` 命令删除

- 删除 `ConfigPanel`、`ConfigList`、`configForm`、`configPresentation` 与 `ProviderKeyEditor`。
- `TuiPanel` 去掉 `"config"`；命令目录删除 `config` 项，`dispatch` 与 `handleConfig` 一并删除；输入 `/config` 现在按未知命令处理，不再跳转 `/provider`。
- `viewStore` 删除 `configDraft` 与 `openConfigWithDraft`，`setPanel` 不再清理一次性预填。
- 首次启动的 base-url → key → model 三步向导保留，它是引导上下文，不是多厂商编辑入口。
- 非 TUI 的 `answra config set/show/unset` 保留，给脚本和无 TUI 场景显式指定端点；它与 TUI 的 slash 命令不是同一入口。

### `/provider` 列表与表单

- 列表数据仍是 `ProviderPickerData`：当前项、已保存项、目录里尚未配置的厂商与 `custom`。
- `loadProviderForm(request)` 支持三种来源：
  - `current`：读 `savedModels().current` 的 `providerId`，回填当前快照与当前厂商 Key。
  - `saved`：先 `activateSaved(target)` 再回填；编辑即切换，取消编辑也保持该厂商。
  - `new`：目录厂商预填预置端点，`custom` 端点留空。
- `saveProvider(input)` 统一执行：校验端点 → 按厂商写 Key → `addLocal` → 应用到活动会话 → 提示；面板本身不关闭，由 `ProviderPicker` 回到列表并刷新。
- Key 通过 `ProviderKeyStore.set(providerId, value)` 写目标厂商 account，不再用只指向当前厂商的 `modelCredentials.write()`。

### 端点固定规则

- `providerBaseUrlLocked(providerId)` 以 `findChatProviderPreset(providerId) !== undefined` 判定；目录厂商的 Base URL 输入行直接跳过编辑。
- `providerSaveInput` 对目录厂商强制返回 `preset.baseUrl`，忽略表单里的值；只有 `custom` 使用用户输入。
- `saveProvider` 再兜一层：目录厂商提交的 `baseUrl` 必须等于预置端点，否则报错；`custom` 的端点不得等于任何目录端点，避免被反查成目录厂商而落到另一家 Key account。
- 这样保存时 `providerId` 始终由「用户选择的厂商行」决定，不再由 URL 反查。

### Key 编辑合并进表单

- 表单里 Key 留空表示不修改；输入 `-` 表示清除；其它值表示更新。这个意图由 `providerApiKeyUpdate` 产出 `keep/clear/set`，保存时才落 keychain。
- 编辑已保存厂商时，`loadProviderForm` 先切换再回填，保存后当前会话立即用新配置与新 Key。
- 远程目标 `canEditKey === false`，表单不渲染 Key 行，只提示 Key 由 host 管理；模型与端点仍经 host 的 `addLocal` 保存。

### CLI 不再展示 Answer 模型

- `ClientModelConfig.local.answerModel` 是桌面截图答题的模型，CLI coding 会话的 Bot 固定 `modelRoute: "chat"`，`answer` 路由不会被使用。
- `/provider` 表单移除 `Answer 模型` 行；`ProviderFormData.answerModel` 仍由宿主读取，但只用于保存时原样带回，避免 CLI 改 Chat 模型时抹掉桌面已配置的答题模型。
- 新建厂商或从未配置过 `answerModel` 时继续不写该字段；CLI 不提供修改或清除答题模型的入口。

## 影响表面

- `/config` 已删除，输入后按未知命令提示；配置模型只能通过 `/provider`。
- 目录厂商端点不可编辑；自定义 OpenAI 兼容端点仍可在「自定义端点」表单里填写，也可对已保存的自定义条目按 `e` 修改。
- 改自定义端点地址会按 `providerId + baseUrl` 生成新的已保存条目，旧条目保留；Key account 恒为 `custom`，不会丢失。
- `/provider` 保存成功后回到列表并刷新，连续配置多家厂商不用反复开关面板。
- 切换厂商后若本地没有该厂商 Key，通知提示运行 `/provider` 按 `e` 配置，不再自动打开旧 `/config` 面板。

## 曾考虑的替代方案

- **把 `/config` 保留为跳转 `/provider` 的别名：** 舍弃。两个命令名指向同一个只读面板没有实际价值，只会让用户以为还有两套配置入口；删掉命令、让帮助、候选提示和 `/remote` 文案统一指向 `/provider` 更清楚。
- **保留 `/config`，只删 Base URL 行：** 舍弃。Chat 模型和 Key 仍分散在两处，`/provider` 的 `e` 还要说明「模型去 `/config` 改」；维护两套表单也会让端点锁定规则分叉。
- **保留 `/config` 面板，改为只读展示端点：** 舍弃。用户仍能进入两个编辑入口，容易在旧入口里找 Base URL；删除面板比在旧面板上继续做例外更清楚。
- **让目录厂商的端点可编辑，保存时显式提交 `providerId`：** 舍弃。CLI 的 `addLocal` 只接受 `baseUrl`/`chatModel`/`answerModel`，本地与远程协议都没有 `providerId`；为这一个表单扩协议会同时改 `packages/remote` 和 host，收益不抵成本。
- **在 `/provider` 里 `e` 只改 Key，模型仍走 `/config`：** 舍弃。用户改一家厂商要跨两个面板，且 `/config` 的 Base URL 仍是误操作入口。
- **允许 `custom` 复用目录端点：** 舍弃。`inferChatProviderId` 会把端点认成目录厂商，Key account 随之切换，等于把本次要修的误操作留在另一个入口。
- **在 CLI `/provider` 表单里继续暴露 Answer 模型：** 舍弃。CLI coding 只用 chat 路由，这个字段只会让用户误以为 CLI 会用它；它还属于桌面截图答题，在 CLI 修改会跨客户端改掉桌面设置。
- **新增 `providerId` 或删除 `custom` 厂商：** 舍弃。`providerId` 会改本地与远程协议；删除 `custom` 会让自建 OpenAI 兼容端点失去入口。

## 后果与防回退

- `TuiPanel` 与命令目录不得再出现 `"config"`；`/config` 不得以别名、跳转或隐藏命令的形式重新引入。
- 目录厂商的 Base URL 不得出现可编辑路径：`providerBaseUrlLocked` 是唯一判定，不得在表单或 handler 里另写一套。
- 保存路径不得绕过 `providerSaveInput` 的预置端点覆盖；`saveProvider` 的二次校验必须保留，防止未来 UI 改动直接提交表单值。
- 不得用 `modelCredentials.write()` 写 `/provider` 表单里的 Key；表单明确指向某个 `providerId`，必须走 `ProviderKeyStore.set`。
- `custom` 端点与目录端点相等时必须拒绝保存；不得为了「允许代理地址」放宽成 substring 或前缀匹配。
- `loadProviderForm({ kind: "saved" })` 的切换副作用是预期行为；不要在保存失败时回滚到旧厂商，否则取消编辑后当前状态与列表选中项不一致。
- 远程表单不得渲染 Key 行；Key 仍只由 host 解析。
- `/provider` 表单不得重新加入 `Answer 模型` 行；保存路径必须原样保留 `ProviderFormData.answerModel`，不得因为表单没有该字段就把它清掉。

## 验证

- `pnpm --filter @answra/cli typecheck`：通过。
- `pnpm --filter @answra/cli test`：77 个测试文件、535 个用例全部通过，包含：
  - `providerFormModel.test.ts`：端点锁定、字段集合、校验、预置端点覆盖、Key 更新意图、展示值；Answer 模型不出现在字段里但保存时原样保留。
  - `providerPicker.test.tsx`：列表渲染、Enter 切换/打开表单、`e` 编辑已保存项、表单不含 Answer 模型、远程隐藏 Key 行、Key 状态告警。
  - `panelHandlers.test.ts`：`loadProviderForm` 三种来源、目录端点篡改拒绝、`custom` 复用目录端点拒绝、Key 清除、运行中拒绝保存。
  - `runTui.test.ts`：`/provider` 打开面板、表单保存创建会话、`/model add` 指向 `/provider`。
  - `commands.test.ts`：`/config` 不再被解析为命令，帮助与补全只剩 `/provider`。
- `pnpm lint`：通过。
- 待补：`pnpm notes:check` 与实机 `/provider` 往返配置（本机与远程各一次）。
