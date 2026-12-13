import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InterviewIntakePanel } from "../../src/interview/intake/InterviewIntakePanel";
import type { InterviewVoiceHandle } from "../../src/interview/voice/useInterviewVoice";
import { createConversationBridge, resetFloatingBarTestState } from "../support/floatingBarHarness";

const IMAGE_DATA_URL = "data:image/png;base64,QUJD";

function createVoice(): InterviewVoiceHandle {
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
  };
}

function renderIntake(voice = createVoice()): ReturnType<typeof createConversationBridge> {
  const bridge = createConversationBridge();
  render(
    <InterviewIntakePanel
      onClose={() => undefined}
      onReopenOnboarding={vi.fn(async () => undefined)}
      onStartRehearsal={vi.fn(async () => undefined)}
      platform={bridge}
      starting={false}
      voice={voice}
    />,
  );
  return bridge;
}

function pasteImage(input: HTMLElement, file: File): void {
  fireEvent.paste(input, { clipboardData: { files: [file] } });
}

/** 图片附件在键盘输入态才可见；先切到键盘，再粘贴。 */
async function openTextComposer(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole("button", { name: "用键盘输入" }));
  return await screen.findByLabelText("输入消息");
}

describe("interview intake image input", () => {
  beforeEach(() => {
    resetFloatingBarTestState();
  });

  it("previews a pasted screenshot and sends it with the message", async () => {
    vi.mocked(URL.createObjectURL).mockReturnValue(IMAGE_DATA_URL);
    const bridge = renderIntake();

    const input = await openTextComposer();
    pasteImage(input, new File(["png"], "简历截图.png", { type: "image/png" }));

    expect(await screen.findByAltText("待发送截图预览")).toHaveAttribute("src", IMAGE_DATA_URL);
    expect(screen.getByText("简历截图.png")).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "这是我的简历截图" } });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() => expect(bridge.sendInterviewIntakeMessage).toHaveBeenCalledOnce());
    expect(bridge.sendInterviewIntakeMessage).toHaveBeenCalledWith("这是我的简历截图", [
      { name: "简历截图.png", dataUrl: IMAGE_DATA_URL },
    ]);
    await waitFor(() => expect(screen.queryByAltText("待发送截图预览")).not.toBeInTheDocument());
  });

  it("sends a screenshot without any text", async () => {
    vi.mocked(URL.createObjectURL).mockReturnValue(IMAGE_DATA_URL);
    const bridge = renderIntake();

    const input = await openTextComposer();
    pasteImage(input, new File(["png"], "截图.png", { type: "image/png" }));
    expect(await screen.findByAltText("待发送截图预览")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() => expect(bridge.sendInterviewIntakeMessage).toHaveBeenCalledOnce());
    expect(bridge.sendInterviewIntakeMessage).toHaveBeenCalledWith("", [
      { name: "截图.png", dataUrl: IMAGE_DATA_URL },
    ]);
    await waitFor(() => expect(screen.queryByAltText("待发送截图预览")).not.toBeInTheDocument());
  });

  it("ignores pasted files that are not images", async () => {
    renderIntake();

    const input = await openTextComposer();
    pasteImage(input, new File(["text"], "notes.txt", { type: "text/plain" }));

    expect(screen.queryByAltText("待发送截图预览")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "发送消息" })).toBeDisabled();
  });
});
