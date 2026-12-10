import { render } from "ink-testing-library";
import { describe, expect, it } from "vitest";
import { QueuedPrompts } from "../../../src/tui/transcript/QueuedPrompts";

describe("QueuedPrompts", () => {
  it("renders queued prompt text as a user row without a status label", () => {
    const instance = render(
      <QueuedPrompts
        prompts={[
          {
            id: "queued-1",
            text: "检查一下登录流程",
            imageCount: 2,
            status: "queued",
          },
        ]}
      />,
    );

    const frame = instance.lastFrame() ?? "";
    expect(frame).toContain("检查一下登录流程");
    expect(frame).toContain("[2 张图片]");
    expect(frame).not.toContain("已排队");
    expect(frame).not.toContain("已插入当前回合");
  });

  it("renders sending and steered prompts the same way as queued ones", () => {
    const instance = render(
      <QueuedPrompts
        prompts={[
          { id: "queued-1", text: "继续", imageCount: 0, status: "sending" },
          { id: "queued-2", text: "改用 uv", imageCount: 0, status: "steered" },
        ]}
      />,
    );

    const frame = instance.lastFrame() ?? "";
    expect(frame).toContain("继续");
    expect(frame).toContain("改用 uv");
    expect(frame).not.toContain("正在发送");
    expect(frame).not.toContain("已插入当前回合");
  });

  it("renders nothing when the queue is empty", () => {
    const instance = render(<QueuedPrompts prompts={[]} />);

    expect(instance.lastFrame()).toBe("");
  });
});
