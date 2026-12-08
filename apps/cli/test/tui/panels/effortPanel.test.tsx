import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import { EffortPicker } from "../../../src/tui/panels/EffortPicker";
import type { EffortPickerData } from "../../../src/tui/panels/panel";

const DATA: EffortPickerData = {
  model: "deepseek-chat",
  current: "high",
  options: [
    { level: "low", label: "低" },
    { level: "high", label: "高" },
    { level: "max", label: "最高" },
  ],
};

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function renderPanel(data: EffortPickerData | Error = DATA) {
  const select = vi.fn(async () => {});
  const close = vi.fn();
  const instance = render(
    <EffortPicker
      close={close}
      load={async () => {
        if (data instanceof Error) throw data;
        return data;
      }}
      select={select}
    />,
  );
  await vi.waitFor(() => expect(instance.lastFrame()).not.toContain("正在读取当前档位"));
  return { instance, select, close };
}

describe("EffortPicker", () => {
  it("lists the default row plus the provider's levels and marks the current one", async () => {
    const { instance } = await renderPanel();

    const frame = instance.lastFrame() ?? "";
    expect(frame).toContain("Select reasoning effort");
    expect(frame).toContain("当前模型：deepseek-chat");
    expect(frame).toContain("默认（厂商决定，不发送参数）");
    expect(frame).toContain("低（low）");
    expect(frame).toContain("高（high）");
    expect(frame).toContain("最高（max）");
    // 当前档位在 preview 里打勾，默认行没有勾。
    expect(frame).toContain("✓ 高（high）");
    instance.unmount();
  });

  it("starts on the current level and applies the neighbouring level with arrows", async () => {
    const { instance, select, close } = await renderPanel();

    instance.stdin.write("\u001b[A");
    await tick();
    instance.stdin.write("\r");

    await vi.waitFor(() => expect(select).toHaveBeenCalledWith("low"));
    expect(close).toHaveBeenCalledTimes(1);
    instance.unmount();
  });

  it("moves down to the next level and applies it", async () => {
    const { instance, select } = await renderPanel();

    instance.stdin.write("\u001b[B");
    await tick();
    instance.stdin.write("\r");

    await vi.waitFor(() => expect(select).toHaveBeenCalledWith("max"));
    instance.unmount();
  });

  it("applies the default row when nothing is stored", async () => {
    const { instance, select } = await renderPanel({
      model: "glm-5",
      options: DATA.options,
    });

    expect(instance.lastFrame()).toContain("✓ 默认（厂商决定，不发送参数）");
    instance.stdin.write("\r");

    await vi.waitFor(() => expect(select).toHaveBeenCalledWith(undefined));
    instance.unmount();
  });

  it("closes without writing on Escape", async () => {
    const { instance, select, close } = await renderPanel();

    instance.stdin.write("\u001b");
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(select).not.toHaveBeenCalled();
    instance.unmount();
  });

  it("warns about a stored level the current provider no longer supports", async () => {
    const { instance } = await renderPanel({
      model: "glm-5",
      unsupported: "medium",
      options: DATA.options,
    });

    expect(instance.lastFrame()).toContain("旧档位 medium 不被当前厂商支持");
    instance.unmount();
  });

  it("shows load failures and keeps the panel open", async () => {
    const { instance, close } = await renderPanel(new Error("读取配置失败"));

    expect(instance.lastFrame()).toContain("读取配置失败");
    expect(close).not.toHaveBeenCalled();
    instance.unmount();
  });

  it("keeps the panel open and reports a save failure", async () => {
    const instance = render(
      <EffortPicker
        close={vi.fn()}
        load={async () => DATA}
        select={async () => {
          throw new Error("写入失败");
        }}
      />,
    );
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("高（high）"));

    instance.stdin.write("\r");

    await vi.waitFor(() => expect(instance.lastFrame()).toContain("写入失败"));
    instance.unmount();
  });
});
