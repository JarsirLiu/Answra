import type { PetSpeechDraft } from "@answra/shared";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConversationView } from "../src/app/conversationView";
import { useConversationSpeech } from "../src/app/useConversationSpeech";
import { resetSpeechFacts, subscribeSpeech } from "../src/session/speechFacts";

const ACTOR_ID = "conversation.general";

function view(patch: Partial<ConversationView> = {}): ConversationView {
  return { lastSeq: 1, messages: [], ...patch };
}

function assistant(
  id: string,
  text: string,
  status: "streaming" | "complete",
): ConversationView["messages"][number] {
  return { id, role: "assistant", text, status };
}

function user(id: string): ConversationView["messages"][number] {
  return { id, role: "user", text: "问题", status: "complete" };
}

describe("useConversationSpeech", () => {
  const drafts: PetSpeechDraft[] = [];

  beforeEach(() => {
    drafts.length = 0;
    subscribeSpeech((draft) => drafts.push(draft));
  });

  afterEach(resetSpeechFacts);

  function renderSpeech(initial: ConversationView) {
    return renderHook(
      ({ current, error }: { current: ConversationView; error?: string }) =>
        useConversationSpeech(ACTOR_ID, current, error),
      { initialProps: { current: initial, error: undefined as string | undefined } },
    );
  }

  it("streams the active reply and finalizes it exactly once", () => {
    const { rerender } = renderSpeech(view());

    rerender({
      current: view({ activeMessageId: "m1", messages: [assistant("m1", "你", "streaming")] }),
      error: undefined,
    });
    expect(drafts).toEqual([{ actorId: ACTOR_ID, text: "你", tone: "reply", final: false }]);

    rerender({
      current: view({ activeMessageId: "m1", messages: [assistant("m1", "你好呀", "streaming")] }),
      error: undefined,
    });
    expect(drafts.at(-1)).toEqual({
      actorId: ACTOR_ID,
      text: "你好呀",
      tone: "reply",
      final: false,
    });

    rerender({
      current: view({ messages: [assistant("m1", "你好呀，我在。", "complete")] }),
      error: undefined,
    });
    expect(drafts.at(-1)).toEqual({
      actorId: ACTOR_ID,
      text: "你好呀，我在。",
      tone: "reply",
      final: true,
    });

    const count = drafts.length;
    rerender({
      current: view({ lastSeq: 2, messages: [assistant("m1", "你好呀，我在。", "complete")] }),
      error: undefined,
    });
    expect(drafts).toHaveLength(count);
  });

  it("does not speak a historical reply after switching conversations", () => {
    const { rerender } = renderSpeech(view());
    rerender({
      current: view({
        activeMessageId: "m1",
        messages: [assistant("m1", "本轮回答", "streaming")],
      }),
      error: undefined,
    });
    rerender({
      current: view({ messages: [assistant("m1", "本轮回答", "complete")] }),
      error: undefined,
    });
    const count = drafts.length;

    // 切换会话：新的视图里只有另一段历史，没有本轮流式过的消息。
    rerender({
      current: view({ messages: [user("u2"), assistant("m2", "另一段历史回复", "complete")] }),
      error: undefined,
    });

    expect(drafts).toHaveLength(count);
  });

  it("publishes the run error with the error tone", () => {
    const { rerender } = renderSpeech(view());

    rerender({ current: view(), error: "模型请求失败" });

    expect(drafts.at(-1)).toEqual({
      actorId: ACTOR_ID,
      text: "模型请求失败",
      tone: "error",
      final: true,
    });
  });
});
