/**
 * 桌面操控的平台无关执行服务：
 * - 进程级 FIFO 串行队列，跨会话也不并发注入输入；
 * - 可取消（排队/执行/稳定等待/捕获每个阶段都检查 AbortSignal）；
 * - 输入动作只绑定显示器：把最新截图像素映射到该显示器的物理像素并直接注入，
 *   不选择、不激活也不校验任何目标窗口；窗口列表与 activeWindow 只是只读观察信息；
 * - 动作完成后的有界稳定等待与 JPEG 捕获，再组装共享观察 DTO。
 *
 * 只依赖共享 schema、几何纯函数与 `ComputerPlatformAdapter`；不 import Electron、koffi、
 * Agent 工具或审批实现。原生句柄与内部 nativeId 不离开适配器/服务边界。
 */
import {
  COMPUTER_GUIDE_DEFAULT_TTL_MS,
  COMPUTER_MAX_WINDOWS,
  COMPUTER_SCREENSHOT_MAX_BYTES,
  COMPUTER_SCREENSHOT_MAX_EDGE,
  type ComputerActionStep,
  type ComputerDisplay,
  type ComputerExecuteCommand,
  type ComputerExecuteErrorCode,
  type ComputerExecuteResult,
  type ComputerForegroundState,
  type ComputerGuideCommand,
  type ComputerGuideElement,
  type ComputerGuideState,
  type ComputerObservation,
  type ComputerScreenshot,
  type ComputerStepTiming,
  type ComputerWindow,
  type ComputerWindowBounds,
  computerExecuteCommandSchema,
} from "@answra/shared/schema";
import {
  normalizedRegionToDisplayPixels,
  screenshotPointToPhysical,
  selectDisplayForBounds,
} from "./geometry";
import {
  advanceFrameStability,
  frameFingerprint,
  initialFrameStability,
  isFrameSequenceStable,
} from "./observationPolicy";
import {
  type ComputerPlatformAdapter,
  ComputerPlatformError,
  isComputerPlatformError,
  type PlatformCapture,
  type PlatformCaptureRegion,
  type PlatformDisplay,
  type PlatformWindow,
} from "./ports/computerPlatformAdapter";
import { windowIdentityKey } from "./windowIdentity";

const DEFAULT_SETTLE_POLL_INTERVAL_MS = 60;
const DEFAULT_SETTLE_TIMEOUT_MS = 800;
const DEFAULT_SETTLE_REQUIRED_STABLE_FRAMES = 2;
const DEFAULT_LAUNCH_WINDOW_TIMEOUT_MS = 4_000;
const DEFAULT_SCREENSHOT_MAX_EDGE = 1_280;
const DEFAULT_SCREENSHOT_QUALITY = 75;
const DEFAULT_STABILITY_MAX_EDGE = 256;
const DEFAULT_STABILITY_QUALITY = 40;
const MAX_ERROR_MESSAGE_CHARS = 512;
const MAX_WINDOW_TITLE_CHARS = 512;
const MAX_PROCESS_NAME_CHARS = 256;
const MAX_REGISTRY_ENTRIES = 512;

export interface ComputerServiceOptions {
  readonly guideOverlay?: ComputerGuideOverlayPort;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly settlePollIntervalMs?: number;
  readonly settleTimeoutMs?: number;
  readonly settleRequiredStableFrames?: number;
  readonly launchWindowTimeoutMs?: number;
  readonly screenshotMaxEdge?: number;
  readonly screenshotQuality?: number;
  readonly stabilityMaxEdge?: number;
  readonly stabilityQuality?: number;
}

export interface ComputerGuideOverlayPort {
  show(state: ComputerGuideState, display: PlatformDisplay): Promise<boolean>;
  clear(): void;
}

type ActionCommand = Extract<
  ComputerExecuteCommand,
  { method: "move" | "click" | "scroll" | "type" | "key" }
>;
type SequenceCommand = Extract<ComputerExecuteCommand, { method: "sequence" }>;

type DisplayResolution =
  | { readonly ok: true; readonly display: PlatformDisplay }
  | {
      readonly ok: false;
      readonly code: ComputerExecuteErrorCode;
      readonly message: string;
    };

interface FailureProgress {
  readonly completedSteps?: number;
  readonly failedStepIndex?: number;
  readonly steps?: readonly ComputerStepTiming[];
}

export interface ComputerCommandExecutor {
  execute(
    command: ComputerExecuteCommand,
    options?: { readonly signal?: AbortSignal },
  ): Promise<ComputerExecuteResult>;
  dispose(): void;
}

export class ComputerService implements ComputerCommandExecutor {
  private readonly adapter: ComputerPlatformAdapter;
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly settlePollIntervalMs: number;
  private readonly settleTimeoutMs: number;
  private readonly settleRequiredStableFrames: number;
  private readonly launchWindowTimeoutMs: number;
  private readonly screenshotMaxEdge: number;
  private readonly screenshotQuality: number;
  private readonly stabilityMaxEdge: number;
  private readonly stabilityQuality: number;
  private readonly guideOverlay: ComputerGuideOverlayPort | undefined;
  private readonly queue: QueueEntry[] = [];
  private readonly windows = new WindowRegistry();
  private readonly displays = new OpaqueIdRegistry("display");
  private readonly latestFrameSizes = new Map<
    string,
    { readonly width: number; readonly height: number }
  >();
  private readonly disposeController = new AbortController();
  private observationOrdinal = 0;
  private running = false;
  private runningEntry: QueueEntry | undefined;
  private disposed = false;

  constructor(adapter: ComputerPlatformAdapter, options: ComputerServiceOptions = {}) {
    this.adapter = adapter;
    this.now = () => nonNegativeInt((options.now ?? Date.now)());
    this.sleep = options.sleep ?? abortableSleep;
    this.settlePollIntervalMs = positiveInt(
      options.settlePollIntervalMs,
      DEFAULT_SETTLE_POLL_INTERVAL_MS,
    );
    this.settleTimeoutMs = nonNegativeInt(options.settleTimeoutMs ?? DEFAULT_SETTLE_TIMEOUT_MS);
    this.settleRequiredStableFrames = positiveInt(
      options.settleRequiredStableFrames,
      DEFAULT_SETTLE_REQUIRED_STABLE_FRAMES,
    );
    this.launchWindowTimeoutMs = nonNegativeInt(
      options.launchWindowTimeoutMs ?? DEFAULT_LAUNCH_WINDOW_TIMEOUT_MS,
    );
    this.screenshotMaxEdge = positiveInt(options.screenshotMaxEdge, DEFAULT_SCREENSHOT_MAX_EDGE);
    this.screenshotQuality = positiveInt(options.screenshotQuality, DEFAULT_SCREENSHOT_QUALITY);
    this.stabilityMaxEdge = positiveInt(options.stabilityMaxEdge, DEFAULT_STABILITY_MAX_EDGE);
    this.stabilityQuality = positiveInt(options.stabilityQuality, DEFAULT_STABILITY_QUALITY);
    this.guideOverlay = options.guideOverlay;
  }

  execute(
    command: ComputerExecuteCommand,
    options?: { readonly signal?: AbortSignal },
  ): Promise<ComputerExecuteResult> {
    if (this.disposed) return Promise.resolve(cancelledResult("桌面执行服务已关闭"));
    const signal = this.combineSignal(options?.signal);
    if (signal.aborted) return Promise.resolve(cancelledResult("桌面命令已取消"));

    return new Promise<ComputerExecuteResult>((resolve) => {
      let settled = false;
      const entry: QueueEntry = {
        command,
        signal,
        started: false,
        settled: false,
        finish: (result) => {
          if (settled) return;
          settled = true;
          entry.settled = true;
          signal.removeEventListener("abort", onQueuedAbort);
          resolve(result);
        },
      };
      const onQueuedAbort = (): void => {
        if (!entry.started) entry.finish(cancelledResult("桌面命令已取消"));
      };
      signal.addEventListener("abort", onQueuedAbort, { once: true });
      this.queue.push(entry);
      this.pump();
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposeController.abort();
    this.guideOverlay?.clear();
    this.runningEntry?.finish(cancelledResult("桌面执行服务已关闭"));
    this.runningEntry = undefined;
    const queued = this.queue.splice(0);
    for (const entry of queued) entry.finish(cancelledResult("桌面执行服务已关闭"));
    try {
      this.adapter.releaseInputs();
    } catch (error) {
      console.warn("[computer] 释放输入状态失败", error);
    }
  }

  private combineSignal(signal: AbortSignal | undefined): AbortSignal {
    if (signal === undefined) return this.disposeController.signal;
    return AbortSignal.any([signal, this.disposeController.signal]);
  }

  private pump(): void {
    if (this.running || this.disposed) return;
    while (this.queue.length > 0) {
      const next = this.queue.shift();
      if (next === undefined) return;
      if (next.settled) continue;
      next.started = true;
      this.running = true;
      this.runningEntry = next;
      void (async () => {
        try {
          next.finish(await this.executeNow(next.command, next.signal));
        } catch (error) {
          next.finish(
            errorResult(
              error,
              next.signal.aborted ? "cancelled" : "action-failed",
              next.signal.aborted ? "桌面命令已取消" : "桌面命令执行失败",
            ),
          );
        } finally {
          if (this.runningEntry === next) this.runningEntry = undefined;
          this.running = false;
          this.pump();
        }
      })();
      return;
    }
  }

  private async executeNow(
    command: ComputerExecuteCommand,
    signal: AbortSignal,
  ): Promise<ComputerExecuteResult> {
    if (signal.aborted) return cancelledResult("桌面命令已取消");
    const parsed = computerExecuteCommandSchema.safeParse(command);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const detail = issue === undefined ? "参数不合法" : issue.message;
      return failureResult("invalid-command", `桌面命令无效：${detail}`);
    }
    try {
      switch (parsed.data.method) {
        case "guide":
          return await this.guide(parsed.data, signal);
        case "observe":
          return await this.observe(parsed.data, signal);
        case "launch-app":
          return await this.launchApp(parsed.data, signal);
        case "sequence":
          return await this.sequence(parsed.data, signal);
        default:
          return await this.act(parsed.data, signal);
      }
    } catch (error) {
      if (error instanceof ServiceAbortedError || signal.aborted) {
        return cancelledResult("桌面命令已取消");
      }
      return errorResult(error, "action-failed", "桌面命令执行失败");
    } finally {
      this.adapter.releaseInputs();
    }
  }

  private async guide(
    command: ComputerGuideCommand,
    signal: AbortSignal,
  ): Promise<ComputerExecuteResult> {
    if (signal.aborted) return cancelledResult("桌面标注已取消");
    const resolved = this.resolveDisplay(command.displayId);
    if (!resolved.ok) return failureResult(resolved.code, resolved.message);
    const frame = this.latestFrameSizes.get(resolved.display.nativeId) ?? {
      width: resolved.display.bounds.width,
      height: resolved.display.bounds.height,
    };
    const state: ComputerGuideState = {
      displayId: command.displayId,
      elements: command.elements.map((element) => pixelGuideElementToNormalized(element, frame)),
      ttlMs: command.ttlMs ?? COMPUTER_GUIDE_DEFAULT_TTL_MS,
    };
    if (state.elements.length === 0) {
      this.guideOverlay?.clear();
      return { ok: true, guide: state };
    }
    if (!this.guideOverlay) {
      return failureResult("unavailable", "屏幕标注平台能力未注入");
    }
    if (!(await this.guideOverlay.show(state, resolved.display))) {
      return failureResult("unavailable", "无法安全显示屏幕标注");
    }
    if (signal.aborted) {
      this.guideOverlay.clear();
      return cancelledResult("桌面标注已取消");
    }
    return { ok: true, guide: state };
  }

  private async observe(
    command: Extract<ComputerExecuteCommand, { method: "observe" }>,
    signal: AbortSignal,
  ): Promise<ComputerExecuteResult> {
    const actionStartedAt = this.now();
    if (signal.aborted) throw new ServiceAbortedError();
    const rawForeground = this.adapter.getForegroundWindow();
    const display = this.chooseDisplay(rawForeground);
    if (display === undefined) {
      throw new ComputerPlatformError("capture-failed", "没有可用的显示器");
    }
    const actionCompletedAt = this.now();
    const cropRegion =
      command.region === undefined
        ? undefined
        : normalizedRegionToDisplayPixels(command.region, display.bounds);
    const frame = await this.captureFrame(
      display,
      {
        maxEdge: this.screenshotMaxEdge,
        quality: this.screenshotQuality,
        ...(cropRegion === undefined ? {} : { region: cropRegion }),
      },
      signal,
    );
    const capturedAt = this.now();
    if (signal.aborted) throw new ServiceAbortedError();
    const windows =
      command.listWindows === true ? this.listVisibleWindows(rawForeground) : undefined;
    const observation = this.finalizeObservation({
      actionStartedAt,
      actionCompletedAt,
      capturedAt,
      settleWaitMs: 0,
      captureMs: frame.elapsedMs,
      stable: true,
      display: this.toDisplayDto(display),
      foreground: this.foregroundState(rawForeground),
      activeWindow: this.toVisibleForeground(rawForeground),
      ...(command.region === undefined ? {} : { region: { ...command.region } }),
      ...(windows === undefined ? {} : { windows }),
      screenshot: frame.capture,
    });
    return { ok: true, observation };
  }

  private async act(command: ActionCommand, signal: AbortSignal): Promise<ComputerExecuteResult> {
    const resolved = this.resolveDisplay(command.displayId);
    if (!resolved.ok) return failureResult(resolved.code, resolved.message);
    const display = resolved.display;
    const actionStartedAt = this.now();
    if (signal.aborted) throw new ServiceAbortedError();
    await this.applyAction(command, display, signal);
    const actionCompletedAt = this.now();
    if (signal.aborted) throw new ServiceAbortedError();

    const settled = await this.settleAndCapture(display, signal);
    const foreground = this.adapter.getForegroundWindow();
    return {
      ok: true,
      observation: this.finalizeObservation({
        actionStartedAt,
        actionCompletedAt,
        capturedAt: settled.capturedAt,
        settleWaitMs: settled.settleWaitMs,
        captureMs: settled.captureMs,
        stable: settled.stable,
        display: this.toDisplayDto(display),
        foreground: this.foregroundState(foreground),
        activeWindow: this.toVisibleForeground(foreground),
        screenshot: settled.capture,
      }),
    };
  }

  private async sequence(
    command: SequenceCommand,
    signal: AbortSignal,
  ): Promise<ComputerExecuteResult> {
    const timings: ComputerStepTiming[] = [];
    const resolved = this.resolveDisplay(command.displayId);
    if (!resolved.ok) {
      return failureResult(resolved.code, resolved.message, {
        completedSteps: 0,
        failedStepIndex: 0,
        steps: timings,
      });
    }
    const display = resolved.display;
    for (let index = 0; index < command.steps.length; index += 1) {
      if (signal.aborted) {
        return failureResult("cancelled", "桌面命令已取消", {
          completedSteps: timings.length,
          steps: timings,
        });
      }
      const step = command.steps[index];
      if (step === undefined) continue;
      const actionStartedAt = this.now();
      try {
        await this.applyAction(step, display, signal);
      } catch (error) {
        if (error instanceof ServiceAbortedError || signal.aborted) {
          return failureResult("cancelled", "桌面命令已取消", {
            completedSteps: timings.length,
            failedStepIndex: index,
            steps: timings,
          });
        }
        if (isComputerPlatformError(error)) {
          return failureResult(error.code, error.message, {
            completedSteps: timings.length,
            failedStepIndex: index,
            steps: timings,
          });
        }
        return failureResult("action-failed", errorMessage(error, "桌面命令执行失败"), {
          completedSteps: timings.length,
          failedStepIndex: index,
          steps: timings,
        });
      }
      const actionCompletedAt = this.now();
      timings.push({ index, method: step.method, actionStartedAt, actionCompletedAt });
      if (signal.aborted) {
        return failureResult("cancelled", "桌面命令已取消", {
          completedSteps: timings.length,
          steps: timings,
        });
      }
    }
    const first = timings[0];
    const last = timings[timings.length - 1];
    if (first === undefined || last === undefined) {
      return failureResult("action-failed", "动作序列没有可执行的步骤");
    }
    let settled: Awaited<ReturnType<ComputerService["settleAndCapture"]>>;
    try {
      settled = await this.settleAndCapture(display, signal);
    } catch (error) {
      if (error instanceof ServiceAbortedError || signal.aborted) {
        return failureResult("cancelled", "桌面命令已取消", {
          completedSteps: timings.length,
          steps: timings,
        });
      }
      if (isComputerPlatformError(error)) {
        return failureResult(error.code, error.message, {
          completedSteps: timings.length,
          steps: timings,
        });
      }
      return failureResult("action-failed", errorMessage(error, "桌面命令执行失败"), {
        completedSteps: timings.length,
        steps: timings,
      });
    }
    const foreground = this.adapter.getForegroundWindow();
    return {
      ok: true,
      observation: this.finalizeObservation({
        actionStartedAt: first.actionStartedAt,
        actionCompletedAt: last.actionCompletedAt,
        capturedAt: settled.capturedAt,
        settleWaitMs: settled.settleWaitMs,
        captureMs: settled.captureMs,
        stable: settled.stable,
        display: this.toDisplayDto(display),
        foreground: this.foregroundState(foreground),
        activeWindow: this.toVisibleForeground(foreground),
        steps: timings,
        screenshot: settled.capture,
      }),
    };
  }

  /** 解析动作显式绑定的显示器；只按不透明 displayId 查找当前显示器，不回退到前台窗口。 */
  private resolveDisplay(displayId: string): DisplayResolution {
    const nativeId = this.displays.resolve(displayId);
    if (nativeId === undefined) {
      return {
        ok: false,
        code: "action-failed",
        message: "目标显示器已失效，请重新观察桌面",
      };
    }
    const display = this.adapter
      .listDisplays()
      .find((candidate) => candidate.nativeId === nativeId);
    if (display === undefined) {
      return {
        ok: false,
        code: "action-failed",
        message: "目标显示器已失效，请重新观察桌面",
      };
    }
    return { ok: true, display };
  }

  private async applyAction(
    action: ComputerActionStep,
    display: PlatformDisplay,
    signal: AbortSignal,
  ): Promise<void> {
    const screenshot = this.latestFrameSizes.get(display.nativeId) ?? {
      width: display.bounds.width,
      height: display.bounds.height,
    };
    switch (action.method) {
      case "move": {
        const point = screenshotPointToPhysical(
          { x: action.x, y: action.y },
          screenshot,
          display.bounds,
        );
        this.adapter.movePointer(point);
        break;
      }
      case "click": {
        const point = screenshotPointToPhysical(
          { x: action.x, y: action.y },
          screenshot,
          display.bounds,
        );
        this.adapter.click(point, { button: action.button ?? "left", count: action.count ?? 1 });
        break;
      }
      case "scroll": {
        const point =
          action.x === undefined || action.y === undefined
            ? undefined
            : screenshotPointToPhysical({ x: action.x, y: action.y }, screenshot, display.bounds);
        this.adapter.scroll({
          ...(point === undefined ? {} : { point }),
          ...(action.deltaX === undefined ? {} : { deltaX: action.deltaX }),
          deltaY: action.deltaY,
          ...(action.modifiers === undefined ? {} : { modifiers: action.modifiers }),
        });
        break;
      }
      case "type":
        await this.adapter.typeText(action.text, { signal });
        break;
      case "key":
        this.adapter.pressKeyChord(action.keys);
        break;
    }
  }

  private finalizeObservation(
    base: Omit<ComputerObservation, "observationId" | "frameFingerprint">,
  ): ComputerObservation {
    this.observationOrdinal += 1;
    return {
      ...base,
      observationId: `observation-${this.observationOrdinal}`,
      frameFingerprint: frameFingerprint(base.screenshot.base64),
    };
  }

  private async launchApp(
    command: Extract<ComputerExecuteCommand, { method: "launch-app" }>,
    signal: AbortSignal,
  ): Promise<ComputerExecuteResult> {
    const beforeIds = new Set(this.adapter.listWindows().map((window) => window.nativeId));
    const initialForeground = this.adapter.getForegroundWindow();
    const actionStartedAt = this.now();
    if (signal.aborted) throw new ServiceAbortedError();
    let launch: Awaited<ReturnType<ComputerPlatformAdapter["launchApp"]>>;
    try {
      launch = await this.adapter.launchApp(command.target, command.args);
    } catch (error) {
      if (isComputerPlatformError(error)) throw error;
      throw new ComputerPlatformError("launch-failed", errorMessage(error, "应用启动失败"));
    }
    const actionCompletedAt = this.now();
    if (signal.aborted) throw new ServiceAbortedError();

    const launchedWindow = await this.waitForLaunchedWindow(
      beforeIds,
      initialForeground,
      launch.processId,
      signal,
    );
    if (signal.aborted) throw new ServiceAbortedError();
    const displays = this.adapter.listDisplays();
    const currentForeground = this.adapter.getForegroundWindow();
    const display =
      selectDisplayForBounds(
        displays,
        launchedWindow?.bounds ?? currentForeground?.bounds ?? null,
      ) ?? this.chooseDisplay(currentForeground);
    if (display === undefined) {
      throw new ComputerPlatformError("capture-failed", "没有可用的显示器");
    }
    const settled = await this.settleAndCapture(display, signal);
    const foreground = this.adapter.getForegroundWindow();
    return {
      ok: true,
      observation: this.finalizeObservation({
        actionStartedAt,
        actionCompletedAt,
        capturedAt: settled.capturedAt,
        settleWaitMs: settled.settleWaitMs,
        captureMs: settled.captureMs,
        stable: settled.stable,
        display: this.toDisplayDto(display),
        foreground: this.foregroundState(foreground),
        activeWindow: this.toVisibleForeground(foreground),
        screenshot: settled.capture,
      }),
    };
  }

  private async waitForLaunchedWindow(
    beforeIds: ReadonlySet<string>,
    initialForeground: PlatformWindow | null,
    processId: number | null,
    signal: AbortSignal,
  ): Promise<PlatformWindow | null> {
    const deadline = this.now() + this.launchWindowTimeoutMs;
    while (true) {
      if (signal.aborted) throw new ServiceAbortedError();
      const fresh = this.adapter
        .listWindows()
        .filter((window) => !window.isOwnProcess && !beforeIds.has(window.nativeId));
      const candidate =
        (processId === null ? undefined : fresh.find((window) => window.processId === processId)) ??
        fresh[0];
      if (candidate !== undefined) return candidate;
      const currentForeground = this.adapter.getForegroundWindow();
      if (
        currentForeground !== null &&
        !currentForeground.isOwnProcess &&
        currentForeground.nativeId !== initialForeground?.nativeId
      ) {
        return currentForeground;
      }
      if (this.now() >= deadline) return null;
      await this.sleep(Math.min(this.settlePollIntervalMs, 50), signal);
    }
  }

  private async settleAndCapture(
    display: PlatformDisplay,
    signal: AbortSignal,
  ): Promise<{
    readonly capture: ComputerScreenshot;
    readonly captureMs: number;
    readonly settleWaitMs: number;
    readonly capturedAt: number;
    readonly stable: boolean;
  }> {
    const settleStartedAt = this.now();
    let stability = initialFrameStability();
    let stable = false;
    while (true) {
      if (signal.aborted) throw new ServiceAbortedError();
      const frame = await this.captureFrame(
        display,
        { maxEdge: this.stabilityMaxEdge, quality: this.stabilityQuality },
        signal,
      );
      stability = advanceFrameStability(stability, frameFingerprint(frame.capture.base64));
      if (isFrameSequenceStable(stability, this.settleRequiredStableFrames)) {
        stable = true;
        break;
      }
      if (this.now() - settleStartedAt >= this.settleTimeoutMs) {
        stable = false;
        break;
      }
      await this.sleep(this.settlePollIntervalMs, signal);
    }
    const settleWaitMs = Math.max(0, this.now() - settleStartedAt);
    if (signal.aborted) throw new ServiceAbortedError();
    const finalFrame = await this.captureFrame(
      display,
      { maxEdge: this.screenshotMaxEdge, quality: this.screenshotQuality },
      signal,
    );
    return {
      capture: finalFrame.capture,
      captureMs: finalFrame.elapsedMs,
      settleWaitMs,
      capturedAt: this.now(),
      stable,
    };
  }

  private async captureFrame(
    display: PlatformDisplay,
    options: {
      readonly maxEdge: number;
      readonly quality: number;
      readonly region?: PlatformCaptureRegion;
    },
    signal: AbortSignal,
  ): Promise<{ readonly capture: ComputerScreenshot; readonly elapsedMs: number }> {
    if (signal.aborted) throw new ServiceAbortedError();
    const startedAt = this.now();
    let capture: PlatformCapture;
    try {
      capture = await this.adapter.captureDisplay(display, { ...options, signal });
    } catch (error) {
      if (signal.aborted) throw new ServiceAbortedError();
      if (isComputerPlatformError(error)) throw error;
      throw new ComputerPlatformError("capture-failed", errorMessage(error, "屏幕捕获失败"));
    }
    if (signal.aborted) throw new ServiceAbortedError();
    const elapsedMs = Math.max(0, this.now() - startedAt);
    if (options.region === undefined) {
      this.latestFrameSizes.set(display.nativeId, {
        width: capture.width,
        height: capture.height,
      });
    }
    return { capture: validateCapture(capture), elapsedMs };
  }

  private chooseDisplay(window: PlatformWindow | null): PlatformDisplay | undefined {
    return selectDisplayForBounds(this.adapter.listDisplays(), window?.bounds ?? null);
  }

  private toDisplayDto(display: PlatformDisplay): ComputerDisplay {
    const bounds = sanitizeBounds(display.bounds);
    const scaleFactor =
      Number.isFinite(display.scaleFactor) && display.scaleFactor > 0
        ? Math.min(8, display.scaleFactor)
        : 1;
    return {
      id: this.displays.idFor(display.nativeId),
      bounds,
      scaleFactor,
    };
  }

  private toVisibleForeground(rawForeground: PlatformWindow | null): ComputerWindow | null {
    if (rawForeground === null) return null;
    return this.toWindowDto(rawForeground, true);
  }

  private foregroundState(rawForeground: PlatformWindow | null): ComputerForegroundState {
    if (rawForeground === null) return "none";
    return rawForeground.isOwnProcess ? "answra" : "other";
  }

  private listVisibleWindows(rawForeground: PlatformWindow | null): readonly ComputerWindow[] {
    const foregroundNativeId = rawForeground?.nativeId;
    const windows: ComputerWindow[] = [];
    for (const window of this.adapter.listWindows()) {
      windows.push(this.toWindowDto(window, window.nativeId === foregroundNativeId));
      if (windows.length >= COMPUTER_MAX_WINDOWS) break;
    }
    return windows;
  }

  private toWindowDto(window: PlatformWindow, isForeground: boolean): ComputerWindow {
    return {
      id: this.windows.idFor(window),
      title: window.title.slice(0, MAX_WINDOW_TITLE_CHARS),
      processName:
        window.processName === null ? null : window.processName.slice(0, MAX_PROCESS_NAME_CHARS),
      bounds: sanitizeBounds(window.bounds),
      isForeground,
    };
  }
}

function pixelGuideElementToNormalized(
  element: ComputerGuideElement,
  frame: { readonly width: number; readonly height: number },
): ComputerGuideState["elements"][number] {
  const x = (value: number) => (value / Math.max(1, frame.width - 1)) * 1000;
  const y = (value: number) => (value / Math.max(1, frame.height - 1)) * 1000;
  switch (element.kind) {
    case "circle":
      return { ...element, x: x(element.x), y: y(element.y), radius: x(element.radius) };
    case "rect":
      return {
        ...element,
        x: x(element.x),
        y: y(element.y),
        width: x(element.width),
        height: y(element.height),
      };
    case "arrow":
      return {
        ...element,
        from: { x: x(element.from.x), y: y(element.from.y) },
        to: { x: x(element.to.x), y: y(element.to.y) },
      };
    case "path":
      return {
        ...element,
        points: element.points.map((point) => ({ x: x(point.x), y: y(point.y) })),
      };
    case "label":
      return { ...element, x: x(element.x), y: y(element.y) };
  }
}

/** 窗口登记表：同一 nativeId + 进程身份得到同一不透明 id；仅用于只读观察展示。 */
class WindowRegistry {
  private readonly keyToOpaque = new Map<string, string>();
  private readonly opaqueToKey = new Map<string, string>();
  private ordinal = 0;

  idFor(window: PlatformWindow): string {
    const key = windowIdentityKey(window);
    const existing = this.keyToOpaque.get(key);
    if (existing !== undefined) return existing;
    while (this.opaqueToKey.size >= MAX_REGISTRY_ENTRIES) this.evictOldest();
    this.ordinal += 1;
    const id = `window-${this.ordinal}`;
    this.keyToOpaque.set(key, id);
    this.opaqueToKey.set(id, key);
    return id;
  }

  private evictOldest(): void {
    const oldest = this.opaqueToKey.entries().next().value as [string, string] | undefined;
    if (oldest === undefined) return;
    this.opaqueToKey.delete(oldest[0]);
    this.keyToOpaque.delete(oldest[1]);
  }
}

interface QueueEntry {
  readonly command: ComputerExecuteCommand;
  readonly signal: AbortSignal;
  started: boolean;
  settled: boolean;
  readonly finish: (result: ComputerExecuteResult) => void;
}

/** desktop 内部 nativeId ↔ 跨进程不透明 id 的双向小表；容量有界，淘汰最旧项后旧 id 失效即 fail-closed。 */
class OpaqueIdRegistry {
  private readonly nativeToOpaque = new Map<string, string>();
  private readonly opaqueToNative = new Map<string, string>();
  private ordinal = 0;
  private readonly prefix: string;

  constructor(prefix: string) {
    this.prefix = prefix;
  }

  idFor(nativeId: string): string {
    const existing = this.nativeToOpaque.get(nativeId);
    if (existing !== undefined) return existing;
    if (this.nativeToOpaque.size >= MAX_REGISTRY_ENTRIES) this.evictOldest();
    this.ordinal += 1;
    const id = `${this.prefix}-${this.ordinal}`;
    this.nativeToOpaque.set(nativeId, id);
    this.opaqueToNative.set(id, nativeId);
    return id;
  }

  resolve(opaqueId: string): string | undefined {
    return this.opaqueToNative.get(opaqueId);
  }

  private evictOldest(): void {
    const oldest = this.nativeToOpaque.entries().next().value as [string, string] | undefined;
    if (oldest === undefined) return;
    this.nativeToOpaque.delete(oldest[0]);
    this.opaqueToNative.delete(oldest[1]);
  }
}

class ServiceAbortedError extends Error {
  constructor() {
    super("桌面命令已取消");
    this.name = "ServiceAbortedError";
  }
}

function validateCapture(capture: PlatformCapture): ComputerScreenshot {
  if (
    capture.mediaType !== "image/jpeg" ||
    !capture.base64 ||
    !Number.isInteger(capture.width) ||
    !Number.isInteger(capture.height) ||
    capture.width <= 0 ||
    capture.height <= 0 ||
    Math.max(capture.width, capture.height) > COMPUTER_SCREENSHOT_MAX_EDGE
  ) {
    throw new ComputerPlatformError("capture-failed", "屏幕捕获结果格式无效");
  }
  const bytes = Buffer.byteLength(capture.base64, "base64");
  if (bytes <= 0 || bytes > COMPUTER_SCREENSHOT_MAX_BYTES) {
    throw new ComputerPlatformError("capture-failed", "屏幕截图超过大小上限");
  }
  return {
    mediaType: "image/jpeg",
    base64: capture.base64,
    width: capture.width,
    height: capture.height,
  };
}

function failureResult(
  code: ComputerExecuteErrorCode,
  message: string,
  progress?: FailureProgress,
): ComputerExecuteResult {
  return {
    ok: false,
    code,
    message: normalizeErrorText(message, "桌面命令失败"),
    ...(progress?.completedSteps === undefined ? {} : { completedSteps: progress.completedSteps }),
    ...(progress?.failedStepIndex === undefined
      ? {}
      : { failedStepIndex: progress.failedStepIndex }),
    ...(progress?.steps === undefined ? {} : { steps: progress.steps }),
  };
}

function cancelledResult(message: string): ComputerExecuteResult {
  return failureResult("cancelled", message);
}

function errorResult(
  error: unknown,
  fallbackCode: ComputerExecuteErrorCode,
  fallbackMessage: string,
): ComputerExecuteResult {
  if (isComputerPlatformError(error)) {
    return failureResult(error.code, error.message);
  }
  return failureResult(fallbackCode, errorMessage(error, fallbackMessage));
}

function errorMessage(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  return normalizeErrorText(raw, fallback);
}

function normalizeErrorText(value: string, fallback: string): string {
  const trimmed = value.trim();
  const text = trimmed.length > 0 ? trimmed : fallback;
  return text.slice(0, MAX_ERROR_MESSAGE_CHARS);
}

function sanitizeBounds(bounds: ComputerWindowBounds): ComputerWindowBounds {
  return {
    x: integerOrZero(bounds.x),
    y: integerOrZero(bounds.y),
    width: Math.max(1, integerOrZero(bounds.width)),
    height: Math.max(1, integerOrZero(bounds.height)),
  };
}

function integerOrZero(value: number): number {
  return Number.isFinite(value) ? Math.trunc(value) : 0;
}

function nonNegativeInt(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.trunc(value);
}

function positiveInt(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.max(1, Math.trunc(value));
}

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new ServiceAbortedError());
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new ServiceAbortedError());
    };
    const timer = setTimeout(
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      },
      Math.max(0, ms),
    );
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
