import {
  type ComputerPlatformAdapter,
  ComputerPlatformError,
  type PhysicalPoint,
  type PlatformCapture,
  type PlatformCaptureOptions,
  type PlatformClickOptions,
  type PlatformDisplay,
  type PlatformLaunchResult,
  type PlatformScrollOptions,
  type PlatformTypeTextOptions,
  type PlatformWindow,
} from "../ports/computerPlatformAdapter";

/** 非 Windows 平台的显式降级：全部原语返回 unsupported-platform，不静默假装成功。 */
export class UnsupportedComputerPlatformAdapter implements ComputerPlatformAdapter {
  constructor(private readonly platform: NodeJS.Platform = process.platform) {}

  private error(): ComputerPlatformError {
    return new ComputerPlatformError(
      "unsupported-platform",
      `桌面操控当前仅支持 Windows（当前平台：${this.platform}）`,
    );
  }

  listDisplays(): readonly PlatformDisplay[] {
    throw this.error();
  }

  getForegroundWindow(): PlatformWindow | null {
    throw this.error();
  }

  listWindows(): readonly PlatformWindow[] {
    throw this.error();
  }

  captureDisplay(
    _display: PlatformDisplay,
    _options: PlatformCaptureOptions,
  ): Promise<PlatformCapture> {
    return Promise.reject(this.error());
  }

  movePointer(_point: PhysicalPoint): void {
    throw this.error();
  }

  click(_point: PhysicalPoint, _options: PlatformClickOptions): void {
    throw this.error();
  }

  scroll(_options: PlatformScrollOptions): void {
    throw this.error();
  }

  typeText(_text: string, _options?: PlatformTypeTextOptions): Promise<void> {
    return Promise.reject(this.error());
  }

  pressKeyChord(_keys: readonly string[]): void {
    throw this.error();
  }

  releaseInputs(): void {
    // 非 Windows 平台没有任何输入被注入，释放是显式幂等空操作。
  }

  launchApp(_target: string, _args?: readonly string[]): Promise<PlatformLaunchResult> {
    return Promise.reject(this.error());
  }
}
