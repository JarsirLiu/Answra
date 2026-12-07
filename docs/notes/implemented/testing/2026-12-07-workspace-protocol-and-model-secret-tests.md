# Note：工作区资源协议与旧密钥文件的边界测试

状态：已实施

## 问题

对 `apps/desktop/src/main` 做覆盖清点时发现，99 个模块里有 28 个在任何测试文件里都没有被提到。其中大多数是薄接线（`*Ipc.ts`），但有两个属于「绕过它就能读取或落盘敏感内容」的模块，而且它们的直接契约从来没有被断言过：

- `workspace/fileProtocol.ts`：`answra-file://` 是渲染进程读取工作区图片、PDF 的唯一通道。它的安全性完全依赖「URL → 相对路径 → `WorkspaceService.resolve`」这条链，但没有任何测试固定这件事。
- `conversation/modelSecret.ts`：启动时迁移旧 `safeStorage` 密文。`modelSettings.test.ts` 通过 mock 的 `safeStorage` 间接跑到它，因此「加密不可用时 fail-closed」「坏文件不清现场」「重复导入不重写」这几条只有实现，没有证据。

清点方法，便于复核：取 `src/main` 每个文件名，在 `test/**/*.ts` 与测试文件名里做一次子串匹配；未被命中的即为空洞。这是**引用检查**，不是覆盖率——间接覆盖不会被算进去，所以这份清单是上限而非下限。

## 涉及范围

- 新增 `apps/desktop/test/fileProtocol.test.ts`：12 个用例，覆盖协议注册、正常解析、编码、host 处理与四类越界输入。
- 新增 `apps/desktop/test/modelSecret.test.ts`：10 个用例（Windows 上 1 个按平台跳过）。
- 不修改任何生产代码、IPC 载荷、协议权限、持久化格式。
- 不涉及 `packages/ui`、CLI、移动端。

## 决定

### 1. 协议测试只覆盖「能不能越界」，不测文件内容

`fileProtocol` 不做读盘判断，文件读取交给 `net.fetch`。测试因此把 `net.fetch` 换成假的，磁盘上只放一个真实临时目录让 `resolve` 跑真逻辑。这样断言集中在两件事：合法请求是否解析到正确的绝对路径；非法请求是否在**调用 `net.fetch` 之前**就被拒绝。

「`net.fetch` 没有被调用」比「返回 404」更重要：404 也可能是读盘失败后兜底出来的，那意味着路径已经越界、只是恰好没读到。

### 2. 穿越用例按「哪一层消解」分类

实现前先确认了 WHATWG URL 的规范化边界，实测三种写法命运不同：

| URL 写法 | `URL.pathname` | 结果 |
| --- | --- | --- |
| `/docs/%2E%2E/readme.md` | `/readme.md` | URL 解析器已把 `%2E%2E` 当作 `..` 折叠，落到根目录的 `readme.md` |
| `/%2e%2e%2f%2e%2e%2fsecret.txt` | 原样保留 | `decodeURIComponent` 后变成 `../../secret.txt`，被 `resolve` 的整段 `..` 检查拒绝 |
| `/docs%2F%2E%2E%2Freadme.md` | 原样保留 | decode 后是 `docs/../readme.md`，即使结果仍在根内也拒绝 |

所以真正的绕过面是**编码后的分隔符**（`%2F` / `%5C`），不是编码后的点。测试把这两类分开写：一类证明 URL 层已折叠、请求按根相对路径正常服务；一类证明解码后才出现的 `..` 会被拒绝。合并成一条会掩盖「防线其实在 `resolve` 而不是在 handler」这个事实。

`resolve` 对 `..` 的处理是**整段拒绝、不做归一**：`docs/../readme.md` 即使归一后仍在根内也返回 404。这是刻意选择的严格规则，测试把它固定下来，避免以后有人把它「优化」成 `path.normalize` 式的好坏归一。

### 3. 密钥文件按「失败时留下什么」断言

`modelSecret` 的价值不在正常读写，而在异常路径。测试固定五条：

- 加密不可用时 `save` 与 `reveal` 都抛错，且文件里不出现新值（fail-closed）。
- 磁盘上只有密文：既不含明文子串，也不等于明文的 base64。
- 损坏 JSON 与字段类型不对时静默忽略，**不删除文件**——那是用户现场，删了就无法重试迁移。
- `importEncryptedKey` 对同一密文不重写：先导入，再把文件改成哨兵值，再导入同一密文，文件必须还是哨兵值。
- `init()` 只加载一次：加载后改文件再 `init`，内存里的 Key 不变。迁移期间文件被外部改动时不能悄悄换掉密钥。

POSIX 文件权限（0600）只在非 Windows 断言。Windows 不支持 POSIX 位，断言会让 CI 在 Windows 上恒红。

## 校准

写完先做一次变异校准：故意把两处实现改坏，确认测试会红，再恢复。

| 变异 | 期望 | 实测 |
| --- | --- | --- |
| `service.resolve(relPath)` → `service.resolve(relPath.replace(/\.\.\//g, ""))` | 穿越用例失败 | 2 条失败（编码分隔符、归一后仍拒绝） |
| `safeStorage.encryptString(...)` → `Buffer.from(apiKey).toString("base64")` | 密文用例失败 | 1 条失败（明文 base64 ≠ 存盘值） |

第一次校准选错了变异：把 `service.resolve` 换成 `path.resolve`。`fileProtocol.ts` 没有 import `node:path`，变异直接抛 `ReferenceError`，被 catch 成 404，穿越用例反而全绿——等于什么都没验证。这也说明「404」单独作为断言不可靠，必须配「`net.fetch` 未被调用」。恢复用 `git checkout`，两处实现当前与提交前一致。

## 模块边界

- `apps/desktop/test/fileProtocol.test.ts`：只验证协议 handler 与 `WorkspaceService.resolve` 的组合；`net.fetch`、`protocol.handle` 都是替身；不启动 Electron。
- `apps/desktop/test/modelSecret.test.ts`：只验证 `ModelSecretStore` 与 `decryptLegacyApiKey` 自身的契约；`safeStorage` 是可控替身（可切换可用性），不触碰真实 keychain。
- 两个文件都不 mock 被测模块，也不 mock `node:fs`；临时目录用 `mkdtemp`，用例结束删除。
- 不新增测试夹具目录：两个文件各自自足，没有第二个消费者，按「出现第二个消费者再上提」处理。

## 测试范围

- 覆盖：协议注册到 `answra-file` scheme；根相对路径解析；百分号解码；host 被忽略；编码分隔符、反斜杠、盘符、`~` 四类越界输入在调用 `net.fetch` 之前被拒；坏百分号编码与未选工作区返回 404。
- 覆盖：密钥文件的密文落盘、POSIX 0600、空值删除、导入往返、导入幂等、坏的/错型的缓存不崩不删、`init` 只加载一次、加密不可用时保存与读取都抛错。
- 不覆盖：`index.ts` 是否在 `app.ready` 前后正确注册协议与权限；真实启动顺序里迁移是否只跑一次；`net.fetch` 的真实读盘行为；真实 `safeStorage` 与系统密钥环。
- 不覆盖：Windows 的 POSIX 权限位（平台跳过），以及符号链接指向根外时协议是否会跟随——后者是已知边界，尚未定策略，见「后果与防回退」。

## 曾考虑的替代方案

- **只测 `WorkspaceService.resolve`，不测协议**：舍弃。`resolve` 已有 `workspaceService.test.ts` 的穿越用例，但「协议有没有正确调用 `resolve`」是另一回事；把 URL 解码、盘符判断、host 处理删掉，`resolve` 的测试依然全绿。
- **起真实 Electron 验证协议**：舍弃（本笔）。那是 L5 的职责，需要独立构建与 CI job；这里的结论（路径解析与拒绝时机）不需要真窗口就能证实。
- **用 `net.fetch` 真实读临时文件**：舍弃。会让断言依赖 Electron 的文件读取实现，失败时无法区分「路径错了」与「文件不存在」；替身能让断言直接落在 URL 上。
- **给 `modelSecret` 补一条真的 safeStorage 集成测试**：舍弃。真实 `safeStorage` 需要 Electron 运行时与可用的系统密钥环，CI 不可靠；fail-closed 分支本来就是「密钥环不可用」时的行为，用替身反而更贴近要测的场景。

## 后果与防回退

- 修改 `fileProtocol.ts` 的路径处理时，必须先跑这两个用例；「把 `decodeURIComponent` 去掉」「直接拿 `pathname` 拼路径」「把 `..` 检查改成归一」三种简化都会被拦下。
- `answra-file://` 的 host 被忽略是已固定的行为：`answra-file://anything/x` 解析为根目录下的 `x`，不会变成 UNC 共享。若要支持多根目录，必须同时改测试与 Note。
- `modelSecret` 的 fail-closed 与「不清现场」是迁移可重试的前提；`modelSettings` 依赖 `reveal()` 抛错来把 `secretReady` 置 false 并保留旧文件。
- 这两个文件目前只覆盖「直接契约」。**未覆盖**的仍是行为正确性：比如协议是否被 `index.ts` 在 ready 之后注册、迁移在真实启动顺序里是否只跑一次。那属于 L5。
- **符号链接未设防**：`resolve` 只做词法判断，工作区内指向根外的符号链接会被 `net.fetch` 跟随。本次不收紧，因为 pnpm 工作区本身依赖跨项目链接，一刀切 realpath 会误伤；是否需要「协议层限制跟随」另行决定，届时同时补测试。
- 清单里仍有未覆盖的高风险模块：`conversation/sessionIpc.ts`、`surface/surfaceService.ts`、`agent/agentWorkerHost.ts`、`remote/credentials/encryptedRemoteHostKeyStore.ts`、`interview/interviewProfileDocument.ts`。后续按同样的「边界优先」顺序补，不按文件数量平摊。

## 验证

- `pnpm --filter @answra/desktop exec vitest run test/fileProtocol.test.ts test/modelSecret.test.ts`：21 通过 / 1 跳过（POSIX 权限在 Windows 跳过）。
- `pnpm --filter @answra/desktop test`：65 个文件、497 通过 / 1 跳过（新增 2 个文件、21 个用例）。
- `pnpm lint`、`pnpm typecheck`、`pnpm verify`：通过。
- 变异校准：两处故意改坏均被拦下，恢复后全绿。
