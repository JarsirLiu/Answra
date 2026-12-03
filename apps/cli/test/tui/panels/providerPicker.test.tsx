import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import { ProviderPicker } from "../../../src/tui/panels/ProviderPicker";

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

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function basePanel(
  overrides: Partial<{
    load: () => Promise<{ current?: typeof deepseek; saved: readonly (typeof qwen)[] }>;
    activate: (target: { providerId: string; baseUrl: string }) => Promise<void>;
    addPreset: (providerId: string) => Promise<void>;
    close: () => void;
  }> = {},
) {
  return {
    activate: vi.fn(async () => {}),
    addPreset: vi.fn(async () => {}),
    close: vi.fn(),
    load: async () => ({ current: deepseek, saved: [qwen] }),
    ...overrides,
  };
}

describe("ProviderPicker", () => {
  it("shows the current provider first and activates a saved row", async () => {
    const props = basePanel();
    const instance = render(<ProviderPicker {...props} />);
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("DeepSeek"));

    const frame = instance.lastFrame() ?? "";
    expect(frame).toContain("厂商");
    expect(frame).toContain("qwen-max");
    expect(frame).toContain("添加厂商");

    instance.stdin.write("\u001b[B");
    await tick();
    instance.stdin.write("\r");
    await tick();

    expect(props.activate).toHaveBeenCalledWith({
      providerId: "qwen",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    });
    instance.unmount();
  });

  it("opens the preset list with a and adds the selected preset", async () => {
    const props = basePanel();
    const instance = render(<ProviderPicker {...props} />);
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("添加厂商"));

    instance.stdin.write("a");
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("NVIDIA NIM"));

    instance.stdin.write("\r");
    await tick();

    expect(props.addPreset).toHaveBeenCalledWith("nvidia");
    instance.unmount();
  });

  it("returns to the saved list when Esc is pressed in the preset stage", async () => {
    const props = basePanel();
    const instance = render(<ProviderPicker {...props} />);
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("添加厂商"));

    instance.stdin.write("a");
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("NVIDIA NIM"));

    instance.stdin.write("\u001b");
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("qwen-max"));

    expect(props.close).not.toHaveBeenCalled();
    instance.unmount();
  });

  it("keeps the list and shows the error when activation fails", async () => {
    const props = basePanel({
      activate: vi.fn(async () => {
        throw new Error("未找到该模型配置");
      }),
    });
    const instance = render(<ProviderPicker {...props} />);
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("DeepSeek"));

    instance.stdin.write("\u001b[B");
    await tick();
    instance.stdin.write("\r");
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("未找到该模型配置"));

    expect(instance.lastFrame() ?? "").toContain("qwen-max");
    instance.unmount();
  });

  it("closes on Esc in the saved stage", async () => {
    const props = basePanel();
    const instance = render(<ProviderPicker {...props} />);
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("添加厂商"));

    instance.stdin.write("\u001b");
    await vi.waitFor(() => expect(props.close).toHaveBeenCalledTimes(1));
    instance.unmount();
  });

  it("offers add and a hint when nothing is saved yet", async () => {
    const instance = render(
      <ProviderPicker
        activate={vi.fn(async () => {})}
        addPreset={vi.fn(async () => {})}
        close={vi.fn()}
        load={async () => ({ saved: [] })}
      />,
    );
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("还没有已保存厂商"));

    const frame = instance.lastFrame() ?? "";
    expect(frame).toContain("添加厂商");
    instance.unmount();
  });
});
