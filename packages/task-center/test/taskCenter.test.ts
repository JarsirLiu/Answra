import { describe, expect, it, vi } from "vitest";
import type { TaskExecutionPort } from "../src";
import { TaskCenter } from "../src";
import { MemoryTaskStore } from "../src/testing";

function createCenter(execution: TaskExecutionPort) {
  let sequence = 0;
  let now = new Date("2026-12-01T00:00:00.000Z");
  return {
    center: new TaskCenter({
      store: new MemoryTaskStore(),
      execution,
      now: () => now,
      createId: () => `id-${++sequence}`,
    }),
    advance: (milliseconds: number) => {
      now = new Date(now.getTime() + milliseconds);
    },
  };
}

describe("TaskCenter", () => {
  it("creates a session-linked task and records a delegated check result", async () => {
    const execution: TaskExecutionPort = {
      execute: vi.fn(async () => ({
        outcome: "continue" as const,
        summary: "尚未完成，等待外部反馈",
      })),
    };
    const { center, advance } = createCenter(execution);
    const created = await center.create({
      title: "跟进反馈",
      instruction: "等待并检查合作方的回复",
      completionCriteria: "收到并整理对方的最终反馈",
      sessionId: "session-origin",
    });

    advance(60_000);
    const checked = await center.runCheck(created.taskId);

    expect(execution.execute).toHaveBeenCalledWith(created, "id-2");
    expect(checked).toMatchObject({
      status: "active",
      originSessionId: "session-origin",
      activeSessionId: "session-origin",
      summary: "尚未完成，等待外部反馈",
      revision: 2,
      checks: [{ outcome: "continue", startedAt: "2026-12-01T00:01:00.000Z" }],
    });
    expect(await center.list()).toEqual([checked]);
  });

  it("rejects invalid tasks and checks without creating fake user conversation content", async () => {
    const execution: TaskExecutionPort = {
      execute: vi.fn(async () => ({
        outcome: "waiting-user" as const,
        summary: "需要用户补充信息",
      })),
    };
    const { center } = createCenter(execution);
    await expect(
      center.create({
        title: " ",
        instruction: "继续",
        completionCriteria: "完成",
        sessionId: "s",
      }),
    ).rejects.toThrow("Task title");
    const task = await center.create({
      title: "补充资料",
      instruction: "核对资料",
      completionCriteria: "资料齐全",
      sessionId: "s",
    });
    const checked = await center.runCheck(task.taskId);

    expect(checked.status).toBe("waiting-user");
    expect(checked.checks).toHaveLength(1);
    expect(JSON.stringify(checked)).not.toContain('"role":"user"');
  });

  it("does not overwrite a cancellation that happens while the executor is running", async () => {
    let finishCheck: ((value: { outcome: "completed"; summary: string }) => void) | undefined;
    const execution: TaskExecutionPort = {
      execute: () =>
        new Promise((resolve) => {
          finishCheck = resolve;
        }),
    };
    const { center } = createCenter(execution);
    const task = await center.create({
      title: "检查构建",
      instruction: "确认构建是否通过",
      completionCriteria: "构建通过",
      sessionId: "session-1",
    });
    const checking = center.runCheck(task.taskId);
    await vi.waitFor(() => expect(finishCheck).toBeDefined());
    await center.cancel(task.taskId);
    finishCheck?.({ outcome: "completed", summary: "构建通过" });

    await expect(checking).rejects.toThrow("Task changed while its check was running");
    expect((await center.list())[0]?.status).toBe("cancelled");
  });

  it("rejects a second check for the same task in one TaskCenter instance", async () => {
    let finishCheck: ((value: { outcome: "continue"; summary: string }) => void) | undefined;
    const { center } = createCenter({
      execute: () =>
        new Promise((resolve) => {
          finishCheck = resolve;
        }),
    });
    const task = await center.create({
      title: "复查状态",
      instruction: "检查当前状态",
      completionCriteria: "状态清楚",
      sessionId: "session-1",
    });
    const checking = center.runCheck(task.taskId);
    await vi.waitFor(() => expect(finishCheck).toBeDefined());

    await expect(center.runCheck(task.taskId)).rejects.toThrow("already running");
    finishCheck?.({ outcome: "continue", summary: "仍在等待" });
    await checking;
  });

  it("does not change task state when the executor fails", async () => {
    const { center } = createCenter({
      execute: async () => {
        throw new Error("executor unavailable");
      },
    });
    const task = await center.create({
      title: "检查状态",
      instruction: "确认状态",
      completionCriteria: "状态明确",
      sessionId: "session-1",
    });

    await expect(center.runCheck(task.taskId)).rejects.toThrow("executor unavailable");
    expect((await center.list())[0]).toEqual(task);
  });
});
