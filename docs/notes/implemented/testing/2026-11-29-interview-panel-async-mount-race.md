# Note：面试面板异步挂载竞态导致并发测试偶发失败

状态：已实施

## 问题

`pnpm verify` 的 UI 用例在并发负载下间歇失败，单独跑同一批用例却通过：

- `InterviewOnboardingPanel.test.tsx > selects projects, saves the target role, and completes onboarding`：勾选项目后断言复选框未选中，等满 10s 仍失败（`2026-11-27-async-test-timeouts-and-process-teardown.md` 已把 `asyncUtilTimeout` 提到 10s，排除了单纯“慢”的原因）。
- `RehearsalMicrophone.test.tsx > offers new conversation and clear in the interview header`：点击「新建对话」后用同步 `getByRole` 找「清空对话历史」，偶发找不到。

把这类失败归为“偶发、重跑即可”不合格：流水线里会反复红的测试等于没有测试（沿用上一条 Note 的判断）。

## 涉及范围

- `packages/ui/src/interview/onboarding/InterviewOnboardingPanel.tsx`：挂载时的 effect 会用 props 覆盖本地选择。
- `packages/ui/test/InterviewOnboardingPanel.test.tsx`：取消勾选后等待复选框状态的断言。
- `packages/ui/test/interview/RehearsalMicrophone.test.tsx`：清空按钮的同步查询。
- 不改产品交互语义、不改门禁命令、不改全局等待预算。

## 决定

### 1. 挂载同步 effect 只在 props 真正变化时运行

`InterviewOnboardingPanel` 用 `useState` 从 `state.selectedProjectIds` / `state.targetRole` 初始化本地选择，另有一个 `useEffect` 在 props 变化时同步。这个 effect 在挂载后也会跑一次；此时复选框已在 DOM 中，若用户点击早于 effect 刷新，刚改过的本地选择会被 effect 用 props 原值写回。并发负载下 React 把 passive effect 推迟到点击之后，就会稳定复现“取消勾选又被选中”。

修复：用 `useRef` 记录上次同步的 props 引用，effect 只在引用变化时同步；挂载时的冗余同步跳过，因为 `useState` 初始化已经用了同一份 props。

```ts
const syncedRef = useRef({
  selectedProjectIds: state.selectedProjectIds,
  targetRole: state.targetRole,
});
useEffect(() => {
  const synced = syncedRef.current;
  if (
    synced.selectedProjectIds === state.selectedProjectIds &&
    synced.targetRole === state.targetRole
  ) {
    return;
  }
  syncedRef.current = {
    selectedProjectIds: state.selectedProjectIds,
    targetRole: state.targetRole,
  };
  setSelected(new Set(state.selectedProjectIds));
  setTargetRole(state.targetRole);
}, [state.selectedProjectIds, state.targetRole]);
```

### 2. 测试对异步出现的按钮用 `findByRole`

清空按钮的可访问名来自 `clearDisabledReason ?? "清空对话历史"`：演练开场消息尚未加载时 `chat.messages.length === 0`，按钮名是「暂无可清空的对话」。测试在点击「新建对话」后用同步 `getByRole` 查「清空对话历史」，并发下开场消息还没到就会找不到。改为 `await screen.findByRole(...)`，由全局 10s 预算轮询到名称稳定，断言本身不变。

### 3. 勾选断言重新查询 DOM 节点

`waitFor` 里不持有点击前的 DOM 引用，改为在轮询中重新查询复选框，避免节点被替换后断言 stale 引用。

## 测试范围

- `InterviewOnboardingPanel.test.tsx`：取消勾选后由 `waitFor` 重新查询复选框，覆盖挂载 effect 不再覆盖本地选择。
- `RehearsalMicrophone.test.tsx`：清空按钮在开场消息加载后由 `findByRole` 等到稳定可访问名，覆盖异步按钮出现。
- 两组用例在 `--maxWorkers=4` 的完整 UI 套件下重复运行，验证并发负载下不再偶发；不改全局等待预算、不改断言语义。

## 曾考虑的替代方案

- **失败就重跑或标记为 flaky**：舍弃。掩盖不稳定，流水线仍会随机红；与上一条 Note 的结论一致。
- **只放宽断言或删掉勾选断言**：舍弃。删除后「下一步」提交的选择仍会暴露问题，但中间态失去约束；放宽会掩盖真实的覆盖竞态。
- **在用例里插固定 `sleep`**：舍弃。只会整体拖慢，更慢的机器上仍不够，`answra-code` 明确禁止把 `sleep` 当同步点。
- **让清空按钮永远用固定 `aria-label`，把 disabled reason 放到 `title`**：可行但影响 `ChatPanel` 全部调用方和多个既有测试，超出本次修复范围；本次只改测试等待方式。

## 后果与防回退

- `InterviewOnboardingPanel` 的 props→本地状态同步必须保持单 writer：只有 props 引用变化才同步；用户本地编辑不会被挂载 effect 或同值重渲染覆盖。
- 新 UI 用例不得用同步 `getByRole` 查异步渲染或可访问名会变化的控件；用 `findBy*`，由全局预算兜底。
- 异步状态断言不得持有点击前的 DOM 引用；在 `waitFor` 内重新查询。
- 若未来仍出现同类偶发，先确认是否有“挂载后 effect 覆盖用户编辑”或“可访问名随状态变化”的模式，而不是继续延长等待预算。

## 验证

- 复现根因：并发全量 `pnpm verify` 下两个用例分别失败（一次 10.3s 超时、一次同步查询找不到）；单独跑 `InterviewOnboardingPanel.test.tsx` 12 次全部通过，说明是负载下的时序而非确定性断言错误。
- 修复后：`pnpm verify` 连续多次全量退出码 0；UI 61 files / 453 tests 全过，Agent 117 files / 898 tests 全过，notes/db/typecheck/architecture/tokens 全过。
