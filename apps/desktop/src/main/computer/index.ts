/**
 * desktop main 桌面操控组合入口：按当前平台组装平台适配器与平台无关执行服务。
 * 是否把 service 注入 AgentWorkerProcess 由桌面组合根（Profile 与平台）决定；
 * 本模块不读配置，也不直接接 IPC。
 */

import type { ComputerCommandExecutor } from "./computerService";
import { ComputerService, type ComputerServiceOptions } from "./computerService";
import { UnsupportedComputerPlatformAdapter } from "./platform/unsupportedAdapter";
import { createWindowsComputerAdapter } from "./platform/windows/windowsComputerAdapter";

export type { ComputerCommandExecutor, ComputerServiceOptions };
export { ComputerService };

export function createComputerService(
  options: ComputerServiceOptions = {},
): ComputerCommandExecutor {
  const adapter =
    process.platform === "win32"
      ? createWindowsComputerAdapter()
      : new UnsupportedComputerPlatformAdapter(process.platform);
  return new ComputerService(adapter, options);
}
