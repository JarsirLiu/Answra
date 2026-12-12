import { describe, expect, it, vi } from "vitest";
import {
  type CommittedInterviewTurn,
  conversationId,
  sessionId,
  turnId,
} from "../../../src/interview/contracts";
import { InterviewReplyLoop } from "../../../src/interview/reply/loop";

function turn(id = "u1"): CommittedInterviewTurn {
  return {
    sessionId: sessionId("session-1"),
    conversationId: conversationId("conversation-1"),
    turnId: turnId(`session-1:${id}`),
    version: 0,
    status: "committed",
    chunks: [],
    missingChunkIndexes: [],
  };
}

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function createHarness() {
  const appendUserTurn = vi.fn(async () => undefined);
  const cancelReply = vi.fn();
  const onError = vi.fn();
  const replies = new Map<string, ReturnType<typeof deferred>>();
  let sequence = 0;
  const startReply = vi.fn(async () => {
    sequence += 1;
    const turnId = `turn-${sequence}`;
    replies.set(turnId, deferred());
    return { turnId };
  });
  const waitForReply = vi.fn((_conversationId: string, turnId: string) => {
    return replies.get(turnId)?.promise ?? Promise.resolve();
  });
  const loop = new InterviewReplyLoop({
    ports: { appendUserTurn, startReply, cancelReply, waitForReply, onError },
  });
  return {
    loop,
    appendUserTurn,
    startReply,
    cancelReply,
    waitForReply,
    onError,
    finish: (turnId?: string) => {
      const id = turnId ?? `turn-${sequence}`;
      replies.get(id)?.resolve();
    },
  };
}

describe("interview reply loop", () => {
  it("appends the settled turn before starting the reply", async () => {
    const harness = createHarness();

    await harness.loop.turnSettled("conversation-1", [turn()], "请自我介绍");

    expect(harness.appendUserTurn).toHaveBeenCalledWith(
      "conversation-1",
      [expect.objectContaining({ turnId: "session-1:u1" })],
      "请自我介绍",
    );
    expect(harness.startReply).toHaveBeenCalledTimes(1);
    expect(harness.appendUserTurn.mock.invocationCallOrder[0]).toBeLessThan(
      harness.startReply.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
  });

  it("does not start a queued turn from a previous session after a new session starts", async () => {
    const harness = createHarness();
    const gate = deferred();
    harness.appendUserTurn.mockImplementationOnce(async () => {
      await gate.promise;
    });

    const settled = harness.loop.turnSettled("conversation-1", [turn("u1")], "第一句");
    await new Promise<void>((resolve) => setImmediate(resolve));
    const stopped = harness.loop.stop();
    harness.loop.start();
    gate.resolve();
    await Promise.all([settled, stopped]);

    expect(harness.appendUserTurn).toHaveBeenCalledTimes(1);
    expect(harness.startReply).not.toHaveBeenCalled();
  });

  it("cancels the active reply before sending the next confirmed turn", async () => {
    const harness = createHarness();
    await harness.loop.turnSettled("conversation-1", [turn("u1")], "第一句");

    const next = harness.loop.turnSettled("conversation-1", [turn("u2")], "第二句");
    await new Promise<void>((resolve) => setImmediate(resolve));

    // 确认后的 turn 请求取消旧 Turn；旧 Turn 未落账前不追加消息。
    expect(harness.appendUserTurn).toHaveBeenCalledTimes(1);
    expect(harness.startReply).toHaveBeenCalledTimes(1);
    expect(harness.cancelReply).toHaveBeenCalledWith("conversation-1", "turn-1");

    harness.finish("turn-1");
    await next;

    expect(harness.appendUserTurn).toHaveBeenCalledTimes(2);
    expect(harness.startReply).toHaveBeenCalledTimes(2);
    expect(harness.cancelReply.mock.invocationCallOrder[0]).toBeLessThan(
      harness.appendUserTurn.mock.invocationCallOrder[1] ?? Number.POSITIVE_INFINITY,
    );
  });

  it("does not start a reply when the append fails", async () => {
    const harness = createHarness();
    harness.appendUserTurn.mockRejectedValueOnce(new Error("transcript 写入失败"));

    await harness.loop.turnSettled("conversation-1", [turn()], "第一句");

    expect(harness.startReply).not.toHaveBeenCalled();
    expect(harness.onError).toHaveBeenCalledWith("append", expect.any(Error));
  });

  it("reports a reply start failure without breaking the next turn", async () => {
    const harness = createHarness();
    harness.startReply.mockRejectedValueOnce(new Error("云端模型服务尚未就绪"));

    await harness.loop.turnSettled("conversation-1", [turn("u1")], "第一句");
    await harness.loop.turnSettled("conversation-1", [turn("u2")], "第二句");

    expect(harness.onError).toHaveBeenCalledWith("reply", expect.any(Error));
    expect(harness.startReply).toHaveBeenCalledTimes(2);
    expect(harness.appendUserTurn).toHaveBeenCalledTimes(2);
  });

  it("stops the active reply and still appends turns queued before stop", async () => {
    const harness = createHarness();
    await harness.loop.turnSettled("conversation-1", [turn("u1")], "第一句");

    const queued = harness.loop.turnSettled("conversation-1", [turn("u2")], "第二句");
    const stopped = harness.loop.stop();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(harness.cancelReply).toHaveBeenCalledWith("conversation-1", "turn-1");

    harness.finish("turn-1");
    await Promise.all([queued, stopped]);

    // 停止后不再启动第二回复，但排队中的用户消息仍然落账。
    expect(harness.appendUserTurn).toHaveBeenCalledTimes(2);
    expect(harness.startReply).toHaveBeenCalledTimes(1);
  });

  it("cancels the active reply at speech onset without waiting for the turn to settle", async () => {
    const harness = createHarness();
    await harness.loop.turnSettled("conversation-1", [turn("u1")], "第一句");

    // 开口打断：取消立即发生，返回前不等 waitForReply 落账。
    expect(harness.loop.interruptNow("conversation-1")).toBe(true);
    expect(harness.cancelReply).toHaveBeenCalledWith("conversation-1", "turn-1");
    // 当前回复已被取走，重复打断是 no-op。
    expect(harness.loop.interruptNow("conversation-1")).toBe(false);

    // 旧 Turn 收口后，新结算照常追加并启动下一回复，不会被已取消 Turn 卡住。
    harness.finish("turn-1");
    await harness.loop.turnSettled("conversation-1", [turn("u2")], "第二句");

    expect(harness.appendUserTurn).toHaveBeenCalledTimes(2);
    expect(harness.startReply).toHaveBeenCalledTimes(2);
    expect(harness.cancelReply).toHaveBeenCalledTimes(1);
  });

  it("does not cancel another conversation's active reply", async () => {
    const harness = createHarness();
    await harness.loop.turnSettled("conversation-1", [turn("u1")], "第一句");

    expect(harness.loop.interruptNow("conversation-2")).toBe(false);

    expect(harness.cancelReply).not.toHaveBeenCalled();
  });
});
