import type { AsrSettingsView, DesktopBridge } from "@answra/shared";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AsrSettingsGroup } from "../../src/components/panels/AsrSettingsGroup";

function settingsView(overrides: Partial<AsrSettingsView> = {}): AsrSettingsView {
  return {
    provider: {
      id: "mimo",
      label: "MiMo ASR",
      protocol: "mimo-chat-audio",
      baseUrl: "https://api.xiaomimimo.com/v1",
      model: "mimo-v2.5-asr",
      hasApiKey: true,
      capabilities: {
        streaming: false,
        languages: ["auto", "zh", "en"],
        maxBytes: 10 * 1024 * 1024,
        supportsLanguageHint: true,
      },
    },
    ...overrides,
  };
}

function createBridge(view: AsrSettingsView) {
  const saveAsrSettings = vi.fn(async (patch: unknown) => {
    void patch;
    return view;
  });
  const openExternal = vi.fn(async () => undefined);
  const bridge: DesktopBridge = {
    fitContent: vi.fn(),
    close: vi.fn(),
    getAsrSettings: vi.fn(async () => view),
    openExternal,
    saveAsrSettings,
    revealAsrApiKey: vi.fn(async () => ({ apiKey: "sk-test" })),
  } as unknown as DesktopBridge;
  return { bridge, openExternal, saveAsrSettings };
}

describe("AsrSettingsGroup", () => {
  it("shows the provider form directly and has no local/cloud toggle", async () => {
    const { bridge, saveAsrSettings } = createBridge(settingsView({ provider: null }));
    render(<AsrSettingsGroup bridge={bridge} />);

    expect(await screen.findByRole("heading", { name: "语音识别" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "本地" })).toBeNull();
    expect(screen.queryByRole("button", { name: "云端" })).toBeNull();
    expect(screen.queryByText("使用内置本地模型，音频不离开本机。")).toBeNull();
    expect(screen.getByLabelText("ASR 供应商")).toBeInTheDocument();
    expect(screen.getByLabelText("模型 ID")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "显示密钥" })).toBeNull();
    expect(saveAsrSettings).not.toHaveBeenCalled();
  });

  it("saves the provider chosen from the vendor dropdown", async () => {
    const { bridge, saveAsrSettings } = createBridge(settingsView({ provider: null }));
    render(<AsrSettingsGroup bridge={bridge} />);

    fireEvent.click(await screen.findByRole("button", { name: "ASR 供应商" }));
    fireEvent.click(screen.getByRole("option", { name: "OpenAI" }));

    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(saveAsrSettings).toHaveBeenCalledTimes(1));
    expect(saveAsrSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: expect.objectContaining({
          id: "openai",
          protocol: "openai-transcriptions",
          model: "whisper-1",
        }),
      }),
    );
  });

  it("shows only 已保存 and 已清除 without timing hints", async () => {
    const { bridge } = createBridge(settingsView());
    render(<AsrSettingsGroup bridge={bridge} />);

    fireEvent.click(await screen.findByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.getByText("已保存")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "清除" }));
    await waitFor(() => expect(screen.getByText("已清除")).toBeInTheDocument());
    expect(screen.queryByText(/新建会话|下次会话/)).toBeNull();
  });

  it("opens the vendor API key page from the form link", async () => {
    const { bridge, openExternal } = createBridge(settingsView());
    render(<AsrSettingsGroup bridge={bridge} />);

    fireEvent.click(await screen.findByRole("button", { name: "获取 API Key" }));
    expect(openExternal).toHaveBeenCalledWith("https://platform.xiaomimimo.com/#/console/api-keys");
  });

  it("refills the saved key when switching back to the configured provider", async () => {
    const { bridge } = createBridge(settingsView());
    render(<AsrSettingsGroup bridge={bridge} />);

    const input = (await screen.findByLabelText(/API Key/)) as HTMLInputElement;
    await waitFor(() => expect(input).toHaveValue("sk-test"));

    fireEvent.click(screen.getByRole("button", { name: "ASR 供应商" }));
    fireEvent.click(screen.getByRole("option", { name: "OpenAI" }));
    expect(input).toHaveValue("");
    expect(screen.queryByRole("button", { name: "显示密钥" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "ASR 供应商" }));
    fireEvent.click(screen.getByRole("option", { name: "MiMo ASR" }));

    // 切回已保存的厂商：Key 直接回填（掩码），眼睛可以点开。
    await waitFor(() => expect(input).toHaveValue("sk-test"));
    expect(input).toHaveAttribute("type", "password");
    expect(screen.getByRole("button", { name: "显示密钥" })).toBeInTheDocument();
  });

  it("reveals a saved key only on explicit action", async () => {
    const { bridge } = createBridge(settingsView());
    render(<AsrSettingsGroup bridge={bridge} />);

    const input = (await screen.findByLabelText(/API Key/)) as HTMLInputElement;
    expect(input.type).toBe("password");
    fireEvent.click(screen.getByRole("button", { name: "显示密钥" }));
    await waitFor(() => expect(input.type).toBe("text"));
    expect(input.value).toBe("sk-test");
  });
});
