# Note：并发互斥测试用显式同步点，不断言调用顺序

状态：已实施

## 问题

`pnpm verify` 里 `packages/config/test/fileLock.test.ts` 的 `serializes overlapping tasks on the same file` 稳定失败，单独重跑也失败：

```text
expected [ 'second:start', 'second:end', 'first:start', 'first:end' ]
to deeply equal [ 'first:start', 'first:end', 'second:start', 'second:end' ]
```

用例连续调用两次 `withFileLock(target, ...)`，然后断言 `first` 先拿到锁。但 `withFileLock` 在真正抢锁前要先 `await mkdir(path.dirname(lockPath))`（`packages/config/src/fileLock.ts`），两个调用都挂在这一步，完成顺序由 IO 调度决定，不由调用顺序决定。于是测试断言了功能从未承诺的语义：**`withFileLock` 只保证同一文件的读-改-写互斥，不保证先到先得**。

失败特征可以区分两类问题：

- `first:start` / `first:end` 仍然连续，说明互斥生效，不是锁坏了；
- 只是两段顺序颠倒，说明用例把「调用顺序」当成了「抢锁顺序」。

## 涉及范围

- `packages/config/test/fileLock.test.ts`：只改 `serializes overlapping tasks on the same file` 这一个用例。
- 不修改 `packages/config/src/fileLock.ts` 与 `packages/config/src/update.ts`；不加进程内 FIFO 队列，不放宽断言。
- 同一文件里其余用例（异常释放、死进程残留恢复、活进程不抢占、token 变化不误删）保持不变。

## 决定

1. 在 `first` 的临界区内 resolve 一个 `firstEntered` Promise；`await firstEntered` 之后再发起 `second`。
2. 保持原断言 `["first:start", "first:end", "second:start", "second:end"]`，顺序由同步点确定，不再靠调度运气。
3. `second` 此时必然面对一把已被持有的锁，用例继续覆盖「等待 → 退避 → 重试 → 获取」这条真实路径，不是绕过等待。
4. 生产语义保持「只保证互斥」：跨进程无法实现有意义的 FIFO，进程内顺序已由 `updateClientConfig` 的 `queues` Map 按调用顺序串行，任何进程顺序都不能靠文件锁承诺。

## 测试范围

- 只固定该用例的进入顺序，不改变它对互斥的断言强度。
- 不测试锁的 FIFO 语义（功能不提供），也不测试跨进程竞态（那属于集成验证）。
- 保留原有 `second` 的等待路径覆盖：`first` 在临界区内停留 40ms，`second` 必须退避后才能进入。

## 曾考虑的替代方案

- **给 `withFileLock` 加进程内 FIFO 队列：** 舍弃。这是为测试改产品行为；跨进程仍无法保证顺序，只会制造「看起来有序」的假象。
- **只断言互斥、不固定顺序（并发计数断言同一时刻至多一个任务）：** 舍弃。语义正确，但会丢掉「后来者确实在等已被持有的锁」这条路径的确定性覆盖。
- **标记 flaky / 失败重跑：** 舍弃。流水线里会反复红的测试等于没有测试。
- **把 40ms 拉长或加重试：** 舍弃。等待更久不改变「谁先抢到」的竞态，只是降低复现概率。
- **参照 Codex 改成版本号 CAS：** 暂缓。Codex 的配置写入靠单写者进程 + `sha256` 版本号检测冲突，但我们的桌面与 CLI 是两个平级进程、没有常驻 daemon，引入版本冲突语义属于独立变更，与本测试修复无关。

## 后果与防回退

- 并发用例不得把「先调用」当成「先进入临界区」；要断言顺序，必须用 Promise、`oneshot` 一类显式同步点构造顺序。
- 不要为了让用例通过而放宽断言或延长 sleep；先判断断言的到底是功能承诺还是测试假设。
- 文件锁的契约保持「互斥」：需要进程内顺序时用 `updateClientConfig` 的队列，不要指望 `withFileLock`。
- 新增锁相关用例时，若涉及「已有持有者」，应先用同步点确认持有者已进入临界区，再发起竞争者。

## 验证

- `pnpm --filter @answra/config exec vitest run test/fileLock.test.ts`：单跑通过。
- 同一命令连续执行 5 次：每次 `5 passed`，顺序断言稳定。
- `pnpm verify` 全量退出码 0：lint、Note 提示、全包 typecheck、`db:check`、全部测试（agent 135 文件 / 1089 用例、ui 67 / 495、desktop 63 / 472、cli 80 / 554、config 8 / 60 等）、`profiles:check`、架构检查、设计令牌检查全部通过。
- `pnpm notes:check` 严格模式通过（本 Note 随本次变更提交）。
