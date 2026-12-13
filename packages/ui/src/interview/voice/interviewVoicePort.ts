/**
 * 面试领域到中立采集端口的适配器：只做协议映射。
 *
 * 会话 ID 与角色在这里静态绑定，采集宿主本身不感知 interview；换一个领域只需要
 * 另一份端口实现，不需要复制采集、重采样或回声链路。
 */
import type { DesktopBridge, InterviewChatRole } from "@answra/shared";
import type { VoiceCapturePort } from "../../voice/contracts";

/**
 * 宿主缺少任一必需能力时返回 undefined：采集宿主据此给出「当前版本不支持语音输入」，
 * 而不是在点击麦克风后才半途失败。
 */
export function createInterviewVoicePort(
  platform: DesktopBridge | undefined,
  conversationId: string,
  role?: InterviewChatRole,
): VoiceCapturePort | undefined {
  const {
    startInterview,
    markInterviewCaptureReady,
    failInterviewCapture,
    stopInterview,
    sendInterviewPcmFrame,
  } = platform ?? {};
  if (
    !platform ||
    !startInterview ||
    !markInterviewCaptureReady ||
    !failInterviewCapture ||
    !stopInterview ||
    !sendInterviewPcmFrame
  )
    return undefined;

  return {
    // 制作分身没有角色，不额外传 undefined；面试子模式显式携带角色。
    start: () =>
      role === undefined ? startInterview(conversationId) : startInterview(conversationId, role),
    markReady: (sessionId) => markInterviewCaptureReady(sessionId),
    failCapture: (sessionId) => failInterviewCapture(sessionId),
    stopSession: (sessionId) => stopInterview(sessionId),
    sendFrame: (frame) => sendInterviewPcmFrame(frame),
    reportSignal: (signal) => platform.reportInterviewInputSignal?.(signal),
    onCredit: (listener) => platform.onInterviewAudioCredit?.(listener),
  };
}
