import type { DesktopBridge } from "@answra/shared";
import {
  ActiveInterviewIntakeConversationId,
  AUTH_REQUIRED_NOTICE,
  INTERVIEW_AUDIO_CREDIT_WINDOW,
  MODEL_REQUIRED_NOTICE,
} from "@answra/shared";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  INTERVIEW_INPUT_LEVEL_WINDOW,
  useInterviewMicrophone,
} from "../../src/interview/voice/useInterviewMicrophone";

class FakePort {
  onmessage: ((event: MessageEvent) => void) | null = null;
  postMessage = vi.fn();

  emit(message: unknown): void {
    this.onmessage?.({ data: message } as MessageEvent);
  }
}

class FakeNode {
  port = new FakePort();
  connect = vi.fn((target: unknown) => target);
  disconnect = vi.fn();

  addEventListener(): void {}
  removeEventListener(): void {}
}

const worklets: FakeAudioWorkletNode[] = [];

class FakeAudioWorkletNode extends FakeNode {
  constructor(
    readonly context: unknown,
    readonly name: string,
    readonly options: unknown,
  ) {
    super();
    worklets.push(this);
  }
}

class FakeAudioContext {
  readonly sampleRate = 48_000;
  state = "running";
  destination = new FakeNode();
  audioWorklet = { addModule: vi.fn(async () => undefined) };
  createMediaStreamSource = vi.fn(() => new FakeNode());
  createGain = vi.fn(() => Object.assign(new FakeNode(), { gain: { value: 1 } }));
  resume = vi.fn(async () => undefined);
  close = vi.fn(async () => {
    this.state = "closed";
  });
}

const contexts: FakeAudioContext[] = [];

function fakeStream() {
  const track = { stop: vi.fn(), addEventListener: vi.fn() };
  return {
    getTracks: () => [track],
    getAudioTracks: () => [track],
  } as unknown as MediaStream;
}

function createBridge() {
  return {
    startInterview: vi.fn(async () => ({ sessionId: "session-1" })),
    markInterviewCaptureReady: vi.fn(async () => undefined),
    failInterviewCapture: vi.fn(async () => undefined),
    stopInterview: vi.fn(async () => undefined),
    sendInterviewPcmFrame: vi.fn(),
    reportInterviewInputSignal: vi.fn(),
    onInterviewAudioCredit: vi.fn(() => () => undefined),
  } as unknown as DesktopBridge & {
    startInterview: ReturnType<typeof vi.fn>;
    markInterviewCaptureReady: ReturnType<typeof vi.fn>;
    failInterviewCapture: ReturnType<typeof vi.fn>;
    stopInterview: ReturnType<typeof vi.fn>;
    sendInterviewPcmFrame: ReturnType<typeof vi.fn>;
    reportInterviewInputSignal: ReturnType<typeof vi.fn>;
    onInterviewAudioCredit: ReturnType<typeof vi.fn>;
  };
}

describe("useInterviewMicrophone", () => {
  let getUserMedia: ReturnType<typeof vi.fn>;
  let originalAudioContext: unknown;
  let originalAudioWorkletNode: unknown;
  let originalMediaDevices: unknown;

  beforeEach(() => {
    worklets.length = 0;
    contexts.length = 0;
    getUserMedia = vi.fn(async () => fakeStream());
    originalAudioContext = Object.getOwnPropertyDescriptor(globalThis, "AudioContext")?.value;
    originalAudioWorkletNode = Object.getOwnPropertyDescriptor(
      globalThis,
      "AudioWorkletNode",
    )?.value;
    originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices")?.value;
    Object.defineProperty(globalThis, "AudioContext", {
      configurable: true,
      value: class extends FakeAudioContext {
        constructor() {
          super();
          contexts.push(this);
        }
      },
    });
    Object.defineProperty(globalThis, "AudioWorkletNode", {
      configurable: true,
      value: FakeAudioWorkletNode,
    });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "AudioContext", {
      configurable: true,
      value: originalAudioContext,
    });
    Object.defineProperty(globalThis, "AudioWorkletNode", {
      configurable: true,
      value: originalAudioWorkletNode,
    });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: originalMediaDevices,
    });
  });

  it("starts capture with the intake conversation and native device sample rate", async () => {
    const bridge = createBridge();
    const { result } = renderHook(() =>
      useInterviewMicrophone(bridge, ActiveInterviewIntakeConversationId),
    );

    await act(async () => {
      result.current.toggle();
    });

    await waitFor(() => expect(result.current.active).toBe(true));
    expect(bridge.startInterview).toHaveBeenCalledWith(ActiveInterviewIntakeConversationId);
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: { autoGainControl: true, echoCancellation: true, noiseSuppression: true },
      video: false,
    });
    expect(bridge.markInterviewCaptureReady).toHaveBeenCalledWith("session-1");
    expect(worklets).toHaveLength(1);
    expect(worklets[0]?.options).toMatchObject({ numberOfInputs: 2 });
    expect(worklets[0]?.port.postMessage).toHaveBeenCalledWith({
      type: "start",
      source: "candidate",
      sampleRate: 48_000,
      credits: INTERVIEW_AUDIO_CREDIT_WINDOW,
      maxCredits: INTERVIEW_AUDIO_CREDIT_WINDOW,
    });
    expect(result.current.reference).toBeDefined();
  });

  it("reports echo evidence from the dual-input worklet", async () => {
    const bridge = createBridge();
    const { result } = renderHook(() =>
      useInterviewMicrophone(bridge, ActiveInterviewIntakeConversationId),
    );

    await act(async () => {
      result.current.toggle();
    });
    await waitFor(() => expect(result.current.active).toBe(true));

    act(() => {
      worklets[0]?.port.emit({
        type: "echo",
        echoScore: 0.82,
        micEnergy: 0.03,
        noiseFloor: 0.002,
      });
    });
    expect(bridge.reportInterviewInputSignal).toHaveBeenCalledWith({
      sessionId: "session-1",
      echoScore: 0.82,
      micEnergy: 0.03,
      noiseFloor: 0.002,
    });
  });

  it("forwards worklet frames and audio credits to the bridge", async () => {
    const bridge = createBridge();
    let creditListener: ((credit: { sessionId: string; count: number }) => void) | undefined;
    vi.mocked(bridge.onInterviewAudioCredit).mockImplementation((listener) => {
      creditListener = listener;
      return () => undefined;
    });
    const { result } = renderHook(() =>
      useInterviewMicrophone(bridge, ActiveInterviewIntakeConversationId),
    );

    await act(async () => {
      result.current.toggle();
    });
    await waitFor(() => expect(result.current.active).toBe(true));

    act(() => {
      worklets[0]?.port.emit({
        type: "frame",
        source: "candidate",
        sequence: 3,
        startSample: 3_200,
        pcm: new ArrayBuffer(3_200),
      });
    });
    expect(bridge.sendInterviewPcmFrame).toHaveBeenCalledWith({
      sessionId: "session-1",
      source: "candidate",
      sequence: 3,
      startSample: 3_200,
      sampleRate: 16_000,
      channels: 1,
      encoding: "pcm_s16le",
      pcm: expect.any(Uint8Array),
    });

    // 上一帧已消耗一个额度；credit 只补到窗口上限，不会无界堆积。
    act(() => {
      creditListener?.({ sessionId: "session-1", count: 2 });
    });
    expect(worklets[0]?.port.postMessage).toHaveBeenCalledWith({ type: "credit", count: 1 });
  });

  it("reports input level from the worklet", async () => {
    const bridge = createBridge();
    const { result } = renderHook(() =>
      useInterviewMicrophone(bridge, ActiveInterviewIntakeConversationId),
    );

    await act(async () => {
      result.current.toggle();
    });
    await waitFor(() => expect(result.current.active).toBe(true));

    act(() => {
      worklets[0]?.port.emit({ type: "level", level: 0.75 });
    });
    expect(result.current.level).toBe(0.75);
  });

  it("never starts listening until the user toggles the microphone", async () => {
    const bridge = createBridge();
    const { result } = renderHook(() =>
      useInterviewMicrophone(bridge, ActiveInterviewIntakeConversationId, "rehearsal"),
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.active).toBe(false);
    expect(bridge.startInterview).not.toHaveBeenCalled();
    expect(worklets).toHaveLength(0);
  });

  it("keeps a bounded rolling window of input levels for the wave", async () => {
    const bridge = createBridge();
    const { result } = renderHook(() =>
      useInterviewMicrophone(bridge, ActiveInterviewIntakeConversationId),
    );
    await act(async () => {
      result.current.toggle();
    });
    await waitFor(() => expect(result.current.active).toBe(true));

    act(() => {
      for (const level of [0.1, 0.4, 0.9]) {
        worklets[0]?.port.emit({ type: "level", level });
      }
    });
    expect(result.current.levels).toEqual([0.1, 0.4, 0.9]);

    act(() => {
      for (let index = 0; index < INTERVIEW_INPUT_LEVEL_WINDOW; index += 1) {
        worklets[0]?.port.emit({ type: "level", level: 0.5 });
      }
    });
    expect(result.current.levels).toHaveLength(INTERVIEW_INPUT_LEVEL_WINDOW);
    expect(result.current.levels.at(0)).toBe(0.5);
  });

  it("stops tracks, closes context and ends the agent session", async () => {
    const bridge = createBridge();
    const { result } = renderHook(() =>
      useInterviewMicrophone(bridge, ActiveInterviewIntakeConversationId),
    );

    await act(async () => {
      result.current.toggle();
    });
    await waitFor(() => expect(result.current.active).toBe(true));
    const stream = await getUserMedia.mock.results[0]?.value;

    await act(async () => {
      await result.current.stop();
    });

    expect(result.current.active).toBe(false);
    expect(result.current.reference).toBeUndefined();
    expect(bridge.stopInterview).toHaveBeenCalledWith("session-1");
    expect(stream).toBeDefined();
    expect(contexts[0]?.close).toHaveBeenCalled();
  });

  it("releases a session that resolves after the run was stopped", async () => {
    const bridge = createBridge();
    let resolveStart: ((value: { sessionId: string }) => void) | undefined;
    vi.mocked(bridge.startInterview).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveStart = resolve;
        }),
    );
    const { result } = renderHook(() =>
      useInterviewMicrophone(bridge, ActiveInterviewIntakeConversationId),
    );

    await act(async () => {
      result.current.toggle();
    });
    // 面板在会话建立前卸载会走 stop：迟到返回的 sessionId 仍必须交回主进程，
    // 否则单活动采集会一直被占用，下一次开麦只会得到「已经启动」。
    let stopping: Promise<void> | undefined;
    await act(async () => {
      stopping = result.current.stop();
      await Promise.resolve();
    });
    await act(async () => {
      resolveStart?.({ sessionId: "session-late" });
      await stopping;
    });

    expect(bridge.stopInterview).toHaveBeenCalledWith("session-late");
    expect(bridge.stopInterview.mock.calls).toEqual([["session-late"]]);
    expect(bridge.markInterviewCaptureReady).not.toHaveBeenCalled();
  });

  it("stops a media stream that resolves after the panel unmounted", async () => {
    const bridge = createBridge();
    let resolveStream: ((value: MediaStream) => void) | undefined;
    getUserMedia.mockImplementation(
      () =>
        new Promise<MediaStream>((resolve) => {
          resolveStream = resolve;
        }),
    );
    const trackStop = vi.fn();
    const stream = {
      getTracks: () => [{ stop: trackStop, addEventListener: vi.fn() }],
      getAudioTracks: () => [{ stop: trackStop, addEventListener: vi.fn() }],
    } as unknown as MediaStream;
    const { result, unmount } = renderHook(() =>
      useInterviewMicrophone(bridge, ActiveInterviewIntakeConversationId),
    );

    act(() => {
      result.current.toggle();
    });
    // 面板收起时会先跑一次清理，但 getUserMedia 还没返回；流是之后才拿到的。
    // 这次清理结果不能被缓存成唯一一次收口，否则麦克风会在面板不可见时继续录音。
    unmount();
    await act(async () => {
      resolveStream?.(stream);
      await Promise.resolve();
    });

    await waitFor(() => expect(trackStop).toHaveBeenCalled());
    expect(bridge.stopInterview).toHaveBeenCalledWith("session-1");
  });

  it("fails closed when microphone permission is denied", async () => {
    const bridge = createBridge();
    const denied = Object.assign(new Error("denied"), { name: "NotAllowedError" });
    getUserMedia.mockRejectedValueOnce(denied);
    const { result } = renderHook(() =>
      useInterviewMicrophone(bridge, ActiveInterviewIntakeConversationId),
    );

    await act(async () => {
      result.current.toggle();
    });

    await waitFor(() => expect(result.current.error).toContain("麦克风权限被拒绝"));
    expect(bridge.failInterviewCapture).toHaveBeenCalledWith("session-1");
    expect(bridge.markInterviewCaptureReady).not.toHaveBeenCalled();
  });

  it("refuses to start when the bridge has no voice methods", async () => {
    const { result } = renderHook(() =>
      useInterviewMicrophone(undefined, ActiveInterviewIntakeConversationId),
    );

    await act(async () => {
      result.current.toggle();
    });

    expect(result.current.error).toBe("当前版本不支持语音输入");
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("turns an unauthenticated start into a sign-in prompt instead of an IPC error", async () => {
    const bridge = createBridge();
    vi.mocked(bridge.startInterview).mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'answra:interview:start': Error: auth-required: 请先登录后再使用（设置 → 账户）",
      ),
    );
    const { result } = renderHook(() =>
      useInterviewMicrophone(bridge, ActiveInterviewIntakeConversationId),
    );

    await act(async () => {
      result.current.toggle();
    });

    expect(result.current.error).toBe(AUTH_REQUIRED_NOTICE);
    expect(result.current.error).not.toContain("Error invoking remote method");
    expect(result.current.modelFailure).toBe(true);
    expect(result.current.needsSignIn).toBe(true);
    expect(result.current.needsModelSetup).toBe(false);
  });

  it("turns a missing local endpoint into a model-setup prompt", async () => {
    const bridge = createBridge();
    vi.mocked(bridge.startInterview).mockRejectedValueOnce(
      new Error(
        `Error invoking remote method 'answra:interview:start': Error: ${MODEL_REQUIRED_NOTICE}`,
      ),
    );
    const { result } = renderHook(() =>
      useInterviewMicrophone(bridge, ActiveInterviewIntakeConversationId),
    );

    await act(async () => {
      result.current.toggle();
    });

    expect(result.current.error).toBe(MODEL_REQUIRED_NOTICE);
    expect(result.current.needsModelSetup).toBe(true);
    expect(result.current.needsSignIn).toBe(false);
  });
});
