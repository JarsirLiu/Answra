/** 演练的「开始面试演练」按钮：进门不请求模型，确认后才开麦并提交开场。 */
import type { ConversationMessage, InterviewChatOpenResult } from "@answra/shared";
import { ActiveInterviewConversationId } from "@answra/shared";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InterviewTextChatPanel } from "../../src/interview/chat/InterviewTextChatPanel";
import type { InterviewVoiceHandle } from "../../src/interview/voice/useInterviewVoice";
import { createConversationBridge, resetFloatingBarTestState } from "../support/floatingBarHarness";

const OPENING = "我们先从自我介绍开始，请讲讲你最近负责的项目。";

function createVoice(overrides: Partial<InterviewVoiceHandle> = {}): InterviewVoiceHandle {
  return {
    active: false,
    starting: false,
    level: 0,
    levels: [],
    modelFailure: false,
    needsSignIn: false,
    needsModelSetup: false,
    toggle: vi.fn(),
    start: vi.fn(async () => undefined),
    stopSpeech: vi.fn(),
    stop: vi.fn(async () => undefined),
    dismissTtsFailure: vi.fn(),
    ...overrides,
  };
}

function openingResult(): InterviewChatOpenResult {
  return {
    snapshot: {
      conversationId: ActiveInterviewConversationId,
      lastSeq: 0,
      messages: [
        {
          id: "rehearsal-opening",
          role: "assistant",
          text: OPENING,
          images: [],
          status: "complete",
        },
      ],
    },
    turnId: "turn-1",
  };
}

function renderPanel(
  options: {
    voice?: InterviewVoiceHandle;
    begin?: () => Promise<InterviewChatOpenResult>;
    beginning?: boolean;
    messages?: ConversationMessage[];
  } = {},
) {
  const bridge = {
    ...createConversationBridge(
      options.messages
        ? [
            {
              conversationId: ActiveInterviewConversationId,
              lastSeq: 0,
              messages: options.messages,
            },
          ]
        : [],
    ),
    stopTts: vi.fn(),
    speakTts: vi.fn(async () => ({ accepted: true })),
  };
  const voice = options.voice ?? createVoice();
  const begin = options.begin ?? vi.fn(async () => openingResult());

  render(
    <InterviewTextChatPanel
      beginningRehearsal={options.beginning}
      conversationId={ActiveInterviewConversationId}
      historyHasMore={false}
      historyLoading={false}
      mode="rehearsal"
      onBeginRehearsal={begin}
      onClose={() => undefined}
      onConfigureModel={() => undefined}
      onDeleteConversation={vi.fn(async () => undefined)}
      onHistoryOpen={vi.fn()}
      onLoadMoreHistory={vi.fn()}
      onModeChange={() => undefined}
      onNewConversation={vi.fn(async () => undefined)}
      onResumeConversation={vi.fn()}
      platform={bridge}
      sessions={[]}
      voice={voice}
    />,
  );
  return { bridge, begin, voice };
}

describe("rehearsal start button", () => {
  beforeEach(resetFloatingBarTestState);

  it("waits for confirmation instead of requesting the model on entry", async () => {
    const { begin, voice } = renderPanel();

    expect(await screen.findByRole("button", { name: "开始面试演练" })).toBeInTheDocument();
    expect(begin).not.toHaveBeenCalled();
    expect(voice.start).not.toHaveBeenCalled();
    expect(screen.queryByText(OPENING)).not.toBeInTheDocument();
  });

  it("starts capture in the click gesture and submits the opening turn", async () => {
    const { begin, voice } = renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "开始面试演练" }));

    await waitFor(() => expect(begin).toHaveBeenCalledOnce());
    expect(voice.start).toHaveBeenCalledOnce();
    // getUserMedia 必须在用户手势里发起：开麦先于 await 的模型请求。
    expect(vi.mocked(voice.start).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(begin).mock.invocationCallOrder[0] ?? 0,
    );
    expect(await screen.findByText(OPENING)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "开始面试演练" })).not.toBeInTheDocument();
  });

  it("keeps the button for a retry and releases capture when the opening fails", async () => {
    const begin = vi.fn(async (): Promise<InterviewChatOpenResult> => {
      throw new Error("开场失败");
    });
    const voice = createVoice();
    renderPanel({ begin, voice });

    fireEvent.click(await screen.findByRole("button", { name: "开始面试演练" }));

    expect(await screen.findByText("开场失败")).toBeInTheDocument();
    await waitFor(() => expect(voice.stop).toHaveBeenCalledOnce());
    expect(await screen.findByRole("button", { name: "开始面试演练" })).toBeInTheDocument();
  });

  it("does not offer a second start once the session has messages", async () => {
    renderPanel({
      messages: [
        { id: "opening", role: "assistant", text: OPENING, images: [], status: "complete" },
      ],
    });

    expect(await screen.findByText(OPENING)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "开始面试演练" })).not.toBeInTheDocument();
  });
});
