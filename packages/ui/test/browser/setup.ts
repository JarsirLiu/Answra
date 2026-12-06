/**
 * 布局夹具的浏览器 setup。
 *
 * 与 jsdom 的 `test/setup.ts` 刻意分开：那份 setup 把 `ResizeObserver` 换成空实现、
 * 把 `fitContent` 换成不记录调用的 spy，恰好屏蔽了本夹具要观测的对象。
 */
import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";

import "../../src/styles.css";

// 入场动画会改变可测边界；动画帧不属于被测行为。
const animationReset = document.createElement("style");
animationReset.textContent =
  "*, *::before, *::after { animation: none !important; transition: none !important; }";
document.head.append(animationReset);

beforeEach(() => {
  localStorage.clear();
});

afterEach(cleanup);
