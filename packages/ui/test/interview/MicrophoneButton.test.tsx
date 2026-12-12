import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MicrophoneButton } from "../../src/interview/voice/MicrophoneButton";

function renderButton(overrides: Partial<Parameters<typeof MicrophoneButton>[0]> = {}): {
  onClick: ReturnType<typeof vi.fn>;
} {
  const onClick = vi.fn();
  render(
    <MicrophoneButton
      active={false}
      offLabel="开始语音输入"
      onLabel="停止语音输入"
      onClick={onClick}
      {...overrides}
    />,
  );
  return { onClick };
}

describe("MicrophoneButton", () => {
  it("shows the closed state while capture is off", () => {
    renderButton();

    const button = screen.getByRole("button", { name: "开始语音输入" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    expect(button.querySelector("svg")).toHaveClass("lucide-mic-off");
  });

  it("shows the live state while capture is on", () => {
    renderButton({ active: true });

    const button = screen.getByRole("button", { name: "停止语音输入" });
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(button.querySelector("svg")).toHaveClass("lucide-mic");
  });

  it("keeps the accessible name describing the action, not the state", () => {
    const { onClick } = renderButton();
    screen.getByRole("button", { name: "开始语音输入" }).click();

    expect(onClick).toHaveBeenCalledOnce();
  });

  it("blocks clicks while disabled and defaults to the header size", () => {
    const { onClick } = renderButton({ disabled: true });

    const button = screen.getByRole("button", { name: "开始语音输入" });
    expect(button).toBeDisabled();
    button.click();
    expect(onClick).not.toHaveBeenCalled();
    expect(button.querySelector("svg")).toHaveAttribute("width", "12");
  });

  it("uses the larger icon in the bottom voice bar", () => {
    renderButton({ size: "md" });

    expect(
      screen.getByRole("button", { name: "开始语音输入" }).querySelector("svg"),
    ).toHaveAttribute("width", "14");
  });
});
