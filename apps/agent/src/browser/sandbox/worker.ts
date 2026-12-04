/**
 * BrowserUse 的一次性 Worker 入口：模型代码只在一个 `vm` 上下文里运行，
 * 唯一可用的外部能力是注入的 `browser` helper，经消息转发给 agent 主线程的端口。
 *
 * 不注入 require / process / fetch / Buffer；禁用 Function / eval 逃逸。
 * 调用结束或超时后由父线程 terminate，不保留跨调用状态。
 */

import { createContext, runInContext } from "node:vm";
import { parentPort, workerData } from "node:worker_threads";
import type {
  BrowserJsWorkerCall,
  BrowserJsWorkerData,
  BrowserJsWorkerDone,
  BrowserJsWorkerResponse,
} from "./protocol";

/** 同步代码的上限；异步跑飞由父线程的硬超时 terminate。 */
const SYNC_TIMEOUT_MS = 5_000;
/** 单次 wait 的上限，避免模型无限轮询。 */
const MAX_WAIT_MS = 10_000;
/**
 * 模型代码直接写 `new Promise(r => setTimeout(r, ...))` 是常态，所以沙盒要提供 timer。
 * 返回自增数字 id，不让 Node 的 Timeout 对象逃逸；延迟有上限，Worker 还有 30s 硬超时兜底。
 */
const MAX_TIMER_MS = 10_000;

export function runBrowserJsWorker(): void {
  const parent = parentPort;
  if (parent === null) throw new Error("BrowserUse worker 必须运行在 worker_threads 中");
  const port = parent;
  const data = workerData as BrowserJsWorkerData | null;
  if (data === null || typeof data.code !== "string")
    throw new Error("BrowserUse worker 缺少代码载荷");

  let sequence = 0;
  /** 模型写脚本片段常常不写 return；记录最后一次 helper 结果作为隐式输出。 */
  let lastHelperResult: unknown;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();

  port.on("message", (message: unknown) => {
    const reply = message as BrowserJsWorkerResponse;
    if (reply?.kind !== "call-result") return;
    const entry = pending.get(reply.id);
    if (entry === undefined) return;
    pending.delete(reply.id);
    if (reply.ok) {
      lastHelperResult = reply.value;
      entry.resolve(reply.value);
    } else entry.reject(new Error(reply.error));
  });

  function request(method: string, args: readonly unknown[]): Promise<unknown> {
    sequence += 1;
    const id = sequence;
    return new Promise<unknown>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      const call: BrowserJsWorkerCall = { kind: "call", id, method, args };
      port.postMessage(call);
    });
  }

  async function activeTabId(): Promise<string> {
    const tabs = (await request("listTabs", [])) as
      | readonly { tabId: string; residency: string }[]
      | undefined;
    const active = tabs?.find((tab) => tab.residency === "active") ?? tabs?.[0];
    if (active === undefined) throw new Error("没有可用的浏览器标签页");
    return active.tabId;
  }

  function tabIdOf(value: unknown): Promise<string> {
    return typeof value === "string" && value.length > 0 ? Promise.resolve(value) : activeTabId();
  }

  const browser = {
    tabs: () => request("listTabs", []),
    open: (url?: string) => request("openTab", [url]),
    close: (tabId?: string) => tabIdOf(tabId).then((id) => request("closeTab", [id])),
    focus: (tabId?: string) => tabIdOf(tabId).then((id) => request("selectTab", [id])),
    snapshot: async (tabId?: string) => request("snapshot", [await tabIdOf(tabId)]),
    screenshot: async (tabId?: string) => request("screenshot", [await tabIdOf(tabId)]),
    evaluate: async (script: string, tabId?: string) =>
      request("evaluate", [String(script), await tabIdOf(tabId)]),
    click: async (ref: string, label?: string, tabId?: string) =>
      request("click", [await tabIdOf(tabId), String(ref), label]),
    fill: async (ref: string, value: string, label?: string, tabId?: string) =>
      request("fill", [await tabIdOf(tabId), String(ref), String(value), label]),
    /** 轮询页面条件；script 是返回真值的页面表达式，不是 Node 代码。 */
    wait: async (script: string, timeoutMs = 5_000) => {
      const source = String(script);
      const deadline = Date.now() + Math.min(Math.max(timeoutMs, 0), MAX_WAIT_MS);
      do {
        if (await browser.evaluate(source)) return true;
        await new Promise((resolve) => setTimeout(resolve, 100));
      } while (Date.now() < deadline);
      return false;
    },
  };

  // console 只吞掉输出，避免模型代码把日志当成工具结果；不暴露任何 I/O 能力。
  const safeConsole = {
    log: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  };

  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  let timerSequence = 0;

  function schedule(fn: unknown, ms: unknown, repeat: boolean): number {
    if (typeof fn !== "function") throw new TypeError("定时器需要函数参数");
    const callback = fn as () => void;
    const delay =
      typeof ms === "number" && Number.isFinite(ms) ? Math.min(Math.max(ms, 0), MAX_TIMER_MS) : 0;
    timerSequence += 1;
    const id = timerSequence;
    const handle = repeat
      ? setInterval(callback, delay)
      : setTimeout(() => {
          timers.delete(id);
          callback();
        }, delay);
    timers.set(id, handle);
    return id;
  }

  function cancel(id: unknown): void {
    if (typeof id !== "number") return;
    const handle = timers.get(id);
    if (handle === undefined) return;
    clearTimeout(handle);
    timers.delete(id);
  }

  const context = createContext(
    {
      browser,
      console: safeConsole,
      setTimeout: (fn: unknown, ms?: unknown) => schedule(fn, ms, false),
      clearTimeout: cancel,
      setInterval: (fn: unknown, ms?: unknown) => schedule(fn, ms, true),
      clearInterval: cancel,
    },
    { codeGeneration: { strings: false, wasm: false } },
  );

  void (async () => {
    try {
      const script = `(async () => {\n"use strict";\n${data.code}\n})()`;
      const promise = runInContext(script, context, {
        timeout: SYNC_TIMEOUT_MS,
        filename: "browser.js",
      }) as Promise<unknown>;
      const returned = await promise;
      // 显式 return 优先；否则退回最后一次 helper 结果，让不写 return 的脚本也有观察。
      const value = returned !== undefined ? returned : lastHelperResult;
      const text = stringify(value);
      port.postMessage({
        kind: "done",
        ok: true,
        value: text.length > 0 ? text : "(脚本已执行，没有可显示的输出)",
      } satisfies BrowserJsWorkerDone);
    } catch (error) {
      port.postMessage({
        kind: "done",
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      } satisfies BrowserJsWorkerDone);
    }
  })();
}

function stringify(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "";
  try {
    const json = JSON.stringify(value);
    return json ?? String(value);
  } catch {
    return String(value);
  }
}
