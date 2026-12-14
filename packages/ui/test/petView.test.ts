import type { AgentConnectionState, ConversationMessagePart, PetActorReport } from "@answra/shared";
import { describe, expect, it } from "vitest";
import { activityFromConversation } from "../src/app/chatActivity";
import type { ConversationViewMessage } from "../src/components/chat/conversationMessage";
import { selectPrimaryActor } from "../src/pet/actorState";
import { derivePetState } from "../src/pet/petView";
import {
  PET_DONE_HOLD_MS,
  PET_MIN_DWELL_MS,
  planPetTransition,
} from "../src/pet/usePetPresentation";
import type { ConversationActivity } from "../src/session/activityFacts";

function message(overrides: Partial<ConversationViewMessage>): ConversationViewMessage {
  return {
    id: "message-1",
    role: "assistant",
    text: "",
    status: "streaming",
    ...overrides,
  };
}

function toolPart(state: Extract<ConversationMessagePart, { kind: "tool" }>["state"]) {
  return {
    id: `tool-${state}`,
    kind: "tool" as const,
    toolCallId: "call-1",
    toolName: "read",
    state,
  };
}

function textPart(state: "started" | "streaming" | "completed") {
  return { id: `text-${state}`, kind: "text" as const, text: "partial", state };
}

function connected(revision: number): AgentConnectionState {
  return {
    status: "connected",
    target: "agent-service",
    revision,
    updatedAt: revision,
    attempt: 1,
    maxAttempts: 3,
    connectedAt: 0,
  };
}

function reconnecting(revision: number): AgentConnectionState {
  return {
    status: "reconnecting",
    target: "agent-service",
    revision,
    updatedAt: revision,
    attempt: 1,
    maxAttempts: 3,
    nextRetryAt: 0,
    reason: "worker-exit",
  };
}

function idleActivity(): ConversationActivity {
  return {
    pending: false,
    thinking: false,
    working: false,
    replying: false,
    waiting: false,
  };
}

function source(overrides: {
  activeTurnId?: string;
  activeMessageId?: string;
  sendPending?: boolean;
  queued?: boolean;
  replyError?: string;
  messages?: ConversationViewMessage[];
}) {
  return {
    activeTurnId: overrides.activeTurnId,
    activeMessageId: overrides.activeMessageId,
    sendPending: overrides.sendPending ?? false,
    queued: overrides.queued,
    replyError: overrides.replyError,
    messages: overrides.messages ?? [],
  };
}

function report(
  actorId: string,
  mode: PetActorReport["mode"],
  state: PetActorReport["state"],
): PetActorReport {
  return { actorId, mode, label: actorId, state };
}

describe("activityFromConversation", () => {
  it("treats an accepted turn without stream parts as thinking", () => {
    expect(activityFromConversation(source({ activeTurnId: "turn-1" }))).toMatchObject({
      pending: true,
      thinking: true,
      working: false,
      replying: false,
      waiting: false,
    });
  });

  it("treats an active tool part as working even when text is streaming", () => {
    const activity = activityFromConversation(
      source({
        activeMessageId: "message-1",
        messages: [message({ parts: [toolPart("running"), textPart("streaming")] })],
      }),
    );
    expect(activity).toMatchObject({ working: true, thinking: false, replying: false });
  });

  it("treats streaming text without active tools as replying", () => {
    const activity = activityFromConversation(
      source({
        activeMessageId: "message-1",
        messages: [message({ parts: [textPart("streaming")] })],
      }),
    );
    expect(activity).toMatchObject({ replying: true, thinking: false, working: false });
  });

  // `sendPending` 是发送调用的在途标记，不是队列事实：它一旦悬挂就会让桌宠永远「排队中」。
  it("treats sendPending without a bound turn as thinking, not waiting", () => {
    expect(activityFromConversation(source({ sendPending: true }))).toMatchObject({
      pending: true,
      waiting: false,
      thinking: true,
    });
  });

  it("waits only when the host confirms the message is queued", () => {
    expect(activityFromConversation(source({ queued: true }))).toMatchObject({
      pending: true,
      waiting: true,
      thinking: false,
    });
    expect(activityFromConversation(source({ sendPending: true, queued: false }))).toMatchObject({
      waiting: false,
    });
  });

  it("carries the conversation error through the activity projection", () => {
    expect(activityFromConversation(source({ replyError: "模型超时" }))).toMatchObject({
      error: "模型超时",
    });
  });
});

describe("selectPrimaryActor", () => {
  const chat = report("conversation.general", "conversation", "idle");
  const answerWorking = report("answer.screenshot", "exam", "working");
  const interviewIdle = report("interview.rehearsal", "interview", "idle");

  it("prefers an active actor in the current mode", () => {
    expect(
      selectPrimaryActor([chat, answerWorking], {
        mode: "exam",
        defaultActorId: "answer.screenshot",
      }),
    ).toBe("answer.screenshot");
  });

  it("keeps the last active actor across a mode switch", () => {
    expect(
      selectPrimaryActor([chat, answerWorking], {
        mode: "interview",
        defaultActorId: interviewIdle.actorId,
        lastActiveActorId: answerWorking.actorId,
      }),
    ).toBe("answer.screenshot");
  });

  it("falls back to the mode default and then to any actor", () => {
    expect(
      selectPrimaryActor([chat, interviewIdle], {
        mode: "exam",
        defaultActorId: "answer.screenshot",
      }),
    ).toBe("conversation.general");
    expect(
      selectPrimaryActor([chat], { mode: "interview", defaultActorId: "interview.rehearsal" }),
    ).toBe("conversation.general");
    expect(
      selectPrimaryActor([], { mode: "conversation", defaultActorId: "conversation.general" }),
    ).toBe("");
  });
});

describe("derivePetState", () => {
  const activity: ConversationActivity = {
    pending: true,
    thinking: true,
    working: false,
    replying: false,
    waiting: false,
  };

  it("maps disconnected workers to offline before any activity", () => {
    expect(derivePetState(reconnecting(1), { ...activity, listening: true })).toBe("offline");
  });

  it("keeps error above listening and working", () => {
    expect(
      derivePetState(connected(2), { ...activity, working: true, listening: true, error: "失败" }),
    ).toBe("error");
  });

  it("lets listening win over working while the microphone is live", () => {
    expect(derivePetState(connected(3), { ...activity, working: true, listening: true })).toBe(
      "listening",
    );
  });

  it("falls back to idle when connected and quiet", () => {
    expect(derivePetState(connected(4), undefined)).toBe("idle");
    expect(derivePetState(connected(4), idleActivity())).toBe("idle");
  });
});

describe("planPetTransition", () => {
  it("inserts a short done state when an active state ends", () => {
    expect(planPetTransition("thinking", "idle", PET_MIN_DWELL_MS)).toEqual({
      kind: "apply",
      state: "done",
    });
  });

  it("holds done until its own timer returns to idle", () => {
    expect(planPetTransition("done", "idle", PET_DONE_HOLD_MS)).toEqual({ kind: "keep" });
  });

  it("applies offline and error immediately instead of waiting for the dwell", () => {
    expect(planPetTransition("working", "offline", 0)).toEqual({
      kind: "apply",
      state: "offline",
    });
    expect(planPetTransition("working", "error", 0)).toEqual({
      kind: "apply",
      state: "error",
    });
  });

  it("waits out the minimum dwell before switching between active states", () => {
    expect(planPetTransition("thinking", "working", 100)).toEqual({
      kind: "wait",
      state: "working",
      delayMs: PET_MIN_DWELL_MS - 100,
    });
    expect(planPetTransition("thinking", "working", PET_MIN_DWELL_MS)).toEqual({
      kind: "apply",
      state: "working",
    });
  });
});
