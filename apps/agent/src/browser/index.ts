/**
 * 浏览器领域核心（平台无关）。
 *
 * 持有标签驻留规则、有界快照构建、执行端口契约与内存 fake；标签/快照/端口部分不
 * import Electron / Node / React，不持 `webContents`，不复制窗口状态。仅 `sandbox/`
 * 下的 Worker 运行器在 agent 进程使用 Node 线程与 vm。desktop 通过 `@answra/agent`
 * 公开入口使用这里，不深导入。
 */
export type {
  BrowserExecutionPort,
  BrowserTabDescriptor,
} from "./ports/browserExecutionPort";
export type {
  BrowserSnapshotBuildResult,
  BrowserSnapshotRequest,
} from "./snapshot/buildBrowserPageSnapshot";
export { buildBrowserPageSnapshot } from "./snapshot/buildBrowserPageSnapshot";
export { isNewerBrowserSnapshot } from "./snapshot/isNewerBrowserSnapshot";
export type { BrowserPageProbe, BrowserPageProbeElement } from "./snapshot/probe";
export { browserPageProbeSchema } from "./snapshot/probe";
export {
  activateBrowserTab,
  activeTabId,
  addBrowserTab,
  BROWSER_TAB_RESIDENCIES,
  type BrowserTabLayout,
  type BrowserTabResidency,
  type BrowserTabRuleError,
  type BrowserTabRuleResult,
  type BrowserTabSlot,
  closeBrowserTab,
  findSuspendableTab,
  moveBrowserTab,
  resumeBrowserTab,
  suspendBrowserTab,
} from "./tabs/tabLayout";
export {
  createFakeBrowserExecutionPort,
  EMPTY_BROWSER_PAGE_PROBE,
  type FakeBrowserExecutionPort,
} from "./testing/fakeBrowserExecutionPort";
export {
  createBrowserJsTool,
  formatBrowserSnapshot,
  requireActiveTab,
} from "./tools";
export {
  BROWSER_EXECUTE_TIMEOUT_MS,
  type BrowserFrameTransport,
  type BrowserPortBridge,
  createBrowserPortBridge,
} from "./transport/browserPortAdapter";
