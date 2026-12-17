/**
 * 观察策略纯函数：帧指纹与连续稳定帧判定独立于捕获、服务流程和平台实现，便于跨平台单测。
 * 不直接调用 Electron/Win32，不保存截图字节，不承载实时观察框架。
 */
import { createHash } from "node:crypto";

export interface FrameStabilityState {
  readonly previousFingerprint: string | undefined;
  readonly matchingFrames: number;
}

export function initialFrameStability(): FrameStabilityState {
  return { previousFingerprint: undefined, matchingFrames: 0 };
}

/** 计算截图帧指纹（base64 载荷的 SHA-256 十六进制摘要）。 */
export function frameFingerprint(base64: string): string {
  return createHash("sha256").update(base64).digest("hex");
}

/** 推进连续稳定帧计数：只有与上一帧指纹相同才累加，否则重新从 1 开始。 */
export function advanceFrameStability(
  state: FrameStabilityState,
  currentFingerprint: string,
): FrameStabilityState {
  if (state.previousFingerprint === currentFingerprint) {
    return { previousFingerprint: currentFingerprint, matchingFrames: state.matchingFrames + 1 };
  }
  return { previousFingerprint: currentFingerprint, matchingFrames: 1 };
}

/** 连续稳定帧数达到所需阈值即可结束等待；阈值至少为 1。 */
export function isFrameSequenceStable(
  state: FrameStabilityState,
  requiredStableFrames: number,
): boolean {
  return state.matchingFrames >= Math.max(1, Math.trunc(requiredStableFrames));
}
