import type { ConversationSessionSummary } from "@answra/shared";
import { describe, expect, it, vi } from "vitest";
import type { ConversationSessionCatalog } from "../src/core/transcript/catalog";
import {
  createSessionDeletion,
  resolveWorkerSessionReleaser,
  type SessionRuntimeReleaser,
  type WorkerSessionReleasers,
} from "../src/sessionDeletion";

function summary(
  scope: ConversationSessionSummary["scope"],
  mode?: string,
): ConversationSessionSummary {
  return {
    conversationId: "session-1",
    scope,
    ...(mode === undefined ? {} : { mode }),
    title: "会话",
    messageCount: 1,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

function catalogFor(
  row: ConversationSessionSummary | undefined,
  onDelete?: () => Promise<void>,
): {
  catalog: Pick<ConversationSessionCatalog, "getSession" | "delete">;
  remove: ReturnType<typeof vi.fn>;
} {
  const remove = vi.fn(onDelete ?? (async () => undefined));
  return {
    catalog: {
      getSession: async (conversationId) =>
        row?.conversationId === conversationId ? row : undefined,
      delete: remove,
    },
    remove,
  };
}

function releaser(log: string[], name: string): SessionRuntimeReleaser {
  return { releaseConversation: async () => void log.push(name) };
}

describe("session deletion", () => {
  it("deletes persisted rows before releasing the routed runtime", async () => {
    const log: string[] = [];
    const { catalog, remove } = catalogFor(summary("conversation"), async () => {
      log.push("delete");
    });
    const deletion = createSessionDeletion({
      catalog,
      resolve: () => releaser(log, "release"),
    });

    await deletion.deleteConversation("session-1");

    expect(log).toEqual(["delete", "release"]);
    expect(remove).toHaveBeenCalledWith("session-1");
  });

  it("passes the persisted summary to the resolver", async () => {
    const row = summary("interview", "assist");
    const { catalog } = catalogFor(row);
    const seen: ConversationSessionSummary[] = [];
    const release = vi.fn(async () => undefined);
    const deletion = createSessionDeletion({
      catalog,
      resolve: (resolved) => {
        seen.push(resolved);
        return { releaseConversation: release };
      },
    });

    await deletion.deleteConversation("session-1");

    expect(seen).toEqual([row]);
    expect(release).toHaveBeenCalledWith("session-1");
  });

  it("maps worker scopes and interview modes to their own releasers", () => {
    const apps = {
      conversation: { name: "conversation" },
      interview: { name: "interview" },
      interviewAssist: { name: "interviewAssist" },
      interviewIntake: { name: "interviewIntake" },
    };
    const resolve = resolveWorkerSessionReleaser(apps as unknown as WorkerSessionReleasers);

    expect(resolve(summary("conversation"))).toBe(apps.conversation);
    expect(resolve(summary("interview", "rehearsal"))).toBe(apps.interview);
    // 旧面试记录可能没有 mode；按演练兼容，不能落到 undefined。
    expect(resolve(summary("interview"))).toBe(apps.interview);
    expect(resolve(summary("interview", "assist"))).toBe(apps.interviewAssist);
    expect(resolve(summary("interview", "intake"))).toBe(apps.interviewIntake);
    // coding 由 CLI 宿主持有，answer 没有持久化历史：worker 不能删。
    expect(resolve(summary("coding"))).toBeUndefined();
    expect(resolve(summary("answer"))).toBeUndefined();
  });

  it("rejects a session whose persisted identity does not match the expectation", async () => {
    const { catalog, remove } = catalogFor(summary("interview", "assist"));
    const release = vi.fn();
    const deletion = createSessionDeletion({
      catalog,
      resolve: () => ({ releaseConversation: release }),
    });

    await expect(
      deletion.deleteConversation("session-1", { scope: "interview", mode: "rehearsal" }),
    ).rejects.toThrow("会话不存在或不属于当前 scope");
    await expect(
      deletion.deleteConversation("session-1", { scope: "conversation" }),
    ).rejects.toThrow("会话不存在或不属于当前 scope");
    expect(remove).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });

  it("rejects an unknown session before touching persistence", async () => {
    const { catalog, remove } = catalogFor(undefined);
    const deletion = createSessionDeletion({ catalog, resolve: () => undefined });

    await expect(deletion.deleteConversation("session-1")).rejects.toThrow(
      "会话不存在或不属于当前 scope",
    );
    expect(remove).not.toHaveBeenCalled();
  });

  it("refuses a scope the host does not own before deleting", async () => {
    const { catalog, remove } = catalogFor(summary("coding"));
    const deletion = createSessionDeletion({ catalog, resolve: () => undefined });

    await expect(deletion.deleteConversation("session-1")).rejects.toThrow(
      "当前宿主不支持删除该会话",
    );
    expect(remove).not.toHaveBeenCalled();
  });

  it("clears host-owned residue even when the domain release fails", async () => {
    const { catalog } = catalogFor(summary("conversation"));
    const onReleased = vi.fn();
    const deletion = createSessionDeletion({
      catalog,
      resolve: () => ({
        releaseConversation: async () => {
          throw new Error("release failed");
        },
      }),
      onReleased,
    });

    await expect(deletion.deleteConversation("session-1")).rejects.toThrow("release failed");
    expect(onReleased).toHaveBeenCalledWith("session-1");
  });

  it("keeps host-owned residue when persistence deletion fails", async () => {
    const { catalog } = catalogFor(summary("conversation"), async () => {
      throw new Error("当前回复尚未完成，不能删除会话");
    });
    const onReleased = vi.fn();
    const deletion = createSessionDeletion({
      catalog,
      resolve: () => ({ releaseConversation: vi.fn(async () => undefined) }),
      onReleased,
    });

    await expect(deletion.deleteConversation("session-1")).rejects.toThrow(
      "当前回复尚未完成，不能删除会话",
    );
    expect(onReleased).not.toHaveBeenCalled();
  });
});
