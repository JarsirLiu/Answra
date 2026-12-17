/**
 * Windows SendInput 输入注入原语：鼠标移动/点击、滚轮、Unicode 文本与快捷键。
 * 所有输入像真实用户一样直接注入：鼠标与滚轮作用于虚拟桌面物理坐标下的可见内容，
 * 键盘发给操作系统当前键盘焦点；不绑定、不激活也不按窗口身份拦截任何输入。
 * 长文本有节流与总时长上限；跟踪本次注入按下的键/按钮，失败、部分发送、取消或 dispose 时统一释放。
 * 全部坐标使用虚拟桌面的物理屏幕像素；绝对鼠标坐标按虚拟桌面范围归一化到 0~65535。
 */
import { COMPUTER_EXECUTE_TIMEOUT_MS, COMPUTER_SCROLL_DELTA_UNIT } from "@answra/shared/schema";
import {
  ComputerPlatformError,
  type PhysicalPoint,
  type PlatformClickOptions,
  type PlatformScrollOptions,
  type PlatformTypeTextOptions,
} from "../../ports/computerPlatformAdapter";
import {
  buildKeyChordEvents,
  buildModifierHoldEvents,
  buildTextInputUnits,
  KEYEVENTF_KEYUP,
  type WindowsKeyEventSpec,
} from "./keyMap";
import { getWin32Bindings } from "./nativeBridge";

const INPUT_SIZE = 40;
const INPUT_MOUSE = 0;
const INPUT_KEYBOARD = 1;

const SM_XVIRTUALSCREEN = 76;
const SM_YVIRTUALSCREEN = 77;
const SM_CXVIRTUALSCREEN = 78;
const SM_CYVIRTUALSCREEN = 79;

export const MOUSEEVENTF_MOVE = 0x0001;
export const MOUSEEVENTF_LEFTDOWN = 0x0002;
export const MOUSEEVENTF_LEFTUP = 0x0004;
export const MOUSEEVENTF_RIGHTDOWN = 0x0008;
export const MOUSEEVENTF_RIGHTUP = 0x0010;
export const MOUSEEVENTF_MIDDLEDOWN = 0x0020;
export const MOUSEEVENTF_MIDDLEUP = 0x0040;
export const MOUSEEVENTF_WHEEL = 0x0800;
export const MOUSEEVENTF_HWHEEL = 0x1000;
export const MOUSEEVENTF_VIRTUALDESK = 0x4000;
export const MOUSEEVENTF_ABSOLUTE = 0x8000;

/** 单个输入单元后的默认间隔；Windows 11 Notepad 等应用对一次性大 burst 会丢字/重复。 */
export const WINDOWS_TYPE_UNIT_DELAY_MS = 15;
/** 长文本总节流时长上限，给命令超时、稳定等待与回传留出余量。 */
export const WINDOWS_TYPE_MAX_DURATION_MS = COMPUTER_EXECUTE_TIMEOUT_MS - 10_000;

interface MouseEventSpec {
  readonly dx: number;
  readonly dy: number;
  readonly mouseData: number;
  readonly flags: number;
  readonly heldButton?: {
    readonly button: PlatformClickOptions["button"];
    readonly pressed: boolean;
  };
}

export interface ScrollWheelEvent {
  readonly mouseData: number;
  readonly flags: number;
}

type InputWrite =
  | { readonly kind: "mouse"; readonly spec: MouseEventSpec }
  | { readonly kind: "key"; readonly spec: WindowsKeyEventSpec };

interface VirtualScreenMetrics {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface TypeTextPacingOptions {
  readonly unitDelayMs?: number;
  readonly maxDurationMs?: number;
}

export interface WindowsInputInjector {
  movePointer(point: PhysicalPoint): void;
  click(point: PhysicalPoint, options: PlatformClickOptions): void;
  scroll(options: PlatformScrollOptions): void;
  typeText(text: string, options?: PlatformTypeTextOptions): Promise<void>;
  pressKeyChord(keys: readonly string[]): void;
  releaseInputs(): void;
}

/** 纯函数：把物理屏幕坐标映射成 SendInput 绝对坐标（虚拟桌面 0~65535）。 */
export function absoluteMouseCoordinate(
  point: PhysicalPoint,
  metrics: VirtualScreenMetrics,
): { readonly dx: number; readonly dy: number } {
  const width = Math.max(1, metrics.width);
  const height = Math.max(1, metrics.height);
  const normalize = (offset: number, extent: number): number => {
    const raw = Math.round((offset * 65_535) / Math.max(1, extent - 1));
    return Math.min(65_535, Math.max(0, raw));
  };
  return {
    dx: normalize(point.x - metrics.x, width),
    dy: normalize(point.y - metrics.y, height),
  };
}

/**
 * 纯函数：共享滚轮语义 → Win32 滚轮事件。
 * 共享语义 deltaY 正数向下（屏幕坐标向下为正），而 Win32 WHEEL 正 mouseData 是向上；
 * 平台层在写入前取反，deltaX 正数向右与 Win32 HWHEEL 一致。
 */
export function buildScrollWheelEvents(
  deltaX: number | undefined,
  deltaY: number,
): readonly ScrollWheelEvent[] {
  const events: ScrollWheelEvent[] = [];
  if (deltaX !== undefined && deltaX !== 0) {
    events.push({
      mouseData: assertWheelDelta(deltaX, "水平滚轮"),
      flags: MOUSEEVENTF_HWHEEL,
    });
  }
  if (deltaY !== 0) {
    events.push({
      mouseData: -assertWheelDelta(deltaY, "垂直滚轮"),
      flags: MOUSEEVENTF_WHEEL,
    });
  }
  if (events.length === 0) {
    throw new ComputerPlatformError("action-failed", "滚动增量为 0");
  }
  return events;
}

/** 纯函数：按字符数计算逐字符节流间隔，保证总时长不超过上限。 */
export function computeTypeTextDelayMs(
  unitCount: number,
  options: TypeTextPacingOptions = {},
): number {
  const count = Math.max(1, Math.trunc(unitCount));
  if (count <= 1) return 0;
  const unitDelay = Math.max(0, Math.trunc(options.unitDelayMs ?? WINDOWS_TYPE_UNIT_DELAY_MS));
  const maxDuration = Math.max(
    0,
    Math.trunc(options.maxDurationMs ?? WINDOWS_TYPE_MAX_DURATION_MS),
  );
  return Math.max(0, Math.min(unitDelay, Math.floor(maxDuration / (count - 1))));
}

function assertWheelDelta(delta: number, label: string): number {
  if (!Number.isInteger(delta) || delta % COMPUTER_SCROLL_DELTA_UNIT !== 0) {
    throw new ComputerPlatformError(
      "action-failed",
      `${label}增量必须是 ${COMPUTER_SCROLL_DELTA_UNIT} 的整数倍`,
    );
  }
  return delta;
}

function virtualScreenMetrics(): VirtualScreenMetrics {
  const user32 = getWin32Bindings().user32;
  let x = 0;
  let y = 0;
  let width = 0;
  let height = 0;
  try {
    x = user32.getSystemMetrics(SM_XVIRTUALSCREEN);
    y = user32.getSystemMetrics(SM_YVIRTUALSCREEN);
    width = user32.getSystemMetrics(SM_CXVIRTUALSCREEN);
    height = user32.getSystemMetrics(SM_CYVIRTUALSCREEN);
  } catch {
    // 下面统一按失败处理。
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new ComputerPlatformError("action-failed", "无法读取虚拟桌面尺寸");
  }
  return { x, y, width, height };
}

function moveSpec(point: PhysicalPoint): MouseEventSpec {
  const { dx, dy } = absoluteMouseCoordinate(point, virtualScreenMetrics());
  return {
    dx,
    dy,
    mouseData: 0,
    flags: MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
  };
}

function writeMouseInput(buffer: Buffer, index: number, spec: MouseEventSpec): void {
  const offset = index * INPUT_SIZE;
  buffer.writeUInt32LE(INPUT_MOUSE, offset);
  buffer.writeInt32LE(spec.dx, offset + 8);
  buffer.writeInt32LE(spec.dy, offset + 12);
  buffer.writeUInt32LE(spec.mouseData >>> 0, offset + 16);
  buffer.writeUInt32LE(spec.flags >>> 0, offset + 20);
}

function writeKeyInput(buffer: Buffer, index: number, spec: WindowsKeyEventSpec): void {
  const offset = index * INPUT_SIZE;
  buffer.writeUInt32LE(INPUT_KEYBOARD, offset);
  buffer.writeUInt16LE(spec.vk & 0xffff, offset + 8);
  buffer.writeUInt16LE(spec.scanCode & 0xffff, offset + 10);
  buffer.writeUInt32LE(spec.flags >>> 0, offset + 12);
}

function writeInputs(buffer: Buffer, writes: readonly InputWrite[]): void {
  writes.forEach((write, index) => {
    if (write.kind === "mouse") writeMouseInput(buffer, index, write.spec);
    else writeKeyInput(buffer, index, write.spec);
  });
}

function dispatchWrites(writes: readonly InputWrite[], label: string): number {
  if (writes.length === 0) {
    throw new ComputerPlatformError("action-failed", `${label}没有可发送事件`);
  }
  const buffer = Buffer.alloc(writes.length * INPUT_SIZE);
  writeInputs(buffer, writes);
  const sent = getWin32Bindings().user32.sendInput(writes.length, buffer, INPUT_SIZE);
  return Number.isFinite(sent) ? Math.trunc(sent) : 0;
}

function clickFlags(button: PlatformClickOptions["button"]): {
  readonly down: number;
  readonly up: number;
} {
  switch (button) {
    case "left":
      return { down: MOUSEEVENTF_LEFTDOWN, up: MOUSEEVENTF_LEFTUP };
    case "right":
      return { down: MOUSEEVENTF_RIGHTDOWN, up: MOUSEEVENTF_RIGHTUP };
    case "middle":
      return { down: MOUSEEVENTF_MIDDLEDOWN, up: MOUSEEVENTF_MIDDLEUP };
  }
}

function keyIdentifier(spec: WindowsKeyEventSpec): string {
  return `${spec.vk}:${spec.scanCode}:${spec.flags & ~KEYEVENTF_KEYUP}`;
}

function mouseButtonUpSpec(button: PlatformClickOptions["button"]): MouseEventSpec {
  return { dx: 0, dy: 0, mouseData: 0, flags: clickFlags(button).up };
}

function waitForDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new ComputerPlatformError("cancelled", "桌面命令已取消"));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new ComputerPlatformError("cancelled", "桌面命令已取消"));
    };
    const timer = setTimeout(
      () => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      },
      Math.max(0, ms),
    );
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** 每次创建适配器持有独立输入状态，便于跟踪已按下键/按钮并在取消时释放。 */
export function createWindowsInputInjector(): WindowsInputInjector {
  const heldKeys = new Map<string, WindowsKeyEventSpec>();
  const heldButtons = new Set<PlatformClickOptions["button"]>();

  function applyTracking(write: InputWrite): void {
    if (write.kind === "key") {
      const id = keyIdentifier(write.spec);
      if ((write.spec.flags & KEYEVENTF_KEYUP) !== 0) heldKeys.delete(id);
      else heldKeys.set(id, write.spec);
      return;
    }
    if (write.spec.heldButton === undefined) return;
    if (write.spec.heldButton.pressed) heldButtons.add(write.spec.heldButton.button);
    else heldButtons.delete(write.spec.heldButton.button);
  }

  function releaseHeldInputs(): void {
    if (heldKeys.size === 0 && heldButtons.size === 0) return;
    const writes: InputWrite[] = [];
    for (const spec of [...heldKeys.values()].reverse()) {
      writes.push({ kind: "key", spec: { ...spec, flags: spec.flags | KEYEVENTF_KEYUP } });
    }
    for (const button of heldButtons) {
      writes.push({ kind: "mouse", spec: mouseButtonUpSpec(button) });
    }
    let sent = 0;
    try {
      sent = dispatchWrites(writes, "释放输入状态");
    } catch (error) {
      throw error instanceof ComputerPlatformError
        ? error
        : new ComputerPlatformError(
            "action-failed",
            `释放输入状态异常：${error instanceof Error ? error.message : String(error)}`,
          );
    }
    if (sent !== writes.length) {
      throw new ComputerPlatformError(
        "action-failed",
        `释放输入状态失败：Win32 只接受了 ${sent}/${writes.length} 个事件`,
      );
    }
    heldKeys.clear();
    heldButtons.clear();
  }

  function releaseAfterFailure(): string | null {
    try {
      releaseHeldInputs();
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  function sendTrackedWrites(writes: readonly InputWrite[], label: string): void {
    if (writes.length === 0) {
      throw new ComputerPlatformError("action-failed", `${label}没有可发送事件`);
    }
    let sent = 0;
    try {
      sent = dispatchWrites(writes, label);
    } catch (error) {
      const releaseError = releaseAfterFailure();
      const detail = error instanceof Error ? error.message : String(error);
      const suffix = releaseError === null ? "" : `；释放已按下输入失败：${releaseError}`;
      throw new ComputerPlatformError(
        "action-failed",
        `Win32 输入注入异常（${label}）：${detail}${suffix}`,
      );
    }
    const applied = Math.min(Math.max(sent, 0), writes.length);
    for (let index = 0; index < applied; index += 1) {
      const write = writes[index];
      if (write !== undefined) applyTracking(write);
    }
    if (sent !== writes.length) {
      const releaseError = releaseAfterFailure();
      const suffix = releaseError === null ? "" : `；释放已按下输入失败：${releaseError}`;
      throw new ComputerPlatformError(
        "action-failed",
        `Win32 输入注入失败（${label}），可能被更高完整性级别窗口拦截${suffix}`,
      );
    }
  }

  function movePointer(point: PhysicalPoint): void {
    sendTrackedWrites([{ kind: "mouse", spec: moveSpec(point) }], "鼠标移动");
  }

  function click(point: PhysicalPoint, options: PlatformClickOptions): void {
    const flags = clickFlags(options.button);
    const writes: InputWrite[] = [{ kind: "mouse", spec: moveSpec(point) }];
    for (let index = 0; index < options.count; index += 1) {
      writes.push({
        kind: "mouse",
        spec: {
          dx: 0,
          dy: 0,
          mouseData: 0,
          flags: flags.down,
          heldButton: { button: options.button, pressed: true },
        },
      });
      writes.push({
        kind: "mouse",
        spec: {
          dx: 0,
          dy: 0,
          mouseData: 0,
          flags: flags.up,
          heldButton: { button: options.button, pressed: false },
        },
      });
    }
    sendTrackedWrites(writes, options.count === 2 ? "双击" : "点击");
  }

  function scroll(options: PlatformScrollOptions): void {
    const writes: InputWrite[] = [];
    if (options.point !== undefined) writes.push({ kind: "mouse", spec: moveSpec(options.point) });
    // 先构造全部事件，参数无效时不会留下按住的修饰键。
    const wheelEvents = buildScrollWheelEvents(options.deltaX, options.deltaY);
    let modifierEvents: ReturnType<typeof buildModifierHoldEvents>;
    try {
      modifierEvents = buildModifierHoldEvents(options.modifiers);
    } catch (error) {
      throw new ComputerPlatformError(
        "action-failed",
        error instanceof Error ? error.message : "滚轮修饰键无效",
      );
    }
    for (const spec of modifierEvents.down) writes.push({ kind: "key", spec });
    for (const event of wheelEvents) {
      writes.push({
        kind: "mouse",
        spec: { dx: 0, dy: 0, mouseData: event.mouseData, flags: event.flags },
      });
    }
    for (const spec of modifierEvents.up) writes.push({ kind: "key", spec });
    sendTrackedWrites(writes, "滚轮");
  }

  async function typeText(text: string, options?: PlatformTypeTextOptions): Promise<void> {
    let units: WindowsKeyEventSpec[][];
    try {
      units = buildTextInputUnits(text);
    } catch (error) {
      throw new ComputerPlatformError(
        "action-failed",
        error instanceof Error ? error.message : "文本输入无效",
      );
    }
    const delayMs = computeTypeTextDelayMs(units.length);
    for (let index = 0; index < units.length; index += 1) {
      if (options?.signal?.aborted) {
        throw new ComputerPlatformError("cancelled", "桌面命令已取消");
      }
      const unit = units[index];
      if (unit === undefined) continue;
      sendTrackedWrites(
        unit.map((spec) => ({ kind: "key", spec })),
        "文本输入",
      );
      if (index < units.length - 1 && delayMs > 0) await waitForDelay(delayMs, options?.signal);
    }
  }

  function pressKeyChord(keys: readonly string[]): void {
    let events: WindowsKeyEventSpec[];
    try {
      events = buildKeyChordEvents(keys);
    } catch (error) {
      throw new ComputerPlatformError(
        "action-failed",
        error instanceof Error ? error.message : "按键组合无效",
      );
    }
    sendTrackedWrites(
      events.map((spec) => ({ kind: "key", spec })),
      "快捷键",
    );
  }

  return {
    movePointer,
    click,
    scroll,
    typeText,
    pressKeyChord,
    releaseInputs: releaseHeldInputs,
  };
}
