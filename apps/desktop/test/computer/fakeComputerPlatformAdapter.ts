import type { ComputerClickButton, ComputerExecuteCommand } from "@answra/shared/schema";
import type {
  ComputerPlatformAdapter,
  PhysicalPoint,
  PlatformCapture,
  PlatformCaptureOptions,
  PlatformClickOptions,
  PlatformDisplay,
  PlatformLaunchResult,
  PlatformScrollOptions,
  PlatformWindow,
} from "../../src/main/computer/ports/computerPlatformAdapter";

export interface FakeCaptureCall {
  readonly display: PlatformDisplay;
  readonly options: PlatformCaptureOptions;
}

export interface FakeClickCall {
  readonly point: PhysicalPoint;
  readonly options: PlatformClickOptions;
}

export interface FakeScrollCall {
  readonly options: PlatformScrollOptions;
}

export interface FakePlatformState {
  displays: PlatformDisplay[];
  foreground: PlatformWindow | null;
  windows: PlatformWindow[];
  readonly captureCalls: FakeCaptureCall[];
  readonly moveCalls: Array<{ point: PhysicalPoint }>;
  readonly clickCalls: FakeClickCall[];
  readonly scrollCalls: FakeScrollCall[];
  readonly typeCalls: Array<{ text: string; signal?: AbortSignal }>;
  readonly keyCalls: Array<{ keys: readonly string[] }>;
  readonly launchCalls: Array<{ target: string; args: readonly string[] | undefined }>;
  readonly foregroundCalls: number;
  readonly releaseCalls: number;
  capture: (display: PlatformDisplay, options: PlatformCaptureOptions) => Promise<PlatformCapture>;
  launch: (target: string, args?: readonly string[]) => Promise<PlatformLaunchResult>;
}

export interface FakeComputerPlatformAdapter {
  readonly adapter: ComputerPlatformAdapter;
  readonly state: FakePlatformState;
}

export const CAPTURE_WIDTH = 64;
export const CAPTURE_HEIGHT = 36;

export function jpegCapture(overrides: Partial<PlatformCapture> = {}): PlatformCapture {
  return {
    base64: Buffer.from("frame-default").toString("base64"),
    mediaType: "image/jpeg",
    width: CAPTURE_WIDTH,
    height: CAPTURE_HEIGHT,
    ...overrides,
  };
}

export function platformDisplay(overrides: Partial<PlatformDisplay> = {}): PlatformDisplay {
  return {
    nativeId: "d1",
    isPrimary: true,
    bounds: { x: 0, y: 0, width: 1_000, height: 500 },
    scaleFactor: 1,
    ...overrides,
  };
}

export function platformWindow(overrides: Partial<PlatformWindow> = {}): PlatformWindow {
  return {
    nativeId: "100",
    processId: 42,
    processCreationTime: "133000000000000000",
    isOwnProcess: false,
    title: "Notepad",
    processName: "notepad.exe",
    bounds: { x: 0, y: 0, width: 800, height: 400 },
    ...overrides,
  };
}

export function createFakeComputerPlatformAdapter(
  overrides: Partial<
    Pick<FakePlatformState, "displays" | "foreground" | "windows" | "capture" | "launch">
  > = {},
): FakeComputerPlatformAdapter {
  const state: FakePlatformState = {
    displays: overrides.displays ?? [platformDisplay()],
    foreground: overrides.foreground === undefined ? platformWindow() : overrides.foreground,
    windows: overrides.windows ?? [platformWindow()],
    captureCalls: [],
    moveCalls: [],
    clickCalls: [],
    scrollCalls: [],
    typeCalls: [],
    keyCalls: [],
    launchCalls: [],
    foregroundCalls: 0,
    releaseCalls: 0,
    capture: overrides.capture ?? (async () => jpegCapture()),
    launch: overrides.launch ?? (async () => ({ processId: 77 })),
  };

  const adapter: ComputerPlatformAdapter = {
    listDisplays: () => state.displays,
    getForegroundWindow: () => {
      state.foregroundCalls += 1;
      return state.foreground;
    },
    listWindows: () => state.windows,
    captureDisplay: (display, options) => {
      state.captureCalls.push({ display, options });
      return state.capture(display, options);
    },
    movePointer: (point) => {
      state.moveCalls.push({ point });
    },
    click: (point, options) => {
      state.clickCalls.push({ point, options });
    },
    scroll: (options) => {
      state.scrollCalls.push({ options });
    },
    typeText: async (text, options) => {
      state.typeCalls.push({
        text,
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      });
    },
    pressKeyChord: (keys) => {
      state.keyCalls.push({ keys });
    },
    releaseInputs: () => {
      state.releaseCalls += 1;
    },
    launchApp: (target, args) => {
      state.launchCalls.push({ target, args });
      return state.launch(target, args);
    },
  };

  return { adapter, state };
}

export function clickCommand(
  target: { readonly displayId: string },
  point: { readonly x: number; readonly y: number },
  options: { readonly button?: ComputerClickButton; readonly count?: 1 | 2 } = {},
): Extract<ComputerExecuteCommand, { method: "click" }> {
  return {
    method: "click",
    displayId: target.displayId,
    ...point,
    ...options,
  };
}
