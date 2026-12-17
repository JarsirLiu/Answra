/**
 * desktop main 内部的操作系统原语端口：只描述窗口/显示器/捕获/输入/启动的物理事实。
 * `computerService` 负责串行队列、取消、坐标映射、稳定等待与观察组装；
 * 输入原语只按屏幕坐标或当前键盘焦点注入，不接收窗口目标。
 * 平台适配器不感知工具、审批、模型文案或跨进程 DTO。原生句柄只留在适配器内部，
 * 这里的 `nativeId` 也是适配器内部字符串，不会直接跨进程发送。
 */
import type {
  ComputerClickButton,
  ComputerExecuteErrorCode,
  ComputerModifier,
  ComputerWindowBounds,
} from "@answra/shared/schema";

export interface PlatformDisplay {
  readonly nativeId: string;
  readonly isPrimary: boolean;
  /** 虚拟桌面中的物理屏幕像素边界。 */
  readonly bounds: ComputerWindowBounds;
  readonly scaleFactor: number;
}

export interface PlatformWindow {
  readonly nativeId: string;
  readonly processId: number | null;
  /** Windows 进程 creation time（FILETIME 十进制字符串）；读不到时为 null，只用于窗口列表稳定 id。 */
  readonly processCreationTime: string | null;
  readonly isOwnProcess: boolean;
  readonly title: string;
  readonly processName: string | null;
  readonly bounds: ComputerWindowBounds;
}

export interface PhysicalPoint {
  readonly x: number;
  readonly y: number;
}

export interface PlatformCapture {
  readonly base64: string;
  readonly mediaType: "image/jpeg";
  readonly width: number;
  readonly height: number;
}

export interface PlatformCaptureOptions {
  readonly maxEdge: number;
  readonly quality: number;
  /** 可选裁剪矩形：相对捕获显示器左上角的物理像素范围，用于局部观察。 */
  readonly region?: PlatformCaptureRegion;
  readonly signal?: AbortSignal;
}

export interface PlatformCaptureRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PlatformLaunchResult {
  readonly processId: number | null;
}

export interface PlatformClickOptions {
  readonly button: ComputerClickButton;
  readonly count: 1 | 2;
}

export interface PlatformScrollOptions {
  /** 省略时在指针当前位置滚动，不移动指针。 */
  readonly point?: PhysicalPoint;
  /**
   * 共享语义：每 120 为一格（WHEEL_DELTA），正 deltaX 向右、正 deltaY 向下。
   * 平台层负责换算成各 OS 的符号/单位。
   */
  readonly deltaX?: number;
  readonly deltaY: number;
  /** 滚轮事件期间按住的修饰键（如 ctrl+滚轮缩放、shift+滚轮横向滚动）。 */
  readonly modifiers?: readonly ComputerModifier[];
}

export interface PlatformTypeTextOptions {
  /** 长文本逐字符输入期间用于取消；取消后不再注入后续字符。 */
  readonly signal?: AbortSignal;
}

export interface ComputerPlatformAdapter {
  listDisplays(): readonly PlatformDisplay[];
  getForegroundWindow(): PlatformWindow | null;
  listWindows(): readonly PlatformWindow[];
  captureDisplay(
    display: PlatformDisplay,
    options: PlatformCaptureOptions,
  ): Promise<PlatformCapture>;
  /** 鼠标/滚轮原语直接注入到虚拟桌面物理坐标；不检查或改变窗口前台归属。 */
  movePointer(point: PhysicalPoint): void;
  click(point: PhysicalPoint, options: PlatformClickOptions): void;
  scroll(options: PlatformScrollOptions): void;
  /** 键盘原语发送给操作系统当前键盘焦点，不检查、不激活也不限制任何窗口。 */
  typeText(text: string, options?: PlatformTypeTextOptions): Promise<void>;
  pressKeyChord(keys: readonly string[]): void;
  /** 释放平台层仍按住的合成按键/鼠标按钮；幂等。 */
  releaseInputs(): void;
  launchApp(target: string, args?: readonly string[]): Promise<PlatformLaunchResult>;
}

/** 平台原语抛出的可归一化失败；未知异常由 service 按上下文归为 action/capture/launch-failed。 */
export class ComputerPlatformError extends Error {
  constructor(
    readonly code: ComputerExecuteErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ComputerPlatformError";
  }
}

export function isComputerPlatformError(error: unknown): error is ComputerPlatformError {
  return error instanceof ComputerPlatformError;
}
