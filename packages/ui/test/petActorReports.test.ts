import { describe, expect, it } from "vitest";
import { buildActorReports } from "../src/pet/actorReports";
import { ACTOR_IDS } from "../src/session/actorCatalog";

const modeLabels = { conversation: "对话", exam: "答题", interview: "面试" };

function idle() {
  return { pending: false, thinking: false, working: false, replying: false, waiting: false };
}

describe("actor reports", () => {
  it("joins activity, occupancy, labels and connection into one report per actor", () => {
    const reports = buildActorReports({
      activities: {
        [ACTOR_IDS.chat]: { ...idle(), thinking: true },
      },
      actors: {
        [ACTOR_IDS.chat]: {
          actorId: ACTOR_IDS.chat,
          mode: "conversation",
          conversationId: "active-chat-conversation",
        },
      },
      labels: { [ACTOR_IDS.chat]: "通用助手" },
      modeLabels,
      mode: "conversation",
      defaultActorId: ACTOR_IDS.chat,
    });

    expect(reports).toEqual([
      {
        actorId: ACTOR_IDS.chat,
        mode: "conversation",
        label: "通用助手",
        conversationId: "active-chat-conversation",
        state: "thinking",
      },
    ]);
  });

  it("keeps the current mode's default workstation alive without a conversation", () => {
    const reports = buildActorReports({
      activities: {},
      actors: {},
      labels: {},
      modeLabels,
      mode: "interview",
      defaultActorId: ACTOR_IDS.interview,
    });

    expect(reports).toEqual([
      {
        actorId: ACTOR_IDS.interview,
        mode: "interview",
        label: "面试",
        state: "idle",
      },
    ]);
  });

  it("falls back to offline for every actor when the connection drops", () => {
    const reports = buildActorReports({
      activities: {},
      actors: {
        [ACTOR_IDS.chat]: { actorId: ACTOR_IDS.chat, mode: "conversation" },
      },
      labels: {},
      modeLabels,
      mode: "conversation",
      defaultActorId: ACTOR_IDS.chat,
      connection: {
        status: "reconnecting",
        target: "agent-service",
        revision: 1,
        updatedAt: 1,
        attempt: 1,
        maxAttempts: 3,
        nextRetryAt: 0,
        reason: "worker-exit",
      },
    });
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ state: "offline", label: "对话" });
  });
});
