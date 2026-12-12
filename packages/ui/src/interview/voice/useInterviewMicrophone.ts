/**
 * 面试语音输入的 renderer 适配器：用户手势内申请麦克风，用 AudioWorklet 重采样成
 * 16 kHz PCM16 帧，再经 bridge 交给 main/Agent。凭证、会话 ID 与领域判断都在主进程。
 */
import type {
  DesktopBridge,
  InterviewChatRole,
  InterviewInputSignal,
  InterviewPcmFrame,
} from "@answra/shared";
import { INTERVIEW_AUDIO_CREDIT_WINDOW } from "@answra/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { toUserFacingFailure } from "../../modelFailure";

const AUDIO_CREDIT_TIMEOUT_MS = 3_000;
const MAX_FRAME_BYTES = 3_200;
/** 波形槽位数：采集侧按它保留最近电平，展示侧按同一数量铺满输入区。 */
export const INTERVIEW_INPUT_LEVEL_WINDOW = 48;
/**
 * 显示增益：worklet 给出的是原始 RMS，日常说话只有零点零几，直接画高度几乎是一条直线。
 * 波形按原始值放大后再映射到槽位高度，数据本身仍是真实电平，便于其他消费者复用。
 */
export const INTERVIEW_INPUT_LEVEL_GAIN = 12;
const WORKLET_NAME = "answra-pcm16-capture";

interface WorkletFrameMessage {
  type: "frame";
  source: "candidate";
  sequence: number;
  startSample: number;
  pcm: ArrayBuffer;
}

interface WorkletLevelMessage {
  type: "level";
  level: number;
}

/** 麦克风与 TTS 参考的 100 ms 回声证据；只上报给 agent 做打断门控。 */
interface WorkletEchoMessage {
  type: "echo";
  echoScore: number;
  micEnergy: number;
  noiseFloor: number;
}

interface WorkletStoppedMessage {
  type: "stopped";
}

type WorkletMessage =
  | WorkletFrameMessage
  | WorkletLevelMessage
  | WorkletEchoMessage
  | WorkletStoppedMessage;

interface CaptureRun {
  cancelled: boolean;
  sessionId?: string;
  sessionPromise?: Promise<{ sessionId: string }>;
  stream?: MediaStream;
  context?: AudioContext;
  sourceNode?: MediaStreamAudioSourceNode;
  worklet?: AudioWorkletNode;
  silentGain?: GainNode;
  /** TTS 参考总线：一路出声，一路进 worklet 输入 1 做回声估算。 */
  referenceGain?: GainNode;
  availableCredits: number;
  lastCreditAt: number;
  creditWatchdog?: ReturnType<typeof setTimeout>;
  /** 串行清理链：后到的资源（如卸载后才返回的 MediaStream）必须还能被释放。 */
  cleanupChain?: Promise<void>;
  /** 交回 agent 会话的单次承诺：stop 与 start 的放弃路径共用，避免重复 IPC。 */
  releasePromise?: Promise<void>;
  stopPromise?: Promise<void>;
}

export interface InterviewMicrophoneHandle {
  /** 已经过主进程确认、正在接收音频帧。 */
  active: boolean;
  starting: boolean;
  error?: string;
  /** 失败来自模型调用门禁（未登录 / 未配置模型），属于正常引导而不是采集故障。 */
  modelFailure: boolean;
  needsSignIn: boolean;
  needsModelSetup: boolean;
  /** 与麦克风共享 AudioContext 的参考总线；TTS 播放接进来后 worklet 才能估算回声。 */
  reference: AudioNode | undefined;
  /** 来自 worklet 的最新 0..1 输入电平。 */
  level: number;
  /** 最近的输入电平窗口（0..1），供底部波形按槽位展示。 */
  levels: readonly number[];
  toggle: () => void;
  stop: () => Promise<void>;
}

type MicrophonePatch = Partial<
  Pick<
    InterviewMicrophoneHandle,
    | "active"
    | "starting"
    | "error"
    | "level"
    | "levels"
    | "modelFailure"
    | "needsSignIn"
    | "needsModelSetup"
  >
>;

/** 只处理 candidate（麦克风）一路；面试官声音采集不在本项目范围。 */
export function useInterviewMicrophone(
  platform: DesktopBridge | undefined,
  conversationId: string,
  /** 面试子模式；语音结算靠它落回正确 Application，制作分身不传。 */
  role?: InterviewChatRole,
): InterviewMicrophoneHandle {
  const [starting, setStarting] = useState(false);
  const [active, setActive] = useState(false);
  const [error, setError] = useState<string>();
  const [modelFailure, setModelFailure] = useState(false);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [needsModelSetup, setNeedsModelSetup] = useState(false);
  const [level, setLevel] = useState(0);
  const [levels, setLevels] = useState<readonly number[]>([]);
  const [reference, setReference] = useState<AudioNode>();
  const levelsRef = useRef<readonly number[]>([]);
  const runRef = useRef<CaptureRun | undefined>(undefined);
  const mountedRef = useRef(true);

  const publish = useCallback((patch: MicrophonePatch) => {
    if (!mountedRef.current) return;
    if (patch.starting !== undefined) setStarting(patch.starting);
    if (patch.active !== undefined) setActive(patch.active);
    if (patch.error !== undefined) setError(patch.error);
    if (patch.level !== undefined) setLevel(patch.level);
    if (patch.levels !== undefined) {
      levelsRef.current = patch.levels;
      setLevels(patch.levels);
    }
    if (patch.modelFailure !== undefined) setModelFailure(patch.modelFailure);
    if (patch.needsSignIn !== undefined) setNeedsSignIn(patch.needsSignIn);
    if (patch.needsModelSetup !== undefined) setNeedsModelSetup(patch.needsModelSetup);
  }, []);

  /**
   * 释放当前已拿到的资源。每项都先摘除再释放，重复调用只会处理新出现的资源：
   * 面板在 getUserMedia 返回前收起时，第一次清理看不到流，流返回后还要再清一次。
   */
  const releaseResources = useCallback(async (run: CaptureRun) => {
    if (run.creditWatchdog) clearTimeout(run.creditWatchdog);
    run.creditWatchdog = undefined;
    const worklet = run.worklet;
    run.worklet = undefined;
    if (worklet) {
      worklet.port.postMessage({ type: "stop" });
      worklet.disconnect();
    }
    const sourceNode = run.sourceNode;
    run.sourceNode = undefined;
    sourceNode?.disconnect();
    const silentGain = run.silentGain;
    run.silentGain = undefined;
    silentGain?.disconnect();
    const reference = run.referenceGain;
    run.referenceGain = undefined;
    if (reference) {
      reference.disconnect();
      if (mountedRef.current)
        setReference((current) => (current === reference ? undefined : current));
    }
    const stream = run.stream;
    run.stream = undefined;
    for (const track of stream?.getTracks() ?? []) track.stop();
    const context = run.context;
    run.context = undefined;
    if (context && context.state !== "closed") await context.close().catch(() => undefined);
  }, []);

  const cleanup = useCallback(
    (run: CaptureRun): Promise<void> => {
      // 不能只缓存第一次清理的结果：启动中途被取消时，流与 AudioContext 往往在
      // 第一次清理之后才创建，缓存的 Promise 会让它们一直存活（麦克风继续录音）。
      run.cleanupChain = (run.cleanupChain ?? Promise.resolve()).then(() => releaseResources(run));
      return run.cleanupChain;
    },
    [releaseResources],
  );

  const failAgent = useCallback(
    async (run: CaptureRun) => {
      if (run.sessionId)
        await platform?.failInterviewCapture?.(run.sessionId).catch(() => undefined);
    },
    [platform],
  );

  /**
   * 把已建立的 agent 会话交回主进程，结束这段单活动采集。
   * 会话可能仍在建立中（冷启动要等模型与 VAD），因此先等 sessionId 返回再停；
   * 面板在建立期间卸载时若不交回，下一次开麦只会得到「采集已经启动」。
   */
  const releaseSession = useCallback(
    (run: CaptureRun): Promise<void> => {
      if (run.releasePromise) return run.releasePromise;
      run.releasePromise = (async () => {
        let sessionId = run.sessionId;
        if (sessionId === undefined && run.sessionPromise) {
          sessionId = await run.sessionPromise
            .then((value) => value.sessionId)
            .catch(() => undefined);
          run.sessionId = sessionId;
        }
        if (sessionId !== undefined)
          await platform?.stopInterview?.(sessionId).catch(() => undefined);
      })();
      return run.releasePromise;
    },
    [platform],
  );

  const fail = useCallback(
    async (run: CaptureRun, reason?: unknown, kind: "model" | "capture" = "capture") => {
      if (run.cancelled) return;
      run.cancelled = true;
      await cleanup(run);
      await failAgent(run);
      if (runRef.current === run) {
        runRef.current = undefined;
        if (kind === "model") {
          const failure = toUserFacingFailure(reason, "无法开始语音输入");
          publish({
            starting: false,
            active: false,
            error: failure.message,
            modelFailure: true,
            needsSignIn: failure.needsSignIn,
            needsModelSetup: failure.needsModelSetup,
            levels: [],
          });
        } else {
          publish({
            starting: false,
            active: false,
            error: captureErrorMessage(reason),
            modelFailure: false,
            needsSignIn: false,
            needsModelSetup: false,
            levels: [],
          });
        }
      }
    },
    [cleanup, failAgent, publish],
  );

  const scheduleCreditWatchdog = useCallback(
    (run: CaptureRun) => {
      if (run.creditWatchdog) clearTimeout(run.creditWatchdog);
      run.creditWatchdog = setTimeout(() => {
        run.creditWatchdog = undefined;
        if (run.cancelled || runRef.current !== run) return;
        if (
          run.availableCredits < INTERVIEW_AUDIO_CREDIT_WINDOW &&
          Date.now() - run.lastCreditAt >= AUDIO_CREDIT_TIMEOUT_MS
        ) {
          void fail(run);
          return;
        }
        scheduleCreditWatchdog(run);
      }, AUDIO_CREDIT_TIMEOUT_MS);
    },
    [fail],
  );

  const handleWorkletMessage = useCallback(
    (run: CaptureRun, message: WorkletMessage) => {
      if (message.type === "stopped") return;
      if (run.cancelled || runRef.current !== run) return;
      if (message.type === "level") {
        const level = Number.isFinite(message.level) ? Math.min(1, Math.max(0, message.level)) : 0;
        const nextLevels = [...levelsRef.current, level].slice(-INTERVIEW_INPUT_LEVEL_WINDOW);
        publish({ level, levels: nextLevels });
        return;
      }
      if (message.type === "echo") {
        if (!run.sessionId) return;
        const signal: InterviewInputSignal = {
          sessionId: run.sessionId,
          echoScore: clampRatio(message.echoScore),
          micEnergy: clampRatio(message.micEnergy),
          noiseFloor: clampRatio(message.noiseFloor),
        };
        platform?.reportInterviewInputSignal?.(signal);
        return;
      }
      if (
        run.availableCredits <= 0 ||
        message.pcm.byteLength === 0 ||
        message.pcm.byteLength > MAX_FRAME_BYTES ||
        message.pcm.byteLength % 2 !== 0 ||
        !run.sessionId
      ) {
        void fail(run);
        return;
      }
      run.availableCredits -= 1;
      const frame: InterviewPcmFrame = {
        sessionId: run.sessionId,
        source: "candidate",
        sequence: message.sequence,
        startSample: message.startSample,
        sampleRate: 16_000,
        channels: 1,
        encoding: "pcm_s16le",
        pcm: new Uint8Array(message.pcm),
      };
      platform?.sendInterviewPcmFrame?.(frame);
    },
    [fail, platform, publish],
  );

  const stop = useCallback(async () => {
    const run = runRef.current;
    if (!run) return;
    if (run.stopPromise) return run.stopPromise;
    run.cancelled = true;
    run.stopPromise = (async () => {
      publish({ starting: false, active: false, level: 0, levels: [] });
      await cleanup(run);
      await releaseSession(run);
      if (runRef.current === run) runRef.current = undefined;
    })();
    return run.stopPromise;
  }, [cleanup, publish, releaseSession]);

  const start = useCallback(async () => {
    if (runRef.current) return;
    if (
      !platform?.startInterview ||
      !platform.markInterviewCaptureReady ||
      !platform.sendInterviewPcmFrame ||
      !platform.failInterviewCapture ||
      !platform.stopInterview
    ) {
      publish({
        error: "当前版本不支持语音输入",
        starting: false,
        active: false,
        modelFailure: false,
        needsSignIn: false,
        needsModelSetup: false,
        levels: [],
      });
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined") {
      publish({
        error: "当前系统不支持语音输入",
        starting: false,
        active: false,
        modelFailure: false,
        needsSignIn: false,
        needsModelSetup: false,
        levels: [],
      });
      return;
    }

    const run: CaptureRun = {
      cancelled: false,
      availableCredits: INTERVIEW_AUDIO_CREDIT_WINDOW,
      lastCreditAt: Date.now(),
    };
    runRef.current = run;
    publish({
      starting: true,
      active: false,
      error: undefined,
      level: 0,
      levels: [],
      modelFailure: false,
      needsSignIn: false,
      needsModelSetup: false,
    });

    try {
      // 必须在用户手势内同时发起会话与麦克风申请：主进程只在 starting 态放开媒体权限。
      // 制作分身没有角色，不额外传 undefined；面试子模式显式携带角色。
      run.sessionPromise =
        role === undefined
          ? platform.startInterview(conversationId)
          : platform.startInterview(conversationId, role);
      const streamPromise = navigator.mediaDevices.getUserMedia({
        audio: { autoGainControl: true, echoCancellation: true, noiseSuppression: true },
        video: false,
      });
      const [sessionResult, streamResult] = await Promise.allSettled([
        run.sessionPromise,
        streamPromise,
      ]);
      // 模型门禁在 startInterview：未登录/未配置模型是正常引导，不当成采集故障。
      if (sessionResult.status === "rejected") {
        await fail(run, sessionResult.reason, "model");
        return;
      }
      run.sessionId = sessionResult.value.sessionId;
      if (streamResult.status === "rejected") {
        await fail(run, streamResult.reason, "capture");
        return;
      }
      run.stream = streamResult.value;
      if (run.cancelled || runRef.current !== run) {
        await cleanup(run);
        await releaseSession(run);
        return;
      }

      // 不强制 16 kHz：设备原生采样率交给 worklet 做分数相位重采样。
      const context = new AudioContext();
      run.context = context;
      await context.audioWorklet.addModule(new URL("pcmFrameProcessor.js", document.baseURI).href);
      if (run.cancelled || runRef.current !== run) {
        await cleanup(run);
        await releaseSession(run);
        return;
      }

      const track = run.stream.getAudioTracks()[0];
      if (!track) throw new Error("没有获得麦克风音轨");
      track.addEventListener("ended", () => void fail(run));
      // AEC 只作为诊断：门控不依赖它是否生效，开/关/声称开但没开都走同一套回声评分。
      const settings = typeof track.getSettings === "function" ? track.getSettings() : undefined;
      console.info("[interview-audio] capture", {
        echoCancellation: settings?.echoCancellation,
        sampleRate: context.sampleRate,
      });
      run.sourceNode = context.createMediaStreamSource(run.stream);
      run.worklet = new AudioWorkletNode(context, WORKLET_NAME, {
        numberOfInputs: 2,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      run.silentGain = context.createGain();
      run.silentGain.gain.value = 0;
      run.referenceGain = context.createGain();
      run.referenceGain.gain.value = 1;
      run.worklet.port.onmessage = (event: MessageEvent<WorkletMessage>) =>
        handleWorkletMessage(run, event.data);
      run.worklet.addEventListener("processorerror", () => void fail(run));
      run.sourceNode.connect(run.worklet).connect(run.silentGain).connect(context.destination);
      // 参考总线同时承担两个职责：把 TTS 播出来，以及作为 worklet 输入 1 供回声估算。
      run.referenceGain.connect(context.destination);
      run.referenceGain.connect(run.worklet, 0, 1);
      await context.resume();
      if (run.cancelled || runRef.current !== run) {
        await cleanup(run);
        await releaseSession(run);
        return;
      }
      if (mountedRef.current) setReference(run.referenceGain);

      await platform.markInterviewCaptureReady(run.sessionId);
      if (run.cancelled || runRef.current !== run) {
        await cleanup(run);
        await releaseSession(run);
        return;
      }
      run.worklet.port.postMessage({
        type: "start",
        source: "candidate",
        sampleRate: context.sampleRate,
        credits: INTERVIEW_AUDIO_CREDIT_WINDOW,
        maxCredits: INTERVIEW_AUDIO_CREDIT_WINDOW,
      });
      publish({ starting: false, active: true });
      scheduleCreditWatchdog(run);
    } catch (error) {
      await fail(run, error);
    }
  }, [
    cleanup,
    conversationId,
    fail,
    handleWorkletMessage,
    platform,
    publish,
    releaseSession,
    role,
    scheduleCreditWatchdog,
  ]);

  // 只订阅 agent 的 credit 推送；会话归属由 run.sessionId 校验。
  useEffect(() => {
    return platform?.onInterviewAudioCredit?.((credit) => {
      const run = runRef.current;
      if (
        !run ||
        run.cancelled ||
        run.sessionId !== credit.sessionId ||
        !Number.isSafeInteger(credit.count) ||
        credit.count <= 0
      )
        return;
      const granted = Math.min(credit.count, INTERVIEW_AUDIO_CREDIT_WINDOW - run.availableCredits);
      if (granted === 0) return;
      run.availableCredits += granted;
      run.lastCreditAt = Date.now();
      run.worklet?.port.postMessage({ type: "credit", count: granted });
      scheduleCreditWatchdog(run);
    });
  }, [platform, scheduleCreditWatchdog]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (runRef.current) void stop();
    };
  }, [stop]);

  const toggle = useCallback(() => {
    if (runRef.current) void stop();
    else void start();
  }, [start, stop]);

  return {
    active,
    starting,
    error,
    modelFailure,
    needsSignIn,
    needsModelSetup,
    reference,
    level,
    levels,
    toggle,
    stop,
  };
}

function clampRatio(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

function captureErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "NotAllowedError")
      return "麦克风权限被拒绝或已取消，请检查 Windows 麦克风隐私设置";
    if (error.name === "NotFoundError") return "未找到麦克风设备";
    if (error.name === "NotReadableError") return "麦克风暂时无法读取，可能正被其它程序占用";
  }
  // 非设备类失败也可能是 IPC 抛上来的，统一剥外壳，不再把调试文本给用户。
  return toUserFacingFailure(error, "语音输入失败").message;
}
