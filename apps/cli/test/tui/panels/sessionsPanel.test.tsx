import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import { POINTER } from "../../../src/tui/chrome/theme";
import { SessionsPanel } from "../../../src/tui/panels/SessionsPanel";

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function session(id: string, title = `title-${id}`) {
  return {
    conversationId: id,
    scope: "coding" as const,
    title,
    messageCount: 1,
    createdAt: "2026-11-17T09:28:00.000Z",
    updatedAt: "2026-11-17T09:28:00.000Z",
  };
}

describe("SessionsPanel", () => {
  it("lists sessions, marks the current one, and resumes the picked session", async () => {
    const resume = vi.fn(async () => {});
    const close = vi.fn();
    const instance = render(
      <SessionsPanel
        close={close}
        load={async () => ({
          current: "conversation-a",
          sessions: [session("conversation-a"), session("conversation-b")],
        })}
        remove={vi.fn()}
        stop={vi.fn()}
        resume={resume}
      />,
    );
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("title-conversation-a"));

    const frame = instance.lastFrame() ?? "";
    expect(frame).toContain("Ctrl+D 删除");
    expect(frame).toContain("conversa");
    expect(frame).toContain("title-conversation-b");
    expect(frame).not.toContain("Current session");
    const focusedLine = frame.split("\n").find((line) => line.includes("title-conversation-a"));
    expect(focusedLine).toContain(`${POINTER}   conversa`);

    instance.stdin.write("\u001b[B");
    await tick();
    instance.stdin.write("\r");
    await vi.waitFor(() => expect(resume).toHaveBeenCalledWith("conversation-b"));
    expect(close).toHaveBeenCalledTimes(1);
    instance.unmount();
  });

  it("keeps session columns aligned and titles on one line", async () => {
    const instance = render(
      <SessionsPanel
        close={vi.fn()}
        load={async () => ({
          current: "conversation-a",
          sessions: [
            session("conversation-a", "A long title that must stay in the same row"),
            session("conversation-b", "Another long title that must stay in the same row"),
          ],
        })}
        remove={vi.fn()}
        stop={vi.fn()}
        resume={vi.fn()}
      />,
    );

    await vi.waitFor(() => expect(instance.lastFrame()).toContain("Another long title"));
    const rows = (instance.lastFrame() ?? "")
      .split("\n")
      .filter((line) => line.includes("long title"));
    expect(rows).toHaveLength(2);
    expect(rows[0]?.indexOf("2026-11-17")).toBe(rows[1]?.indexOf("2026-11-17"));
    expect(rows[0]?.indexOf("A long title")).toBe(rows[1]?.indexOf("Another long title"));
    instance.unmount();
  });

  it("scrolls long session lists to keep the focused row visible", async () => {
    const sessions = Array.from({ length: 16 }, (_, index) =>
      session(`conversation-${String(index).padStart(2, "0")}`),
    );
    const instance = render(
      <SessionsPanel
        close={vi.fn()}
        load={async () => ({ current: "conversation-00", sessions })}
        remove={vi.fn()}
        stop={vi.fn()}
        resume={vi.fn()}
      />,
    );
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("↓ 4 more…"));

    for (let index = 0; index < 12; index += 1) {
      instance.stdin.write("\u001b[B");
      await tick();
    }

    const frame = instance.lastFrame() ?? "";
    expect(frame).toContain("↑ 1 more…");
    expect(frame).toContain("conversation-12");
    expect(frame).not.toContain("conversation-00");
    instance.unmount();
  });

  it("loads the next page when the last loaded row is focused", async () => {
    const load = vi.fn(async (cursor?: string) =>
      cursor === undefined
        ? { current: "conversation-a", sessions: [session("conversation-a")], nextCursor: "next" }
        : { current: "conversation-a", sessions: [session("conversation-b")] },
    );
    const instance = render(
      <SessionsPanel
        close={vi.fn()}
        load={load}
        remove={vi.fn()}
        resume={vi.fn()}
        stop={vi.fn()}
      />,
    );
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("title-conversation-a"));

    instance.stdin.write("\u001b[B");
    await vi.waitFor(() => expect(load).toHaveBeenCalledWith("next"));
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("title-conversation-b"));
    instance.unmount();
  });

  it("pages with PgDn and reports an empty workspace", async () => {
    const instance = render(
      <SessionsPanel
        close={vi.fn()}
        load={async () => ({ current: "", sessions: [] })}
        remove={vi.fn()}
        stop={vi.fn()}
        resume={vi.fn()}
      />,
    );
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("当前 workspace 还没有会话。"));

    instance.stdin.write("\u001b[6~");
    await tick();
    expect(instance.lastFrame()).toContain("当前 workspace 还没有会话。");
    instance.unmount();
  });

  it("shows load errors without dropping the list", async () => {
    const instance = render(
      <SessionsPanel
        close={vi.fn()}
        load={async () => ({ current: "", sessions: [], error: "当前宿主不支持会话历史。" })}
        remove={vi.fn()}
        stop={vi.fn()}
        resume={vi.fn()}
      />,
    );
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("当前宿主不支持会话历史。"));
    instance.unmount();
  });

  it("keeps a long title on one truncated line instead of wrapping", async () => {
    const tail = "TAIL-MARKER";
    const longTitle = `宽字符标题片段-${"样例".repeat(200)}${tail}`;
    const instance = render(
      <SessionsPanel
        close={vi.fn()}
        load={async () => ({
          current: "",
          sessions: [session("conversation-long", longTitle)],
        })}
        remove={vi.fn()}
        stop={vi.fn()}
        resume={vi.fn()}
      />,
    );
    const frame = await vi.waitFor(() => {
      const current = instance.lastFrame() ?? "";
      expect(current).toContain("conversa");
      return current;
    });

    expect(frame).toContain("…");
    expect(frame).not.toContain(tail);
    const titleLine = frame.split("\n").find((line) => line.includes("conversa"));
    expect(titleLine).toContain("2026-11-17 09:28");
    expect(titleLine).toContain("宽字符标题片段-");
    instance.unmount();
  });

  it("aligns short ids in a fixed-width first column", async () => {
    const instance = render(
      <SessionsPanel
        close={vi.fn()}
        load={async () => ({
          current: "",
          sessions: [session("ab"), session("conversation-wide")],
        })}
        remove={vi.fn()}
        stop={vi.fn()}
        resume={vi.fn()}
      />,
    );
    const frame = await vi.waitFor(() => {
      const current = instance.lastFrame() ?? "";
      expect(current).toContain("title-conversation-wide");
      return current;
    });

    const rows = frame
      .split("\n")
      .filter((line) => line.includes("2026-11-17 09:28"))
      .map((line) => line.indexOf("2026-11-17 09:28"));
    expect(rows.length).toBeGreaterThan(1);
    expect(new Set(rows).size).toBe(1);
    instance.unmount();
  });

  it("keeps the panel open and shows the failure when resume throws", async () => {
    const close = vi.fn();
    const instance = render(
      <SessionsPanel
        close={close}
        load={async () => ({ current: "", sessions: [session("conversation-a")] })}
        remove={vi.fn()}
        stop={vi.fn()}
        resume={async () => {
          throw new Error("当前运行中，先按 Esc 中断后再恢复会话。");
        }}
      />,
    );
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("title-conversation-a"));

    instance.stdin.write("\r");
    await vi.waitFor(() =>
      expect(instance.lastFrame()).toContain("当前运行中，先按 Esc 中断后再恢复会话。"),
    );
    expect(close).not.toHaveBeenCalled();
    instance.unmount();
  });

  it("copies the full conversation id with Ctrl+Y", async () => {
    const copyText = vi.fn();
    const instance = render(
      <SessionsPanel
        close={vi.fn()}
        copyText={copyText}
        load={async () => ({
          current: "",
          sessions: [session("conversation-a"), session("conversation-b")],
        })}
        remove={vi.fn()}
        stop={vi.fn()}
        resume={vi.fn()}
      />,
    );
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("title-conversation-a"));

    instance.stdin.write("\u0019");
    await vi.waitFor(() => expect(copyText).toHaveBeenCalledWith("conversation-a"));
    expect(instance.lastFrame()).toContain("已复制会话 ID：conversation-a");
    instance.unmount();
  });

  it("deletes the selected session only after a second Ctrl+D", async () => {
    const remove = vi.fn(async () => {});
    const instance = render(
      <SessionsPanel
        close={vi.fn()}
        load={async () => ({
          current: "",
          sessions: [session("conversation-a"), session("conversation-b")],
        })}
        remove={remove}
        stop={vi.fn()}
        resume={vi.fn()}
      />,
    );
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("title-conversation-a"));

    instance.stdin.write("\u0004");
    await tick();
    expect(remove).not.toHaveBeenCalled();
    expect(instance.lastFrame()).toContain("再按 Ctrl+D 确认删除：conversation-a");

    instance.stdin.write("\u0004");
    await vi.waitFor(() => expect(remove).toHaveBeenCalledWith("conversation-a"));
    await vi.waitFor(() => expect(instance.lastFrame()).not.toContain("title-conversation-a"));
    instance.unmount();
  });

  it("lists live sessions before history and does not duplicate them", async () => {
    const instance = render(
      <SessionsPanel
        close={vi.fn()}
        live={[
          {
            conversationId: "conversation-b",
            title: "后台标题",
            status: "running",
            queued: 1,
            attention: false,
          },
        ]}
        load={async () => ({
          current: "conversation-a",
          sessions: [session("conversation-a"), session("conversation-b", "旧标题")],
        })}
        remove={vi.fn()}
        resume={vi.fn()}
        stop={vi.fn()}
      />,
    );
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("后台标题"));
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("title-conversation-a"));
    const frame = instance.lastFrame() ?? "";
    expect(frame).not.toContain("旧标题");
    expect(frame.indexOf("后台标题")).toBeLessThan(frame.indexOf("title-conversation-a"));
    instance.unmount();
  });

  it("shows the current activity and elapsed time of a running session", async () => {
    const instance = render(
      <SessionsPanel
        close={vi.fn()}
        live={[
          {
            conversationId: "conversation-live",
            title: "运行中",
            status: "running",
            queued: 0,
            attention: false,
            activity: "运行 Grep",
            startedAt: Date.now() - 65_000,
          },
        ]}
        load={async () => ({ current: "conversation-live", sessions: [] })}
        remove={vi.fn()}
        resume={vi.fn()}
        stop={vi.fn()}
      />,
    );
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("运行 Grep"));
    expect(instance.lastFrame()).toContain("1m05s");
    instance.unmount();
  });

  it("stops the selected running session with x", async () => {
    const stop = vi.fn(async () => {});
    const instance = render(
      <SessionsPanel
        close={vi.fn()}
        live={[
          {
            conversationId: "conversation-live",
            title: "运行中",
            status: "running",
            queued: 0,
            attention: false,
          },
        ]}
        load={async () => ({ current: "", sessions: [] })}
        remove={vi.fn()}
        resume={vi.fn()}
        stop={stop}
      />,
    );
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("运行中"));

    instance.stdin.write("x");
    await vi.waitFor(() => expect(stop).toHaveBeenCalledWith("conversation-live"));
    await vi.waitFor(() =>
      expect(instance.lastFrame()).toContain("已请求停止会话：conversation-live"),
    );
    instance.unmount();
  });

  it("does not try to stop an already idle session", async () => {
    const stop = vi.fn(async () => {});
    const instance = render(
      <SessionsPanel
        close={vi.fn()}
        load={async () => ({ current: "", sessions: [session("conversation-a")] })}
        remove={vi.fn()}
        resume={vi.fn()}
        stop={stop}
      />,
    );
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("title-conversation-a"));

    instance.stdin.write("x");
    await tick();
    expect(stop).not.toHaveBeenCalled();
    expect(instance.lastFrame()).toContain("该会话已空闲，无需停止。");
    instance.unmount();
  });

  it("refuses to delete a running session", async () => {
    const remove = vi.fn(async () => {});
    const instance = render(
      <SessionsPanel
        close={vi.fn()}
        live={[
          {
            conversationId: "conversation-live",
            title: "运行中",
            status: "running",
            queued: 0,
            attention: false,
          },
        ]}
        load={async () => ({ current: "", sessions: [] })}
        remove={remove}
        resume={vi.fn()}
        stop={vi.fn()}
      />,
    );
    await vi.waitFor(() => expect(instance.lastFrame()).toContain("运行中"));

    instance.stdin.write("\u0004");
    await tick();
    expect(remove).not.toHaveBeenCalled();
    expect(instance.lastFrame()).toContain("运行中的会话不能删除，先按 x 停止。");
    instance.unmount();
  });
});
