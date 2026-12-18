import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

import { uiFeatureDefines } from "./vitest.shared";

const LAYOUT_TEST_TIMEOUT_MS = 30_000;

/**
 * 布局夹具的视口：宽度取主窗口初始宽度（340），高度留够一个面板展开的余量。
 * 断言只比较元素之间的关系，不依赖这里的绝对高度。
 */
const LAYOUT_VIEWPORT = { width: 340, height: 640 } as const;

/**
 * 渲染引擎选择：Windows 默认用系统 Edge（自带，零下载）；其他平台用 Playwright
 * 自带 Chromium，需要先执行 `pnpm exec playwright install chromium`。
 *
 * 配置里不能 import `node:fs` 判断 Edge 是否存在（架构检查禁止 packages 引用 node
 * 内置模块），因此「是否已安装自带 Chromium」由调用方通过环境变量声明：
 * `ANSWRA_LAYOUT_BROWSER_CHANNEL=bundled` 强制走自带 Chromium，CI 在缺少 Edge 时
 * 会安装 Chromium 并设置该变量。
 */
const layoutBrowserChannel = (() => {
  const override = process.env.ANSWRA_LAYOUT_BROWSER_CHANNEL;
  if (override) return override === "bundled" ? undefined : override;
  return process.platform === "win32" ? "msedge" : undefined;
})();

/**
 * 布局 project 单独成文件，由 `vitest.config.ts` 以路径引用。
 *
 * 不是为了好看：`@vitest/browser` 会向 `vitest` 的 `Assertion` 注入自己的
 * `toHaveTextContent(string | number)`，与 `@testing-library/jest-dom` 的
 * `string | RegExp` 在同一个接口上冲突。只要浏览器 provider 进入单元测试的类型程序，
 * 所有用正则断言的 jest-dom 用例都会失配。分离后单元 project 看不到浏览器类型。
 *
 * 代价：本文件不在 `packages/ui/tsconfig.json` 的 include 里，因此只由 Vite 转译，
 * 不被 tsc 类型检查。改动时以 `pnpm --filter @answra/ui test:layout` 的实际结果为准。
 */
export default defineConfig({
  plugins: [react()],
  define: {
    // @testing-library/dom 仍引用 Node 的 global；浏览器里没有这个标识符。
    global: "globalThis",
    ...uiFeatureDefines,
  },
  server: {
    // 浏览器开发服务器只绑 IPv4 回环：Windows 上 IPv6 回环 ::1 的监听在部分
    // 环境会被 Hyper-V/WSL 的端口保留段拒绝（见 test.api 注释与 testing Note）。
    host: "127.0.0.1",
  },
  test: {
    name: "layout",
    globals: true,
    include: ["test/browser/**/*.browser.test.tsx"],
    setupFiles: ["./test/browser/setup.ts"],
    testTimeout: LAYOUT_TEST_TIMEOUT_MS,
    // Vitest 5 浏览器模式的服务器端口来自 `test.api`；未配置时硬编码
    // `defaultBrowserPort = 63315`（dist/chunks/constants.-juJ8b_4.js），恰落在
    // Windows Hyper-V/WSL 保留段 63267–63366 内，bind 报 listen EACCES unhandled
    // error 使整个 vitest 进程失败，而断言本身全部通过。固定到动态端口范围
    // （49152–65535）之外的端口，两个不确定性一起消除；strictPort 保证端口被占
    // 时给出明确错误而不是静默换端口。
    api: {
      host: "127.0.0.1",
      port: 6100,
      strictPort: true,
    },
    browser: {
      enabled: true,
      headless: true,
      provider: playwright({
        launchOptions: layoutBrowserChannel ? { channel: layoutBrowserChannel } : {},
      }),
      // Vitest 5 用 instances 展开浏览器 project；缺少它整个 project 会被丢弃。
      instances: [{ browser: "chromium" }],
      viewport: LAYOUT_VIEWPORT,
    },
  },
});
