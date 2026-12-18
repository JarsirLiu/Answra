import type { ConversationSnapshot } from "@answra/shared";
import { ActiveChatConversationId } from "@answra/shared";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useGeneralChat } from "../src/app/useConversationChat";
import { createConversationBridge, resetFloatingBarTestState } from "./support/floatingBarHarness";

describe("useGeneralChat submissions", () => {
  beforeEach(resetFloatingBarTestState);

  it("rejects a second chat send while the first is still in flight", async () => {
    const bridge = createConversationBridge();
    let acceptSend: (value: {
      queueId: string;
      status: "started";
      position: 0;
      turnId: string;
      snapshot: ConversationSnapshot;
    }) => void = () => {
      throw new Error("send response was not initialized");
    };
    bridge.sendConversationMessage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          acceptSend = resolve;
        }),
    );
    const onAccepted = vi.fn();
    const { result } = renderHook(() => useGeneralChat(bridge, ActiveChatConversationId));

    let first: Promise<string> | undefined;
    let second: Promise<string> | undefined;
    act(() => {
      first = result.current.send("第一条", [], undefined, onAccepted);
      second = result.current.send("第二条", []);
    });

    await waitFor(() => expect(bridge.sendConversationMessage).toHaveBeenCalledTimes(1));
    await expect(second).resolves.toBe("busy");
    expect(bridge.sendConversationMessage).toHaveBeenCalledTimes(1);
    expect(result.current.sendPending).toBe(true);

    await act(async () => {
      acceptSend({
        queueId: "turn-1",
        status: "started",
        position: 0,
        turnId: "turn-1",
        snapshot: {
          conversationId: ActiveChatConversationId,
          lastSeq: 1,
          activeTurnId: "turn-1",
          messages: [],
        },
      });
      await first;
    });

    await expect(first).resolves.toBe("turn-1");
    expect(onAccepted).toHaveBeenCalledOnce();
    expect(result.current.sendPending).toBe(false);
  });

  it("suppresses a late failure after cancelling a pending chat submission", async () => {
    const bridge = createConversationBridge();
    let rejectSend: (reason?: unknown) => void = () => {
      throw new Error("send rejection was not initialized");
    };
    bridge.sendConversationMessage.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectSend = reject;
        }),
    );
    const onAccepted = vi.fn();
    const { result } = renderHook(() => useGeneralChat(bridge, ActiveChatConversationId));

    let pending: Promise<string> | undefined;
    act(() => {
      pending = result.current.send("取消我", [], undefined, onAccepted);
    });
    await waitFor(() => expect(bridge.sendConversationMessage).toHaveBeenCalledTimes(1));

    act(() => result.current.cancel());
    await act(async () => {
      rejectSend(new Error("late failure"));
      await pending;
    });

    await expect(pending).resolves.toBe("cancelled");
    expect(onAccepted).not.toHaveBeenCalled();
    expect(result.current.sendPending).toBe(false);
    expect(result.current.replyError).toBeUndefined();
  });
});
