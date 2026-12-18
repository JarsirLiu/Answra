/**
 * Windows 平台唯一的 koffi/FFI 出口：懒加载 user32 / dwmapi / kernel32 绑定并收口类型。
 * 上层只拿到 JS 值（原生句柄统一转成十进制字符串 id），不直接接触 koffi 对象或 DLL 细节。
 * 非 Windows 平台不会加载任何 DLL。
 */
import koffi from "koffi";

export interface NativeRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface NativeFileTime {
  low: number;
  high: number;
}

/**
 * Win32 WINDOWPLACEMENT 的扁平布局（44 字节）：length/flags/showCmd + 两个 POINT + RECT。
 * 字段顺序与字节宽度必须与原生结构一致，供 GetWindowPlacement 读取最小化窗口的恢复位置。
 */
export interface NativeWindowPlacement {
  length: number;
  flags: number;
  showCmd: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Win32Bindings {
  readonly user32: {
    getForegroundWindow(): unknown;
    getWindowThreadProcessId(hwnd: unknown, processId: [number]): number;
    isWindowVisible(hwnd: unknown): boolean;
    isIconic(hwnd: unknown): boolean;
    getWindowTextLengthW(hwnd: unknown): number;
    getWindowTextW(hwnd: unknown, buffer: Buffer, maxCount: number): number;
    getWindowRect(hwnd: unknown, rect: NativeRect): boolean;
    getWindowPlacement(hwnd: unknown, placement: NativeWindowPlacement): boolean;
    getWindowLongW(hwnd: unknown, index: number): number;
    getClassNameW(hwnd: unknown, buffer: Buffer, maxCount: number): number;
    enumWindows(callback: (hwnd: unknown, lParam: number) => boolean, lParam: number): boolean;
    enumChildWindows(
      parent: unknown,
      callback: (hwnd: unknown, lParam: number) => boolean,
      lParam: number,
    ): boolean;
    getSystemMetrics(index: number): number;
    setWindowsHookExW(
      hookType: number,
      callback: bigint,
      module: unknown,
      threadId: number,
    ): unknown;
    callNextHookEx(hook: unknown, code: number, message: bigint, data: bigint): bigint;
    unhookWindowsHookEx(hook: unknown): boolean;
    sendInput(count: number, inputs: Buffer, size: number): number;
  };
  readonly dwmapi: {
    getWindowAttributeRect(hwnd: unknown, attribute: number, rect: NativeRect): number;
    getWindowAttributeInt(hwnd: unknown, attribute: number, value: [number]): number;
  };
  readonly kernel32: {
    openProcess(access: number, inherit: boolean, processId: number): unknown;
    queryFullProcessImageNameW(
      handle: unknown,
      flags: number,
      buffer: Buffer,
      size: [number],
    ): boolean;
    getProcessTimes(
      handle: unknown,
      creationTime: NativeFileTime,
      exitTime: NativeFileTime,
      kernelTime: NativeFileTime,
      userTime: NativeFileTime,
    ): boolean;
    closeHandle(handle: unknown): boolean;
  };
}

const RECT_TYPE_NAME = "AnswraDesktopRECT";
const WINDOW_PLACEMENT_TYPE_NAME = "AnswraDesktopWINDOWPLACEMENT";
const FILE_TIME_TYPE_NAME = "AnswraDesktopFILETIME";
const ENUM_WINDOWS_CALLBACK_NAME = "AnswraDesktopEnumWindowsProc";
const ENUM_CHILD_WINDOWS_CALLBACK_NAME = "AnswraDesktopEnumChildWindowsProc";

let cachedBindings: Win32Bindings | undefined;

export function getWin32Bindings(): Win32Bindings {
  if (process.platform !== "win32") {
    throw new Error("Win32 bindings are only available on Windows");
  }
  cachedBindings ??= loadWin32Bindings();
  return cachedBindings;
}

function loadWin32Bindings(): Win32Bindings {
  const user32Lib = koffi.load("user32.dll");
  const dwmapiLib = koffi.load("dwmapi.dll");
  const kernel32Lib = koffi.load("kernel32.dll");

  const NativeRectType = koffi.struct(RECT_TYPE_NAME, {
    left: "long",
    top: "long",
    right: "long",
    bottom: "long",
  });
  const NativeWindowPlacementType = koffi.struct(WINDOW_PLACEMENT_TYPE_NAME, {
    length: "uint32",
    flags: "uint32",
    showCmd: "uint32",
    minX: "int32",
    minY: "int32",
    maxX: "int32",
    maxY: "int32",
    left: "int32",
    top: "int32",
    right: "int32",
    bottom: "int32",
  });
  const NativeFileTimeType = koffi.struct(FILE_TIME_TYPE_NAME, {
    low: "uint32",
    high: "uint32",
  });
  const EnumWindowsProc = koffi.proto(
    `bool __stdcall ${ENUM_WINDOWS_CALLBACK_NAME}(void *hwnd, long lParam)`,
  );
  const EnumChildWindowsProc = koffi.proto(
    `bool __stdcall ${ENUM_CHILD_WINDOWS_CALLBACK_NAME}(void *hwnd, long lParam)`,
  );

  const getForegroundWindow = user32Lib.func(
    "void * __stdcall GetForegroundWindow()",
  ) as () => unknown;
  const getWindowThreadProcessId = user32Lib.func(
    "uint32 __stdcall GetWindowThreadProcessId(void *hWnd, _Out_ uint32 *lpdwProcessId)",
  ) as (hwnd: unknown, processId: [number]) => number;
  const isWindowVisible = user32Lib.func("bool __stdcall IsWindowVisible(void *hWnd)") as (
    hwnd: unknown,
  ) => boolean;
  const isIconic = user32Lib.func("bool __stdcall IsIconic(void *hWnd)") as (
    hwnd: unknown,
  ) => boolean;
  const getWindowTextLengthW = user32Lib.func("int __stdcall GetWindowTextLengthW(void *hWnd)") as (
    hwnd: unknown,
  ) => number;
  const getWindowTextW = user32Lib.func(
    "int __stdcall GetWindowTextW(void *hWnd, void *lpString, int nMaxCount)",
  ) as (hwnd: unknown, buffer: Buffer, maxCount: number) => number;
  const getWindowRect = user32Lib.func(
    "bool __stdcall GetWindowRect(void *hWnd, _Out_ AnswraDesktopRECT *lpRect)",
  ) as (hwnd: unknown, rect: NativeRect) => boolean;
  const getWindowPlacement = user32Lib.func(
    "bool __stdcall GetWindowPlacement(void *hWnd, _Inout_ AnswraDesktopWINDOWPLACEMENT *lppwndpl)",
  ) as (hwnd: unknown, placement: NativeWindowPlacement) => boolean;
  const getWindowLongW = user32Lib.func(
    "long __stdcall GetWindowLongW(void *hWnd, int nIndex)",
  ) as (hwnd: unknown, index: number) => number;
  const getClassNameW = user32Lib.func(
    "int __stdcall GetClassNameW(void *hWnd, void *lpClassName, int nMaxCount)",
  ) as (hwnd: unknown, buffer: Buffer, maxCount: number) => number;
  const enumWindows = user32Lib.func(
    "bool __stdcall EnumWindows(AnswraDesktopEnumWindowsProc *lpEnumFunc, long lParam)",
  ) as (callback: (hwnd: unknown, lParam: number) => boolean, lParam: number) => boolean;
  const enumChildWindows = user32Lib.func(
    "bool __stdcall EnumChildWindows(void *hWndParent, AnswraDesktopEnumChildWindowsProc *lpEnumFunc, long lParam)",
  ) as (
    parent: unknown,
    callback: (hwnd: unknown, lParam: number) => boolean,
    lParam: number,
  ) => boolean;
  const getSystemMetrics = user32Lib.func("int __stdcall GetSystemMetrics(int nIndex)") as (
    index: number,
  ) => number;
  const setWindowsHookExW = user32Lib.func(
    "void * __stdcall SetWindowsHookExW(int idHook, void *lpfn, void *hmod, uint32 dwThreadId)",
  ) as (hookType: number, callback: bigint, module: unknown, threadId: number) => unknown;
  const callNextHookEx = user32Lib.func(
    "intptr_t __stdcall CallNextHookEx(void *hhk, int nCode, uintptr_t wParam, intptr_t lParam)",
  ) as (hook: unknown, code: number, message: bigint, data: bigint) => bigint;
  const unhookWindowsHookEx = user32Lib.func("bool __stdcall UnhookWindowsHookEx(void *hhk)") as (
    hook: unknown,
  ) => boolean;
  const sendInput = user32Lib.func(
    "uint32 __stdcall SendInput(uint32 cInputs, void *pInputs, int cbSize)",
  ) as (count: number, inputs: Buffer, size: number) => number;

  const getWindowAttributeRect = dwmapiLib.func(
    "int __stdcall DwmGetWindowAttribute(void *hwnd, uint32 dwAttribute, _Out_ AnswraDesktopRECT *pvAttribute, uint32 cbAttribute)",
  ) as (hwnd: unknown, attribute: number, rect: NativeRect) => number;
  const getWindowAttributeInt = dwmapiLib.func(
    "int __stdcall DwmGetWindowAttribute(void *hwnd, uint32 dwAttribute, _Out_ int *pvAttribute, uint32 cbAttribute)",
  ) as (hwnd: unknown, attribute: number, value: [number]) => number;

  const openProcess = kernel32Lib.func(
    "void * __stdcall OpenProcess(uint32 dwDesiredAccess, bool bInheritHandle, uint32 dwProcessId)",
  ) as (access: number, inherit: boolean, processId: number) => unknown;
  const queryFullProcessImageNameW = kernel32Lib.func(
    "bool __stdcall QueryFullProcessImageNameW(void *hProcess, uint32 dwFlags, void *lpExeName, _Inout_ uint32 *lpdwSize)",
  ) as (handle: unknown, flags: number, buffer: Buffer, size: [number]) => boolean;
  const getProcessTimes = kernel32Lib.func(
    "bool __stdcall GetProcessTimes(void *hProcess, _Out_ AnswraDesktopFILETIME *lpCreationTime, _Out_ AnswraDesktopFILETIME *lpExitTime, _Out_ AnswraDesktopFILETIME *lpKernelTime, _Out_ AnswraDesktopFILETIME *lpUserTime)",
  ) as (
    handle: unknown,
    creationTime: NativeFileTime,
    exitTime: NativeFileTime,
    kernelTime: NativeFileTime,
    userTime: NativeFileTime,
  ) => boolean;
  const closeHandle = kernel32Lib.func("bool __stdcall CloseHandle(void *hObject)") as (
    handle: unknown,
  ) => boolean;

  // Koffi 需要保留类型对象与回调原型引用，避免被 GC 回收后原生调用失效。
  void NativeRectType;
  void NativeWindowPlacementType;
  void NativeFileTimeType;
  void EnumWindowsProc;
  void EnumChildWindowsProc;

  return {
    user32: {
      getForegroundWindow,
      getWindowThreadProcessId,
      isWindowVisible,
      isIconic,
      getWindowTextLengthW,
      getWindowTextW,
      getWindowRect,
      getWindowPlacement,
      getWindowLongW,
      getClassNameW,
      enumWindows,
      enumChildWindows,
      getSystemMetrics,
      setWindowsHookExW,
      callNextHookEx,
      unhookWindowsHookEx,
      sendInput,
    },
    dwmapi: {
      getWindowAttributeRect,
      getWindowAttributeInt,
    },
    kernel32: {
      openProcess,
      queryFullProcessImageNameW,
      getProcessTimes,
      closeHandle,
    },
  };
}

/** 把原生句柄/指针归一成内部十进制 id；空句柄返回 null。 */
export function nativeHandleId(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return value === 0n ? null : value.toString();
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value === 0) return null;
    return Math.trunc(value).toString();
  }
  const text = String(value).trim();
  if (text === "" || text === "0" || text === "0n") return null;
  return text;
}
