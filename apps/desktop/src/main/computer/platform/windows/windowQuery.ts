/**
 * Windows 窗口查询原语：前台窗口、可见顶层窗口枚举、标题/进程/扩展帧边界与自身进程过滤。
 * 窗口信息只用于只读观察和窗口登记，不用作输入目标；原生句柄不跨进程暴露。
 * 窗口身份包含进程 creation time；UWP ApplicationFrameWindow 通过 CoreWindow 子窗口归因到真实 app 进程。
 */
import { basename } from "node:path";
import type { ComputerWindowBounds } from "@answra/shared/schema";
import type { PlatformWindow } from "../../ports/computerPlatformAdapter";
import {
  getWin32Bindings,
  type NativeFileTime,
  type NativeRect,
  nativeHandleId,
} from "./nativeBridge";
import { decodeChar16Buffer } from "./nativeText";

const GWL_EXSTYLE = -20;
const WS_EX_TOOLWINDOW = 0x0000_0080;
const DWMWA_EXTENDED_FRAME_BOUNDS = 9;
const DWMWA_CLOAKED = 14;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const MAX_TITLE_CHARS = 1_024;
const MAX_CLASS_NAME_CHARS = 256;
const MAX_ENUMERATED_WINDOWS = 256;

export const UWP_FRAME_WINDOW_CLASS = "ApplicationFrameWindow";
export const UWP_CORE_WINDOW_CLASS = "Windows.UI.Core.CoreWindow";

export interface WindowCandidateFacts {
  readonly isVisible: boolean;
  readonly isMinimized: boolean;
  readonly isCloaked: boolean;
  readonly isToolWindow: boolean;
  readonly title: string;
  readonly bounds: ComputerWindowBounds;
  readonly isForeground: boolean;
}

interface ProcessInfo {
  readonly processName: string | null;
  readonly processCreationTime: string | null;
}

/** 纯过滤规则：保留可见、非 DWM 隐藏、非工具窗且有面积的顶层窗口；最小化窗口也保留供只读列表展示。 */
export function shouldIncludeWindow(facts: WindowCandidateFacts): boolean {
  if (!facts.isVisible || facts.isCloaked || facts.isToolWindow) {
    return false;
  }
  if (facts.bounds.width < 2 || facts.bounds.height < 2) return false;
  return facts.isForeground || facts.title.trim().length > 0;
}

/** 把 Win32 RECT（右/下开区间）转成 bounds；无效矩形返回 null。 */
export function rectToBounds(rect: NativeRect): ComputerWindowBounds | null {
  const left = Math.trunc(rect.left);
  const top = Math.trunc(rect.top);
  const right = Math.trunc(rect.right);
  const bottom = Math.trunc(rect.bottom);
  const width = right - left;
  const height = bottom - top;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  return { x: left, y: top, width, height };
}

/** 纯策略：UWP frame host 必须归因到 CoreWindow 宿主进程；归因失败返回 null，不把 frame host 当目标 app。 */
export function resolveWindowProcessId(input: {
  readonly className: string | null;
  readonly frameProcessId: number | null;
  readonly hostedProcessId: number | null;
}): number | null {
  if (input.className === null) return null;
  if (input.className === UWP_FRAME_WINDOW_CLASS) {
    return isPositiveProcessId(input.hostedProcessId) ? input.hostedProcessId : null;
  }
  return isPositiveProcessId(input.frameProcessId) ? input.frameProcessId : null;
}

/** 把 Win32 FILETIME（两个 uint32）转成精确十进制字符串；全零视为不可用。 */
export function fileTimeToDecimal(fileTime: NativeFileTime): string | null {
  const low = Number(fileTime.low) >>> 0;
  const high = Number(fileTime.high) >>> 0;
  if (low === 0 && high === 0) return null;
  return ((BigInt(high) << 32n) | BigInt(low)).toString();
}

function isPositiveProcessId(processId: number | null): processId is number {
  return processId !== null && Number.isFinite(processId) && processId > 0;
}

export function windowTitle(handle: unknown): string {
  const bindings = getWin32Bindings();
  try {
    const length = bindings.user32.getWindowTextLengthW(handle);
    if (!Number.isFinite(length) || length <= 0) return "";
    const safeLength = Math.min(Math.trunc(length), MAX_TITLE_CHARS);
    const buffer = Buffer.alloc((safeLength + 1) * 2);
    const copied = bindings.user32.getWindowTextW(handle, buffer, safeLength + 1);
    if (copied <= 0) return "";
    return decodeChar16Buffer(buffer, copied);
  } catch {
    return "";
  }
}

function windowClassName(handle: unknown): string | null {
  try {
    const buffer = Buffer.alloc(MAX_CLASS_NAME_CHARS * 2);
    const copied = getWin32Bindings().user32.getClassNameW(handle, buffer, MAX_CLASS_NAME_CHARS);
    if (copied <= 0) return null;
    return decodeChar16Buffer(buffer, copied);
  } catch {
    return null;
  }
}

function windowBounds(handle: unknown): ComputerWindowBounds | null {
  const bindings = getWin32Bindings();
  const extended: NativeRect = { left: 0, top: 0, right: 0, bottom: 0 };
  try {
    const hr = bindings.dwmapi.getWindowAttributeRect(
      handle,
      DWMWA_EXTENDED_FRAME_BOUNDS,
      extended,
    );
    if (hr === 0) {
      const bounds = rectToBounds(extended);
      if (bounds !== null) return bounds;
    }
  } catch {
    // 回退到 GetWindowRect。
  }
  const rect: NativeRect = { left: 0, top: 0, right: 0, bottom: 0 };
  try {
    if (bindings.user32.getWindowRect(handle, rect)) return rectToBounds(rect);
  } catch {
    // 窗口可能在枚举与查询之间销毁。
  }
  return null;
}

/** 最小化窗口的 GetWindowRect 位于屏幕外；读取 WINDOWPLACEMENT 的恢复位置作为展示边界。 */
function minimizedNormalBounds(handle: unknown): ComputerWindowBounds | null {
  try {
    const placement = {
      length: 44,
      flags: 0,
      showCmd: 0,
      minX: 0,
      minY: 0,
      maxX: 0,
      maxY: 0,
      left: 0,
      top: 0,
      right: 0,
      bottom: 0,
    };
    if (!getWin32Bindings().user32.getWindowPlacement(handle, placement)) return null;
    return rectToBounds({
      left: placement.left,
      top: placement.top,
      right: placement.right,
      bottom: placement.bottom,
    });
  } catch {
    return null;
  }
}

function isCloaked(handle: unknown): boolean {
  try {
    const bindings = getWin32Bindings();
    const value: [number] = [0];
    const hr = bindings.dwmapi.getWindowAttributeInt(handle, DWMWA_CLOAKED, value);
    return hr === 0 && value[0] !== 0;
  } catch {
    return false;
  }
}

function isToolWindow(handle: unknown): boolean {
  try {
    const style = getWin32Bindings().user32.getWindowLongW(handle, GWL_EXSTYLE);
    return (style & WS_EX_TOOLWINDOW) !== 0;
  } catch {
    return true;
  }
}

function processIdForHandle(handle: unknown): number | null {
  try {
    const bindings = getWin32Bindings();
    const pid: [number] = [0];
    if (!bindings.user32.getWindowThreadProcessId(handle, pid)) return null;
    return pid[0] > 0 ? pid[0] : null;
  } catch {
    return null;
  }
}

/** 在 UWP frame 的子窗口里寻找真实 app 的 CoreWindow 进程；找不到返回 null。 */
function hostedCoreWindowProcessId(frameHandle: unknown): number | null {
  let hosted: number | null = null;
  try {
    getWin32Bindings().user32.enumChildWindows(
      frameHandle,
      (child) => {
        if (windowClassName(child) !== UWP_CORE_WINDOW_CLASS) return true;
        const pid = processIdForHandle(child);
        if (pid === null) return true;
        hosted = pid;
        return false;
      },
      0,
    );
  } catch {
    return null;
  }
  return hosted;
}

function windowProcessId(handle: unknown): number | null {
  const frameProcessId = processIdForHandle(handle);
  const className = windowClassName(handle);
  const hostedProcessId =
    className === UWP_FRAME_WINDOW_CLASS ? hostedCoreWindowProcessId(handle) : null;
  return resolveWindowProcessId({ className, frameProcessId, hostedProcessId });
}

function processInfoForPid(processId: number): ProcessInfo | null {
  const bindings = getWin32Bindings();
  let handle: unknown = null;
  try {
    handle = bindings.kernel32.openProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, processId);
    if (handle === null || handle === undefined) return null;
    const creation: NativeFileTime = { low: 0, high: 0 };
    const exit: NativeFileTime = { low: 0, high: 0 };
    const kernel: NativeFileTime = { low: 0, high: 0 };
    const user: NativeFileTime = { low: 0, high: 0 };
    const processCreationTime = bindings.kernel32.getProcessTimes(
      handle,
      creation,
      exit,
      kernel,
      user,
    )
      ? fileTimeToDecimal(creation)
      : null;
    let processName: string | null = null;
    const buffer = Buffer.alloc(2 * 1_024);
    const size: [number] = [1_024];
    if (bindings.kernel32.queryFullProcessImageNameW(handle, 0, buffer, size)) {
      const length = size[0];
      if (length > 0) {
        const fullPath = decodeChar16Buffer(buffer, length);
        processName = basename(fullPath) || null;
      }
    }
    return { processName, processCreationTime };
  } catch {
    return null;
  } finally {
    if (handle !== null && handle !== undefined) {
      try {
        bindings.kernel32.closeHandle(handle);
      } catch {
        // 关闭失败不影响只读查询结果。
      }
    }
  }
}

function platformWindowForHandle(handle: unknown): PlatformWindow | null {
  const nativeId = nativeHandleId(handle);
  if (nativeId === null) return null;
  const bounds = windowBounds(handle);
  if (bounds === null) return null;
  const processId = windowProcessId(handle);
  const info = processId === null ? null : processInfoForPid(processId);
  return {
    nativeId,
    processId,
    processCreationTime: info?.processCreationTime ?? null,
    isOwnProcess: processId !== null && processId === process.pid,
    title: windowTitle(handle),
    processName: info?.processName ?? null,
    bounds,
  };
}

/** 查询当前前台窗口；没有前台窗口、查询失败或边界无效返回 null。 */
export function queryForegroundWindow(): PlatformWindow | null {
  const bindings = getWin32Bindings();
  try {
    return platformWindowForHandle(bindings.user32.getForegroundWindow());
  } catch {
    return null;
  }
}

/** 枚举可见顶层窗口（按 z-order 从前往后），过滤自身进程与无关系统窗口。 */
export function enumerateVisibleWindows(): readonly PlatformWindow[] {
  const bindings = getWin32Bindings();
  const foregroundId = nativeHandleId(bindings.user32.getForegroundWindow());
  const windows: PlatformWindow[] = [];
  try {
    bindings.user32.enumWindows((handle) => {
      if (windows.length >= MAX_ENUMERATED_WINDOWS) return false;
      try {
        const nativeId = nativeHandleId(handle);
        if (nativeId === null) return true;
        const visible = bindings.user32.isWindowVisible(handle);
        const minimized = bindings.user32.isIconic(handle);
        const bounds = visible
          ? minimized
            ? (minimizedNormalBounds(handle) ?? windowBounds(handle))
            : windowBounds(handle)
          : null;
        const title = visible ? windowTitle(handle) : "";
        if (bounds === null) return true;
        const facts: WindowCandidateFacts = {
          isVisible: visible,
          isMinimized: minimized,
          isCloaked: visible && isCloaked(handle),
          isToolWindow: visible && isToolWindow(handle),
          title,
          bounds,
          isForeground: nativeId === foregroundId,
        };
        if (!shouldIncludeWindow(facts)) return true;
        const processId = windowProcessId(handle);
        if (processId === process.pid) return true;
        const info = processId === null ? null : processInfoForPid(processId);
        windows.push({
          nativeId,
          processId,
          processCreationTime: info?.processCreationTime ?? null,
          isOwnProcess: false,
          title,
          processName: info?.processName ?? null,
          bounds,
        });
      } catch {
        // 单个窗口查询失败只跳过该窗口。
      }
      return true;
    }, 0);
  } catch {
    // 枚举失败时返回已收集的部分结果；调用方按当前可见列表继续。
  }
  return windows;
}
