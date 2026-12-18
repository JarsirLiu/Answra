/** Windows computer input and activity-hook bindings. No window discovery or targeting APIs live here. */
import koffi from "koffi";

export interface Win32Bindings {
  readonly user32: {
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
}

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

  return {
    user32: {
      getSystemMetrics,
      setWindowsHookExW,
      callNextHookEx,
      unhookWindowsHookEx,
      sendInput,
    },
  };
}
