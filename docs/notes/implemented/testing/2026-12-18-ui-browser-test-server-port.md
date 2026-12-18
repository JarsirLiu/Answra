# Note：UI 浏览器测试固定开发服务器端口，避开 Windows 保留端口段

状态：已实施

## 问题

2026-12-18 推送时 pre-push 的 `pnpm verify` 连续三次失败（20:03、20:07、20:14），报错完全相同：

```text
packages/ui test: Error: listen EACCES: permission denied ::1:63315
  ❯ Server.setupListenHandle [as _listen2] node:net:1918:21
```

特征与排查结论：

1. `packages/ui` 的 107 个测试文件、697 个断言**全部通过**，失败只是一个 unhandled error 使 vitest 进程以 1 退出——不是任何断言或回归问题。
2. 端口三次完全相同（63315），且强制 `server.host: "127.0.0.1"` 后第四次仍在同一端口失败；用 Node 对 `127.0.0.1` / `::1` 连续执行 `listen(0)` 实验则全部成功（49677 起连续分配）——证明该端口不是系统临时分配，而是**代码显式指定的固定值**。
3. 根因在 Vitest 5.0.3 发行代码：`dist/chunks/constants.-juJ8b_4.js` 硬编码 `const defaultBrowserPort = 63315`。浏览器模式未配置 `test.api` 时，`resolveApiServerConfig` 直接用该常量作为浏览器开发服务器端口。
4. 本机 `netsh interface ipv4/ipv6 show excludedportrange protocol=tcp` 显示 Hyper-V/WSL 保留了 `63267–63366` 等数个动态端口段，63315 恰在其中，`bind` 得到 EACCES。
5. 间接代价：每次 pre-push 全量 verify 约 4 分钟白跑三次，且这类失败与代码无关，容易误导排查方向（如怀疑代理/网络）。

## 涉及范围

- 代码/模块：
  - `packages/ui/vitest.layout.config.ts`：新增 `test.api`（端口 6100、host 127.0.0.1、strictPort）与顶层 `server.host`
- UI/进程/协议/持久化表面：
  - 无 UI、IPC、协议或持久化变化；仅影响 `packages/ui` layout（浏览器）project 的测试服务器监听参数
  - 其他包的测试不启动浏览器服务器，不受影响；CI（Linux runner）无保留端口段，配置同样成立
- 相关 Note：
  - [UI 测试策略分层](../../proposed/architecture/2026-12-06-ui-test-strategy-layers.md)：layout project 以真实 Chromium/Edge 测排版几何的既有策略

## 决定

- **浏览器测试的开发服务器端口固定为 6100（`test.api: { host: "127.0.0.1", port: 6100, strictPort: true }`）**：6100 在 Windows 动态端口范围（49152–65535）之外，不会落入任何 Hyper-V/WSL 保留段；同时只绑 IPv4 回环，消除对 `::1` 的依赖。
- **strictPort 保持开启**：端口被其他进程占用时给出明确的 `EADDRINUSE` 错误，而不是静默换端口让问题重新变成随机性。
- 不修改 `node_modules`、不升级 Vitest 版本、不改 pre-push 流程；后续 Vitest 升级若改变 `test.api` 语义或默认端口行为，需重新评估本配置。

## 测试范围

- 影响的测试层：`packages/ui` 的 layout project（`test/browser/**/*.browser.test.tsx`，Playwright/Edge 真实浏览器）；unit（jsdom）project 不启动该服务器，行为不变。
- 固定端口后的验证口径：`pnpm --filter @answra/ui test:layout` 通过且无 unhandled error；全量 `pnpm verify` 中 `packages/ui` 不再因端口绑定退出 1。

## 曾考虑的替代方案

- **反复重试推送**：已实测三次，端口分配是 Vitest 硬编码常量而非随机，重试必然复现；舍弃。
- **管理员执行 `net stop winnat && net start winnat` 清除 Hyper-V 保留段**：不动仓库即可解锁，但需要本机管理员权限、可能短暂影响 WSL/Docker 网络，且保留段在 Hyper-V 服务重启后可能回来，问题会复发；舍弃为应急手段，不作为长期方案。
- **`git push --no-verify` 绕过本地门禁**：立即可推，但违背仓库「全量门禁后推送」的纪律，且掩盖的是环境问题而非代码问题；舍弃。
- **只改 Vite `server.port`**：实测无效——Vitest 浏览器模式的服务器端口读 `test.api`，Vite `server.port` 不被消费（`server.host` 例外，会影响绑定的地址族）；已据此改用 `test.api` 并保留 `server.host`。

## 后果与防回退

- `packages/ui` layout 测试在含 Hyper-V/WSL 保留段的 Windows 上不再随机失败；端口固定后失败模式只有一种——端口被占时的明确 `EADDRINUSE`，可立即定位。
- 防回退条件：若未来本机/CI 出现「listen EACCES + 固定端口号」的测试失败，先查 `netsh interface ipv6 show excludedportrange protocol=tcp` 与 Vitest 版本内 `defaultBrowserPort` 常量，不要怀疑代码回归；调整固定端口时必须保持在动态端口范围（49152–65535）之外。
- 其他包若未来引入 Vitest 浏览器模式，默认会继承同一硬编码端口；届时应同样配置 `test.api`，避免多项目并发跑测试时互相争用 63315。

## 验证

- `pnpm --filter @answra/ui test:layout`：7 个测试文件、23 个用例全部通过，无 unhandled error（修复前同命令 80ms 内即以 EACCES 失败）。
- 根因证据：`node_modules/.pnpm/vitest@5.0.3_*/node_modules/vitest/dist/chunks/constants.-juJ8b_4.js` 中 `const defaultBrowserPort = 63315`；`netsh interface ipv4 show excludedportrange protocol=tcp` 显示 `63267–63366` 为系统保留。
- 内核分配实验：Node 对 `127.0.0.1`/`::1` 连续 `listen(0)` 十次全部成功（49677–49689 连续分配），证明系统临时端口分配正常，失败端口为 Vitest 显式指定。
- `pnpm notes:check` 通过；推送后续以完整 `pnpm verify` 通过为准。
