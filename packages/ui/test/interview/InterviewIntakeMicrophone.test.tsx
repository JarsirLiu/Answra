import { AUTH_REQUIRED_NOTICE } from "@answra/shared";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InterviewIntakePanel } from "../../src/interview/intake/InterviewIntakePanel";
import type { InterviewVoiceHandle } from "../../src/interview/voice/useInterviewVoice";
import { createConversationBridge, resetFloatingBarTestState } from "../support/floatingBarHarness";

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

function renderPanel(
  options: {
    voice?: InterviewVoiceHandle;
    starting?: boolean;
    onStartRehearsal?: () => Promise<void>;
  } = {},
) {
  const bridge = {
    ...createConversationBridge(),
    loginAccount: vi.fn(async () => ({ opened: true })),
  };
  const onConfigureModel = vi.fn();
  const onStartRehearsal = options.onStartRehearsal ?? (async () => undefined);
  render(
    <InterviewIntakePanel
      onClose={() => undefined}
      onConfigureModel={onConfigureModel}
      onReopenOnboarding={vi.fn(async () => undefined)}
      onStartRehearsal={onStartRehearsal}
      platform={bridge}
      starting={options.starting ?? false}
      voice={options.voice ?? createVoice()}
    />,
  );
  return { onStartRehearsal, bridge, onConfigureModel };
}

describe("interview intake voice conversation", () => {
  beforeEach(() => {
    resetFloatingBarTestState();
  });

  it("starts in voice mode with a labelled microphone action", async () => {
    const voice = createVoice();
    renderPanel({ voice });

    const button = await screen.findByRole("button", { name: "开始语音对话" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    expect(button.querySelector("svg")).toHaveClass("lucide-mic-off");
    expect(screen.getByRole("img", { name: "麦克风实时音量" })).toBeInTheDocument();
    expect(screen.queryByLabelText("输入消息")).not.toBeInTheDocument();

    button.click();
    expect(voice.stopSpeech).toHaveBeenCalled();
    expect(voice.toggle).toHaveBeenCalledOnce();
  });

  it("switches to a stop action once capture is active", async () => {
    renderPanel({ voice: createVoice({ active: true, levels: [0.2, 0.4] }) });

    const button = await screen.findByRole("button", { name: "停止语音对话" });
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(button.querySelector("svg")).toHaveClass("lucide-mic");
  });

  it("stops capture when switching to the keyboard and restores the wave", async () => {
    const voice = createVoice({ active: true });
    renderPanel({ voice });

    fireEvent.click(await screen.findByRole("button", { name: "用键盘输入" }));
    await waitFor(() => expect(voice.stop).toHaveBeenCalledOnce());
    expect(await screen.findByLabelText("输入消息")).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "麦克风实时音量" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "用语音输入" }));
    expect(await screen.findByRole("img", { name: "麦克风实时音量" })).toBeInTheDocument();
  });

  it("surfaces microphone failures without blocking the chat", async () => {
    renderPanel({
      voice: createVoice({ error: "麦克风权限被拒绝或已取消" }),
    });

    expect(await screen.findByText("麦克风权限被拒绝或已取消")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "麦克风实时音量" })).toBeInTheDocument();
  });

  it("disables the rehearsal action while the stage switch is running", async () => {
    renderPanel({ starting: true });

    expect(await screen.findByRole("button", { name: "开始面试演练" })).toBeDisabled();
  });

  it("offers login and model setup instead of an IPC error when voice needs auth", async () => {
    const { bridge, onConfigureModel } = renderPanel({
      voice: createVoice({
        error: AUTH_REQUIRED_NOTICE,
        modelFailure: true,
        needsSignIn: true,
      }),
    });

    expect(await screen.findByText(AUTH_REQUIRED_NOTICE)).toBeInTheDocument();
    expect(screen.queryByText(/Error invoking remote method/u)).not.toBeInTheDocument();
    screen.getByRole("button", { name: "去登录" }).click();
    screen.getByRole("button", { name: "配置本地模型" }).click();

    expect(bridge.loginAccount).toHaveBeenCalledOnce();
    expect(onConfigureModel).toHaveBeenCalledOnce();
  });
});
