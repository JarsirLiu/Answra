/**
 * Windows 受控应用启动原语：不拼 shell 命令行，直接以参数数组启动目标进程并返回 pid。
 * 参数长度/数量边界与共享 schema 一致；路径形态的目标会先校验存在且是文件。
 */
import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import {
  COMPUTER_LAUNCH_ARG_MAX_CHARS,
  COMPUTER_LAUNCH_ARGS_MAX_COUNT,
  COMPUTER_LAUNCH_TARGET_MAX_CHARS,
} from "@answra/shared/schema";
import {
  ComputerPlatformError,
  type PlatformLaunchResult,
} from "../../ports/computerPlatformAdapter";

export interface LaunchRequestValidation {
  readonly target: string;
  readonly args: readonly string[];
}

/** 纯校验：只接受非空、无控制字符且有界的启动目标与参数数组。 */
export function validateLaunchRequest(
  target: string,
  args?: readonly string[],
): LaunchRequestValidation {
  const trimmedTarget = target.trim();
  if (trimmedTarget.length === 0) {
    throw new ComputerPlatformError("launch-failed", "启动目标不能为空");
  }
  if (trimmedTarget.length > COMPUTER_LAUNCH_TARGET_MAX_CHARS) {
    throw new ComputerPlatformError("launch-failed", "启动目标过长");
  }
  if (/[\0\r\n]/.test(trimmedTarget)) {
    throw new ComputerPlatformError("launch-failed", "启动目标包含非法控制字符");
  }
  const list = args === undefined ? [] : [...args];
  if (list.length > COMPUTER_LAUNCH_ARGS_MAX_COUNT) {
    throw new ComputerPlatformError("launch-failed", "启动参数数量超出上限");
  }
  for (const arg of list) {
    if (typeof arg !== "string") {
      throw new ComputerPlatformError("launch-failed", "启动参数必须是字符串");
    }
    if (arg.length > COMPUTER_LAUNCH_ARG_MAX_CHARS) {
      throw new ComputerPlatformError("launch-failed", "单个启动参数过长");
    }
    if (/[\0\r\n]/.test(arg)) {
      throw new ComputerPlatformError("launch-failed", "启动参数包含非法控制字符");
    }
  }
  return { target: trimmedTarget, args: list };
}

/** 看起来像文件路径的目标必须先确实是可执行文件/文件，避免把拼错的路径静默交给 shell 解析。 */
export function isPathLikeTarget(target: string): boolean {
  return /[\\/]/.test(target) || /^[A-Za-z]:/.test(target);
}

export function resolveLaunchTarget(target: string): string {
  if (!isPathLikeTarget(target)) return target;
  const resolved = path.resolve(target);
  if (!existsSync(resolved)) {
    throw new ComputerPlatformError("launch-failed", `启动目标不存在：${target}`);
  }
  try {
    if (!statSync(resolved).isFile()) {
      throw new ComputerPlatformError("launch-failed", `启动目标不是文件：${target}`);
    }
  } catch (error) {
    if (error instanceof ComputerPlatformError) throw error;
    throw new ComputerPlatformError("launch-failed", `无法访问启动目标：${target}`);
  }
  return resolved;
}

export function launchApp(
  rawTarget: string,
  rawArgs?: readonly string[],
): Promise<PlatformLaunchResult> {
  let request: LaunchRequestValidation;
  try {
    request = validateLaunchRequest(rawTarget, rawArgs);
  } catch (error) {
    return Promise.reject(error);
  }
  const target = resolveLaunchTarget(request.target);

  return new Promise<PlatformLaunchResult>((resolve, reject) => {
    let settled = false;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(target, [...request.args], {
        detached: true,
        shell: false,
        stdio: "ignore",
        windowsHide: false,
      });
    } catch (error) {
      reject(
        new ComputerPlatformError(
          "launch-failed",
          `启动应用失败：${error instanceof Error ? error.message : String(error)}`,
        ),
      );
      return;
    }

    child.once("spawn", () => {
      if (settled) return;
      settled = true;
      const processId = typeof child.pid === "number" ? child.pid : null;
      try {
        child.unref();
      } catch {
        // 独立子进程已启动，unref 失败不影响启动结果。
      }
      resolve({ processId });
    });
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      reject(new ComputerPlatformError("launch-failed", `启动应用失败：${error.message}`));
    });
  });
}
