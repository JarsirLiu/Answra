/**
 * desktop main 内部的操作系统原语端口：只描述显示器/捕获/输入/启动的物理事实。
 * `computerService` 负责串行队列、取消、坐标映射、稳定等待与观察组装；
 * 输入原语只发送屏幕坐标与系统键盘事件。
 * 平台适配器不感知工具、审批、模型文案或跨进程 DTO。原生句柄只留在适配器内部，
 * 这里的 `nativeId` 也是适配器内部字符串，不会直接跨进程发送。
 */
import type {
  ComputerClickButton,
  ComputerExecuteErrorCode,
  ComputerModifier,
  ComputerScreenBounds,
} from "@answra/shared/schema";

export interface PlatformDisplay {
  readonly nativeId: string;
  readonly isPrimary: boolean;
  /** 虚拟桌面中的物理屏幕像素边界。 */
  readonly bounds: ComputerScreenBounds;
  readonly scaleFactor: number;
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
  captureDisplay(
    display: PlatformDisplay,
    options: PlatformCaptureOptions,
  ): Promise<PlatformCapture>;
  /** 鼠标/滚轮原语直接注入到虚拟桌面物理坐标。 */
  movePointer(point: PhysicalPoint): void;
  click(point: PhysicalPoint, options: PlatformClickOptions): void;
  scroll(options: PlatformScrollOptions): void;
  /** 键盘原语直接发送操作系统键盘事件。 */
  typeText(text: string, options?: PlatformTypeTextOptions): Promise<void>;
  pressKeyChord(keys: readonly string[]): void;
  /** 释放平台层仍按住的合成按键/鼠标按钮；幂等。 */
  releaseInputs(): void;
  launchApp(target: string, args?: readonly string[]): Promise<void>;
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
