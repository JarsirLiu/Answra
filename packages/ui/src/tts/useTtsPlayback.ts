/**
 * TTS 播放：订阅 main 推送的音频帧，按到达顺序串行播放，按 `messageId + sequence` 去重。
 *
 * 不判断 provider、不解析文本、不持凭证；停止信号一到立即清空队列并释放 Blob URL。
 * `manual` 帧不参与去重：用户点「朗读」就是要重播。给定会话范围时只认该会话的
 * 自动朗读与停止信号，避免常驻宿主把别的会话播出来。
 */
import type { TtsAudioFrame, TtsFailureEvent, TtsStopPayload } from "@answra/shared";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * 播放器只需要的订阅面：主进程推送的音频帧、停止信号与合成失败。
 * `DesktopBridge` 结构上满足它；语音宿主只注入这三项，不依赖整个平台桥。
 */
export interface TtsPlaybackSource {
  onTtsAudio?: (listener: (frame: TtsAudioFrame) => void) => () => void;
  onTtsStopped?: (listener: (payload: TtsStopPayload) => void) => () => void;
  onTtsFailed?: (listener: (event: TtsFailureEvent) => void) => () => void;
}

/** 可播放音频的最小端口；测试注入假实现，生产用 `HTMLAudioElement`。 */
export interface PlayableAudio {
  onended: ((event: Event) => void) | null;
  onerror: ((event: Event | string) => void) | null;
  play(): Promise<void>;
  pause(): void;
}

export type CreatePlayableAudio = (url: string) => PlayableAudio;

/**
 * 把播放元素接入共享 AudioContext 的端口；返回解除连接函数。
 * 测试可以省略；没有参考总线时播放仍走元素默认输出。
 */
export type AttachPlaybackOutput = (audio: PlayableAudio) => (() => void) | undefined;

/**
 * 用麦克风侧暴露的参考总线给每个 clip 建 `MediaElementAudioSourceNode`。
 * 参考节点与麦克风 worklet 在同一个 AudioContext，播放和采集才能逐窗对齐。
 */
export function createReferenceOutput(
  reference: AudioNode | undefined,
): AttachPlaybackOutput | undefined {
  if (reference === undefined) return undefined;
  return (audio) => {
    if (typeof HTMLMediaElement === "undefined" || !(audio instanceof HTMLMediaElement))
      return undefined;
    const context = reference.context as AudioContext;
    try {
      const source = context.createMediaElementSource(audio);
      source.connect(reference);
      return () => source.disconnect();
    } catch (error) {
      // 参考总线已关闭或元素已被其它上下文接管：回退到元素默认输出，不能静默丢声。
      console.warn("[tts] reference routing failed", error);
      return undefined;
    }
  };
}

export interface TtsPlayback {
  failure: string | undefined;
  dismissFailure: () => void;
  /** 同步清空本地队列并暂停当前音频；打断场景必须先调它，不能等主进程回包。 */
  stop: () => void;
}

function createAudioElement(url: string): PlayableAudio {
  return new Audio(url);
}

export function useTtsPlayback(
  source: TtsPlaybackSource | undefined,
  createAudio: CreatePlayableAudio = createAudioElement,
  attachOutput?: AttachPlaybackOutput,
  /**
   * 会话范围：给定时只播放该会话的自动朗读，并忽略其它会话的停止/失败信号。
   * 手动朗读（`conversationId: null`）与全局停止不受范围限制。
   * 缺省表示不筛选：测试与单会话宿主保持原有行为。
   */
  scope?: string,
): TtsPlayback {
  const [failure, setFailure] = useState<string>();
  const queue = useRef<TtsAudioFrame[]>([]);
  const played = useRef(new Set<string>());
  const urls = useRef(new Set<string>());
  const current = useRef<PlayableAudio | undefined>(undefined);
  const currentDetach = useRef<(() => void) | undefined>(undefined);
  const playing = useRef(false);
  const disposed = useRef(false);
  // 参考总线随麦克风启停出现/消失；播放逻辑只读最新值，避免重建订阅清空队列。
  const attachRef = useRef(attachOutput);
  attachRef.current = attachOutput;

  const playNext = useCallback(() => {
    if (playing.current || disposed.current) return;
    const frame = queue.current.shift();
    if (frame === undefined) return;

    playing.current = true;
    const bytes = new Uint8Array(frame.bytes);
    const url = URL.createObjectURL(new Blob([bytes], { type: frame.mimeType }));
    urls.current.add(url);
    const audio = createAudio(url);
    current.current = audio;
    currentDetach.current = attachRef.current?.(audio);

    const finish = (failed: boolean): void => {
      if (current.current !== audio) return;
      current.current = undefined;
      const detach = currentDetach.current;
      currentDetach.current = undefined;
      detach?.();
      audio.onended = null;
      audio.onerror = null;
      URL.revokeObjectURL(url);
      urls.current.delete(url);
      playing.current = false;
      if (failed) {
        queue.current = [];
        setFailure("无法播放合成音频。");
        return;
      }
      playNext();
    };

    audio.onended = () => finish(false);
    audio.onerror = () => finish(true);
    void Promise.resolve(audio.play()).catch(() => finish(true));
  }, [createAudio]);

  const stop = useCallback(() => {
    queue.current = [];
    const audio = current.current;
    current.current = undefined;
    const detach = currentDetach.current;
    currentDetach.current = undefined;
    playing.current = false;
    if (audio !== undefined) {
      detach?.();
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
    }
    for (const url of urls.current) URL.revokeObjectURL(url);
    urls.current.clear();
  }, []);

  useEffect(() => {
    disposed.current = false;
    // 会话范围只在打开会话内生效：手动朗读与全局停止始终放行。
    const inScope = (conversationId: string | null): boolean =>
      scope === undefined || conversationId === null || conversationId === scope;
    const unsubscribeAudio = source?.onTtsAudio?.((frame) => {
      if (!inScope(frame.conversationId)) return;
      if (frame.source === "auto") {
        const key = `${frame.messageId}:${frame.sequence}`;
        if (played.current.has(key)) return;
        played.current.add(key);
      }
      queue.current.push(frame);
      playNext();
    });
    const unsubscribeStopped = source?.onTtsStopped?.((payload: TtsStopPayload) => {
      if (!inScope(payload.conversationId)) return;
      stop();
    });
    const unsubscribeFailed = source?.onTtsFailed?.((event: TtsFailureEvent) => {
      if (!inScope(event.conversationId)) return;
      // 取消是正常路径：main 已经推 Stop，不能再弹一条失败。
      if (event.failure.code === "aborted") return;
      setFailure(event.failure.message);
    });
    return () => {
      disposed.current = true;
      unsubscribeAudio?.();
      unsubscribeStopped?.();
      unsubscribeFailed?.();
      stop();
    };
  }, [source, playNext, scope, stop]);

  const dismissFailure = useCallback(() => setFailure(undefined), []);

  return { failure, dismissFailure, stop };
}
