# Note：面试工具名带点号导致模型请求被 provider 拒绝

状态：已实施

## 问题

打开面试面板并让演练/辅助发言后，请求失败：

```text
Invalid 'tools[2].name': string does not match pattern. Expected a string that matches the pattern '^[a-zA-Z0-9_-]+$'
```

不是模型不可用，也不是登录态问题；这个错误在请求发出前就被 provider 的请求校验挡下。

## 涉及范围

- `apps/agent/src/interview/tools/profileReviewTool.ts`：交接工具对模型暴露的名字。
- `apps/agent/src/interview/rehearsal/profile.ts`、`apps/agent/src/interview/coach/profile.ts`：prompt 里指示模型调用的工具名。
- `apps/agent/src/core/tool/contracts.ts`、`index.ts`：新增工具名契约与本地校验，导出给测试复用。
- 测试：`test/core/tool/contracts.test.ts`、`test/interview/profileReviewTool.test.ts`。
- 相关 Note：[面试阶段交接与资料整理者召唤](../feature/2026-11-28-interview-profile-review-handoff.md)。

## 根因

`ToolRegistry.authorize` 把工具的 `metadata.name` 直接作为 AI SDK `ToolSet` 的键（`registry.ts`），AI SDK 再把键原样序列化为请求里的 `tools[n].name`。provider 对工具名有硬约束 `^[a-zA-Z0-9_-]+$`，而交接工具的对模型名恰好是 `interview.request-profile-review`，中间的点号不在允许集合里。

演练与辅助各授权三个工具：`Read`、`Grep`、交接工具。交接工具排第三，索引正好是 2，所以报错说 `tools[2].name`。内置工具名（`names.ts`）都合法，因此只有面试域会触发。

工具 ID 也是 `interview.request-profile-review`，但 ID 只在 Agent 进程内部用于注册与授权，不进模型请求，所以不受影响。

这个工具名随文本闭环（`43f83fe`）引入；现有测试用 mock model，不经过 provider 请求校验，所以 `pnpm verify` 全绿也没有暴露它。

## 决定

1. **对模型名改为 `interview_request_profile_review`**：用下划线替代点号，保留域前缀和可读性。工具 ID `interview.request-profile-review` 不变，内部注册与授权逻辑零改动。
2. **prompt 同步改**：演练和辅助指示模型调用的名字必须与 `ToolSet` 的键一致，否则模型按 prompt 里的旧名找不到工具。
3. **在 `defineTool` 加本地校验**：所有工具都经这个唯一入口创建，非法名在启动期就抛「工具名只能包含字母、数字、下划线和连字符」，不再等到模型请求拿到晦涩的 `tools[n].name`。
4. **校验正则导出为 `MODEL_TOOL_NAME_PATTERN`**：测试直接复用同一契约，不复制第二份正则。

## 修复

- `INTERVIEW_PROFILE_REVIEW_TOOL_NAME` 改为 `interview_request_profile_review`。
- 两个领域 prompt 中的工具名同步更新。
- `contracts.ts` 定义并导出 `MODEL_TOOL_NAME_PATTERN`，`defineTool` 在创建时校验 `metadata.name`。
- 测试覆盖「点号名/中文名被拒绝」与「面试交接工具名符合 provider 契约」。

## 曾考虑的替代方案

- **在 `registry.authorize` 里把点号替换成下划线**：舍弃。这会让 prompt、工具名和模型看到的实际名字三处不一致，模型按 prompt 调用时匹配不上；改源头更干净。
- **把工具 ID 一起改成合法字符**：舍弃。ID 不发给模型，改动它没有收益，还会波及注册、授权和测试里的既有断言。
- **只在测试里断言请求体**：舍弃。问题根子在工具定义，测试只能发现而不能防止；放进 `defineTool` 才是单一入口的早失败。
- **给 AI SDK 加 provider 适配层做名字转义**：舍弃。当前只有一个非法名，转义层会引入「内部名 / 对外名」两套真相，与「契约唯一来源」的方向相反。

## 后果与防回退

- 所有新工具的对模型名必须通过 `defineTool` 校验；不得绕过 `defineTool` 直接向 `ToolSet` 塞键。
- 修改工具对模型名时，必须同时检查 prompt、测试和 Note 里引用的名字；ID 与对模型名是两件事。
- 不要因为「provider 报错难读」就在渲染层吞掉它；这类失败是请求构造错误，应该在 Agent 进程内修根因。

## 验证

- `test/core/tool/contracts.test.ts`：点号名与中文名均在 `defineTool` 被拒绝。
- `test/interview/profileReviewTool.test.ts`：交接工具的对模型名匹配 `MODEL_TOOL_NAME_PATTERN`。
- 全量 `pnpm verify` 与 `pnpm notes:check` 结果见提交记录。

## 风险

- 合法字符只覆盖 ASCII 字母、数字、下划线、连字符；其他 provider 可能对长度（通常 ≤64）或首字符有额外要求，目前工具名都远低于上限且以字母开头。
- mock model 的测试不会触发 provider 的请求校验，所以这条防御依赖 `defineTool` 的本地校验，而不是集成测试；新增工具时务必走 `defineTool`。
