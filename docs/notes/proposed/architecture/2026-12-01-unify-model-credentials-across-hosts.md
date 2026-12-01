# Note：桌面与 CLI 共用按厂商隔离的模型凭据

状态：提案

## 问题

模型设置拆出独立域后，桌面与 CLI 对同一份 `config.json` 的写入和凭据解读出现了三处分叉：

1. **Key 不在同一个 account。** 桌面写 `model-api-key:<providerId>`，CLI 用 `@answra/credentials` 的默认 account `local-model-api-key`（`apps/cli/src/main.ts` 的 `createSystemModelCredentialStore()`）。同一台机器上两边看不到对方的 Key，CLI 实际靠 `ANSWRA_API_KEY` 补齐。
2. **CLI 整份覆盖写配置。** `ModelSettingsService.addLocal/switchChatModel/clearLocal` 只构造 `{ version, model }`，经 `sharedModelStore.write` 直接落盘，会把桌面的 `tts`、`asr`、`answer` 三段一起抹掉。
3. **CLI 不写 `providerId` 且合并时沿用旧值。** `LocalModelInput` 没有该字段，`selectLocalModel` 不产出；`mergeLocalModel` 在端点变化时仍保留 `current.providerId`。结果：CLI 改到别家端点，Key 会写到上一家的 account，桌面则把 CLI 建的配置一律显示成「自定义」。

三者叠加后，多厂商切换（本轮之后的目标）会立刻变成「切一家 401 一次 + 丢语音配置」。所以先在单配置形态下把凭据与 `providerId` 语义收敛。

## 涉及范围

- 代码/模块：
  - `packages/shared/src/model/catalog.ts`
  - `packages/config/src/{localModel,store,update,index}.ts`
  - `apps/desktop/src/main/conversation/modelSettings.ts`
  - `apps/desktop/src/main/{tts/ttsSettingsStore,asr/asrSettingsStore}.ts`
  - `apps/cli/src/adapters/{sharedModelStore,providerModelCredentials}.ts`
  - `apps/cli/src/{cli/configCommand,model/ports,model/settingsService,main}.ts`
  - `packages/ui/src/model/providerDraft.ts`
- UI/进程/协议/持久化表面：`config.json` 的 `model.local.providerId` 语义、OS keychain account 命名；不新增 IPC 频道、不改 `CLIENT_CONFIG_VERSION`。
- 相关 Note：`docs/notes/implemented/architecture/2026-12-01-chat-model-provider-catalog.md`（目录与按 provider 隔离 Key 的来源）。

## 提案

1. **唯一 account 规则：** `model-api-key:<providerId>`。`providerId` 是目录 id 或 `custom`；目录外端点统一落到 `custom`。
2. **端点反查厂商：** 新增 `inferChatProviderId(baseUrl)`，只做精确匹配（忽略尾部斜杠），目录外与空值返回 `custom`。解析配置时若 `model.local.providerId` 缺失就按端点反查；显式给出（含 `custom`）时以文件为准。
3. **CLI 的 Key 端口改为 provider 感知：** 新增 `createProviderModelCredentials`，每次 `read/write/clear` 先读共享配置拿当前 `providerId`，再取对应 account。旧 `local-model-api-key` 只作 `read` 回退，不写回、不删除。
4. **写入顺序统一为「先配置、后 Key」。** Key 端口按已保存配置选 account；顺序反了会把 Key 写到上一家。
5. **写入接口统一。** 把桌面 `updateClientConfig` 移到 `@answra/config`，CLI 的 `ModelSettingsStore` 增加 `update`，只替换 `model` 段，其余段原样保留。删除 `apps/desktop/src/main/config/clientConfigFile.ts`。
6. **桌面切换厂商不再清旧 Key。** 读取永远只取当前 `providerId` 的 account，所以不需要靠删除来防误用；保留旧 Key 是多厂商切换的前提。
7. **渲染层总是提交 `providerId`（含 `custom`）。** 主进程只归一化已给出的值，缺省才交给下层反查。

明确不做：

- 不做多配置列表（`saved` / 列表 UI / 切换语义），本轮只统一凭据与 `providerId`。
- 不升 `CLIENT_CONFIG_VERSION`，`LocalModelConfig` 字段形状不变。
- 不把 `custom` 改成按端点哈希的 account（留给多配置那一轮，避免一次改两套迁移）。

## 模块边界

- `shared` 只放目录数据与纯函数 `inferChatProviderId`，不做 I/O、不认识 keychain。
- `config` 负责归一化、解析与原子读改写，不读写凭据。
- `credentials` 只提供 account 命名与系统 keychain 适配，不读配置。
- 桌面 main 与 CLI 各自组合「配置 → providerId → account」，互不 import。
- `ui` 只决定提交哪个 `providerId`，不推断、不读凭据。

## 曾考虑的替代方案

- **CLI 继续用单一 account，靠 `ANSWRA_API_KEY` 注入：** 舍弃。切厂商后 Key 不跟随，等于把「一致」推给用户手动改环境变量。
- **CLI 启动时把旧 Key 迁到新 account 后删除旧 account：** 本轮舍弃。读取回退无副作用且幂等；启动期写操作要处理 keychain 不可用、半成功和重复迁移，桌面已有一次性迁移，不需要 CLI 再写一遍。
- **给 `LocalModelInput` 加 `providerId` 让用户输入：** 舍弃。CLI 的 `/config` 只有端点与模型，强行加厂商选择会多一个必填参数；端点反查已覆盖目录厂商。
- **保留「换厂商清旧 Key」：** 舍弃。多厂商切换要求切回来不用重填；误用风险由「读取只取当前 account」消除。

## 验收标准

- 可观察结果：
  - 桌面配 DeepSeek Key 后，CLI `/config` 回填同一把 Key；
  - CLI `answra config set` 后，桌面设置页能看到同一厂商与同一把 Key；
  - CLI 保存模型后，`config.json` 的 `tts`、`asr`、`answer` 段仍在。
- 自动化验证：
  - `shared`：`inferChatProviderId` 精确匹配、尾斜杠、目录外与空值；
  - `config`：无 `providerId` 的文件按端点推断；端点变化时 `mergeLocalModel` 重新推断；
  - `cli`：Key 端口读当前 account、旧 account 回退、只清当前 account；`settingsService` 只替换 `model` 段；`test/adapters/sharedModelStore.test.ts` 用真实临时文件验证已配置的 tts / asr provider 原样保留，并钉住「未知字段会被丢弃」；
  - `desktop`：切厂商保留旧 Key、当前 provider 无 Key 时 `revealApiKey` 返回 null。
- 需要的实机验证：
  - NVIDIA 与另一家各配一把 Key，来回切换后各发一条消息（流式与非流式）；
  - 桌面配好 TTS/ASR 后在 CLI 保存一次模型，确认语音设置未丢。

## 风险

- 旧 account 回退会让「当前 provider 没配 Key」的首次读取拿到旧 Key。旧 Key 属于升级前唯一的那家，首次迁移可接受；用户在桌面重新保存任一 provider 后即以新 account 为准。
- CLI 写模型虽然不动 tts / asr 的值，但写回前会按当前 schema 全量归一：旧版 CLI 保存一次，会抹掉更新版本写进这些段的新字段（顶层未知字段同样丢弃）。非法值不会静默丢弃，而是读取阶段直接报错。将来给 `tts` / `asr` 加字段时，要么保持「新字段只由新版本写」的假设，要么先让 `parseClientConfig` 保留未知字段；`sharedModelStore.test.ts` 已用测试钉住当前行为。
- 端点反查只认精确匹配：用代理地址访问官方端点会被判为 `custom`，Key 落到 `custom` account。这是有意的保守策略，不做模糊匹配。
- `updateClientConfig` 的串行队列是进程内的，桌面与 CLI 同时写同一文件仍可能交错。现有实现也没有跨进程锁，本轮不扩大范围。
- 删除 `clientConfigFile.ts` 后，桌面 TTS/ASR/模型三个 store 统一从 `@answra/config` 取 `updateClientConfig`，行为不变。
