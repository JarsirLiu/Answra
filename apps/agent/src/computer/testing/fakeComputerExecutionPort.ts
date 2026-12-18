/**
 * 内存版桌面执行端口，供 agent 单测使用：不触 Electron、不触 Win32。
 * 记录收到的命令，默认返回带截图与时间信息的完成观察；可按次覆盖失败或异步实现。
 */
import {
  COMPUTER_GUIDE_DEFAULT_TTL_MS,
  type ComputerDisplay,
  type ComputerExecuteCommand,
  type ComputerExecuteErrorCode,
  type ComputerExecuteResult,
  type ComputerObservation,
  type ComputerScreenshot,
  type ComputerWindow,
} from "@answra/shared/schema";
import type {
  ComputerExecutionOptions,
  ComputerExecutionPort,
} from "../ports/computerExecutionPort";

/** 1x1 灰色 JPEG，仅用于测试截图链路，不参与视觉判断。 */
export const FAKE_DESKTOP_SCREENSHOT: ComputerScreenshot = {
  mediaType: "image/jpeg",
  base64:
    "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwcJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPDIzNP/AABEIAAEAAQMBIgACEQEDEQH/xAAfAAABBQEBAQEBAQAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/aAAwDAQACEQMRAD8A9/ooooA//9k=",
  width: 1,
  height: 1,
};

export const FAKE_DESKTOP_DISPLAY: ComputerDisplay = {
  id: "display-1",
  bounds: { x: 0, y: 0, width: 1280, height: 720 },
  scaleFactor: 1,
};

export const FAKE_DESKTOP_WINDOW: ComputerWindow = {
  id: "window-1",
  title: "Notepad",
  processName: "notepad.exe",
  bounds: { x: 0, y: 0, width: 1280, height: 720 },
  isForeground: true,
};

export interface FakeComputerExecutionPortOptions {
  readonly now?: () => number;
  /** 覆盖默认观察字段；未给的字段继续使用默认值。 */
  readonly observation?: Partial<Omit<ComputerObservation, "screenshot">> & {
    readonly screenshot?: Partial<ComputerScreenshot>;
  };
}

export interface FakeComputerExecutionPort extends ComputerExecutionPort {
  /** 已收到的命令，按调用顺序记录。 */
  readonly commands: readonly ComputerExecuteCommand[];
  /** 下一次执行返回给定的业务失败。 */
  failNext(code: ComputerExecuteErrorCode, message: string): void;
  /** 下一次执行返回完整结果；用于覆盖时间/窗口/失败。 */
  setNextResult(result: ComputerExecuteResult): void;
  /** 下一次执行运行给定实现；用于异步等待、取消或抛错测试。 */
  setNextExecute(
    handler: (
      command: ComputerExecuteCommand,
      options?: ComputerExecutionOptions,
    ) => Promise<ComputerExecuteResult> | ComputerExecuteResult,
  ): void;
}

export function createFakeComputerExecutionPort(
  options: FakeComputerExecutionPortOptions = {},
): FakeComputerExecutionPort {
  const now = options.now ?? (() => Date.now());
  const commands: ComputerExecuteCommand[] = [];
  let nextFailure: { code: ComputerExecuteErrorCode; message: string } | undefined;
  let nextResult: ComputerExecuteResult | undefined;
  let nextExecute:
    | ((
        command: ComputerExecuteCommand,
        options?: ComputerExecutionOptions,
      ) => Promise<ComputerExecuteResult> | ComputerExecuteResult)
    | undefined;

  function defaultResult(command: ComputerExecuteCommand): ComputerExecuteResult {
    if (command.method === "guide") {
      return {
        ok: true,
        guide: {
          displayId: command.displayId,
          elements: command.elements,
          ttlMs: command.ttlMs ?? COMPUTER_GUIDE_DEFAULT_TTL_MS,
        },
      };
    }
    const actionStartedAt = now();
    const overrides = options.observation;
    const screenshot: ComputerScreenshot = {
      ...FAKE_DESKTOP_SCREENSHOT,
      ...(overrides?.screenshot ?? {}),
    };
    const actionCompletedAt = actionStartedAt + 4;
    const steps =
      command.method === "sequence"
        ? command.steps.map((step, index) => ({
            index,
            method: step.method,
            actionStartedAt,
            actionCompletedAt,
          }))
        : undefined;
    const observation: ComputerObservation = {
      observationId: "observation-1",
      frameFingerprint: "0".repeat(64),
      actionStartedAt,
      actionCompletedAt,
      capturedAt: actionStartedAt + 20,
      settleWaitMs: 8,
      captureMs: 12,
      stable: true,
      display: FAKE_DESKTOP_DISPLAY,
      foreground: "other",
      activeWindow: FAKE_DESKTOP_WINDOW,
      ...(steps === undefined ? {} : { steps }),
      ...(command.method === "observe" && command.listWindows === true
        ? { windows: [FAKE_DESKTOP_WINDOW] }
        : {}),
      ...overrides,
      screenshot,
    };
    return { ok: true, observation };
  }

  return {
    commands,
    failNext: (code, message) => {
      nextFailure = { code, message };
    },
    setNextResult: (result) => {
      nextResult = result;
    },
    setNextExecute: (handler) => {
      nextExecute = handler;
    },
    execute: async (command, executionOptions) => {
      commands.push(command);
      if (nextFailure !== undefined) {
        const failure = nextFailure;
        nextFailure = undefined;
        return { ok: false, ...failure };
      }
      if (nextResult !== undefined) {
        const result = nextResult;
        nextResult = undefined;
        return result;
      }
      if (nextExecute !== undefined) {
        const handler = nextExecute;
        nextExecute = undefined;
        return handler(command, executionOptions);
      }
      return defaultResult(command);
    },
  };
}
