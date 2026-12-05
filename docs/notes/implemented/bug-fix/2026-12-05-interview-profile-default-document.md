# Note：面试画像默认存在，避免首轮读取失败

状态：已实施

## 问题

面试页面第一次和模型对话时，模型按提示先读 `profile.xml`，工具却返回：

```text
文件不存在。尚未选择工作区目录，已按绝对路径查找。
```

用户看到「读取 1 步失败」后，模型只能改问用户，画像整理无法从已有引导资料继续。用户预期画像文件默认存在，缺资料时也应该是一份空画像，而不是一次工具失败。

## 涉及范围

- 代码/模块：
  - `apps/desktop/src/main/interview/interviewProfileDocument.ts`
  - `apps/desktop/src/main/interview/interviewOnboardingStore.ts`
  - `apps/desktop/src/main/index.ts`
- 数据：`appData/Answra/interview/profile.xml`。
- 相关 Note：[面试 intake 对话页与画像补全](../feature/2026-11-19-interview-intake-conversation.md)、[面试引导与画像记忆](../../proposed/feature/2026-11-11-interview-onboarding-and-avatar.md)。

## 根因

- `renderProfileDocument` 在目标岗位、简历、项目全为空时返回 `null`，`writeInitialProfileDocument` 随之跳过创建。
- 只有 `complete()` 会尝试创建画像，`skip()` 完全不创建。跳过引导、或引导里没填任何资料的用户，进入资料整理/演练时 `profile.xml` 一定不存在。
- 旧版本已经以「无资料完成/跳过」的用户，即使升级后也不会补文件。
- 资料整理者与演练官的静态提示都要求先读画像，于是每一轮的首个工具调用都是必然失败的文件读取。

## 修复

- `renderProfileDocument` 始终输出合法画像：无资料时写空的 `<target-role>`、`<resume />`、`<projects />`、空 `<memory>`，并记录创建历史。
- `complete()` 与 `skip()` 先写向导状态，再尽力创建画像：画像只是引导状态的派生产物，写入失败按普通文件错误记录，不推翻用户已经完成的完成/跳过选择。
- `InterviewOnboardingStore` 新增 `ensureProfile()`：状态已不是 `pending` 时补建缺失画像；桌面启动注册面试 IPC 时调用一次，覆盖旧版本遗留数据和上次写入失败的场景。
- 已存在的画像继续只由 AI 维护，引导流程不覆盖。

## 决定

- 画像文件是引导状态的派生产物，不是完成/跳过的前提：状态先落盘，文件写入失败不影响用户继续进入面试页。
- 正常路径下完成或跳过后画像一定可读，空画像也是合法状态；写入失败时保持普通文件错误语义，不引入重试队列、补偿事务或第二份状态。
- 缺失的画像由启动时的 `ensureProfile()` 补齐，不要求用户重新走一遍引导，也不要求用户手动处理。
- 启动补齐是尽力而为：失败只记录日志、不阻断应用启动，因为这只影响历史数据与上次失败的迁移便利。

## 曾考虑的替代方案

- **让模型遇到缺失时自己创建：** 舍弃。要求每轮首个工具调用先失败再重试，既浪费回合，也不稳定；提示词约束不能替代数据事实。
- **在 `read` 工具里对缺失的画像特判创建：** 舍弃。读取工具不应知道面试领域文件语义，会把领域写入塞进通用工具。
- **由 renderer 创建默认画像：** 舍弃。渲染层不写用户数据，画像写入口应留在桌面存储层。
- **每次 `readSeed()` 时顺手创建：** 舍弃。读路径带写副作用，且发送消息前会反复触发；只保留启动补齐和完成/跳过时的一次写入。
- **为画像写入加重试队列或补偿事务：** 舍弃。它就是一次普通文件写入，失败按普通错误处理；另建重试机制会让一个派生产物获得比用户选择更高的优先级。
- **画像写入失败时阻止完成/跳过：** 舍弃。用户已经做出选择，派生文件写不进去不应把用户困在引导页；下次启动补齐即可。

## 后果与防回退

- 新用户完成或跳过引导后立即拥有一份空画像；旧用户升级后首次启动补齐。
- 资料整理者读到的是一份结构完整、字段为空的画像，可以按 `edit` 的既有规则补写，不出现「文件不存在」红字。
- 磁盘异常时用户仍能完成/跳过并进入面试页；画像可能暂时缺失，由下次启动补齐，期间首轮读取仍会如实报文件不存在。
- 防回退：`interviewOnboardingStore.test.ts` 覆盖无资料完成、跳过、旧状态补建，以及「画像写不进去时完成/跳过仍然成功、恢复后 `ensureProfile()` 能补上」。

## 验证

- `pnpm --filter @answra/desktop exec vitest run test/interviewOnboardingStore.test.ts test/interviewOnboardingIpc.test.ts`
- `pnpm --filter @answra/desktop typecheck`
- 实机检查（已验收）：跳过引导进入面试页，首个读取 `profile.xml` 的工具调用成功；删除文件后重启应用会自动补回。
