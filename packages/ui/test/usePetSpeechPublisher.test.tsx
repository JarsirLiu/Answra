import type { DesktopBridge } from "@answra/shared";
import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePetSpeechPublisher } from "../src/app/usePetSpeechPublisher";
import { PET_BUBBLE_MAX_CHARS } from "../src/pet/speech";
import { PET_SPEECH_THROTTLE_MS } from "../src/pet/speechThrottle";
import { publishSpeech, resetSpeechFacts } from "../src/session/speechFacts";

function Harness({
  bridge,
  enabled = true,
}: {
  bridge: DesktopBridge | undefined;
  enabled?: boolean;
}) {
  usePetSpeechPublisher(bridge, enabled);
  return null;
}

function bridgeWith(send: (draft: unknown) => void): DesktopBridge {
  return { sendPetSpeech: send } as unknown as DesktopBridge;
}

const draft = {
  actorId: "conversation.general",
  tone: "reply" as const,
  final: false,
};

describe("usePetSpeechPublisher", () => {
  afterEach(() => {
    resetSpeechFacts();
    vi.useRealTimers();
  });

  it("projects and throttles domain text before sending it", () => {
    vi.useFakeTimers();
    const send = vi.fn();
    render(<Harness bridge={bridgeWith(send)} />);

    act(() => publishSpeech({ ...draft, text: "```ts\ncode\n```\n正文" }));
    act(() => publishSpeech({ ...draft, text: "```ts\ncode\n```\n正文更新" }));
    expect(send).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(PET_SPEECH_THROTTLE_MS));
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: "conversation.general", text: "[代码] 正文更新" }),
    );
  });

  it("truncates long replies and skips drafts that project to nothing", () => {
    vi.useFakeTimers();
    const send = vi.fn();
    render(<Harness bridge={bridgeWith(send)} />);

    act(() => publishSpeech({ ...draft, text: "字".repeat(400), final: true }));
    act(() => publishSpeech({ ...draft, text: "   ", final: true }));

    expect(send).toHaveBeenCalledOnce();
    const [sent] = send.mock.calls[0] as [{ text: string }];
    expect([...sent.text]).toHaveLength(PET_BUBBLE_MAX_CHARS + 1);
    expect(sent.text.startsWith("…")).toBe(true);
  });

  it("does not subscribe while the pet is disabled", () => {
    vi.useFakeTimers();
    const send = vi.fn();
    render(<Harness bridge={bridgeWith(send)} enabled={false} />);

    act(() => publishSpeech({ ...draft, text: "不应发出", final: true }));
    act(() => vi.advanceTimersByTime(PET_SPEECH_THROTTLE_MS));
    expect(send).not.toHaveBeenCalled();
  });
});
