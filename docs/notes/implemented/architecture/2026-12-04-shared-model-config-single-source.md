# Note：桌面与 CLI 的模型配置以共享文件为唯一事实来源

状态：已实施

## 问题

桌面与 CLI 已经共用同一份 `%APPDATA%\Answra\config.json`，写入也都走 `activateLocalModel`，但两端的读取语义并不一致：

- 桌面 `ModelSettingsStore.init()` 在启动时读一次配置，把结果缓存在 `current`；之后 `ModelRouter.getView()`、`resolve()`、`revealApiKey()` 都读内存。CI/CLI 在本机切了厂商或改了端点，已打开的桌面不会立即看到，甚至下一次模型调用仍可能使用旧端点。
- CLI 每次操作都重新读文件，因此它看到的是最新值。
- `updateClientConfig` 只有进程内 `Map` 队列，桌面和 CLI 同时写入时仍可能互相覆盖：双方都基于旧快照回写，后写的一方会丢掉对方刚写入的 `tts` / `asr` / `model.saved`。
- 读盘失败时旧实现会静默按「云端、未配置」处理，本地用户会看到来源被悄悄切换，且没有可解释的错误。

这不是 opencode 那种「单进程持有配置、客户端只通过 API 读写」的共享；只是两个进程碰巧操作同一个文件。

## 涉及范围

- 代码/模块：
  - `packages/config/src/fileLock.ts`（新增）：跨进程文件锁，只保护读-改-写。
  - `packages/config/src/update.ts`：`updateClientConfig` 在锁内完成读、合并、原子写。
  - `apps/desktop/src/main/conversation/modelSettings.ts`：删除内存权威缓存，新增 `snapshot()`；保存基于磁盘最新 `model.local` 合并；Key 按最新 provider 读取。
  - `apps/desktop/src/main/conversation/modelRouter.ts`：`getView` / `canSend` / `resolve` / `resolveIfReady` 全部改为异步读最新快照。
  - `apps/desktop/src/main/conversation/conversationIpc.ts`：发送与压缩门禁 `await canSend()`。
  - `apps/desktop/src/main/model/modelIpc.ts`：`getView` 返回 Promise。
  - `packages/ui/src/components/panels/ModelSettingsGroup.tsx`：读取失败时显示错误，不再让「模型」分组静默消失。
  - `packages/ui/src/components/panels/ChatProviderForm.tsx`：标签「答题推理」改为「推理强度」。
- UI/进程/协议/持久化表面：
  - 共享文件、`model.saved` 结构、Key 的 `model-api-key:<providerId>` account 均不变。
  - 新增的 `config.json.lock` 只在本机配置目录内短暂存在，不进入配置内容。
  - 不新增 IPC 频道、bridge 或 renderer 事件。
- 相关 Note：
  - [桌面模型设置移除已保存列表与状态文字](../simplification/2026-12-04-remove-desktop-saved-model-list.md)
  - [答题推理强度按厂商配置](../feature/2026-12-03-answer-reasoning-level.md)

## 决定

### 1. `config.json` 是唯一事实来源

- `ModelSettingsStore` 不再把 `current` 当作权威状态；`snapshot()` 每次都 `readClientConfig`。
- 文件不存在 → 默认配置；文件存在但读取/解析失败 → 抛错，不静默退回云端。
- `init()` 只承担一次性旧版迁移，迁移失败只记录日志，不让 store 永久卡在 rejected 状态。
- 读盘成本（约 1KB JSON）相对于一次模型网络调用可以忽略，换取的是没有失效窗口、没有 mtime 粒度问题。

### 2. 每个消费路径都在用时读最新

- `ModelRouter.getView()`：每次快照。
- `ModelRouter.resolve()` / `resolveIfReady()`：解析前快照；一次 run 内只解析一次，run 期间配置变化不影响已开始的 run。
- `ModelRouter.canSend()`：异步快照；`ConversationIpc` 的发送与压缩门禁都 `await`。
- `revealApiKey()`：按最新快照里的 provider 读对应 keychain account，CLI 切换后不会读错厂商的 Key。

### 3. 保存基于磁盘最新内容合并

- `save()` 在 `updateClientConfig` 的回调里用 `base.model.local` 合并表单提交，不再用打开表单时的内存值。
- 因此 CLI 刚写入的 `saved`、`tts`、`asr`、`answer` 不会被桌面的一次保存覆盖；旧当前项仍由 `activateLocalModel` 并入 `saved`。
- `clear()` 先读最新快照再清对应 provider 的 Key，避免清错 account。

### 4. 跨进程写互斥

- `withFileLock` 用同目录 `config.json.lock`，`open(..., "wx")` 获取，内容记录 `token/pid/startedAt`。
- 重试指数退避，默认 3s 超时；锁超过 10s 且持有进程已退出才视为崩溃残留。
- 释放时校验 token，不误删已被其他进程重新获取的锁。
- 只包 `updateClientConfig`；单独读取依赖写入的临时文件 + rename，不需要锁。
- `writeClientConfig` 不加锁：它只用于首次旧配置迁移，正常更新一律走 `updateClientConfig`。

### 5. 明确不做推送

- 不新增 `model:changed` 频道，不做文件 watcher 推送。
- 设置页在挂载时读取最新值；CLI 在面板关闭期间改动，重新打开设置即可看到。
- 原因：自动推送会覆盖用户正在编辑、尚未保存的表单；而且事件丢失时正确性不能受影响。若将来需要实时刷新，watcher 只能作为「重新读取」的提示，不能携带配置内容。

## 模块边界

- `@answra/config`：唯一知道配置文件位置、形状、原子写与跨进程锁的层；不解释模型来源或 UI 语义。
- `apps/desktop` main：只做「读最新快照 → 交给模型路由/IPC」；不缓存权威配置，不复制 CLI 的合并规则。
- `apps/cli`：保持每次操作读盘；与桌面共用 `activateLocalModel`、`mergeLocalModel` 与文件锁。
- `packages/ui`：只持有表单草稿；读取失败显示错误，不自行推断配置。
- Keychain：仍是唯一 secret 来源，按 provider 隔离；配置文件永远不出现 Key。

## 曾考虑的替代方案

- **只有桌面 watcher 推送、仍保留内存缓存：** 舍弃。事件丢失、窗口未聚焦、写入方崩溃都会让缓存长期过期；正确性不能依赖通知。
- **按 mtime/size 做解析缓存：** 舍弃。时间戳粒度、同大小覆盖和原子 rename 都要额外处理，收益只是省一次 1KB 解析。
- **引入常驻配置服务（opencode 的 `serve` 模式）：** 舍弃。CLI 必须能在没有桌面时独立运行，为此引入 daemon、服务发现、鉴权与生命周期不划算；共享文件 + 锁已经能覆盖当前两端。
- **只给 `updateClientConfig` 加进程内队列：** 已有，但挡不住桌面与 CLI 两个进程；本 Note 补的是跨进程锁。
- **读失败继续按默认云端处理：** 舍弃。会把本地用户静默切到未登录的云端，错误不可解释；现在改为显式报错。
- **用文件监听自动刷新设置页：** 暂缓。会覆盖未保存草稿，且不是正确性所需；需要时按「纯提示、表单干净才刷新」另做。

## 后果与防回退

- CLI 或远程 host 改完配置后，桌面下一次读取/模型调用立即使用新值，不需要重启或先保存一次。
- 配置文件损坏时，桌面显示读取错误，不再静默变成云端；模型调用抛错而不是用默认端点。
- 桌面与 CLI 同时保存时，两个修改段都会保留；锁超时会明确失败，不会强行覆盖。
- `model.saved` 仍由 `activateLocalModel` 维护，桌面不展示但不会丢失。
- 防回退约束：
  - 不得在 `ModelSettingsStore` 恢复「启动读一次、之后读内存」的权威缓存。
  - 不得让 `ModelRouter` 的读路径跳过 `snapshot()`。
  - 不得在 `updateClientConfig` 之外做共享配置的读-改-写。
  - 不得把读取失败降级为默认云端。
  - 不得让自动刷新覆盖用户未保存的表单。
- 已知限制：残留锁的接管是「读内容 → 判定持有进程已死 → 删除」三步，两个进程同时对同一把崩溃残留锁执行接管时，后者的删除可能落在前者刚创建的新锁上。Node 没有 `flock`，`proper-lockfile` 一类实现同样依赖 mtime 探测，存在同一窗口。触发条件是「已有残留锁」+「两端同一毫秒级窗口内写入」，当前接受；真发生竞态时锁仍会在 3s 超时后显式失败，不会永久卡死。

## 验证

- 自动化验证（本次实跑）：
  - `pnpm --filter @answra/config test`：8 个文件、60 个用例通过，含文件锁的并发串行、异常释放、死进程残留恢复、活进程不抢占、token 变化不误删。
  - `pnpm --filter @answra/desktop exec vitest run test/modelSettings.test.ts test/modelRouter.test.ts test/conversationIpc.test.ts`：3 个文件、65 个用例通过。
  - 新增用例覆盖：外部写入后 `snapshot()` 立即看到；损坏文件抛错且不重新迁移旧文件；桌面保存基于 CLI 最新写入合并并保留 `saved`/`tts`；Key 按磁盘上的 provider 读取；`getView`/`resolve` 每次读最新。
  - `pnpm --filter @answra/ui exec vitest run test/FloatingBarApp.settings.test.tsx`：16 个用例通过，含读取失败显示错误与「推理强度」标签。
  - `pnpm --filter @answra/config typecheck`、`pnpm --filter @answra/ui typecheck` 通过。
  - 全量门禁 `pnpm verify` 通过：lint、Note 提示、全包 typecheck、`db:check`、全部测试（desktop 63 文件 / 472 用例、CLI 80 文件 / 554 用例等）、`profiles:check`、架构检查、设计令牌检查；`pnpm notes:check` 严格模式通过。
- 需要的实机验证：
  - 桌面开着设置页时，在 CLI 执行 `/provider` 切换厂商，重新打开设置确认读到新配置。
  - 桌面与 CLI 几乎同时保存不同设置段，确认 `config.json` 中两段都在。
  - 手工把 `config.json` 改成非法 JSON，确认设置页显示错误而不是变成「未配置云端」。
