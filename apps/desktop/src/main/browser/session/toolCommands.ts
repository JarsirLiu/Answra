/**
 * 浏览器工具命令的分发与结果投影。
 *
 * 只依赖窄端口（列表/新建/关闭/快照/求值/截图），不持有标签布局与 Electron view；
 * schema 校验、命令分支与失败码都在这里，宿主只提供平台原语。
 */
import {
  BROWSER_SCREENSHOT_MAX_BYTES,
  type BrowserExecuteCommand,
  type BrowserExecuteResult,
  type BrowserPageSnapshot,
  type BrowserTabDescriptor,
  type BrowserTabId,
  browserExecuteCommandSchema,
  parseBrowserUrl,
} from "@answra/shared";
import { buildClickScript, buildFillScript, readActionOutcome } from "../cdp/actionScripts";

export interface BrowserToolPort {
  listTabs(): readonly BrowserTabDescriptor[];
  /** 新建标签并返回其 id；达到上限时返回 undefined。 */
  newTab(url?: string): BrowserTabId | undefined;
  closeTab(tabId: BrowserTabId): boolean;
  selectTab(tabId: BrowserTabId): boolean;
  hasTab(tabId: BrowserTabId): boolean;
  /** 抓取只读页面快照；页面销毁或 CDP 失败时 reject。 */
  snapshot(tabId: BrowserTabId): Promise<BrowserPageSnapshot>;
  /** 导航并等待落定后抓快照；加载失败/超时返回 undefined。 */
  navigateAndSnapshot(tabId: BrowserTabId, url: string): Promise<BrowserPageSnapshot | undefined>;
  evaluate(tabId: BrowserTabId, expression: string): Promise<unknown>;
  evaluateAsync(tabId: BrowserTabId, expression: string): Promise<unknown>;
  screenshot(
    tabId: BrowserTabId,
    fullPage: boolean,
  ): Promise<{ data: string; width: number; height: number }>;
}

export async function executeBrowserCommand(
  command: BrowserExecuteCommand,
  port: BrowserToolPort,
): Promise<BrowserExecuteResult> {
  const parsed = browserExecuteCommandSchema.safeParse(command);
  if (!parsed.success) return toolFailure("invalid-command", "非法浏览器命令");
  const cmd = parsed.data;
  try {
    switch (cmd.method) {
      case "list-tabs":
        return { ok: true, kind: "tabs", tabs: port.listTabs() };
      case "new-tab": {
        const url = cmd.url === undefined ? undefined : parseBrowserUrl(cmd.url);
        if (cmd.url !== undefined && url === undefined)
          return toolFailure("navigation-failed", "非法网址");
        const tabId = port.newTab(url);
        if (tabId === undefined) return toolFailure("browser-closed", "标签数已达上限");
        return { ok: true, kind: "tab", tabId };
      }
      case "close-tab":
        return port.closeTab(cmd.tabId)
          ? { ok: true, kind: "void" }
          : toolFailure("tab-missing", "标签不存在");
      case "select-tab":
        return port.selectTab(cmd.tabId)
          ? { ok: true, kind: "void" }
          : toolFailure("tab-missing", "标签不存在");
      case "snapshot": {
        if (!port.hasTab(cmd.tabId)) return toolFailure("tab-missing", "标签不存在");
        return { ok: true, kind: "snapshot", snapshot: await port.snapshot(cmd.tabId) };
      }
      case "navigate": {
        const url = parseBrowserUrl(cmd.url);
        if (url === undefined) return toolFailure("navigation-failed", "非法网址");
        if (!port.hasTab(cmd.tabId)) return toolFailure("tab-missing", "标签不存在");
        const snapshot = await port.navigateAndSnapshot(cmd.tabId, url);
        if (snapshot === undefined) return toolFailure("navigation-failed", "页面加载失败或超时");
        return { ok: true, kind: "snapshot", snapshot };
      }
      case "click":
      case "fill": {
        if (!port.hasTab(cmd.tabId)) return toolFailure("tab-missing", "标签不存在");
        const script =
          cmd.method === "click"
            ? buildClickScript(cmd.ref, cmd.label)
            : buildFillScript(cmd.ref, cmd.value, cmd.label);
        const outcome = readActionOutcome(await port.evaluate(cmd.tabId, script));
        if (!outcome.ok)
          return toolFailure("action-failed", `动作失败：${outcome.error ?? "unknown"}`);
        return { ok: true, kind: "snapshot", snapshot: await port.snapshot(cmd.tabId) };
      }
      case "evaluate": {
        if (!port.hasTab(cmd.tabId)) return toolFailure("tab-missing", "标签不存在");
        return {
          ok: true,
          kind: "evaluation",
          value: await port.evaluateAsync(cmd.tabId, cmd.script),
        };
      }
      case "screenshot": {
        if (!port.hasTab(cmd.tabId)) return toolFailure("tab-missing", "标签不存在");
        const image = await port.screenshot(cmd.tabId, cmd.fullPage === true);
        if (image.data.length > Math.ceil((BROWSER_SCREENSHOT_MAX_BYTES * 4) / 3))
          return toolFailure("screenshot-failed", "截图超出传输上限");
        return {
          ok: true,
          kind: "screenshot",
          image: {
            mediaType: "image/jpeg",
            base64: image.data,
            width: image.width,
            height: image.height,
          },
        };
      }
    }
    return toolFailure("invalid-command", "未知浏览器命令");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("destroyed")) return toolFailure("browser-closed", "页面已销毁");
    return toolFailure("snapshot-failed", message);
  }
}

function toolFailure(
  code: Extract<BrowserExecuteResult, { ok: false }>["code"],
  message: string,
): BrowserExecuteResult {
  return { ok: false, code, message };
}
