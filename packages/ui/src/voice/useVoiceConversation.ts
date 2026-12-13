/**
 * 语音对话宿主：把采集与朗读拼成一个对外快照。
 *
 * 采集事实（是否在采、电平）来自 `useVoiceCapture`；播放只是把主进程推送的音频帧
 * 串行放出来，并接到同一条参考总线上，让回声门控仍然逐窗对齐。
 * 这里不判断会话归属、不决定何时打断：那些由持有者按绑定关系决定。
 */
import { useCallback, useMemo, useRef } from "react";
import {
  type CreatePlayableAudio,
  createReferenceOutput,
  type TtsPlaybackSource,
  useTtsPlayback,
} from "../tts/useTtsPlayback";
import type { VoiceCapturePort } from "./contracts";
import { useVoiceCapture, type VoiceCaptureHandle } from "./useVoiceCapture";

export interface VoiceConversationOptions {
  /** 采集端口；缺省表示当前宿主不支持语音输入。 */
  capture: VoiceCapturePort | undefined;
  /** 宿主允许在途的未发送帧上限。 */
  creditWindow: number;
  /** 朗读帧来源；缺省时只有采集，没有播放。 */
  tts: TtsPlaybackSource | undefined;
  /** 本段语音会话的会话 ID：自动朗读与停止只对该会话生效。 */
  scope: string;
  /** 主进程停止合成；本地播放由本 hook 先同步停，不能等 IPC 回包。 */
  stopTts?: ((conversationId: string) => void) | undefined;
  /** 测试注入的播放元素工厂。 */
  createAudio?: CreatePlayableAudio;
}

export interface VoiceConversationHandle {
  /** 采集与电平的唯一事实来源；所有投影面都读这里，不各自建 AudioContext。 */
  capture: VoiceCaptureHandle;
  /** 朗读失败文案；null 表示没有失败。 */
  ttsFailure: string | undefined;
  dismissTtsFailure: () => void;
  /** 打断朗读：先同步停本地播放，再通知主进程停合成。 */
  stopSpeech: (conversationId: string) => void;
}

export function useVoiceConversation(options: VoiceConversationOptions): VoiceConversationHandle {
  const capture = useVoiceCapture(options.capture, { creditWindow: options.creditWindow });
  // 参考总线随采集启停出现/消失；只在总线本身变化时重建输出适配。
  const attachOutput = useMemo(() => createReferenceOutput(capture.reference), [capture.reference]);
  const {
    failure,
    dismissFailure,
    stop: stopPlayback,
  } = useTtsPlayback(options.tts, options.createAudio, attachOutput, options.scope);

  const stopTtsRef = useRef(options.stopTts);
  stopTtsRef.current = options.stopTts;

  const stopSpeech = useCallback(
    (conversationId: string) => {
      stopPlayback();
      stopTtsRef.current?.(conversationId);
    },
    [stopPlayback],
  );

  return {
    capture,
    ttsFailure: failure,
    dismissTtsFailure: dismissFailure,
    stopSpeech,
  };
}
