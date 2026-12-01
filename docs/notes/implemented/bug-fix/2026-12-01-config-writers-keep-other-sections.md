# Note：桌面设置写入不再抹掉其它配置段

状态：已实施

## 问题

用户在桌面配好云端 ASR（例如 MiMo）后，只要再改一次模型设置或 TTS 设置，`config.json` 里的 `asr` 段就消失，面试转录静默回到本地引擎。没有任何报错，设置页再打开时 ASR 显示「未配置」。

三个设置域（模型、TTS、ASR）共用 `Answra/config.json`，但每个 store 保存时都手工拼一份新配置，只列出自己认识的段：

| store | 修复前保留 | 丢失 |
| --- | --- | --- |
| `ModelSettingsStore.save()` | model / answer / tts | asr |
| `ModelSettingsStore.clear()` | model（默认）/ tts | asr / answer |
| `TtsSettingsStore.save()` | model / answer / tts | asr |
| `AsrSettingsStore.save()` | model / answer / tts / asr | — |

桌面测试里没有任何一条断言跨段保留，所以从 ASR 设置落地起就一直存在。

## 涉及范围

- 代码/模块：
  - `apps/desktop/src/main/conversation/modelSettings.ts`
  - `apps/desktop/src/main/tts/ttsSettingsStore.ts`
  - `apps/desktop/src/main/asr/asrSettingsStore.ts`
- 持久化表面：`config.json` 的 `model` / `tts` / `asr` / `answer` 四段共存关系；字段与版本不变。
- 相关 Note：[桌面与 CLI 共用按厂商隔离的模型凭据](../../proposed/architecture/2026-12-01-unify-model-credentials-across-hosts.md)（CLI 侧同类修复）、[TTS 供应商架构](../../proposed/architecture/2026-11-28-tts-provider-architecture.md)、[云端 ASR 多协议 provider](../../proposed/architecture/2026-11-11-cloud-asr-provider.md)。

## 根因

`updateClientConfig` 只负责读-改-写，回调返回什么就写什么。三个 writer 都按「我是文件主人」的方式重建整份配置，因此每新增一个设置域，所有旧 writer 都要手工补一行。

ASR 是最后一个加入的域，模型与 TTS 两个 writer 都没跟上。同一时期 CLI 也有同一类问题（整份覆盖写），在 `15abf73` 里改成「只替换自己的段」，但桌面没有同步。

模型 store 还多一层问题：`answer` 段从内存副本 `this.current.answerProviderOptions` 写回，而不是读磁盘。即使不丢段，也会覆盖另一个进程刚写入的值。

## 决定

1. **统一写法：展开磁盘上的配置，只替换自己那段。**

   ```ts
   await updateClientConfig(path, (current) => ({
     ...(current ?? defaultClientConfig()),
     model: { source, local },
   }));
   ```

   三个 store（含本来就正确的 ASR）统一成这个形状，以后新增设置域不需要改任何旧 writer。
2. **`answer` 也从磁盘读。** 模型 store 不再用内存副本重建该段；内存里的 `answerProviderOptions` 只用于展示。
3. **`clear()` 只在「除 model 外没有任何段」时删文件。** 只要 tts / asr / answer 任一存在，就保留文件并写回默认模型段。
4. **补跨段保留测试。** 每个 writer 保存后断言其它段逐字段相等，防止下一次加域时重演。

## 修复

- `ModelSettingsStore.save()`：`{...current, model}`，删除手工拼 `tts` / `answer` 的写法。
- `ModelSettingsStore.clear()`：检查 `tts` / `asr` / `answer` 是否存在，有则保留文件、只重置 `model`。
- `TtsSettingsStore.save()` / `AsrSettingsStore.save()`：同样改为 spread，并删除不再需要的 `CLIENT_CONFIG_VERSION` 导入。
- 测试：`apps/desktop/test/modelSettings.test.ts` 新增保存与清除两条跨段断言；新增 `apps/desktop/test/voiceSettingsStores.test.ts` 覆盖 TTS 与 ASR 保存。

## 曾考虑的替代方案

- **在每个 writer 里补上缺失的 `asr` 一行：** 舍弃。只修当下症状，下一次新增配置段（如提示音、快捷键）仍会重演；spread 是结构性修复。
- **在 `updateClientConfig` 内做「按段合并」：** 舍弃。`undefined` 既可能表示「删除这段」也可能表示「未提供」，中央合并无法区分意图；而且仍然要求调用方声明自己拥有的段，不比 spread 更安全。
- **保存前比对磁盘与写入结果，发现丢段就抛错：** 舍弃。把静默丢字段变成运行时报错，用户仍然无法保存模型设置；测试覆盖才是正确位置。
- **每个设置域独立文件：** 舍弃。会破坏 `config.json` 单一文件的既有约定（CLI、TTS、ASR、模型都按此实现），迁移成本与本缺陷无关。
- **让 model store 继续用内存 `answerProviderOptions`：** 舍弃。多进程（桌面 + CLI）共用文件时，内存副本会覆盖别人的写入。

## 后果与防回退

- 任何写入 `config.json` 的新代码必须 `{...(current ?? defaultClientConfig()), <自己的段>: next}`；禁止重建整份配置。`clear()` 类操作先判断其它段是否存在，再决定删文件还是写回默认段。
- 新增设置域时，同步在对应 store 测试里加一条「保存后其它段不变」的断言。
- 该写法的前提是 `parseClientConfig` 能识别所有段；新增段必须同时更新 `packages/config` 的解析，否则写回时仍会被丢弃（未知字段本来就丢弃，见下文风险）。

## 验证

- `apps/desktop/test/modelSettings.test.ts`：保存模型后 `tts` / `asr` / `answer` 与原文相等；`clear()` 后同样保留三段且 `model` 回到默认。
- `apps/desktop/test/voiceSettingsStores.test.ts`：TTS 保存后 `model` / `asr` / `answer` 不变；ASR 保存后 `model` / `tts` / `answer` 不变。
- 反向验证：临时把 `ModelSettingsStore.save()` 改回修复前写法后，两条新测试与既有的 `answer` 保留测试同时失败；还原后全绿。

## 风险

- 写回前 `writeClientConfig` 会按当前 schema 全量归一，未知字段仍会被丢弃（旧版本写掉新版本加的字段）。这与本缺陷无关，已记录在 CLI 那条 Note 的风险里。
- `answer` 段目前没有明确的拥有者：模型 store 只保留不修改。将来若由设置页编辑答题参数，需要给它指定唯一 writer，否则同样会出现互相覆盖。
- `clear()` 现在会保留 `saved`（多配置上线后）等未来段；多配置落地时要单独决定「清除模型」是否同时清空已保存列表。
