/** Windows 用户接管监听：只报告真实鼠标/键盘输入，不吞事件，也不读取输入内容。 */
import koffi, { type TypeObject } from "koffi";
import { getWin32Bindings } from "./nativeBridge";

const WH_KEYBOARD_LL = 13;
const WH_MOUSE_LL = 14;
const HC_ACTION = 0;
const WM_KEYDOWN = 0x0100n;
const WM_SYSKEYDOWN = 0x0104n;
const WM_MOUSEMOVE = 0x0200n;
const WM_LBUTTONDOWN = 0x0201n;
const WM_RBUTTONDOWN = 0x0204n;
const WM_MBUTTONDOWN = 0x0207n;
const WM_MOUSEWHEEL = 0x020an;
const WM_XBUTTONDOWN = 0x020bn;
const WM_MOUSEHWHEEL = 0x020en;
const LLMHF_INJECTED = 0x00000001;
const LLKHF_INJECTED = 0x00000010;

const POINT_TYPE_NAME = "AnswraComputerGuidePoint";
const MOUSE_HOOK_TYPE_NAME = "AnswraComputerGuideMouseHookData";
const KEYBOARD_HOOK_TYPE_NAME = "AnswraComputerGuideKeyboardHookData";
const mouseHookDataType = koffi.struct(MOUSE_HOOK_TYPE_NAME, {
  point: koffi.struct(POINT_TYPE_NAME, { x: "long", y: "long" }),
  mouseData: "uint32",
  flags: "uint32",
  time: "uint32",
  extraInfo: "uintptr_t",
});
const keyboardHookDataType = koffi.struct(KEYBOARD_HOOK_TYPE_NAME, {
  virtualKey: "uint32",
  scanCode: "uint32",
  flags: "uint32",
  time: "uint32",
  extraInfo: "uintptr_t",
});
const mouseHookPrototype = koffi.proto(
  "intptr_t __stdcall AnswraComputerGuideMouseHook(int code, uintptr_t message, intptr_t data)",
);
const keyboardHookPrototype = koffi.proto(
  "intptr_t __stdcall AnswraComputerGuideKeyboardHook(int code, uintptr_t message, intptr_t data)",
);

export interface WindowsUserActivityMonitor {
  readonly active: boolean;
  /** Returns false if a native hook could not be removed, keeping its callback alive. */
  dispose(): boolean;
}

export interface WindowsUserActivityHookAdapter {
  listenMouse(listener: (message: bigint, flags: number) => void): () => boolean;
  listenKeyboard(listener: (message: bigint, flags: number) => void): () => boolean;
}

export interface WindowsUserActivityMonitorOptions {
  readonly hooks?: WindowsUserActivityHookAdapter;
  readonly enqueue?: (callback: () => void) => void;
}

/** 安装仅在标注显示期间存活的 mouse/keyboard hook。 */
export function createWindowsUserActivityMonitor(
  onUserActivity: () => void,
  options: WindowsUserActivityMonitorOptions = {},
): WindowsUserActivityMonitor {
  const hooks = options.hooks ?? createNativeUserActivityHooks();
  const enqueue = options.enqueue ?? setImmediate;
  let active = true;
  let activityQueued = false;

  const notifyActivity = (): void => {
    if (!active || activityQueued) return;
    activityQueued = true;
    enqueue(() => {
      activityQueued = false;
      if (!active) return;
      try {
        onUserActivity();
      } catch (error) {
        console.error("[computer-overlay] user activity handler failed", error);
      }
    });
  };

  const disposeMouse = hooks.listenMouse((message, flags) => {
    if (isUserMouseActivity(message, flags)) notifyActivity();
  });
  let disposeKeyboard: (() => boolean) | undefined;
  try {
    disposeKeyboard = hooks.listenKeyboard((message, flags) => {
      if (isUserKeyDown(message, flags)) notifyActivity();
    });
  } catch (error) {
    const mouseRemoved = disposeMouse();
    if (!mouseRemoved) {
      console.error("[computer-overlay] mouse hook remained installed after keyboard-hook failure");
    }
    throw error;
  }

  let disposed = false;
  return {
    get active() {
      return active;
    },
    dispose: () => {
      if (disposed) return true;
      active = false;
      const keyboardRemoved = attemptCleanup(disposeKeyboard);
      const mouseRemoved = attemptCleanup(disposeMouse);
      disposed = keyboardRemoved && mouseRemoved;
      return disposed;
    },
  };
}

function attemptCleanup(dispose: (() => boolean) | undefined): boolean {
  if (!dispose) return true;
  try {
    return dispose();
  } catch (error) {
    console.error("[computer-overlay] user activity hook cleanup failed", error);
    return false;
  }
}

export function isUserMouseActivity(message: bigint, flags: number): boolean {
  if ((flags & LLMHF_INJECTED) !== 0) return false;
  return (
    message === WM_MOUSEMOVE ||
    message === WM_LBUTTONDOWN ||
    message === WM_RBUTTONDOWN ||
    message === WM_MBUTTONDOWN ||
    message === WM_XBUTTONDOWN ||
    message === WM_MOUSEWHEEL ||
    message === WM_MOUSEHWHEEL
  );
}

export function isUserKeyDown(message: bigint, flags: number): boolean {
  if ((flags & LLKHF_INJECTED) !== 0) return false;
  return message === WM_KEYDOWN || message === WM_SYSKEYDOWN;
}

function createNativeUserActivityHooks(): WindowsUserActivityHookAdapter {
  const user32 = getWin32Bindings().user32;
  return {
    listenMouse: (listener) =>
      installNativeHook({
        hookType: WH_MOUSE_LL,
        prototype: mouseHookPrototype,
        user32,
        decodeFlags: (pointer) => koffi.decode(pointer, mouseHookDataType).flags,
        listener,
      }),
    listenKeyboard: (listener) =>
      installNativeHook({
        hookType: WH_KEYBOARD_LL,
        prototype: keyboardHookPrototype,
        user32,
        decodeFlags: (pointer) => koffi.decode(pointer, keyboardHookDataType).flags,
        listener,
      }),
  };
}

function installNativeHook(input: {
  readonly hookType: number;
  readonly prototype: TypeObject;
  readonly user32: ReturnType<typeof getWin32Bindings>["user32"];
  readonly decodeFlags: (pointer: bigint) => number;
  readonly listener: (message: bigint, flags: number) => void;
}): () => boolean {
  let hook: unknown;
  // SetWindowsHookExW stores this callback after the current call returns. Koffi
  // therefore needs a registered callback pointer, rather than the bare proto
  // object used for an inline callback argument.
  const callback = koffi.register((code: number, message: bigint, pointer: bigint) => {
    if (code === HC_ACTION) {
      try {
        input.listener(message, input.decodeFlags(pointer));
      } catch (error) {
        console.error("[computer-overlay] native input-hook callback failed", error);
      }
    }
    return callNext(input.user32.callNextHookEx, hook, code, message, pointer);
  }, koffi.pointer(input.prototype));

  try {
    hook = input.user32.setWindowsHookExW(input.hookType, callback, null, 0);
  } catch (error) {
    koffi.unregister(callback);
    throw error;
  }
  if (isNullHandle(hook)) {
    koffi.unregister(callback);
    throw new Error(`Windows hook ${input.hookType} could not be installed`);
  }

  let callbackRegistered = true;
  let hookInstalled = true;
  return () => {
    if (!hookInstalled) return true;
    try {
      if (!input.user32.unhookWindowsHookEx(hook)) return false;
      hookInstalled = false;
      if (callbackRegistered) koffi.unregister(callback);
      callbackRegistered = false;
      return true;
    } catch (error) {
      console.error("[computer-overlay] native input-hook cleanup failed", error);
      return false;
    }
  };
}

function callNext(
  next: (hook: unknown, code: number, message: bigint, pointer: bigint) => bigint,
  hook: unknown,
  code: number,
  message: bigint,
  pointer: bigint,
): bigint {
  try {
    return next(hook, code, message, pointer);
  } catch (error) {
    console.error("[computer-overlay] could not chain native input hook", error);
    // Zero tells Windows to continue dispatching the user's input.
    return 0n;
  }
}

function isNullHandle(handle: unknown): boolean {
  return handle === null || handle === undefined || handle === 0n || handle === 0;
}
