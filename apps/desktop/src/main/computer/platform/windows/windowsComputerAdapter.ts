/**
 * Windows 薄适配器：只把端口方法转给窗口查询、屏幕捕获、输入注入与启动原语。
 * 不持有队列、不做坐标映射、不格式化模型文本、不判断审批。
 */
import type {
  ComputerPlatformAdapter,
  PhysicalPoint,
  PlatformCapture,
  PlatformCaptureOptions,
  PlatformClickOptions,
  PlatformDisplay,
  PlatformLaunchResult,
  PlatformScrollOptions,
  PlatformTypeTextOptions,
  PlatformWindow,
} from "../../ports/computerPlatformAdapter";
import { launchApp } from "./appLauncher";
import { createWindowsInputInjector } from "./inputInjection";
import { captureDisplay, listPlatformDisplays } from "./screenCapture";
import { enumerateVisibleWindows, queryForegroundWindow } from "./windowQuery";

export function createWindowsComputerAdapter(): ComputerPlatformAdapter {
  const input = createWindowsInputInjector();
  return {
    listDisplays: (): readonly PlatformDisplay[] => listPlatformDisplays(),
    getForegroundWindow: (): PlatformWindow | null => queryForegroundWindow(),
    listWindows: (): readonly PlatformWindow[] => enumerateVisibleWindows(),
    captureDisplay: (
      display: PlatformDisplay,
      options: PlatformCaptureOptions,
    ): Promise<PlatformCapture> => captureDisplay(display, options),
    movePointer: (point: PhysicalPoint): void => input.movePointer(point),
    click: (point: PhysicalPoint, options: PlatformClickOptions): void =>
      input.click(point, options),
    scroll: (options: PlatformScrollOptions): void => input.scroll(options),
    typeText: (text: string, options?: PlatformTypeTextOptions): Promise<void> =>
      input.typeText(text, options),
    pressKeyChord: (keys: readonly string[]): void => input.pressKeyChord(keys),
    releaseInputs: (): void => input.releaseInputs(),
    launchApp: (target: string, args?: readonly string[]): Promise<PlatformLaunchResult> =>
      launchApp(target, args),
  };
}
