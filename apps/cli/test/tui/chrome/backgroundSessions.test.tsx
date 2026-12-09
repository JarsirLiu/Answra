import { render } from "ink-testing-library";
import { describe, expect, it } from "vitest";
import type { TuiSessionPresence } from "../../../src/tui/app/sessionPresence";
import { BackgroundSessions } from "../../../src/tui/chrome/BackgroundSessions";

function presence(
  conversationId: string,
  overrides: Partial<TuiSessionPresence> = {},
): TuiSessionPresence {
  return {
    conversationId,
    status: "idle",
    queued: 0,
    attention: false,
    ...overrides,
  };
}

describe("BackgroundSessions", () => {
  it("renders nothing when only the active session exists", () => {
    const instance = render(
      <BackgroundSessions
        activeConversationId="conversation-1"
        sessions={[presence("conversation-1", { status: "running" })]}
      />,
    );
    expect(instance.lastFrame()).toBe("");
    instance.unmount();
  });

  it("shows running and queued counts for background sessions", () => {
    const instance = render(
      <BackgroundSessions
        activeConversationId="conversation-1"
        sessions={[
          presence("conversation-1"),
          presence("conversation-2", { status: "running", queued: 2 }),
        ]}
      />,
    );
    const frame = instance.lastFrame() ?? "";
    expect(frame).toContain("1 running");
    expect(frame).toContain("2 queued");
    instance.unmount();
  });

  it("separates unseen failures from unseen completions", () => {
    const instance = render(
      <BackgroundSessions
        activeConversationId="conversation-1"
        sessions={[
          presence("conversation-1"),
          presence("conversation-2", { outcome: "failed", attention: true }),
          presence("conversation-3", { outcome: "completed", attention: true }),
        ]}
      />,
    );
    const frame = instance.lastFrame() ?? "";
    expect(frame).toContain("! 1 failed");
    expect(frame).toContain("✓ 1 done");
    instance.unmount();
  });
});
