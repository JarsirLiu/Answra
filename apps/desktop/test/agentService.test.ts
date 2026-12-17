import { EventEmitter } from "node:events";
import type { AgentCommand, AgentFrame } from "@answra/agent";
import {
  ActiveInterviewAssistConversationId,
  ActiveInterviewConversationId,
  ActiveInterviewIntakeConversationId,
  authRequiredError,
  type ConversationSnapshot,
} from "@answra/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

const shared = vi.hoisted(() => ({
  workers: [] as unknown[],
}));

class FakeWorker extends EventEmitter {
  constructor(readonly forkArgs: readonly string[] = []) {
    super();
  }

  readonly pid = 1;
  readonly stdout = undefined;
  readonly stderr = undefined;
  readonly postMessage = vi.fn((command: AgentCommand) => {
    const reply = (value?: unknown) => {
      queueMicrotask(() => {
        this.emit("message", {
          version: 1,
          type: "response",
          id: command.id,
          ok: true,
          ...(value === undefined ? {} : { value }),
        } satisfies AgentFrame);
      });
    };
    if (
      command.type === "snapshot" ||
      command.type === "create-conversation" ||
      command.type === "interview-rehearsal-open" ||
      command.type === "interview-rehearsal-begin" ||
      command.type === "interview-assist-open" ||
      command.type === "interview-intake-open"
    ) {
      const snapshot = emptySnapshot(command.conversationId);
      reply(
        command.type === "snapshot" || command.type === "create-conversation"
          ? snapshot
          : { snapshot },
      );
      return;
    }
    if (command.type === "wait-queue-start") {
      reply({
        queueId: command.queueId,
        turnId: "turn-1",
        snapshot: emptySnapshot(command.conversationId),
      });
      return;
    }
    if (command.type === "shutdown") {
      queueMicrotask(() => this.emit("exit", 0));
      return;
    }
    reply();
  });
  readonly kill = vi.fn(() => {
    this.emit("exit", 0);
  });
}

vi.mock("electron", () => ({
  app: {
    getAppPath: () => "C:/app",
    getPath: () => "C:/data",
    isPackaged: false,
  },
  utilityProcess: {
    fork: (_workerPath: string, args: string[]) => {
      const worker = new FakeWorker(args);
      shared.workers.push(worker);
      return worker;
    },
  },
}));

import { AgentService, type AgentServiceDeps } from "../src/main/agent/agentService";

const emptySnapshot = (conversationId: string): ConversationSnapshot => ({
  conversationId,
  lastSeq: 0,
  messages: [],
});

function lastWorker(): FakeWorker {
  const worker = shared.workers.at(-1);
  if (!(worker instanceof FakeWorker)) throw new Error("worker was not created");
  return worker;
}

function createService(overrides: Partial<AgentServiceDeps> = {}): AgentService {
  return new AgentService({
    resolveModel: async () => ({
      config: {
        chat: { baseUrl: "http://127.0.0.1/v1", model: "chat" },
        answer: { baseUrl: "http://127.0.0.1/v1", model: "chat" },
      },
      accessToken: "",
    }),
    resolveModelIfReady: async () => ({
      config: {
        chat: { baseUrl: "http://127.0.0.1/v1", model: "chat" },
        answer: { baseUrl: "http://127.0.0.1/v1", model: "chat" },
      },
      accessToken: "",
    }),
    getWorkspaceRoot: () => null,
    getInterviewDataRoot: () => "C:/data/interview",
    ...overrides,
  });
}

describe("AgentService connection lifecycle", () => {
  beforeEach(() => {
    shared.workers.length = 0;
  });

  it("connects through the readiness ping and does not restart on its own after an exit", async () => {
    const service = createService();
    await service.start();

    expect(service.getConnectionState()).toMatchObject({
      status: "connected",
      attempt: 1,
    });
    expect(shared.workers).toHaveLength(1);
    expect(lastWorker().postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "ping" }),
    );

    lastWorker().emit("exit", 7);

    // 退出只迁移状态，不在后台自转重连：idle 时不该有任何自动重启。
    await vi.waitFor(() => {
      expect(service.getConnectionState()).toMatchObject({
        status: "unavailable",
        reason: "worker-exit",
      });
    });
    expect(shared.workers).toHaveLength(1);

    // 下一次显式操作才拉起新 worker。
    await service.start();
    expect(service.getConnectionState().status).toBe("connected");
    expect(shared.workers).toHaveLength(2);
    const active = lastWorker();
    await service.stop();
    expect(active.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "shutdown" }));
  });

  it("does not read snapshots in the background after a worker exit", async () => {
    const service = createService();
    await service.start();
    await service.createConversation("conversation-1");
    const snapshots: ConversationSnapshot[] = [];
    service.onSnapshot((snapshot) => snapshots.push(snapshot));

    lastWorker().emit("exit", 1);

    await vi.waitFor(() => {
      expect(service.getConnectionState().status).toBe("unavailable");
    });
    expect(snapshots).toEqual([]);
    expect(shared.workers).toHaveLength(1);
    await service.stop();
  });

  it("waits for a queued conversation turn to start through the worker", async () => {
    const service = createService();
    await service.start();

    const started = await service.waitForConversationQueueStart("conversation-1", "queue-1");

    expect(started).toEqual({
      queueId: "queue-1",
      turnId: "turn-1",
      snapshot: emptySnapshot("conversation-1"),
    });
    expect(lastWorker().postMessage).toHaveBeenCalledWith({
      id: expect.any(String),
      type: "wait-queue-start",
      conversationId: "conversation-1",
      queueId: "queue-1",
    });
    await service.stop();
  });

  it("re-sends model configuration to the replacement worker", async () => {
    const service = createService();
    await service.start();
    await service.send({
      operation: "chat.send",
      profileId: "general-chat",
      conversationId: "conversation-1",
      request: { text: "hello", images: [] },
    });
    expect(lastWorker().postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "configure" }),
    );

    lastWorker().emit("exit", 1);
    await vi.waitFor(() => expect(service.getConnectionState().status).toBe("unavailable"));
    expect(shared.workers).toHaveLength(1);

    // 新 worker 由下一次发送按需拉起，并拿到同一份模型配置。
    await service.send({
      operation: "chat.send",
      profileId: "general-chat",
      conversationId: "conversation-2",
      request: { text: "again", images: [] },
    });
    expect(shared.workers).toHaveLength(2);
    const replacement = lastWorker();
    expect(replacement.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "configure" }),
    );
    await service.stop();
  });

  it("forwards intake text and images to the worker", async () => {
    const service = createService();
    await service.start();
    const images = [{ name: "resume.png", dataUrl: "data:image/png;base64,QUJD" }];

    await service.sendInterviewIntakeMessage("补充简历", images);

    expect(lastWorker().postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "interview-intake-message",
        conversationId: "interview-intake",
        text: "补充简历",
        images,
      }),
    );
    await service.stop();
  });

  it("rejects an empty intake message without images", async () => {
    const service = createService();

    await expect(service.sendInterviewIntakeMessage("   ", [])).rejects.toThrow(
      "面试消息无效或过长",
    );
  });

  it("opens interview sessions without model credentials but still gates sends", async () => {
    const resolveModel = vi.fn(async () => {
      throw authRequiredError();
    });
    const resolveModelIfReady = vi.fn(async () => undefined);
    const service = new AgentService({
      resolveModel,
      resolveModelIfReady,
      getWorkspaceRoot: () => null,
      getInterviewDataRoot: () => "C:/data/interview",
    });

    await expect(service.openInterviewRehearsal()).resolves.toMatchObject({
      snapshot: expect.objectContaining({ conversationId: ActiveInterviewConversationId }),
    });
    await expect(service.openInterviewAssist()).resolves.toMatchObject({
      snapshot: expect.objectContaining({ conversationId: ActiveInterviewAssistConversationId }),
    });
    await expect(service.openInterviewIntake()).resolves.toMatchObject({
      snapshot: expect.objectContaining({ conversationId: ActiveInterviewIntakeConversationId }),
    });
    expect(resolveModel).not.toHaveBeenCalled();
    expect(resolveModelIfReady).toHaveBeenCalledTimes(3);

    await expect(
      service.sendInterviewMessage(ActiveInterviewConversationId, "开始演练"),
    ).rejects.toThrow("auth-required");
    expect(resolveModel).toHaveBeenCalledOnce();
    await service.stop();
  });

  it("configures a ready model when opening an interview session", async () => {
    const service = createService();
    await service.openInterviewRehearsal();

    expect(lastWorker().postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "configure" }),
    );
    await service.stop();
  });

  it("sends the explicit begin command only when the user starts rehearsal", async () => {
    const service = createService();

    await service.openInterviewRehearsal();
    expect(lastWorker().postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "interview-rehearsal-open",
        conversationId: ActiveInterviewConversationId,
      }),
    );
    expect(lastWorker().postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "interview-rehearsal-begin" }),
    );

    await service.beginInterviewRehearsal();
    expect(lastWorker().postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "interview-rehearsal-begin",
        conversationId: ActiveInterviewConversationId,
      }),
    );
    await service.stop();
  });

  it("passes onboarding readiness to the agent so it can gate the opening turn", async () => {
    const service = new AgentService({
      resolveModel: async () => ({
        config: {
          chat: { baseUrl: "http://127.0.0.1/v1", model: "chat" },
          answer: { baseUrl: "http://127.0.0.1/v1", model: "chat" },
        },
        accessToken: "",
      }),
      getWorkspaceRoot: () => null,
      getInterviewDataRoot: () => "C:/data/interview",
      isInterviewProfileReady: async () => false,
    });
    await service.openInterviewRehearsal();

    expect(lastWorker().postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "interview-context", profileReady: false }),
    );
    await service.stop();
  });

  it("enables computer tools only when the desktop executor is injected and answers frames", async () => {
    const observation = {
      actionStartedAt: 1_000,
      actionCompletedAt: 1_010,
      capturedAt: 1_030,
      settleWaitMs: 12,
      captureMs: 8,
      stable: true,
      display: {
        id: "display-1",
        bounds: { x: 0, y: 0, width: 1_280, height: 720 },
        scaleFactor: 1,
      },
      foreground: "none",
      activeWindow: null,
      screenshot: { mediaType: "image/jpeg" as const, base64: "QUJD", width: 1, height: 1 },
    };
    const executeComputerCommand = vi.fn(async () => ({ ok: true as const, observation }));
    const service = createService({ executeComputerCommand });
    await service.start();

    const worker = lastWorker();
    expect(worker.forkArgs).toContain("--enable-computer");
    worker.emit("message", {
      version: 1,
      type: "computer-execute",
      id: "computer-1",
      command: { method: "observe" },
    } satisfies AgentFrame);
    await vi.waitFor(() =>
      expect(worker.postMessage).toHaveBeenCalledWith({
        id: "computer-1",
        type: "computer-execute-result",
        result: { ok: true, observation },
      }),
    );
    expect(executeComputerCommand).toHaveBeenCalledWith(
      { method: "observe" },
      { signal: expect.any(AbortSignal) },
    );
    await service.stop();
  });

  it("aborts the in-flight computer execution when the worker sends a cancel frame", async () => {
    let started: AbortSignal | undefined;
    const executeComputerCommand = vi.fn((_command: unknown, options: { signal: AbortSignal }) => {
      started = options.signal;
      return new Promise<{
        ok: false;
        code: "cancelled";
        message: string;
      }>((resolve) => {
        options.signal.addEventListener("abort", () =>
          resolve({ ok: false, code: "cancelled", message: "???????" }),
        );
      });
    });
    const service = createService({ executeComputerCommand });
    await service.start();

    const worker = lastWorker();
    worker.emit("message", {
      version: 1,
      type: "computer-execute",
      id: "computer-7",
      command: { method: "observe" },
    } satisfies AgentFrame);
    await vi.waitFor(() => expect(started).toBeInstanceOf(AbortSignal));
    expect(started?.aborted).toBe(false);

    worker.emit("message", {
      version: 1,
      type: "computer-execute-cancel",
      id: "computer-7",
    } satisfies AgentFrame);
    await vi.waitFor(() =>
      expect(worker.postMessage).toHaveBeenCalledWith({
        id: "computer-7",
        type: "computer-execute-result",
        result: { ok: false, code: "cancelled", message: "???????" },
      }),
    );
    expect(started?.aborted).toBe(true);
    await service.stop();
  });

  it("leaves computer tools disabled and answers unavailable without a desktop executor", async () => {
    const service = createService();
    await service.start();

    const worker = lastWorker();
    expect(worker.forkArgs).not.toContain("--enable-computer");
    worker.emit("message", {
      version: 1,
      type: "computer-execute",
      id: "computer-1",
      command: { method: "observe" },
    } satisfies AgentFrame);
    await vi.waitFor(() =>
      expect(worker.postMessage).toHaveBeenCalledWith({
        id: "computer-1",
        type: "computer-execute-result",
        result: {
          ok: false,
          code: "unavailable",
          message: "桌面操控平台能力未注入",
        },
      }),
    );
    await service.stop();
  });
});


