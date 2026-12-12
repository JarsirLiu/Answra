# Note：启动中途收起面板后麦克风仍被占用

状态：已实施

## 问题

用户在面试演练里点开麦克风，随后收起面板再回来，发现麦克风仍处于开启状态（系统麦克风指示器持续亮起，面板自己的按钮却显示未开麦）。用户预期是「面板收起就停采」，实际却在后台继续录音。

这是隐私边界问题：不是提示文案错误，而是采集资源真的没有被释放。

## 涉及范围

- 代码/模块：
  - `packages/ui/src/interview/voice/useInterviewMicrophone.ts`：启动/收口的资源释放。
  - `packages/ui/test/interview/useInterviewMicrophone.test.tsx`：新增「卸载后才返回的 MediaStream 必须被停止」用例。
- UI/进程/协议/持久化表面：无变化；不改 IPC、不改主进程单活动采集规则。
- 相关 Note：[面板切走后单活动采集卡死，回来开不了麦](2026-12-12-interview-capture-stuck-after-panel-switch.md)、[面试演练的麦克风语音输入](../feature/2026-11-28-interview-rehearsal-microphone-input.md)。

## 根因

`useInterviewMicrophone` 的 `cleanup(run)` 把第一次清理的 Promise 缓存进了 `run.cleanupPromise`，之后每次调用都直接复用它。启动过程是异步的，收口与资源创建会交错：

1. 用户点麦克风，`start()` 同时发起 `startInterview` 与 `getUserMedia`。
2. 面板在 `getUserMedia` 返回前卸载，`stop()` 调 `cleanup(run)`。此刻 `run.stream`、`run.worklet`、`run.context` 都还不存在，这次清理什么也没停，却把结果缓存了下来。
3. `getUserMedia` 随后成功返回，`start()` 把 `MediaStream` 赋给 `run.stream`，再检测到 `run.cancelled` 走「清理 + 交回会话」。
4. 第二次 `cleanup(run)` 命中缓存的 Promise，直接返回：**MediaStream 的 track 永远没有被 `stop()`**，AudioContext 也不会关闭。

系统层面这条音轨仍然占用麦克风，直到进程退出或垃圾回收；而渲染层的新面板实例是全新状态，按钮显示未开麦。两者不一致，用户看到的就是「面板关了但麦克风还亮着」。

## 修复

把「一次性缓存」改成串行清理链：

- `run.cleanupPromise` 改为 `run.cleanupChain`；`cleanup(run)` 每次调用都追加到链尾，链上执行 `releaseResources(run)`。
- `releaseResources` 先摘下字段再释放（`worklet`、`sourceNode`、`silentGain`、`referenceGain`、`stream`、`context`），因此重复调用只处理新出现的资源，不会重复停同一条 track。
- 先到的 `stop()` 释放当时已有的资源；迟到的流/上下文在 `start()` 的取消分支再次清理时被同一条链覆盖。

## 决定

保留「面板卸载即停采」的隐私边界，只修资源释放的时序缺口：收口不再是一次性承诺，而是一条可追加的串行链。渲染层负责释放自己创建的每条资源（含迟到创建的），主进程单活动采集规则与 IPC 不变。

## 曾考虑的替代方案

- **在卸载时等待 `getUserMedia` 落地再清理：** 舍弃。`stop()` 需要立刻返回给 React 卸载流程，等待一个不受控的浏览器权限弹窗会让收口悬挂；串行链能让迟到的资源照样被释放。
- **只给 `run.stream` 补一个 `stop`，不重构清理：** 舍弃。`AudioContext`、worklet 与参考总线同样可能在第一次清理后创建，只补流会留下同样的泄漏面。
- **让主进程回收渲染层的 MediaStream：** 不可行。MediaStream 只存在于渲染进程，主进程无法停止它的 track。
- **面板收起时保持采集运行：** 明确不做，与「不可见即停采」的隐私边界冲突。

## 后果与防回退

- 面板在启动任意阶段收起，麦克风都会在迟到资源到达后被释放；不会出现后台录音。
- 清理顺序仍是「worklet → 节点 → 参考总线 → track → AudioContext」，与原有语义一致；`releaseResources` 不得改回缓存单次 Promise。
- 新增用例锁定时序：`getUserMedia` 挂起时卸载，再让它返回，track 必须被 `stop()` 且 `stopInterview` 仍被调用。

## 验证

- `packages/ui/test/interview/useInterviewMicrophone.test.tsx` 新增用例在修复前失败（`track.stop` 从未调用），修复后通过；该文件 13 个用例全部通过。
- 与 `test/interview/RehearsalMicrophone.test.tsx` 一起运行：26 个用例通过。
- 待实机复验：点麦克风后立刻收起面板（尤其是首次弹出的系统麦克风授权），再打开面板；Windows 麦克风指示器应熄灭，终端不出现新的采集会话。
