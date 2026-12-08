import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import { POINTER } from "../../../../src/tui/chrome/theme";
import type { ProviderPickerData } from "../../../../src/tui/panels/panel";
import { ProviderPicker } from "../../../../src/tui/panels/provider/ProviderPicker";
import type {
  ProviderFormData,
  ProviderFormRequest,
} from "../../../../src/tui/panels/provider/providerFormModel";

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

function formData(overrides: Partial<ProviderFormData> = {}): ProviderFormData {
  return {
    providerId: "custom",
    label: "自定义端点",
    baseUrl: "http://127.0.0.1:1234/v1",
    chatModel: "local-model",
    apiKey: "",
    hasKey: false,
    canEditKey: true,
    ...overrides,
  };
}

function basePanel(
  overrides: Partial<{
    load: () => Promise<ProviderPickerData>;
    activate: (target: { providerId: string; baseUrl: string }) => Promise<void>;
    openForm: (request: ProviderFormRequest) => Promise<ProviderFormData>;
    save: (input: unknown) => Promise<void>;
    close: () => void;
  }> = {},
) {
  return {
    activate: vi.fn(async () => {}),
    openForm: vi.fn(async (request: ProviderFormRequest) =>
      request.kind === "new"
        ? formData({
            providerId: request.providerId,
            label: request.providerId,
            baseUrl: "",
            chatModel: "",
          })
        : formData(),
    ),
    save: vi.fn(async () => {}),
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
    for (const label of [
      "DeepSeek",
      "NVIDIA NIM",
      "OpenAI",
      "智谱 GLM",
      "Moonshot Kimi",
      "MiniMax",
      "MiMo",
      "OpenCode Go",
    ]) {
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

  it("opens the form for the current provider on Enter", async () => {
    const props = basePanel();
    const instance = render(<ProviderPicker {...props} />);
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("DeepSeek"));

    instance.stdin.write("\r");

    await vi.waitFor(() => expect(props.openForm).toHaveBeenCalledWith({ kind: "current" }));
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("Chat 模型"));
    // CLI coding 只用 chat 路由；桌面答题的 Answer 模型不进 CLI 表单。
    expect(instance.lastFrame()).not.toContain("Answer 模型");
    instance.unmount();
  });

  it("opens the form for an unconfigured catalog vendor", async () => {
    const props = basePanel({
      load: async () => ({ current: deepseek, saved: [], canEditKeys: true }),
    });
    const instance = render(<ProviderPicker {...props} />);
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("NVIDIA NIM"));

    instance.stdin.write("\u001b[B");
    await vi.waitFor(() =>
      expect(lineWith(instance.lastFrame() ?? "", "NVIDIA NIM")).toContain(POINTER),
    );
    instance.stdin.write("\r");

    await vi.waitFor(() =>
      expect(props.openForm).toHaveBeenCalledWith({ kind: "new", providerId: "nvidia" }),
    );
    instance.unmount();
  });

  it("edits a saved row with e", async () => {
    const props = basePanel();
    const instance = render(<ProviderPicker {...props} />);
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("qwen-max"));

    instance.stdin.write("\u001b[B");
    await vi.waitFor(() =>
      expect(lineWith(instance.lastFrame() ?? "", "qwen-max")).toContain(POINTER),
    );
    instance.stdin.write("e");

    await vi.waitFor(() =>
      expect(props.openForm).toHaveBeenCalledWith({
        kind: "saved",
        target: {
          providerId: "qwen",
          baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        },
      }),
    );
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

  it("locks the endpoint and hides the key on a remote target", async () => {
    const props = basePanel({
      load: async () => ({ current: deepseek, saved: [], canEditKeys: false }),
      openForm: vi.fn(async () =>
        formData({
          providerId: "deepseek",
          label: "DeepSeek",
          baseUrl: "https://api.deepseek.com/v1",
          canEditKey: false,
          apiKeyManagedRemotely: true,
        }),
      ),
    });
    const instance = render(<ProviderPicker {...props} />);
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("DeepSeek"));

    instance.stdin.write("\r");
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("Chat 模型"));

    const frame = instance.lastFrame() ?? "";
    expect(frame).toContain("由 host 管理");
    expect(frame).not.toContain("粘贴 API Key");
    expect(frame).not.toContain("输入 - 清除");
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
