import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

import { uiFeatureDefines } from "./vitest.shared";

const UI_TEST_TIMEOUT_MS = 15_000;

export default defineConfig({
  plugins: [react()],
  define: {
    // @testing-library/dom 仍引用 Node 的 global；浏览器里没有这个标识符。
    global: "globalThis",
    ...uiFeatureDefines,
  },
  test: {
    projects: [
      {
        // jsdom：状态、事件、ARIA 与键盘行为。没有排版引擎，不做任何尺寸结论。
        extends: true,
        test: {
          name: "unit",
          environment: "jsdom",
          globals: true,
          setupFiles: ["./test/setup.ts"],
          include: ["test/**/*.test.{ts,tsx}"],
          exclude: ["test/browser/**"],
          testTimeout: UI_TEST_TIMEOUT_MS,
        },
      },
      // 真实 Chromium：排版与几何。单独成文件以隔离浏览器类型，原因见该文件头注释。
      "./vitest.layout.config.ts",
    ],
  },
});
