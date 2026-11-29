import {
  ActiveInterviewAssistConversationId,
  AUTH_REQUIRED_NOTICE,
  MODEL_REQUIRED_NOTICE,
} from "@answra/shared";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InterviewTextChatPanel } from "../../src/interview/chat/InterviewTextChatPanel";
import { INTERVIEW_INPUT_LEVEL_WINDOW } from "../../src/interview/voice/useInterviewMicrophone";
import { createConversationBridge, resetFloatingBarTestState } from "../support/floatingBarHarness";

const tts = vi.hoisted(() => ({
  stop: vi.fn(),
  failure: undefined as string | undefined,
  dismissFailure: vi.fn(),
}));

vi.mock("../../src/tts/useTtsPlayback", () => ({
  useTtsPlayback: () => tts,
}));

const mic = vi.hoisted(() => ({
  toggle: vi.fn(),
  stop: vi.fn(async () => undefined),
  active: false,
  starting: false,
  error: undefined as string | undefined,
  modelFailure: false,
  needsSignIn: false,
  needsModelSetup: false,
  level: 0,
  levels: [] as number[],
}));

vi.mock("../../src/interview/voice/useInterviewMicrophone", () => ({
  INTERVIEW_INPUT_LEVEL_WINDOW: 48,
  useInterviewMicrophone: () => ({
    active: mic.active,
    starting: mic.starting,
    error: mic.error,
    modelFailure: mic.modelFailure,
    needsSignIn: mic.needsSignIn,
    needsModelSetup: mic.needsModelSetup,
    level: mic.level,
    levels: mic.levels,
    toggle: mic.toggle,
    stop: mic.stop,
  }),
}));

function renderPanel(mode: "rehearsal" | "assist" = "rehearsal") {
  const bridge = {
    ...createConversationBridge(),
    stopTts: vi.fn(),
    speakTts: vi.fn(async () => ({ accepted: true })),
    loginAccount: vi.fn(async () => ({ opened: true })),
  };
  const onConfigureModel = vi.fn();
  render(
    <InterviewTextChatPanel
      mode={mode}
      onClose={() => undefined}
      onConfigureModel={onConfigureModel}
      onModeChange={() => undefined}
      platform={bridge}
    />,
  );
  return { bridge, onConfigureModel };
}

describe("rehearsal microphone", () => {
  beforeEach(() => {
    resetFloatingBarTestState();
    tts.stop.mockReset();
    tts.failure = undefined;
    tts.dismissFailure.mockReset();
    mic.active = false;
    mic.starting = false;
    mic.error = undefined;
    mic.modelFailure = false;
    mic.needsSignIn = false;
    mic.needsModelSetup = false;
    mic.level = 0;
    mic.levels = [];
    mic.toggle.mockReset();
    mic.stop.mockReset().mockResolvedValue(undefined);
  });

  it("keeps a full level wave visible without a manual start button in rehearsal", async () => {
    renderPanel();

    expect(await screen.findByText("语音输入未启动")).toBeInTheDocument();
    const wave = screen.getByRole("img", { name: "麦克风实时音量" });
    expect(wave.children).toHaveLength(INTERVIEW_INPUT_LEVEL_WINDOW);
    expect(screen.queryByRole("button", { name: "开始语音输入" })).not.toBeInTheDocument();
  });

  it("fills the wave from the level window while listening", async () => {
    mic.active = true;
    mic.levels = [0.2, 0.8];
    renderPanel();

    expect(await screen.findByText("正在聆听，说完自动发送给面试官…")).toBeInTheDocument();
    const wave = screen.getByRole("img", { name: "麦克风实时音量" });
    const bars = [...wave.children] as HTMLElement[];
    expect(bars.at(0)?.style.height).toBe("0%");
    expect(bars.at(-2)?.style.height).toBe("20%");
    expect(bars.at(-1)?.style.height).toBe("80%");
  });

  it("keeps the wave in the bottom composer and the header free of a mic button", async () => {
    renderPanel();

    const composer = document.querySelector(".interview-voice-composer");
    expect(composer).not.toBeNull();
    expect(
      within(composer as HTMLElement).getByRole("img", { name: "麦克风实时音量" }),
    ).toBeInTheDocument();
    const header = document.querySelector(".interview-mode-actions");
    expect(header).not.toBeNull();
    expect(
      within(header as HTMLElement).queryByRole("button", { name: "开始语音输入" }),
    ).toBeNull();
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
    button.click();
    expect(bridge.stopTts).toHaveBeenCalledWith({
      conversationId: ActiveInterviewAssistConversationId,
    });
    expect(mic.toggle).toHaveBeenCalledOnce();
    expect(bridge.speakTts).not.toHaveBeenCalled();
  });

  it("offers manual narration only in rehearsal", async () => {
    renderPanel();
    await screen.findByText("我们先从自我介绍开始，请讲讲你最近负责的项目。");
    fireEvent.click(screen.getAllByRole("button", { name: "更多操作" })[0] as HTMLElement);
    expect(screen.getByRole("menuitem", { name: "朗读" })).toBeInTheDocument();
  });

  it("does not offer narration in assist", async () => {
    renderPanel("assist");
    await screen.findByText("说出面试官的问题，我会给你回答建议。");
    fireEvent.click(screen.getAllByRole("button", { name: "更多操作" })[0] as HTMLElement);
    expect(screen.queryByRole("menuitem", { name: "朗读" })).not.toBeInTheDocument();
  });

  it("surfaces microphone errors alongside chat errors", async () => {
    mic.error = "未找到麦克风设备";
    renderPanel();

    expect(await screen.findByText("未找到麦克风设备")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "麦克风实时音量" })).toBeInTheDocument();
  });

  it("offers sign-in and model setup instead of an IPC error when not logged in", async () => {
    mic.error = AUTH_REQUIRED_NOTICE;
    mic.modelFailure = true;
    mic.needsSignIn = true;
    const { bridge, onConfigureModel } = renderPanel();

    expect(await screen.findByText(AUTH_REQUIRED_NOTICE)).toBeInTheDocument();
    expect(screen.queryByText(/Error invoking remote method/u)).not.toBeInTheDocument();
    screen.getByRole("button", { name: "去登录" }).click();
    screen.getByRole("button", { name: "配置本地模型" }).click();

    expect(bridge.loginAccount).toHaveBeenCalledOnce();
    expect(onConfigureModel).toHaveBeenCalledOnce();
  });

  it("offers only model setup when a local endpoint is missing", async () => {
    mic.error = MODEL_REQUIRED_NOTICE;
    mic.modelFailure = true;
    mic.needsModelSetup = true;
    renderPanel();

    expect(await screen.findByText(MODEL_REQUIRED_NOTICE)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "去登录" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "配置本地模型" })).toBeInTheDocument();
  });
});
