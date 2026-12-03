import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import { POINTER } from "../../../../src/tui/chrome/theme";
import type { ProviderPickerData } from "../../../../src/tui/panels/panel";
import { ProviderPicker } from "../../../../src/tui/panels/provider/ProviderPicker";

const deepseek = {
  providerId: "deepseek",
  baseUrl: "https://api.deepseek.com/v1",
  model: "deepseek-chat",
};
const qwen = {
  providerId: "qwen",
  baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  model: "qwen-max",
};

function basePanel(
  overrides: Partial<{
    load: () => Promise<ProviderPickerData>;
    activate: (target: { providerId: string; baseUrl: string }) => Promise<void>;
    addPreset: (providerId: string) => Promise<void>;
    editKey: (providerId: string, apiKey: string) => Promise<void>;
    close: () => void;
  }> = {},
) {
  return {
    activate: vi.fn(async () => {}),
    addPreset: vi.fn(async () => {}),
    editKey: vi.fn(async () => {}),
    close: vi.fn(),
    load: async () => ({
      current: deepseek,
      saved: [qwen],
      keyed: ["deepseek"],
      canEditKeys: true,
    }),
    ...overrides,
  };
}

function lineWith(frame: string, text: string): string {
  return frame.split("\n").find((line) => line.includes(text)) ?? "";
}

describe("ProviderPicker", () => {
  it("lists every catalog vendor, not only the configured one", async () => {
    const props = basePanel();
    const instance = render(
      <ProviderPicker
        {...props}
        load={async () => ({ current: deepseek, saved: [], canEditKeys: true })}
      />,
    );
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("NVIDIA NIM"));

    const frame = instance.lastFrame() ?? "";
    for (const label of ["DeepSeek", "NVIDIA NIM", "OpenAI", "Moonshot Kimi", "MiniMax"]) {
      expect(frame).toContain(label);
    }
    expect(frame).toContain("自定义端点");
    expect(lineWith(frame, "DeepSeek")).toContain("当前");
    expect(lineWith(frame, "NVIDIA NIM")).toContain("未配置");
    instance.unmount();
  });

  it("activates a saved row", async () => {
    const props = basePanel();
    const instance = render(<ProviderPicker {...props} />);
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("qwen-max"));

    instance.stdin.write("\u001b[B");
    await vi.waitFor(() =>
      expect(lineWith(instance.lastFrame() ?? "", "qwen-max")).toContain(POINTER),
    );
    instance.stdin.write("\r");

    await vi.waitFor(() =>
      expect(props.activate).toHaveBeenCalledWith({
        providerId: "qwen",
        baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      }),
    );
    instance.unmount();
  });

  it("opens /config for an unconfigured catalog vendor", async () => {
    const props = basePanel();
    const instance = render(
      <ProviderPicker
        {...props}
        load={async () => ({ current: deepseek, saved: [], canEditKeys: true })}
      />,
    );
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("NVIDIA NIM"));

    instance.stdin.write("\u001b[B");
    await vi.waitFor(() =>
      expect(lineWith(instance.lastFrame() ?? "", "NVIDIA NIM")).toContain(POINTER),
    );
    instance.stdin.write("\r");

    await vi.waitFor(() => expect(props.addPreset).toHaveBeenCalledWith("nvidia"));
    instance.unmount();
  });

  it("does nothing when Enter is pressed on the current row", async () => {
    const props = basePanel();
    const instance = render(<ProviderPicker {...props} />);
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("DeepSeek"));

    instance.stdin.write("\r");
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("qwen-max"));

    expect(props.activate).not.toHaveBeenCalled();
    expect(props.addPreset).not.toHaveBeenCalled();
    instance.unmount();
  });

  it("keeps the list and shows the error when activation fails", async () => {
    const props = basePanel({
      activate: vi.fn(async () => {
        throw new Error("未找到该模型配置");
      }),
    });
    const instance = render(<ProviderPicker {...props} />);
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("qwen-max"));

    instance.stdin.write("\u001b[B");
    await vi.waitFor(() =>
      expect(lineWith(instance.lastFrame() ?? "", "qwen-max")).toContain(POINTER),
    );
    instance.stdin.write("\r");
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("未找到该模型配置"));

    expect(instance.lastFrame() ?? "").toContain("qwen-max");
    instance.unmount();
  });

  it("closes on Esc", async () => {
    const props = basePanel();
    const instance = render(<ProviderPicker {...props} />);
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("NVIDIA NIM"));

    instance.stdin.write("\u001b");
    await vi.waitFor(() => expect(props.close).toHaveBeenCalledTimes(1));
    instance.unmount();
  });

  it("marks a configured vendor without a saved key and edits it with e", async () => {
    const props = basePanel({
      load: async () => ({ current: deepseek, saved: [], keyed: [], canEditKeys: true }),
    });
    const instance = render(<ProviderPicker {...props} />);
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("缺 Key"));

    instance.stdin.write("e");
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("DeepSeek API Key"));

    instance.stdin.write("sk-test");
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("•"));
    instance.stdin.write("\r");

    await vi.waitFor(() => expect(props.editKey).toHaveBeenCalledWith("deepseek", "sk-test"));
    await vi.waitFor(() => expect(instance.lastFrame()).not.toContain("缺 Key"));
    instance.unmount();
  });

  it("edits a key for a vendor that is not configured yet", async () => {
    const props = basePanel({
      load: async () => ({ current: deepseek, saved: [], keyed: [], canEditKeys: true }),
    });
    const instance = render(<ProviderPicker {...props} />);
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("NVIDIA NIM"));

    instance.stdin.write("\u001b[B");
    await vi.waitFor(() =>
      expect(lineWith(instance.lastFrame() ?? "", "NVIDIA NIM")).toContain(POINTER),
    );
    instance.stdin.write("e");
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("NVIDIA NIM API Key"));

    instance.stdin.write("nv-key");
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("•"));
    instance.stdin.write("\r");

    await vi.waitFor(() => expect(props.editKey).toHaveBeenCalledWith("nvidia", "nv-key"));
    await vi.waitFor(() =>
      expect(lineWith(instance.lastFrame() ?? "", "NVIDIA NIM")).toContain("已存 Key"),
    );
    instance.unmount();
  });

  it("keeps the existing key when submitting an empty value", async () => {
    const props = basePanel({
      load: async () => ({ current: deepseek, saved: [], keyed: ["deepseek"], canEditKeys: true }),
    });
    const instance = render(<ProviderPicker {...props} />);
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("DeepSeek"));
    expect(instance.lastFrame() ?? "").not.toContain("缺 Key");

    instance.stdin.write("e");
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("输入 - 清除"));
    instance.stdin.write("\r");

    await vi.waitFor(() => expect(instance.lastFrame()).not.toContain("API Key"));
    expect(props.editKey).not.toHaveBeenCalled();
    expect(instance.lastFrame() ?? "").not.toContain("缺 Key");
    instance.unmount();
  });

  it("clears a provider key only when the value is a dash", async () => {
    const props = basePanel({
      load: async () => ({ current: deepseek, saved: [], keyed: ["deepseek"], canEditKeys: true }),
    });
    const instance = render(<ProviderPicker {...props} />);
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("DeepSeek"));

    instance.stdin.write("e");
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("DeepSeek API Key"));
    instance.stdin.write("-");
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("•"));
    instance.stdin.write("\r");

    await vi.waitFor(() => expect(props.editKey).toHaveBeenCalledWith("deepseek", ""));
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("缺 Key"));
    instance.unmount();
  });

  it("does not offer key editing on a remote target", async () => {
    const props = basePanel({
      load: async () => ({ current: deepseek, saved: [], canEditKeys: false }),
    });
    const instance = render(<ProviderPicker {...props} />);
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("NVIDIA NIM"));

    const frame = instance.lastFrame() ?? "";
    expect(frame).not.toContain("e 改 Key");
    expect(frame).toContain("远程目标的 Key 请在 host 上配置");

    instance.stdin.write("e");
    await vi.waitFor(() => expect(instance.lastFrame()).not.toContain("API Key"));
    expect(props.editKey).not.toHaveBeenCalled();
    instance.unmount();
  });

  it("shows a key status warning without blocking the list", async () => {
    const props = basePanel({
      load: async () => ({
        current: deepseek,
        saved: [],
        canEditKeys: true,
        keyStatusError: "系统凭据库不可用",
      }),
    });
    const instance = render(<ProviderPicker {...props} />);
    await vi.waitFor(() =>
      expect(instance.lastFrame()).toContain("无法读取 Key 状态：系统凭据库不可用"),
    );

    expect(instance.lastFrame() ?? "").toContain("NVIDIA NIM");
    instance.unmount();
  });
});
