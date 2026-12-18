/**
 * 桌宠双窗口排版夹具：宠物窗口恒 128×156、独立浮层 480×280。在真实 Chromium
 * 里检查角色在固定窗口内居中贴底，以及浮层的入口弧/气泡在视口内、按贴边偏移平移。
 * 单元测试看不到这些几何，auto 高度曾把角色挤出窗口（rect y=-104）。
 */
import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { PetOverlayApp } from "../../src/pet/PetOverlayApp";
import { PetWindowApp } from "../../src/pet/PetWindowApp";
import { createPetWindowHarness, petTestActor } from "../support/petWindowHarness";

const DEFAULT_VIEWPORT = { width: 340, height: 640 } as const;
const WINDOW_TOLERANCE_PX = 0.5;

function expectInsideViewport(element: Element): void {
  const rect = element.getBoundingClientRect();
  expect(rect.width).toBeGreaterThan(0);
  expect(rect.height).toBeGreaterThan(0);
  expect(rect.left).toBeGreaterThanOrEqual(-WINDOW_TOLERANCE_PX);
  expect(rect.top).toBeGreaterThanOrEqual(-WINDOW_TOLERANCE_PX);
  expect(rect.right).toBeLessThanOrEqual(window.innerWidth + WINDOW_TOLERANCE_PX);
  expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight + WINDOW_TOLERANCE_PX);
}

function requireElement(selector: string): Element {
  const element = document.querySelector(selector);
  if (element === null) throw new Error(`缺少元素：${selector}`);
  return element;
}

function overlaps(a: DOMRect, b: DOMRect): boolean {
  return (
    a.left < b.right - WINDOW_TOLERANCE_PX &&
    a.right > b.left + WINDOW_TOLERANCE_PX &&
    a.top < b.bottom - WINDOW_TOLERANCE_PX &&
    a.bottom > b.top + WINDOW_TOLERANCE_PX
  );
}

let root: HTMLDivElement;

beforeEach(() => {
  document.documentElement.dataset.surface = "pet";
  root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
});

afterEach(async () => {
  root.remove();
  delete document.documentElement.dataset.surface;
  await page.viewport(DEFAULT_VIEWPORT.width, DEFAULT_VIEWPORT.height);
});

describe("pet window layout", () => {
  it("keeps the character centered and inside the fixed 128x156 window", async () => {
    await page.viewport(128, 156);
    const harness = createPetWindowHarness();
    render(<PetWindowApp bridge={harness.bridge} />, { container: root });
    harness.pushFullScene({
      layout: "single",
      primaryActorId: "conversation.general",
      actors: [petTestActor("conversation.general", "conversation", "通用助手", "idle")],
    });
    await document.fonts.ready;

    const character = requireElement(".pet-character");
    const rect = character.getBoundingClientRect();
    expect((rect.left + rect.right) / 2).toBeCloseTo(128 / 2, 1);
    expect(rect.bottom).toBeLessThanOrEqual(156 + WINDOW_TOLERANCE_PX);
    expectInsideViewport(character);

    // 主进程按这块可拖拽按钮区域计算“至少保留 20%”的贴边钳制，几何必须与 CSS 一致。
    const buttonRect = requireElement(".pet-character-button").getBoundingClientRect();
    expect(buttonRect.left).toBeCloseTo(16, 1);
    expect(buttonRect.top).toBeCloseTo(42, 1);
    expect(buttonRect.width).toBeCloseTo(96, 1);
    expect(buttonRect.height).toBeCloseTo(96, 1);
  });
});

describe("pet overlay layout", () => {
  it("keeps five single-row entries inside the overlay with a shallow arc", async () => {
    await page.viewport(480, 280);
    const harness = createPetWindowHarness();
    render(<PetOverlayApp bridge={harness.bridge} />, { container: root });
    harness.pushOverlayView({
      speech: undefined,
      entriesOpen: true,
      contentShiftX: 0,
    });
    await document.fonts.ready;

    const entries = Array.from(document.querySelectorAll<HTMLElement>(".pet-entry"));
    expect(entries).toHaveLength(5);
    expect(
      Array.from(document.querySelectorAll(".pet-entry-label"), (node) => node.textContent),
    ).toEqual(["对话", "答题", "面试", "浏览器", "设置"]);
    for (const entry of entries) {
      expectInsideViewport(entry);
      expect(getComputedStyle(entry).animationName).toBe("none");
    }

    // 中间高、两端低的浅弧：中间入口底边更高，相邻入口次之。
    const first = entries[0];
    const innerLeft = entries[1];
    const middle = entries[2];
    const innerRight = entries[3];
    const last = entries[4];
    if (!first || !innerLeft || !middle || !innerRight || !last) {
      throw new Error("入口数量不足");
    }
    expect(innerLeft.getBoundingClientRect().bottom).toBeLessThan(
      first.getBoundingClientRect().bottom,
    );
    expect(middle.getBoundingClientRect().bottom).toBeLessThan(
      innerLeft.getBoundingClientRect().bottom,
    );
    expect(middle.getBoundingClientRect().bottom).toBeLessThan(
      innerRight.getBoundingClientRect().bottom,
    );
    expect(innerRight.getBoundingClientRect().bottom).toBeLessThan(
      last.getBoundingClientRect().bottom,
    );

    // 同一行紧邻排开，不互相重叠。
    for (let i = 1; i < entries.length; i += 1) {
      const previous = entries[i - 1];
      const current = entries[i];
      if (!previous || !current) continue;
      expect(previous.getBoundingClientRect().right).toBeLessThanOrEqual(
        current.getBoundingClientRect().left + WINDOW_TOLERANCE_PX,
      );
    }
  });

  it("shifts the whole fan inward without any layout jump", async () => {
    await page.viewport(480, 280);
    const harness = createPetWindowHarness();
    render(<PetOverlayApp bridge={harness.bridge} />, { container: root });
    harness.pushOverlayView({ speech: undefined, entriesOpen: true, contentShiftX: 0 });
    await document.fonts.ready;
    const centeredLeft = requireElement(".pet-entry-fan").getBoundingClientRect().left;

    harness.pushOverlayView({ speech: undefined, entriesOpen: true, contentShiftX: -63 });
    const shiftedLeft = requireElement(".pet-entry-fan").getBoundingClientRect().left;
    expect(shiftedLeft).toBeCloseTo(centeredLeft - 63, 1);
    for (const entry of Array.from(document.querySelectorAll(".pet-entry"))) {
      expectInsideViewport(entry);
    }
  });

  it("keeps the bubble inside the overlay and clear of the fan", async () => {
    await page.viewport(480, 280);
    const harness = createPetWindowHarness();
    render(<PetOverlayApp bridge={harness.bridge} />, { container: root });
    harness.pushOverlayView({
      speech: {
        actorId: "conversation.general",
        text: "正在整理今天的记录",
        tone: "reply",
        final: true,
        revision: 1,
      },
      entriesOpen: true,
      contentShiftX: 0,
    });
    await document.fonts.ready;

    const bubble = requireElement(".pet-bubble");
    expectInsideViewport(bubble);
    expect(requireElement(".pet-bubble-content").textContent).toBe("正在整理今天的记录");
    // 入口弧展开时气泡仍为单行、不超过 244px，上移到 192px 让出入口弧。
    expect(bubble.getBoundingClientRect().width).toBeLessThanOrEqual(244);
    expect(bubble.getBoundingClientRect().height).toBeLessThan(40);
    expect(bubble.getBoundingClientRect().bottom).toBeCloseTo(window.innerHeight - 192, 0);
    const fan = requireElement(".pet-entry-fan");
    expect(overlaps(bubble.getBoundingClientRect(), fan.getBoundingClientRect())).toBe(false);
  });

  it("keeps a lone bubble close to the pet on a single line", async () => {
    await page.viewport(480, 280);
    const harness = createPetWindowHarness();
    render(<PetOverlayApp bridge={harness.bridge} />, { container: root });
    const text = `${"开头".repeat(100)}最新回复`;
    harness.pushOverlayView({
      speech: {
        actorId: "conversation.general",
        text,
        tone: "reply",
        final: true,
        revision: 1,
      },
      entriesOpen: false,
      contentShiftX: 0,
    });
    await document.fonts.ready;

    const bubble = requireElement(".pet-bubble") as HTMLElement;
    // 收起入口时气泡底边距宠物窗口顶边 8px：innerHeight - 164；单行省略，不换行也不滚动。
    expect(bubble.getBoundingClientRect().bottom).toBeCloseTo(window.innerHeight - 164, 0);
    expect(getComputedStyle(bubble).whiteSpace).toBe("nowrap");
    expect(bubble.getBoundingClientRect().height).toBeLessThan(40);
    expect(bubble.getBoundingClientRect().width).toBeLessThanOrEqual(244);
    expect(requireElement(".pet-bubble-content").getBoundingClientRect().width).toBeGreaterThan(
      requireElement(".pet-bubble-body").clientWidth,
    );
    expect(bubble.dataset.overflow).toBe("true");
    expect(getComputedStyle(requireElement(".pet-bubble-ellipsis")).display).not.toBe("none");
  });

  it("shifts a lone bubble inward at the work-area edge", async () => {
    await page.viewport(480, 280);
    const harness = createPetWindowHarness();
    render(<PetOverlayApp bridge={harness.bridge} />, { container: root });
    harness.pushOverlayView({
      speech: {
        actorId: "conversation.general",
        text: "右侧气泡",
        tone: "reply",
        final: true,
        revision: 1,
      },
      entriesOpen: false,
      contentShiftX: -49,
    });
    await document.fonts.ready;

    const bubble = requireElement(".pet-bubble");
    expect(requireElement(".pet-bubble-content").textContent).toBe("右侧气泡");
    const rect = bubble.getBoundingClientRect();
    expect((rect.left + rect.right) / 2).toBeCloseTo(window.innerWidth / 2 - 49, 1);
    expectInsideViewport(bubble);
  });
});
