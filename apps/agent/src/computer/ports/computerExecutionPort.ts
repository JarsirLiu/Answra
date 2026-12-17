/**
 * 平台无关的桌面操控执行端口：工具语义在 Agent 进程，宿主的平台适配器只接受
 * 共享 schema 冻结的命令并返回动作完成后的观察与时间。不暴露窗口句柄或原生细节。
 */
import type { ComputerExecuteCommand, ComputerExecuteResult } from "@answra/shared/schema";

export interface ComputerExecutionOptions {
  readonly signal?: AbortSignal;
}

export interface ComputerExecutionPort {
  /** 执行一条桌面命令。成功返回完成截图与时间；失败返回结构化错误，不重试有副作用的动作。 */
  execute(
    command: ComputerExecuteCommand,
    options?: ComputerExecutionOptions,
  ): Promise<ComputerExecuteResult>;
}
