/**
 * 制作分身也是口语对话：语音宿主在窗口根，收起面板后仍在监听；
 * 切到演练前必须先停掉 intake 的采集，不能把同一条流接到新会话。
 */
import {
  ActiveInterviewIntakeConversationId,
  type DesktopBridge,
  type InterviewOnboardingState,
} from "@answra/shared";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FloatingBarApp } from "../../src/app/FloatingBarApp";
import { createConversationBridge, resetFloatingBarTestState } from "../support/floatingBarHarness";

const INTAKE_READY: InterviewOnboardingState = {
  version: 2,
  status: "completed",
  step: "ready",
  resume: null,
  projects: [],
  selectedProjectIds: [],
  targetRole: "",
  rehearsalStartedAt: null,
  updatedAt: "2026-12-12T08:00:00.000Z",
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

function createBridge() {
  const track = { stop: vi.fn(), addEventListener: vi.fn(), getSettings: () => ({}) };
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track],
  } as unknown as MediaStream;
  const bridge = {
    ...createConversationBridge(),
    getInterviewOnboardingState: vi.fn(async () => INTAKE_READY),
    startInterviewRehearsal: vi.fn(async () => ({
      ...INTAKE_READY,
      rehearsalStartedAt: "2026-12-12T09:00:00.000Z",
    })),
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
    startInterviewRehearsal: ReturnType<typeof vi.fn>;
  };
  return { bridge, stream };
}

describe("interview intake voice conversation", () => {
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

  function installMic(stream: MediaStream): void {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => stream) },
    });
  }

  async function openIntake(): Promise<void> {
    fireEvent.click(screen.getByRole("button", { name: "对话" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "面试" }));
    await screen.findByText("制作面试分身");
  }

  async function startVoice(bridge: ReturnType<typeof createBridge>["bridge"]) {
    fireEvent.click(await screen.findByRole("button", { name: "开始语音对话" }));
    await waitFor(() =>
      expect(bridge.startInterview).toHaveBeenCalledWith(ActiveInterviewIntakeConversationId),
    );
    await screen.findByRole("button", { name: "面试分身（正在监听）" });
  }

  it("keeps intake capture and the bar indicator alive after the panel is closed", async () => {
    const { bridge, stream } = createBridge();
    installMic(stream);
    render(<FloatingBarApp bridge={bridge} />);
    await openIntake();
    await startVoice(bridge);

    fireEvent.click(screen.getByRole("button", { name: "收起面板" }));
    await waitFor(() => expect(screen.queryByText("制作面试分身")).not.toBeInTheDocument());

    expect(bridge.stopInterview).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "面试分身（正在监听）" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "停止监听" }));
    await waitFor(() => expect(bridge.stopInterview).toHaveBeenCalledWith("session-1"));
    expect(screen.queryByRole("button", { name: "面试分身（正在监听）" })).not.toBeInTheDocument();
  });

  it("stops intake capture before switching to the rehearsal stage", async () => {
    const { bridge, stream } = createBridge();
    installMic(stream);
    render(<FloatingBarApp bridge={bridge} />);
    await openIntake();
    await startVoice(bridge);

    fireEvent.click(screen.getByRole("button", { name: "开始面试演练" }));

    await waitFor(() => expect(bridge.startInterviewRehearsal).toHaveBeenCalledOnce());
    await screen.findByText("面试演练");
    expect(bridge.stopInterview).toHaveBeenCalledWith("session-1");
    expect(bridge.stopInterview.mock.invocationCallOrder[0]).toBeLessThan(
      bridge.startInterviewRehearsal.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("drives the intake wave from the real capture level", async () => {
    const { bridge, stream } = createBridge();
    installMic(stream);
    render(<FloatingBarApp bridge={bridge} />);
    await openIntake();
    await startVoice(bridge);

    const bars = document.querySelectorAll(".interview-audio-wave-bar");
    expect(bars.length).toBeGreaterThan(0);

    act(() => {
      worklets[0]?.port.emit({ type: "level", level: 0.5 });
    });
    // 0.5 原始电平经显示增益后封顶，最后一个槽位应长到 100%。
    await waitFor(() => {
      const live = document.querySelectorAll<HTMLElement>(".interview-audio-wave-bar");
      expect(live.item(live.length - 1).style.height).toBe("100%");
    });
  });
});
