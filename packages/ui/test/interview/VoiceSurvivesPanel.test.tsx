/**
 * 语音会话不能依附面板生命周期：收起面板后仍在监听，只有显式停止或离开面试模式才结束。
 * 这里跑真实 FloatingBarApp + 假媒体设备，验证 bar 是同一份采集事实的投影。
 */
import {
  ActiveInterviewConversationId,
  type DesktopBridge,
  type InterviewOnboardingState,
} from "@answra/shared";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FloatingBarApp } from "../../src/app/FloatingBarApp";
import { createConversationBridge, resetFloatingBarTestState } from "../support/floatingBarHarness";

const READY_STATE: InterviewOnboardingState = {
  version: 2,
  status: "completed",
  step: "ready",
  resume: null,
  projects: [],
  selectedProjectIds: [],
  targetRole: "",
  rehearsalStartedAt: "2026-11-27T08:30:00.000Z",
  updatedAt: "2026-11-27T08:00:00.000Z",
};

const worklets: FakeWorkletNode[] = [];

class FakePort {
  onmessage: ((event: MessageEvent) => void) | null = null;
  postMessage = vi.fn();

  emit(message: unknown): void {
    this.onmessage?.({ data: message } as MessageEvent);
  }
}

class FakeNode {
  connect = vi.fn((target: unknown) => target);
  disconnect = vi.fn();
  addEventListener(): void {}
  removeEventListener(): void {}
}

class FakeWorkletNode extends FakeNode {
  port = new FakePort();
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

function createInterviewBridge() {
  const track = { stop: vi.fn(), addEventListener: vi.fn(), getSettings: () => ({}) };
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track],
  } as unknown as MediaStream;
  const bridge = {
    ...createConversationBridge(),
    getInterviewOnboardingState: vi.fn(async () => READY_STATE),
    loginAccount: vi.fn(async () => ({ opened: true })),
    startInterview: vi.fn(async () => ({ sessionId: "session-1" })),
    markInterviewCaptureReady: vi.fn(async () => undefined),
    failInterviewCapture: vi.fn(async () => undefined),
    stopInterview: vi.fn(async () => undefined),
    sendInterviewPcmFrame: vi.fn(),
    reportInterviewInputSignal: vi.fn(),
    onInterviewAudioCredit: vi.fn(() => () => undefined),
  } as unknown as DesktopBridge & {
    startInterview: ReturnType<typeof vi.fn>;
    stopInterview: ReturnType<typeof vi.fn>;
    markInterviewCaptureReady: ReturnType<typeof vi.fn>;
    sendInterviewPcmFrame: ReturnType<typeof vi.fn>;
  };
  return { bridge, stream };
}

describe("interview voice beyond the panel", () => {
  let originalAudioContext: unknown;
  let originalAudioWorkletNode: unknown;
  let originalMediaDevices: unknown;

  beforeEach(() => {
    resetFloatingBarTestState();
    worklets.length = 0;
    originalAudioContext = Object.getOwnPropertyDescriptor(globalThis, "AudioContext")?.value;
    originalAudioWorkletNode = Object.getOwnPropertyDescriptor(
      globalThis,
      "AudioWorkletNode",
    )?.value;
    originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices")?.value;
    Object.defineProperty(globalThis, "AudioContext", {
      configurable: true,
      value: FakeAudioContext,
    });
    Object.defineProperty(globalThis, "AudioWorkletNode", {
      configurable: true,
      value: class extends FakeWorkletNode {
        constructor() {
          super();
          worklets.push(this);
        }
      },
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

  function installMic(stream: MediaStream): ReturnType<typeof vi.fn> {
    const getUserMedia = vi.fn(async () => stream);
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });
    return getUserMedia;
  }

  async function openInterview(): Promise<void> {
    fireEvent.click(screen.getByRole("button", { name: "对话" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "面试" }));
    await screen.findByText("面试演练");
  }

  async function startListening(bridge: ReturnType<typeof createInterviewBridge>["bridge"]) {
    fireEvent.click(await screen.findByRole("button", { name: "开始监听" }));
    await waitFor(() =>
      expect(bridge.startInterview).toHaveBeenCalledWith(
        ActiveInterviewConversationId,
        "rehearsal",
      ),
    );
    await screen.findByRole("button", { name: "面试分身（正在监听）" });
  }

  it("keeps the microphone and the bar indicator alive after the panel is closed", async () => {
    const { bridge, stream } = createInterviewBridge();
    installMic(stream);
    render(<FloatingBarApp bridge={bridge} />);
    await openInterview();
    await startListening(bridge);

    fireEvent.click(screen.getByRole("button", { name: "收起面板" }));
    await waitFor(() => expect(screen.queryByText("面试演练")).not.toBeInTheDocument());

    // 面板消失后仍然是同一段采集：没有额外 stop，bar 依旧显示监听态与停止键。
    expect(bridge.stopInterview).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "面试分身（正在监听）" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "停止监听" })).toBeInTheDocument();
    // 工作区段不受语音活动影响，设置入口仍在。
    expect(document.querySelector(".utility-segment button")).not.toBeNull();
  });

  it("drives the bar waveform from the real capture level", async () => {
    const { bridge, stream } = createInterviewBridge();
    installMic(stream);
    render(<FloatingBarApp bridge={bridge} />);
    await openInterview();
    await startListening(bridge);

    act(() => {
      worklets[0]?.port.emit({ type: "level", level: 0.01 });
    });

    const meter = screen.getByRole("button", { name: "面试分身（正在监听）" });
    await waitFor(() => expect(meter.style.getPropertyValue("--voice-level")).toBe("0.12"));
  });

  it("stops capture and interrupts the reply from the bar stop button", async () => {
    const { bridge, stream } = createInterviewBridge();
    installMic(stream);
    render(<FloatingBarApp bridge={bridge} />);
    await openInterview();
    await startListening(bridge);

    fireEvent.click(screen.getByRole("button", { name: "收起面板" }));
    fireEvent.click(screen.getByRole("button", { name: "停止监听" }));

    await waitFor(() => expect(bridge.stopInterview).toHaveBeenCalledWith("session-1"));
    expect(screen.queryByRole("button", { name: "面试分身（正在监听）" })).not.toBeInTheDocument();
  });

  it("ends the voice session when switching interview submode", async () => {
    const { bridge, stream } = createInterviewBridge();
    installMic(stream);
    render(<FloatingBarApp bridge={bridge} />);
    await openInterview();
    await startListening(bridge);

    fireEvent.click(screen.getByRole("button", { name: "候选者模式：面试辅助" }));

    await waitFor(() => expect(bridge.stopInterview).toHaveBeenCalledWith("session-1"));
    expect(screen.queryByRole("button", { name: "面试分身（正在监听）" })).not.toBeInTheDocument();
  });

  it("ends the voice session when leaving interview mode", async () => {
    const { bridge, stream } = createInterviewBridge();
    installMic(stream);
    render(<FloatingBarApp bridge={bridge} />);
    await openInterview();
    await startListening(bridge);

    fireEvent.click(screen.getByRole("button", { name: "面试" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "对话" }));

    await waitFor(() => expect(bridge.stopInterview).toHaveBeenCalledWith("session-1"));
    expect(screen.queryByRole("button", { name: "面试分身（正在监听）" })).not.toBeInTheDocument();
  });
});
