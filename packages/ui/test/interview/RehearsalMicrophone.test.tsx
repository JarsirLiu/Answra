import type { ConversationMessage, ConversationSessionSummary } from "@answra/shared";
import {
  ActiveInterviewAssistConversationId,
  ActiveInterviewConversationId,
  AUTH_REQUIRED_NOTICE,
  MODEL_REQUIRED_NOTICE,
} from "@answra/shared";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InterviewTextChatPanel } from "../../src/interview/chat/InterviewTextChatPanel";
import { toDisplayLevel, VOICE_LEVEL_WINDOW } from "../../src/voice/levels";
import { createConversationBridge, resetFloatingBarTestState } from "../support/floatingBarHarness";

/**
 * 面板只投影窗口根的语音宿主；这里用可变的假 handle 驱动状态，
 * 断言的是「面板对宿主做了什么」，不再关心采集实现。
 */
const voice = vi.hoisted(() => ({
  active: false,
  starting: false,
  error: undefined as string | undefined,
  modelFailure: false,
  needsSignIn: false,
  needsModelSetup: false,
  level: 0,
  levels: [] as number[],
  ttsFailure: undefined as string | undefined,
  toggle: vi.fn(),
  start: vi.fn(async () => undefined),
  stopSpeech: vi.fn(),
  stop: vi.fn(async () => undefined),
  dismissTtsFailure: vi.fn(),
}));

function voiceHandle() {
  return {
    active: voice.active,
    starting: voice.starting,
    error: voice.error,
    modelFailure: voice.modelFailure,
    needsSignIn: voice.needsSignIn,
    needsModelSetup: voice.needsModelSetup,
    level: voice.level,
    levels: voice.levels,
    ttsFailure: voice.ttsFailure,
    toggle: voice.toggle,
    start: voice.start,
    stopSpeech: voice.stopSpeech,
    stop: voice.stop,
    dismissTtsFailure: voice.dismissTtsFailure,
  };
}

function renderPanel(
  mode: "rehearsal" | "assist" = "rehearsal",
  overrides: Partial<ReturnType<typeof historyProps>> = {},
  /** 演练面板只在「已开始」后出现：默认预置开场白；空会话用例显式传 empty。 */
  options: { empty?: boolean; messages?: ConversationMessage[] } = {},
) {
  const activeId =
    mode === "rehearsal" ? ActiveInterviewConversationId : ActiveInterviewAssistConversationId;
  const bridge = {
    ...createConversationBridge(
      options.messages
        ? [{ conversationId: activeId, lastSeq: 0, messages: options.messages }]
        : [],
    ),
    stopTts: vi.fn(),
    speakTts: vi.fn(async () => ({ accepted: true })),
    loginAccount: vi.fn(async () => ({ opened: true })),
    newInterviewConversation: vi.fn(async () => ({
      snapshot: { conversationId: activeId, lastSeq: 0, messages: [] },
    })),
    clearInterviewConversation: vi.fn(async () => ({
      conversationId: activeId,
      lastSeq: 0,
      messages: [],
    })),
  };
  if (mode === "rehearsal" && !options.empty) void bridge.beginInterviewRehearsal(activeId);
  const onConfigureModel = vi.fn();
  const onNewConversation = vi.fn(async () => undefined);
  const history = { ...historyProps(), ...overrides };
  render(
    <InterviewTextChatPanel
      {...history}
      conversationId={activeId}
      mode={mode}
      onClose={() => undefined}
      onConfigureModel={onConfigureModel}
      onModeChange={() => undefined}
      onNewConversation={onNewConversation}
      platform={bridge}
      voice={voiceHandle()}
    />,
  );
  return { bridge, history, onConfigureModel, onNewConversation };
}

function historyProps() {
  return {
    sessions: [] as readonly ConversationSessionSummary[],
    historyHasMore: false,
    historyLoading: false,
    onHistoryOpen: vi.fn(),
    onLoadMoreHistory: vi.fn(),
    onResumeConversation: vi.fn(),
    onDeleteConversation: vi.fn(async () => undefined),
  };
}

describe("rehearsal microphone", () => {
  beforeEach(() => {
    resetFloatingBarTestState();
    voice.toggle.mockReset();
    voice.start.mockReset().mockResolvedValue(undefined);
    voice.stopSpeech.mockReset();
    voice.stop.mockReset().mockResolvedValue(undefined);
    voice.dismissTtsFailure.mockReset();
    voice.active = false;
    voice.starting = false;
    voice.error = undefined;
    voice.modelFailure = false;
    voice.needsSignIn = false;
    voice.needsModelSetup = false;
    voice.level = 0;
    voice.levels = [];
    voice.ttsFailure = undefined;
  });

  it("shows the empty-session hint without starting the model on open", async () => {
    const { bridge } = renderPanel("rehearsal", {}, { empty: true });

    expect(await screen.findByText("点击麦克风开始演练")).toBeInTheDocument();
    expect(await screen.findByRole("img", { name: "麦克风实时音量" })).toBeInTheDocument();
    expect(screen.queryByText(/正在聆听/u)).not.toBeInTheDocument();
    expect(screen.queryByText(/语音输入未启动/u)).not.toBeInTheDocument();
    const wave = screen.getByRole("img", { name: "麦克风实时音量" });
    expect(wave.children).toHaveLength(VOICE_LEVEL_WINDOW);
    const startButton = screen.getByRole("button", { name: "开始监听" });
    expect(startButton).toBeInTheDocument();
    // 未监听时必须显式显示关闭态，不能让普通 Mic 图标看着像已经开着。
    expect(startButton.querySelector("svg")).toHaveClass("lucide-mic-off");
    // 进入面板只是读取空会话，不触发开场，也不加载任何消息。
    expect(bridge.beginInterviewRehearsal).not.toHaveBeenCalled();
    expect(
      screen.queryByText("我们先从自我介绍开始，请讲讲你最近负责的项目。"),
    ).not.toBeInTheDocument();
  });

  it("amplifies raw RMS so the wave visibly moves while listening", async () => {
    voice.active = true;
    voice.levels = [0.02, 0.08];
    renderPanel();

    const wave = await screen.findByRole("img", { name: "麦克风实时音量" });
    const bars = [...wave.children] as HTMLElement[];
    const height = (level: number) => `${Math.round(toDisplayLevel(level) * 100)}%`;
    expect(bars.at(0)?.style.height).toBe("0%");
    expect(bars.at(-2)?.style.height).toBe(height(0.02));
    expect(bars.at(-1)?.style.height).toBe(height(0.08));
    expect(bars.at(-1)?.style.height).not.toBe(bars.at(-2)?.style.height);
  });

  it("puts the interrupt mic to the right of the wave, not in the header", async () => {
    voice.active = true;
    renderPanel();

    const composer = document.querySelector(".interview-voice-composer");
    expect(composer).not.toBeNull();
    const wave = within(composer as HTMLElement).getByRole("img", { name: "麦克风实时音量" });
    const button = within(composer as HTMLElement).getByRole("button", {
      name: "停止监听（中断对话）",
    });
    expect(button.querySelector("svg")).toHaveClass("lucide-mic");
    expect(wave.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const header = document.querySelector(".interview-mode-actions");
    expect(header).not.toBeNull();
    expect(
      within(header as HTMLElement).queryByRole("button", { name: "停止监听（中断对话）" }),
    ).toBeNull();
  });

  it("stops listening and cancels the current reply when the interrupt mic is clicked", async () => {
    voice.active = true;
    renderPanel();

    screen.getByRole("button", { name: "停止监听（中断对话）" }).click();
    expect(voice.toggle).toHaveBeenCalledOnce();
  });

  it("offers new conversation and clear in the interview header", async () => {
    const { bridge, onNewConversation } = renderPanel();

    (await screen.findByRole("button", { name: "新建对话" })).click();
    expect(onNewConversation).toHaveBeenCalledOnce();

    // 开场消息加载后按钮名才从「暂无可清空的对话」变回「清空对话历史」。
    (await screen.findByRole("button", { name: "清空对话历史" })).click();
    await waitFor(() =>
      expect(bridge.clearInterviewConversation).toHaveBeenCalledWith(
        ActiveInterviewConversationId,
        "rehearsal",
      ),
    );
  });

  it("lists role-scoped history and resumes a session", async () => {
    const { history } = renderPanel("rehearsal", {
      sessions: [
        {
          conversationId: "iv-rehearsal-old",
          scope: "interview",
          title: "上一次演练",
          messageCount: 4,
          createdAt: "2026-11-28T08:00:00.000Z",
          updatedAt: "2026-11-28T09:00:00.000Z",
        },
      ],
    });

    (await screen.findByRole("button", { name: "查看会话历史" })).click();
    expect(await screen.findByText("上一次演练")).toBeInTheDocument();
    expect(history.onHistoryOpen).toHaveBeenCalledOnce();

    screen.getByRole("button", { name: "继续会话 iv-rehearsal-old" }).click();
    expect(history.onResumeConversation).toHaveBeenCalledWith("iv-rehearsal-old");
  });

  it("hides the text composer in rehearsal and keeps it in assist", async () => {
    renderPanel();
    expect(await screen.findByText("面试演练")).toBeInTheDocument();
    expect(screen.queryByLabelText("输入消息")).not.toBeInTheDocument();

    renderPanel("assist");
    expect(await screen.findByText("面试辅助")).toBeInTheDocument();
    expect(screen.getByLabelText("输入消息")).toBeInTheDocument();
  });

  it("lets assist speak through the microphone without any narration action", async () => {
    const { bridge } = renderPanel("assist");

    const button = await screen.findByRole("button", { name: "开始语音输入" });
    expect(button.querySelector("svg")).toHaveClass("lucide-mic-off");
    button.click();
    // 开麦前先打断朗读：面板只通知宿主，播放器与主进程合成都由宿主一侧收口。
    expect(voice.stopSpeech).toHaveBeenCalledOnce();
    expect(voice.toggle).toHaveBeenCalledOnce();
    expect(bridge.speakTts).not.toHaveBeenCalled();
  });

  it("offers manual narration only in rehearsal", async () => {
    renderPanel();
    await screen.findByText("我们先从自我介绍开始，请讲讲你最近负责的项目。");
    fireEvent.click(screen.getAllByRole("button", { name: "更多操作" })[0] as HTMLElement);
    expect(screen.getByRole("menuitem", { name: "朗读" })).toBeInTheDocument();
  });

  it("does not offer narration in assist", async () => {
    renderPanel(
      "assist",
      {},
      {
        messages: [
          {
            id: "assist-reply",
            role: "assistant",
            text: "说出面试官的问题，我会给你回答建议。",
            images: [],
            status: "complete",
          },
        ],
      },
    );
    await screen.findByText("说出面试官的问题，我会给你回答建议。");
    fireEvent.click(screen.getAllByRole("button", { name: "更多操作" })[0] as HTMLElement);
    expect(screen.queryByRole("menuitem", { name: "朗读" })).not.toBeInTheDocument();
  });

  it("surfaces microphone errors alongside chat errors", async () => {
    voice.error = "未找到麦克风设备";
    renderPanel();

    expect(await screen.findByText("未找到麦克风设备")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "麦克风实时音量" })).toBeInTheDocument();
  });

  it("offers sign-in and model setup instead of an IPC error when not logged in", async () => {
    voice.error = AUTH_REQUIRED_NOTICE;
    voice.modelFailure = true;
    voice.needsSignIn = true;
    const { bridge, onConfigureModel } = renderPanel();

    expect(await screen.findByText(AUTH_REQUIRED_NOTICE)).toBeInTheDocument();
    expect(screen.queryByText(/Error invoking remote method/u)).not.toBeInTheDocument();
    screen.getByRole("button", { name: "去登录" }).click();
    screen.getByRole("button", { name: "配置本地模型" }).click();

    expect(bridge.loginAccount).toHaveBeenCalledOnce();
    expect(onConfigureModel).toHaveBeenCalledOnce();
  });

  it("offers only model setup when a local endpoint is missing", async () => {
    voice.error = MODEL_REQUIRED_NOTICE;
    voice.modelFailure = true;
    voice.needsModelSetup = true;
    renderPanel();

    expect(await screen.findByText(MODEL_REQUIRED_NOTICE)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "去登录" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "配置本地模型" })).toBeInTheDocument();
  });
});
