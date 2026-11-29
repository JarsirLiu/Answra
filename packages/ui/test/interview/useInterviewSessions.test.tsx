import {
  ActiveInterviewAssistConversationId,
  ActiveInterviewConversationId,
  type ConversationSessionPage,
  type ConversationSessionSummary,
  type DesktopBridge,
} from "@answra/shared";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useInterviewSessions } from "../../src/app/useInterviewSessions";

function summary(conversationId: string, title: string): ConversationSessionSummary {
  return {
    conversationId,
    scope: "interview",
    title,
    messageCount: 2,
    createdAt: "2026-11-28T08:00:00.000Z",
    updatedAt: "2026-11-28T09:00:00.000Z",
  };
}

function createPlatform(page?: ConversationSessionPage) {
  return {
    newInterviewConversation: vi.fn(async () => ({ snapshot: { messages: [] } })),
    clearInterviewConversation: vi.fn(async () => ({ messages: [] })),
    listInterviewSessions: vi.fn(async () => page ?? { items: [] }),
    deleteInterviewSession: vi.fn(async () => undefined),
  };
}

function renderSessions(platform: ReturnType<typeof createPlatform>) {
  return renderHook(() => useInterviewSessions(platform as unknown as DesktopBridge));
}

describe("useInterviewSessions", () => {
  beforeEach(() => {
    globalThis.localStorage?.clear();
  });

  it("starts on the fixed conversations and keeps rehearsal and assist independent", async () => {
    const platform = createPlatform();
    const { result } = renderSessions(platform);

    expect(result.current.activeId("rehearsal")).toBe(ActiveInterviewConversationId);
    let rehearsalId = "";
    await act(async () => {
      rehearsalId = await result.current.newConversation("rehearsal");
    });
    expect(rehearsalId).toMatch(/^iv-rehearsal-/u);
    expect(platform.newInterviewConversation).toHaveBeenCalledWith(rehearsalId, "rehearsal");
    await waitFor(() => expect(result.current.activeId("rehearsal")).toBe(rehearsalId));

    await act(async () => {
      await result.current.newConversation("assist");
    });
    expect(result.current.activeId("rehearsal")).toBe(rehearsalId);
    expect(result.current.activeId("assist")).not.toBe(ActiveInterviewConversationId);
  });

  it("forwards clear with the explicit role and current conversation", async () => {
    const platform = createPlatform();
    const { result } = renderSessions(platform);
    const id = result.current.activeId("assist");

    await act(async () => {
      await result.current.clearConversation("assist", id);
    });

    expect(platform.clearInterviewConversation).toHaveBeenCalledWith(id, "assist");
  });

  it("loads each role history independently and merges the next page", async () => {
    const first = summary("iv-rehearsal-old", "旧演练");
    const next = summary("iv-rehearsal-older", "更早的演练");
    const platform = createPlatform({ items: [first], nextCursor: "cursor-1" });
    const { result } = renderSessions(platform);

    await act(async () => {
      await result.current.refreshHistory("rehearsal");
    });
    expect(platform.listInterviewSessions).toHaveBeenCalledWith("rehearsal", { limit: 20 });
    expect(result.current.history("rehearsal").sessions).toEqual([first]);
    expect(result.current.history("assist").sessions).toEqual([]);

    platform.listInterviewSessions.mockResolvedValueOnce({ items: [next] });
    await act(async () => {
      await result.current.loadMoreHistory("rehearsal");
    });
    expect(platform.listInterviewSessions).toHaveBeenLastCalledWith("rehearsal", {
      cursor: "cursor-1",
      limit: 20,
    });
    expect(result.current.history("rehearsal").sessions).toEqual([first, next]);
    expect(result.current.history("rehearsal").nextCursor).toBeUndefined();
  });

  it("deleting the active session starts a new one with the same role", async () => {
    const platform = createPlatform();
    const { result } = renderSessions(platform);
    const activeId = result.current.activeId("assist");

    await act(async () => {
      await result.current.deleteConversation("assist", activeId);
    });

    expect(platform.deleteInterviewSession).toHaveBeenCalledWith(activeId, "assist");
    expect(platform.newInterviewConversation).toHaveBeenCalledWith(
      expect.stringMatching(/^iv-assist-/u),
      "assist",
    );
    expect(result.current.activeId("assist")).not.toBe(activeId);
    expect(result.current.activeId("assist")).not.toBe(ActiveInterviewAssistConversationId);
  });

  it("resumes a history session by switching the active id without creating one", async () => {
    const platform = createPlatform();
    const { result } = renderSessions(platform);

    act(() => {
      result.current.resumeConversation("rehearsal", "iv-rehearsal-old");
    });

    expect(result.current.activeId("rehearsal")).toBe("iv-rehearsal-old");
    expect(result.current.activeId("assist")).toBe(ActiveInterviewAssistConversationId);
    expect(platform.newInterviewConversation).not.toHaveBeenCalled();
  });
});
