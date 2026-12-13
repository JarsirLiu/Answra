import type { DesktopBridge, TtsAudioFrame, TtsFailureEvent, TtsStopPayload } from "@answra/shared";
import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  type AttachPlaybackOutput,
  createReferenceOutput,
  type PlayableAudio,
  useTtsPlayback,
} from "../../src/tts/useTtsPlayback";

class FakeAudio implements PlayableAudio {
  onended: ((event: Event) => void) | null = null;
  onerror: ((event: Event | string) => void) | null = null;
  readonly play = vi.fn(async () => undefined);
  readonly pause = vi.fn();

  constructor(readonly url: string) {}

  end(): void {
    this.onended?.(new Event("ended"));
  }
}

function createBridge() {
  const listeners: {
    audio?: (frame: TtsAudioFrame) => void;
    stopped?: (payload: TtsStopPayload) => void;
    failed?: (event: TtsFailureEvent) => void;
  } = {};
  const bridge: DesktopBridge = {
    fitContent: vi.fn(),
    close: vi.fn(),
    onTtsAudio: (listener) => {
      listeners.audio = listener;
      return () => undefined;
    },
    onTtsStopped: (listener) => {
      listeners.stopped = listener;
      return () => undefined;
    },
    onTtsFailed: (listener) => {
      listeners.failed = listener;
      return () => undefined;
    },
  };
  return { bridge, listeners };
}

function frame(overrides: Partial<TtsAudioFrame> = {}): TtsAudioFrame {
  return {
    messageId: "message-1",
    conversationId: "conversation-1",
    source: "auto",
    sequence: 0,
    mimeType: "audio/mpeg",
    bytes: Uint8Array.of(1, 2),
    ...overrides,
  };
}

function Harness({
  bridge,
  created,
  attachOutput,
  scope,
}: {
  bridge: DesktopBridge;
  created: FakeAudio[];
  attachOutput?: AttachPlaybackOutput;
  scope?: string;
}) {
  const tts = useTtsPlayback(
    bridge,
    (url) => {
      const audio = new FakeAudio(url);
      created.push(audio);
      return audio;
    },
    attachOutput,
    scope,
  );
  return (
    <div>
      <span data-testid="failure">{tts.failure ?? ""}</span>
      <button onClick={tts.dismissFailure} type="button">
        dismiss
      </button>
    </div>
  );
}

describe("useTtsPlayback", () => {
  it("plays auto frames in order and skips a repeated messageId+sequence", () => {
    const { bridge, listeners } = createBridge();
    const created: FakeAudio[] = [];
    render(<Harness bridge={bridge} created={created} />);

    act(() => {
      listeners.audio?.(frame({ sequence: 0 }));
      listeners.audio?.(frame({ sequence: 0 }));
      listeners.audio?.(frame({ sequence: 1 }));
    });

    expect(created).toHaveLength(1);
    expect(created[0]?.play).toHaveBeenCalledOnce();

    act(() => created[0]?.end());
    expect(created).toHaveLength(2);
    expect(created[1]?.url).toBe("blob:exam-screenshot");
  });

  it("lets manual frames replay the same message", () => {
    const { bridge, listeners } = createBridge();
    const created: FakeAudio[] = [];
    render(<Harness bridge={bridge} created={created} />);

    act(() => listeners.audio?.(frame({ source: "manual" })));
    act(() => created[0]?.end());

    act(() => listeners.audio?.(frame({ source: "manual" })));
    expect(created).toHaveLength(2);
  });

  it("drops queued frames and pauses the active audio on stop", () => {
    const { bridge, listeners } = createBridge();
    const created: FakeAudio[] = [];
    render(<Harness bridge={bridge} created={created} />);

    act(() => {
      listeners.audio?.(frame({ sequence: 0 }));
      listeners.audio?.(frame({ sequence: 1 }));
    });
    expect(created).toHaveLength(1);

    act(() => listeners.stopped?.({ conversationId: "conversation-1" }));
    expect(created[0]?.pause).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:exam-screenshot");

    act(() => created[0]?.end());
    expect(created).toHaveLength(1);
  });

  it("shows a failure except when the code is aborted", () => {
    const { bridge, listeners } = createBridge();
    const created: FakeAudio[] = [];
    render(<Harness bridge={bridge} created={created} />);

    act(() =>
      listeners.failed?.({
        messageId: "m1",
        conversationId: "c1",
        failure: { code: "aborted", message: "已取消", retryable: false },
      }),
    );
    expect(screen.getByTestId("failure")).toHaveTextContent("");

    act(() =>
      listeners.failed?.({
        messageId: "m1",
        conversationId: "c1",
        failure: { code: "network", message: "无法连接语音合成服务。", retryable: true },
      }),
    );
    expect(screen.getByTestId("failure")).toHaveTextContent("无法连接语音合成服务。");
  });

  it("attaches the shared reference output and detaches it when the clip ends", () => {
    const { bridge, listeners } = createBridge();
    const created: FakeAudio[] = [];
    const detach = vi.fn();
    const attach = vi.fn(() => detach);
    render(<Harness attachOutput={attach} bridge={bridge} created={created} />);

    act(() => listeners.audio?.(frame()));
    expect(attach).toHaveBeenCalledWith(created[0]);

    act(() => created[0]?.end());
    expect(detach).toHaveBeenCalledOnce();
  });

  it("detaches the reference output when playback is stopped", () => {
    const { bridge, listeners } = createBridge();
    const created: FakeAudio[] = [];
    const detach = vi.fn();
    render(<Harness attachOutput={() => detach} bridge={bridge} created={created} />);

    act(() => listeners.audio?.(frame()));
    act(() => listeners.stopped?.({ conversationId: "conversation-1" }));
    expect(detach).toHaveBeenCalledOnce();
  });

  it("ignores auto audio and stop signals from other conversations when scoped", () => {
    const { bridge, listeners } = createBridge();
    const created: FakeAudio[] = [];
    render(<Harness bridge={bridge} created={created} scope="conversation-1" />);

    act(() => listeners.audio?.(frame({ conversationId: "conversation-2" })));
    expect(created).toHaveLength(0);

    act(() => listeners.audio?.(frame({ conversationId: "conversation-1" })));
    expect(created).toHaveLength(1);

    // 别的会话停止不能打断本会话播放。
    act(() => listeners.stopped?.({ conversationId: "conversation-2" }));
    expect(created[0]?.pause).not.toHaveBeenCalled();

    act(() => listeners.stopped?.({ conversationId: "conversation-1" }));
    expect(created[0]?.pause).toHaveBeenCalledOnce();
  });

  it("still plays manual narration and honours global stops when scoped", () => {
    const { bridge, listeners } = createBridge();
    const created: FakeAudio[] = [];
    render(<Harness bridge={bridge} created={created} scope="conversation-1" />);

    act(() => listeners.audio?.(frame({ conversationId: null, source: "manual" })));
    expect(created).toHaveLength(1);

    act(() => listeners.stopped?.({ conversationId: null }));
    expect(created[0]?.pause).toHaveBeenCalledOnce();
  });

  it("ignores failures reported for another conversation when scoped", () => {
    const { bridge, listeners } = createBridge();
    const created: FakeAudio[] = [];
    render(<Harness bridge={bridge} created={created} scope="conversation-1" />);

    act(() =>
      listeners.failed?.({
        messageId: "m1",
        conversationId: "conversation-2",
        failure: { code: "network", message: "无法连接语音合成服务。", retryable: true },
      }),
    );
    expect(screen.getByTestId("failure")).toHaveTextContent("");
  });
});

describe("createReferenceOutput", () => {
  it("routes a media element into the shared AudioContext", () => {
    const disconnect = vi.fn();
    const source = { connect: vi.fn(), disconnect };
    const createMediaElementSource = vi.fn(() => source);
    const reference = {
      context: { createMediaElementSource },
    } as unknown as AudioNode;
    const element = document.createElement("audio");

    const attach = createReferenceOutput(reference);
    const detach = attach?.(element as unknown as PlayableAudio);

    expect(createMediaElementSource).toHaveBeenCalledWith(element);
    expect(source.connect).toHaveBeenCalledWith(reference);
    detach?.();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("does nothing when there is no reference bus or the audio is a test double", () => {
    expect(createReferenceOutput(undefined)).toBeUndefined();

    const createMediaElementSource = vi.fn();
    const reference = {
      context: { createMediaElementSource },
    } as unknown as AudioNode;
    const attach = createReferenceOutput(reference);
    expect(attach?.(new FakeAudio("blob:no-element"))).toBeUndefined();
    expect(createMediaElementSource).not.toHaveBeenCalled();
  });
});
