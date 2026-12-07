import {
  BROWSER_CHROME_HEIGHT,
  type BrowserExecuteCommand,
  parseBrowserTabId,
} from "@answra/shared";
import type { BrowserWindow } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface FakeContents {
  isDestroyed: () => boolean;
  getURL: () => string;
  canGoBack: () => boolean;
  canGoForward: () => boolean;
  loadURL: ReturnType<typeof vi.fn>;
  goBack: ReturnType<typeof vi.fn>;
  goForward: ReturnType<typeof vi.fn>;
  reload: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  setWindowOpenHandler: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  once: ReturnType<typeof vi.fn>;
  removeListener: ReturnType<typeof vi.fn>;
  debugger: {
    isAttached: () => boolean;
    attach: ReturnType<typeof vi.fn>;
    detach: ReturnType<typeof vi.fn>;
    sendCommand: ReturnType<typeof vi.fn>;
  };
}

const mocks = vi.hoisted(() => ({ views: [] as unknown[] }));

vi.mock("electron", () => ({
  WebContentsView: vi.fn(function (this: object) {
    const next = mocks.views.shift();
    if (!next) throw new Error("unexpected WebContentsView");
    return next;
  }),
}));

import { createBrowserSession } from "../src/main/browser/session/browserSession";
import { BROWSER_NEW_TAB_URL } from "../src/main/browser/session/newTabPage";
import { alternateWwwUrl } from "../src/main/browser/session/tabEntry";

function createView(initialUrl = "https://a.test/") {
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  const state = { url: initialUrl, destroyed: false, attached: false };
  const debuggerApi = {
    isAttached: () => state.attached,
    attach: vi.fn(() => {
      state.attached = true;
    }),
    detach: vi.fn(() => {
      state.attached = false;
    }),
    sendCommand: vi.fn(async (method: string, params?: { expression?: string }) => {
      if (method === "Page.getLayoutMetrics") {
        return {
          cssLayoutViewport: { clientWidth: 800, clientHeight: 600 },
          cssContentSize: { width: 800, height: 1200 },
        };
      }
      if (method === "Page.captureScreenshot") {
        return { data: "aGVsbG8=" };
      }
      const expression = params?.expression ?? "";
      if (expression.includes("findByRef")) {
        return { result: { value: { ok: true } } };
      }
      if (expression.includes("__browser_eval__")) {
        return { result: { value: { title: "求值结果" } } };
      }
      return {
        result: {
          value: { title: "页面", text: "正文", elements: [{ tag: "button", label: "提交" }] },
        },
      };
    }),
  };
  const contents: FakeContents = {
    isDestroyed: () => state.destroyed,
    getURL: () => state.url,
    canGoBack: () => true,
    canGoForward: () => true,
    loadURL: vi.fn(async (url: string) => {
      state.url = url;
    }),
    goBack: vi.fn(),
    goForward: vi.fn(),
    reload: vi.fn(),
    close: vi.fn(() => {
      state.destroyed = true;
    }),
    setWindowOpenHandler: vi.fn(),
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      const registered = listeners.get(event) ?? [];
      registered.push(listener);
      listeners.set(event, registered);
    }),
    once: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      const registered = listeners.get(event) ?? [];
      registered.push(listener);
      listeners.set(event, registered);
    }),
    removeListener: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      const registered = (listeners.get(event) ?? []).filter((item) => item !== listener);
      listeners.set(event, registered);
    }),
    debugger: debuggerApi,
  };
  const view = { webContents: contents, setBounds: vi.fn() };
  return {
    view,
    contents,
    state,
    debuggerApi,
    emit(event: string, ...args: unknown[]): void {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
  };
}

function createWindow() {
  return {
    isDestroyed: () => false,
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
  } as unknown as BrowserWindow;
}

function setup(viewCount = 1) {
  mocks.views.length = 0;
  const views = Array.from({ length: viewCount }, (_, index) =>
    createView(`https://a${index}.test/`),
  );
  for (const view of views) mocks.views.push(view.view);
  const window = createWindow();
  const host = { onChanged: vi.fn(), onEmpty: vi.fn() };
  const session = createBrowserSession(window, host);
  session.setContentBounds({ width: 1_000, height: 700 });
  session.ensureTab();
  views[0]?.emit("did-finish-load");
  return { session, host, window, views };
}

describe("browser session", () => {
  beforeEach(() => {
    mocks.views.length = 0;
  });

  it("creates one new-tab page, mounts it and applies toolbar bounds", () => {
    const { session, host, window, views } = setup();

    expect(window.contentView.addChildView).toHaveBeenCalledWith(views[0]?.view);
    expect(views[0]?.contents.loadURL).toHaveBeenCalledWith(BROWSER_NEW_TAB_URL);
    expect(views[0]?.view.setBounds).toHaveBeenCalledWith({
      x: 0,
      y: BROWSER_CHROME_HEIGHT,
      width: 1_000,
      height: 700 - BROWSER_CHROME_HEIGHT,
    });
    expect(session.getTabsState()).toMatchObject({
      activeTabId: "tab_1",
      tabs: [{ tabId: "tab_1", url: "", active: true, loading: false }],
    });
    expect(session.getActiveFacts()?.url).toBe("");
    expect(host.onChanged).toHaveBeenCalled();
    expect(host.onEmpty).not.toHaveBeenCalled();
  });

  it("mounts the new tab, detaches the previous view and navigates", () => {
    const { session, window, views } = setup(2);

    expect(session.newTab("https://b.test/")).toBe(true);

    expect(window.contentView.removeChildView).toHaveBeenCalledWith(views[0]?.view);
    expect(window.contentView.addChildView).toHaveBeenCalledWith(views[1]?.view);
    expect(views[1]?.contents.loadURL).toHaveBeenCalledWith("https://b.test/");
    expect(session.getTabsState()?.tabs.map((tab) => [tab.tabId, tab.active])).toEqual([
      ["tab_1", false],
      ["tab_2", true],
    ]);
  });

  it("refuses the ninth tab without creating a view", () => {
    const { session } = setup(9);

    for (let index = 0; index < 7; index += 1) expect(session.newTab()).toBe(true);

    expect(session.newTab()).toBe(false);
    expect(mocks.views).toHaveLength(1);
  });

  it("switches the mounted view when selecting a background tab", () => {
    const { session, window, views } = setup(2);
    session.newTab();

    expect(session.selectTab(parseBrowserTabId("tab_1"))).toBe(true);

    expect(window.contentView.removeChildView).toHaveBeenLastCalledWith(views[1]?.view);
    expect(window.contentView.addChildView).toHaveBeenLastCalledWith(views[0]?.view);
    expect(session.getActiveFacts()?.url).toBe("");
  });

  it("closes tabs, closes their pages and hides on the last one", () => {
    const { session, host, views } = setup(2);
    session.newTab();

    expect(session.closeTab(parseBrowserTabId("tab_2"))).toBe(true);
    expect(views[1]?.contents.close).toHaveBeenCalledOnce();
    expect(session.getTabsState()?.activeTabId).toBe("tab_1");

    expect(session.closeTab(parseBrowserTabId("tab_1"))).toBe(true);
    expect(views[0]?.contents.close).toHaveBeenCalledOnce();
    expect(host.onEmpty).toHaveBeenCalledOnce();
    expect(session.getTabsState()).toBeUndefined();
  });

  it("reorders tabs without remounting the active view", () => {
    const { session } = setup(3);
    session.newTab("https://b.test/");
    session.newTab("https://c.test/");

    expect(session.moveTab(parseBrowserTabId("tab_1"), 2)).toBe(true);

    expect(session.getTabsState()?.tabs.map((tab) => tab.tabId)).toEqual([
      "tab_2",
      "tab_3",
      "tab_1",
    ]);
    // 排序不改驻留：活动标签仍是 tab_3。
    expect(session.getTabsState()?.activeTabId).toBe("tab_3");
    expect(session.moveTab(parseBrowserTabId("tab_1"), 9)).toBe(false);
  });

  it("reloads any tab by id and reports displayable urls", () => {
    const { session, views } = setup(2);
    session.newTab("https://b.test/");
    const newTabView = views[0];
    const pageView = views[1];
    if (!newTabView || !pageView) throw new Error("missing view");

    expect(session.getTabUrl(parseBrowserTabId("tab_1"))).toBe("");
    expect(session.getTabUrl(parseBrowserTabId("tab_2"))).toBe("https://b.test/");
    expect(session.getTabUrl(parseBrowserTabId("tab_9"))).toBeUndefined();

    // 右键菜单刷新的是被点的那一个，而不是当前活动标签。
    expect(session.reloadTab(parseBrowserTabId("tab_1"))).toBe(true);
    expect(newTabView.contents.reload).toHaveBeenCalledOnce();
    expect(pageView.contents.reload).not.toHaveBeenCalled();
    expect(session.reloadTab(parseBrowserTabId("tab_9"))).toBe(false);
  });

  it("detaches CDP before navigating and reports loading", () => {
    const { session, views } = setup();
    const view = views[0];
    if (!view) throw new Error("missing view");
    view.state.attached = true;

    session.navigate("https://c.test/");

    expect(view.debuggerApi.detach).toHaveBeenCalledOnce();
    expect(view.contents.loadURL).toHaveBeenCalledWith("https://c.test/");
    expect(session.getActiveFacts()).toMatchObject({ loading: true, url: "https://c.test/" });
  });

  it("keeps title, loading and error facts per tab", () => {
    const { session, views } = setup();
    const view = views[0];
    if (!view) throw new Error("missing view");

    view.emit("page-title-updated", {}, "示例标题");
    expect(session.getTabsState()?.tabs[0]?.title).toBe("示例标题");

    view.emit("did-start-navigation", {}, "https://a.test/", false, true);
    expect(session.getActiveFacts()?.loading).toBe(true);

    view.emit("did-fail-load", {}, -3, "cancelled", "https://a.test/", true);
    expect(session.getActiveFacts()?.error).toBeUndefined();

    view.emit("did-fail-load", {}, -105, "name not resolved", "https://a.test/", true);
    expect(session.getActiveFacts()).toMatchObject({
      loading: false,
      error: "navigation-failed",
    });

    view.emit("did-finish-load");
    expect(session.getActiveFacts()?.error).toBeUndefined();
  });

  it("lights the tab spinner only for main-frame navigation", () => {
    const { session, views } = setup();
    const view = views[0];
    if (!view) throw new Error("missing view");

    view.emit("did-start-navigation", {}, "https://ad.test/frame", false, false);
    expect(session.getActiveFacts()?.loading).toBe(false);

    view.emit("did-start-navigation", {}, "https://a.test/", false, true);
    expect(session.getActiveFacts()?.loading).toBe(true);

    view.emit("did-stop-loading");
    expect(session.getActiveFacts()?.loading).toBe(false);
  });

  it("keeps the navigation error after the load stops", () => {
    const { session, views } = setup();
    const view = views[0];
    if (!view) throw new Error("missing view");

    view.emit("did-start-navigation", {}, "https://a.test/", false, true);
    view.emit("did-fail-load", {}, -105, "name not resolved", "https://a.test/", true);
    // 失败后子框架仍可能开始加载并触发停止事件；它们不能重亮 spinner 或抹掉错误。
    view.emit("did-start-navigation", {}, "https://ad.test/frame", false, false);
    view.emit("did-stop-loading");

    expect(session.getActiveFacts()).toMatchObject({
      loading: false,
      error: "navigation-failed",
    });
  });

  it("switches to the bare host when only www fails certificate matching", () => {
    const { session, views } = setup();
    const view = views[0];
    if (!view) throw new Error("missing view");

    session.navigate("https://www.example.test/zh");
    view.emit("did-start-navigation", {}, "https://a.test/", false, true);
    view.emit(
      "did-fail-load",
      {},
      -200,
      "ERR_CERT_COMMON_NAME_INVALID",
      "https://www.example.test/zh",
      true,
    );

    expect(view.contents.loadURL).toHaveBeenLastCalledWith("https://example.test/zh");
    expect(session.getActiveFacts()).toMatchObject({ loading: true });
    expect(session.getActiveFacts()?.error).toBeUndefined();

    view.emit("did-finish-load");
    expect(session.getActiveFacts()).toMatchObject({
      loading: false,
      url: "https://example.test/zh",
    });
  });

  it("switches to the www host when only the bare host fails certificate matching", () => {
    const { session, views } = setup();
    const view = views[0];
    if (!view) throw new Error("missing view");

    session.navigate("https://example.test/zh");
    view.emit("did-start-navigation", {}, "https://a.test/", false, true);
    view.emit(
      "did-fail-load",
      {},
      -200,
      "ERR_CERT_COMMON_NAME_INVALID",
      "https://example.test/zh",
      true,
    );

    expect(view.contents.loadURL).toHaveBeenLastCalledWith("https://www.example.test/zh");
  });

  it("tries the www switch once and reports failure when both hosts mismatch", () => {
    const { session, views } = setup();
    const view = views[0];
    if (!view) throw new Error("missing view");

    session.navigate("https://www.example.test/zh");
    view.emit("did-start-navigation", {}, "https://a.test/", false, true);
    view.emit(
      "did-fail-load",
      {},
      -200,
      "ERR_CERT_COMMON_NAME_INVALID",
      "https://www.example.test/zh",
      true,
    );
    const loadsAfterFirstFailure = view.contents.loadURL.mock.calls.length;

    view.emit(
      "did-fail-load",
      {},
      -200,
      "ERR_CERT_COMMON_NAME_INVALID",
      "https://example.test/zh",
      true,
    );

    expect(view.contents.loadURL).toHaveBeenCalledTimes(loadsAfterFirstFailure);
    expect(session.getActiveFacts()?.error).toBe("navigation-failed");
  });

  it("ignores subframe failures so embedded resources do not fail the tab", () => {
    const { session, views } = setup();
    const view = views[0];
    if (!view) throw new Error("missing view");

    view.emit("did-fail-load", {}, -105, "name not resolved", "https://ads.test/x", false);

    expect(session.getActiveFacts()?.error).toBeUndefined();
    expect(session.getActiveFacts()?.url).not.toBe("https://ads.test/x");
  });

  it("keeps a tool navigation pending while the www switch loads", async () => {
    const { session, views } = setup();
    const view = views[0];
    if (!view) throw new Error("missing view");
    const tabId = parseBrowserTabId("tab_1");

    const pending = session.execute({
      method: "navigate",
      tabId,
      url: "https://www.example.test/zh",
    });
    view.emit(
      "did-fail-load",
      {},
      -200,
      "ERR_CERT_COMMON_NAME_INVALID",
      "https://www.example.test/zh",
      true,
    );
    view.emit("did-finish-load");

    expect(await pending).toMatchObject({ ok: true, kind: "snapshot" });
    expect(session.getActiveFacts()?.url).toBe("https://example.test/zh");
  });

  it("reports the page favicon, ignores unsafe URLs and clears it on navigation", () => {
    const { session, views } = setup();
    const view = views[0];
    if (!view) throw new Error("missing view");

    view.emit("page-favicon-updated", {}, ["javascript:alert(1)"]);
    expect(session.getTabsState()?.tabs[0]?.favicon).toBeUndefined();

    view.emit("page-favicon-updated", {}, ["https://a.test/favicon.ico"]);
    expect(session.getTabsState()?.tabs[0]?.favicon).toBe("https://a.test/favicon.ico");

    session.navigate("https://b.test/");
    expect(session.getTabsState()?.tabs[0]?.favicon).toBeUndefined();

    view.emit("page-favicon-updated", {}, ["data:image/png;base64,iVBORw0KGgo="]);
    expect(session.getTabsState()?.tabs[0]?.favicon).toBe("data:image/png;base64,iVBORw0KGgo=");
  });

  it("opens target=_blank http links as tabs and denies everything else", () => {
    const { session, views } = setup(2);
    const handler = views[0]?.contents.setWindowOpenHandler.mock.calls[0]?.[0] as (details: {
      url: string;
    }) => { action: "deny" };

    expect(handler({ url: "javascript:alert(1)" })).toEqual({ action: "deny" });
    expect(session.getTabsState()?.tabs).toHaveLength(1);

    expect(handler({ url: "https://popup.test/" })).toEqual({ action: "deny" });
    expect(session.getTabsState()?.tabs.map((tab) => tab.url)).toEqual(["", "https://popup.test/"]);
  });

  it("lets the renderer report chrome insets for the native page", () => {
    const { session, views } = setup();

    session.setChromeInsets({ top: 80, bottom: 24, left: 40, right: 8 });

    expect(views[0]?.view.setBounds).toHaveBeenLastCalledWith({
      x: 40,
      y: 80,
      width: 1_000 - 40 - 8,
      height: 700 - 80 - 24,
    });
  });

  it("ignores non-finite or negative chrome insets", () => {
    const { session, views } = setup();

    session.setChromeInsets({ top: Number.NaN, bottom: -10, left: 0, right: 0 });

    expect(views[0]?.view.setBounds).toHaveBeenLastCalledWith({
      x: 0,
      y: 0,
      width: 1_000,
      height: 700,
    });
  });

  it("builds a bounded snapshot with a per-tab generation", async () => {
    const { session } = setup();

    const first = await session.snapshotActiveTab();
    const second = await session.snapshotActiveTab();

    expect(first).toMatchObject({
      tabId: "tab_1",
      url: "",
      title: "页面",
      text: "正文",
      generation: 1,
      truncated: false,
    });
    expect(first.elements).toEqual([{ ref: "e1", tag: "button", label: "提交" }]);
    expect(second.generation).toBe(2);
  });

  it("rejects an invalid probe instead of returning page garbage", async () => {
    const { session, views } = setup();
    views[0]?.debuggerApi.sendCommand.mockResolvedValueOnce({ result: { value: "nope" } });

    await expect(session.snapshotActiveTab()).rejects.toThrow("browser-snapshot-invalid");
  });

  it("executes browser tool commands with schema validation and ref checks", async () => {
    const { session, views } = setup();
    const view = views[0];
    if (!view) throw new Error("missing view");
    const tabId = parseBrowserTabId("tab_1");

    expect(await session.execute({ method: "list-tabs" })).toMatchObject({
      ok: true,
      kind: "tabs",
      tabs: [{ tabId, residency: "active" }],
    });
    expect(await session.execute({ method: "snapshot", tabId })).toMatchObject({
      ok: true,
      kind: "snapshot",
    });
    expect(
      await session.execute({ method: "navigate", tabId, url: "javascript:alert(1)" }),
    ).toMatchObject({ ok: false, code: "invalid-command" });

    const clicked = await session.execute({ method: "click", tabId, ref: "e1", label: "提交" });
    expect(clicked).toMatchObject({ ok: true, kind: "snapshot" });
    expect(view.debuggerApi.sendCommand).toHaveBeenCalledWith(
      "Runtime.evaluate",
      expect.objectContaining({ expression: expect.stringContaining("findByRef") }),
    );

    view.debuggerApi.sendCommand.mockResolvedValueOnce({
      result: { value: { ok: false, error: "label-mismatch" } },
    });
    expect(
      await session.execute({ method: "fill", tabId, ref: "e1", value: "x", label: "旧标签" }),
    ).toMatchObject({ ok: false, code: "action-failed" });

    expect(
      await session.execute({ method: "evaluate", tabId } as unknown as BrowserExecuteCommand),
    ).toMatchObject({ ok: false, code: "invalid-command" });
  });

  it("evaluates page JS and captures bounded screenshots by tab id", async () => {
    const { session, views } = setup();
    const view = views[0];
    if (!view) throw new Error("missing view");
    const tabId = parseBrowserTabId("tab_1");

    expect(
      await session.execute({ method: "evaluate", tabId, script: "__browser_eval__" }),
    ).toMatchObject({ ok: true, kind: "evaluation", value: { title: "求值结果" } });
    expect(view.debuggerApi.sendCommand).toHaveBeenCalledWith(
      "Runtime.evaluate",
      expect.objectContaining({ expression: "__browser_eval__", awaitPromise: true }),
    );

    expect(await session.execute({ method: "screenshot", tabId })).toMatchObject({
      ok: true,
      kind: "screenshot",
      image: { mediaType: "image/jpeg", width: 800, height: 600 },
    });
    expect(await session.execute({ method: "screenshot", tabId, fullPage: true })).toMatchObject({
      ok: true,
      image: { width: 800, height: 1200 },
    });
    expect(
      await session.execute({ method: "evaluate", tabId, script: "x".repeat(17_000) }),
    ).toMatchObject({ ok: false, code: "invalid-command" });
  });

  it("disposes views and pages when the window closes", () => {
    const { session, window, views } = setup(2);
    session.newTab();

    session.dispose();

    expect(window.contentView.removeChildView).toHaveBeenCalledWith(views[1]?.view);
    expect(views[1]?.contents.close).toHaveBeenCalledOnce();
    expect(session.getTabsState()).toBeUndefined();
  });
});

describe("alternateWwwUrl", () => {
  it("only swaps the www prefix and keeps the rest of the URL", () => {
    expect(alternateWwwUrl("https://www.example.test/zh?a=1#top")).toBe(
      "https://example.test/zh?a=1#top",
    );
    expect(alternateWwwUrl("https://example.test/zh")).toBe("https://www.example.test/zh");
    expect(alternateWwwUrl("http://www.example.test:8080/")).toBe("http://example.test:8080/");
  });

  it("leaves non-host candidates alone", () => {
    expect(alternateWwwUrl("data:text/html,hi")).toBeUndefined();
    expect(alternateWwwUrl("https://127.0.0.1/")).toBeUndefined();
    expect(alternateWwwUrl("https://localhost/")).toBeUndefined();
    expect(alternateWwwUrl("not a url")).toBeUndefined();
  });
});
