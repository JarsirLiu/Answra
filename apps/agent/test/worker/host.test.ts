import { createServer, type Server } from "node:http";
import type { AgentCommand, AgentFrame, AgentTransport, TenVadSource } from "@answra/agent";
import { startAgentHost } from "@answra/agent";
import type { ConversationSessionSummary } from "@answra/shared";
import { ActiveInterviewAssistConversationId } from "@answra/shared";
import type { SessionFrame } from "@answra/shared/schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationSessionCatalog } from "../../src/core/transcript/catalog";
import { conversationId, sessionId, utteranceId } from "../../src/interview/contracts";
import {
  hopProgram,
  makeFrame,
  scriptedVadEngine,
  TEST_FRAME_SAMPLES,
} from "../interview/vad/fixtures";

/** 假转录引擎：按调用次序返回固定文本序列，证明宿主接线不依赖真实模型。 */
const scriptedRecognizer = (...texts: string[]) => {
  let next = 0;
  return {
    load: async () => ({
      module: {
        create: (_recipe: unknown) => ({
          transcribeOnce: () => {
            const text = texts[Math.min(next, texts.length - 1)];
            next += 1;
            return text ?? "";
          },
        }),
      },
      recipe: { modelPath: "model.int8.onnx", tokensPath: "tokens.txt", numThreads: 1 },
    }),
  };
};

/** 假转录引擎：解码抛错，验证失败路径会留下终端日志与错误事件。 */
const failingRecognizer = () => ({
  load: async () => ({
    module: {
      create: (_recipe: unknown) => ({
        transcribeOnce: () => {
          throw new Error("decode failed");
        },
      }),
    },
    recipe: { modelPath: "model.int8.onnx", tokensPath: "tokens.txt", numThreads: 1 },
  }),
});

/** 无语音假 VAD：所有 hop 判为非语音，证明宿主接线不依赖真实推理。 */
const silenceVadSource = (): TenVadSource => ({
  load: async () => ({
    hopSamples: 256,
    createHop: () => ({
      hopSamples: 256,
      processHop: () => ({ probability: 0.02, voiced: false }),
    }),
    destroyHop: () => undefined,
  }),
});

/** 假传输：记录上行帧、允许下行命令。证明命令分发不依赖 Electron。 */
function createHarness() {
  const frames: AgentFrame[] = [];
  const close = vi.fn();
  let listener: ((command: AgentCommand) => void) | undefined;
  const transport: AgentTransport = {
    send: (frame) => void frames.push(frame),
    onCommand: (next) => {
      listener = next;
    },
    close,
  };
  return {
    transport,
    frames,
    close,
    dispatch: (command: AgentCommand) => listener?.(command),
    responses: () => frames.filter((frame) => frame.type === "response"),
    tokenRequests: () => frames.filter((frame) => frame.type === "token-request"),
    sessionFrames: () =>
      frames.flatMap((frame) => (frame.type === "session-frame" ? [frame.frame] : [])),
    liveFrames: () => frames.flatMap((frame) => (frame.type === "live-frame" ? [frame.frame] : [])),
  };
}

function streamBody(text: string): string {
  return [
    `data: ${JSON.stringify({ id: "test", object: "chat.completion.chunk", created: 1, model: "text.chat", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ id: "test", object: "chat.completion.chunk", created: 1, model: "text.chat", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
}

describe("agent worker host", () => {
  const servers: Server[] = [];

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  async function startChatServer(text = "收到"): Promise<string> {
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(streamBody(text));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("test server did not bind");
    return `http://127.0.0.1:${address.port}/v1`;
  }

  /** 先吐第一条增量再挂住：给测试留出「回复还没说完就打断」的窗口。 */
  async function startSlowChatServer(text: string): Promise<string> {
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      const [head, ...tail] = streamBody(text)
        .split("\n\n")
        .filter((part) => part !== "");
      response.write(`${head}\n\n`);
      setTimeout(() => {
        if (response.writableEnded || response.destroyed) return;
        response.end(tail.map((part) => `${part}\n\n`).join(""));
      }, 200);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("test server did not bind");
    return `http://127.0.0.1:${address.port}/v1`;
  }

  it("accepts voice-* commands and reports voice frames over the worker transport", async () => {
    const harness = createHarness();
    startAgentHost({
      transport: harness.transport,
      vad: silenceVadSource(),
      recognizer: scriptedRecognizer("识别文本"),
    });

    harness.dispatch({
      id: "voice-start-1",
      type: "voice-start",
      sessionId: "capture-v",
      conversationId: "voice-conversation",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(1));
    expect(harness.responses()[0]).toMatchObject({ id: "voice-start-1", ok: true });
    harness.dispatch({ id: "voice-ready-1", type: "voice-capture-ready", sessionId: "capture-v" });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(2));
    harness.dispatch({
      type: "voice-input-signal",
      signal: { sessionId: "capture-v", echoScore: 0, micEnergy: 0, noiseFloor: 0 },
    });
    harness.dispatch({
      type: "voice-audio-frame",
      frame: {
        sessionId: "capture-v",
        source: "candidate",
        sequence: 0,
        startSample: 0,
        sampleRate: 16_000,
        channels: 1,
        encoding: "pcm_s16le",
        pcm: new Uint8Array(3_200),
      },
    });
    harness.dispatch({ id: "voice-stop-1", type: "voice-stop", sessionId: "capture-v" });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(3));
    expect(harness.frames.some((frame) => frame.type === "voice-event")).toBe(true);
  });

  it("publishes typed interview domain events over the worker transport", () => {
    const harness = createHarness();
    const host = startAgentHost({
      transport: harness.transport,
      vad: silenceVadSource(),
      recognizer: scriptedRecognizer("识别文本"),
    });
    const event = {
      type: "session-started" as const,
      sessionId: sessionId("capture-1"),
      conversationId: conversationId("active-exam-conversation"),
    };

    host.emitInterviewEvent(event);

    expect(harness.frames).toContainEqual({
      version: 1,
      type: "voice-event",
      event,
    });
    host.dispose();
    host.emitInterviewEvent(event);
    expect(harness.frames).toHaveLength(1);
  });

  it("routes browser execute results to the port without sending a response frame", () => {
    const harness = createHarness();
    const host = startAgentHost({
      transport: harness.transport,
      vad: silenceVadSource(),
      recognizer: scriptedRecognizer("识别文本"),
    });

    harness.dispatch({
      id: "browser-1",
      type: "browser-execute-result",
      result: { ok: false, code: "browser-closed", message: "已关闭" },
    });

    expect(harness.responses()).toHaveLength(0);
    host.dispose();
  });

  it("routes computer execute results when enabled without sending a response frame", () => {
    const harness = createHarness();
    const host = startAgentHost({
      transport: harness.transport,
      vad: silenceVadSource(),
      recognizer: scriptedRecognizer("识别文本"),
      computerEnabled: true,
    });

    harness.dispatch({
      id: "computer-1",
      type: "computer-execute-result",
      result: { ok: false, code: "cancelled", message: "已关闭" },
    });

    expect(harness.responses()).toHaveLength(0);
    host.dispose();
  });

  it("projects transcript events into serializable worker DTOs", () => {
    const harness = createHarness();
    const host = startAgentHost({
      transport: harness.transport,
      vad: silenceVadSource(),
      recognizer: scriptedRecognizer("识别文本"),
    });
    host.emitInterviewEvent({
      type: "transcript-event",
      event: {
        kind: "partial",
        sessionId: sessionId("capture-1"),
        source: "interviewer",
        utteranceId: utteranceId("utterance-1"),
        chunkIndex: 0,
        startSample: 0,
        endSample: 1_600,
        revision: 0,
        boundary: "continuation",
        text: "请介绍一下",
      },
    });

    const frame = harness.frames[0];
    expect(frame).toMatchObject({
      version: 1,
      type: "voice-event",
      event: {
        type: "transcript-event",
        event: {
          kind: "partial",
          sessionId: "capture-1",
          utteranceId: "utterance-1",
          startSample: 0,
          endSample: 1_600,
          text: "请介绍一下",
        },
      },
    });
    expect(structuredClone(frame)).toEqual(frame);
  });

  it("routes PCM frames into ingress without a response per audio frame", async () => {
    const harness = createHarness();
    startAgentHost({
      transport: harness.transport,
      vad: silenceVadSource(),
      recognizer: scriptedRecognizer("识别文本"),
    });

    harness.dispatch({
      id: "start-1",
      type: "interview-start",
      sessionId: "capture-1",
      conversationId: "active-interview-conversation",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(1));
    harness.dispatch({ id: "ready-1", type: "interview-capture-ready", sessionId: "capture-1" });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(2));

    const pcm = new Uint8Array(3_200);
    harness.dispatch({
      type: "interview-audio-frame",
      frame: {
        sessionId: "capture-1",
        source: "interviewer",
        sequence: 0,
        startSample: 0,
        sampleRate: 16_000,
        channels: 1,
        encoding: "pcm_s16le",
        pcm,
      },
    });
    harness.dispatch({
      type: "interview-audio-frame",
      frame: {
        sessionId: "capture-1",
        source: "interviewer",
        sequence: 2,
        startSample: 3_200,
        sampleRate: 16_000,
        channels: 1,
        encoding: "pcm_s16le",
        pcm,
      },
    });

    expect(harness.frames).toContainEqual({
      version: 1,
      type: "voice-event",
      event: {
        type: "audio-gap",
        sessionId: "capture-1",
        source: "interviewer",
        expectedSequence: 1,
        receivedSequence: 2,
        expectedStartSample: 1_600,
        receivedStartSample: 3_200,
      },
    });
    expect(harness.responses()).toHaveLength(2);

    for (const [sequence, startSample] of [
      [3, 4_800],
      [4, 6_400],
      [5, 8_000],
    ] as const) {
      harness.dispatch({
        type: "interview-audio-frame",
        frame: {
          sessionId: "capture-1",
          source: "interviewer",
          sequence,
          startSample,
          sampleRate: 16_000,
          channels: 1,
          encoding: "pcm_s16le",
          pcm,
        },
      });
    }
    expect(harness.frames).toContainEqual({
      version: 1,
      type: "voice-audio-credit",
      sessionId: "capture-1",
      count: 5,
    });
    expect(harness.responses()).toHaveLength(2);
  });

  it("fails the interview session explicitly when VAD resources cannot load", async () => {
    const harness = createHarness();
    startAgentHost({
      transport: harness.transport,
      vad: { load: () => Promise.reject(new Error("VAD 资源缺失，请运行 vad:prepare")) },
      recognizer: scriptedRecognizer("识别文本"),
    });

    harness.dispatch({
      id: "start-9",
      type: "interview-start",
      sessionId: "capture-9",
      conversationId: "active-interview-conversation",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(1));

    expect(harness.responses()[0]).toMatchObject({
      id: "start-9",
      ok: false,
      error: expect.stringContaining("VAD 资源缺失"),
    });
    expect(harness.frames).toContainEqual({
      version: 1,
      type: "voice-event",
      event: {
        type: "session-failed",
        sessionId: "capture-9",
        conversationId: "active-interview-conversation",
        code: "runtime-failed",
      },
    });
  });

  it("fails the interview session explicitly when local transcription resources cannot load", async () => {
    const harness = createHarness();
    startAgentHost({
      transport: harness.transport,
      vad: silenceVadSource(),
      recognizer: {
        load: () => Promise.reject(new Error("ASR 资源缺失，请运行 asr:prepare")),
      },
    });

    harness.dispatch({
      id: "start-8",
      type: "interview-start",
      sessionId: "capture-8",
      conversationId: "active-interview-conversation",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(1));

    expect(harness.responses()[0]).toMatchObject({
      id: "start-8",
      ok: false,
      error: expect.stringContaining("ASR 资源缺失"),
    });
    expect(harness.frames).toContainEqual({
      version: 1,
      type: "voice-event",
      event: {
        type: "session-failed",
        sessionId: "capture-8",
        conversationId: "active-interview-conversation",
        code: "runtime-failed",
      },
    });
  });

  it("transcripts decoded interviewer segments into transcript events", async () => {
    // 7 个 voiced 帧（42 hop）+ 结尾静音闭合：真实 VAD 分段后由假转录引擎产出文本。
    // 帧夹具固定 sessionId "capture-1"：与 ingress 的会话校验必须一致。
    const harness = createHarness();
    startAgentHost({
      transport: harness.transport,
      vad: scriptedVadEngine(hopProgram(138, [{ fromHop: 0, untilHop: 42 }])),
      recognizer: scriptedRecognizer("介绍项目"),
    });

    harness.dispatch({
      id: "start-2",
      type: "interview-start",
      sessionId: "capture-1",
      conversationId: "active-interview-conversation",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(1));
    harness.dispatch({ id: "ready-2", type: "interview-capture-ready", sessionId: "capture-1" });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(2));

    for (let index = 0; index < 23; index += 1) {
      harness.dispatch({
        type: "interview-audio-frame",
        frame: {
          // 夹具产出 branded 领域帧（sessionId/source 为品牌类型）；worker 协议
          // 载荷是 plain DTO，展开时显式退包装。
          ...makeFrame("interviewer", index, TEST_FRAME_SAMPLES),
          sessionId: "capture-1",
          source: "interviewer",
        },
      });
    }

    await vi.waitFor(() => {
      expect(harness.frames).toContainEqual(
        expect.objectContaining({
          type: "voice-event",
          event: expect.objectContaining({
            type: "transcript-event",
            event: expect.objectContaining({
              kind: "chunk-final",
              sessionId: "capture-1",
              source: "interviewer",
              text: "介绍项目",
            }),
          }),
        }),
      );
    });
  });

  it("logs a provider failure while still publishing the transcript error event", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const harness = createHarness();
      startAgentHost({
        transport: harness.transport,
        vad: scriptedVadEngine(hopProgram(138, [{ fromHop: 0, untilHop: 42 }])),
        recognizer: failingRecognizer(),
      });

      harness.dispatch({
        id: "start-error",
        type: "interview-start",
        sessionId: "capture-1",
        conversationId: "active-interview-conversation",
      });
      await vi.waitFor(() => expect(harness.responses()).toHaveLength(1));
      harness.dispatch({
        id: "ready-error",
        type: "interview-capture-ready",
        sessionId: "capture-1",
      });
      await vi.waitFor(() => expect(harness.responses()).toHaveLength(2));

      for (let index = 0; index < 23; index += 1) {
        harness.dispatch({
          type: "interview-audio-frame",
          frame: {
            ...makeFrame("candidate", index, TEST_FRAME_SAMPLES),
            sessionId: "capture-1",
          },
        });
      }

      await vi.waitFor(() => {
        expect(harness.frames).toContainEqual(
          expect.objectContaining({
            type: "voice-event",
            event: expect.objectContaining({
              type: "transcript-event",
              event: expect.objectContaining({
                kind: "error",
                code: "provider-error",
                retryable: true,
              }),
            }),
          }),
        );
      });
      expect(warn).toHaveBeenCalledWith(
        "[interview-transcription] segment failed",
        expect.objectContaining({ sessionId: "capture-1", code: "provider-error" }),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps a naturally ended microphone turn as one user message when reply cannot start", async () => {
    const harness = createHarness();
    const host = startAgentHost({
      transport: harness.transport,
      vad: scriptedVadEngine(hopProgram(138, [{ fromHop: 0, untilHop: 42 }])),
      recognizer: scriptedRecognizer("请介绍一下你负责的项目"),
      // 窗口 0：单段对话立即结算，测试不依赖真实墙钟窗口
      turnSettler: { settleMs: 0, minTurnChars: 2 },
    });

    harness.dispatch({
      id: "start-mic-turn",
      type: "interview-start",
      sessionId: "capture-1",
      conversationId: "active-interview-conversation",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(1));
    harness.dispatch({
      id: "ready-mic-turn",
      type: "interview-capture-ready",
      sessionId: "capture-1",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(2));

    for (let index = 0; index < 23; index += 1) {
      harness.dispatch({
        type: "interview-audio-frame",
        frame: {
          ...makeFrame("candidate", index, TEST_FRAME_SAMPLES),
          sessionId: "capture-1",
        },
      });
    }

    await vi.waitFor(async () => {
      const snapshot = await host.runtime.getSnapshot("active-interview-conversation");
      expect(snapshot.messages).toEqual([
        expect.objectContaining({
          role: "user",
          text: "请介绍一下你负责的项目",
          status: "complete",
        }),
      ]);
    });
    // 模型未配置时回复在取令牌前就失败：用户文本保留，且不产生无意义的反向请求。
    expect(harness.tokenRequests()).toHaveLength(0);
    host.dispose();
  });

  it("replies automatically to a settled candidate turn with an empty local token", async () => {
    const baseUrl = await startChatServer("收到");
    const harness = createHarness();
    const host = startAgentHost({
      transport: harness.transport,
      vad: scriptedVadEngine(hopProgram(138, [{ fromHop: 0, untilHop: 42 }])),
      recognizer: scriptedRecognizer("请介绍一下你负责的项目"),
      turnSettler: { settleMs: 0, minTurnChars: 2 },
    });
    host.runtime.configure({
      chat: { baseUrl, model: "text.chat" },
      answer: { baseUrl, model: "image.answer" },
    });

    harness.dispatch({
      id: "start-auto-reply",
      type: "interview-start",
      sessionId: "capture-1",
      conversationId: "active-interview-conversation",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(1));
    harness.dispatch({
      id: "ready-auto-reply",
      type: "interview-capture-ready",
      sessionId: "capture-1",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(2));

    for (let index = 0; index < 23; index += 1) {
      harness.dispatch({
        type: "interview-audio-frame",
        frame: {
          ...makeFrame("candidate", index, TEST_FRAME_SAMPLES),
          sessionId: "capture-1",
        },
      });
    }

    let answered = false;
    await vi.waitFor(() => {
      const [request] = harness.tokenRequests();
      expect(request).toBeDefined();
      if (answered || request?.type !== "token-request") return;
      answered = true;
      expect(request.forceRefresh).toBe(false);
      // 本地端点未保存 API Key 时合法返回空 token；回复不能因此被拒绝。
      harness.dispatch({ id: request.id, type: "token", accessToken: "" });
    });

    await vi.waitFor(async () => {
      const snapshot = await host.runtime.getSnapshot("active-interview-conversation");
      expect(
        snapshot.messages.map((message) => [message.role, message.text, message.status]),
      ).toEqual([
        ["user", "请介绍一下你负责的项目", "complete"],
        ["assistant", "收到", "complete"],
      ]);
    });

    const snapshots = harness.frames.filter((frame) => frame.type === "conversation-snapshot");
    // 用户消息、Turn/Step 边界各推一次权威快照；数量不是契约，顺序与内容才是。
    expect(snapshots.length).toBeGreaterThanOrEqual(3);
    const assistantSnapshot = snapshots.find(
      (frame) =>
        frame.type === "conversation-snapshot" && frame.snapshot.activeMessageId !== undefined,
    );
    if (snapshots[0]?.type !== "conversation-snapshot" || assistantSnapshot === undefined)
      throw new Error("interview reply must publish user and assistant snapshots");
    expect(snapshots[0].snapshot.messages).toEqual([
      expect.objectContaining({ role: "user", text: "请介绍一下你负责的项目" }),
    ]);
    expect(assistantSnapshot.snapshot).toMatchObject({
      activeMessageId: expect.any(String),
      messages: [
        expect.objectContaining({ role: "user", text: "请介绍一下你负责的项目" }),
        expect.objectContaining({ role: "assistant", text: "", status: "streaming" }),
      ],
    });
    const assistantMessageId = assistantSnapshot.snapshot.activeMessageId;
    if (!assistantMessageId)
      throw new Error("assistant placeholder snapshot must identify its message");
    const assistantSnapshotIndex = harness.frames.indexOf(assistantSnapshot);
    // 生命周期事件可以先于占位快照；模型 step 与正文必须晚于占位快照。
    const firstStepFrameIndex = harness.frames.findIndex(
      (frame) =>
        frame.type === "session-frame" &&
        frame.frame.messageId === assistantMessageId &&
        frame.frame.event.type === "session-item",
    );
    expect(assistantSnapshotIndex).toBeGreaterThanOrEqual(0);
    expect(firstStepFrameIndex).toBeGreaterThan(assistantSnapshotIndex);
    host.dispose();
  });

  it("merges two closely spaced candidate segments into one user message", async () => {
    // 两段 voiced 语音间隔 3s 静音：VAD 各自闭合两个 utterance；宿主 settle
    // 合并把两次转录并成一条消息，验证碎句不再逐条上屏。
    const harness = createHarness();
    const host = startAgentHost({
      transport: harness.transport,
      vad: scriptedVadEngine(
        hopProgram(400, [
          { fromHop: 0, untilHop: 42 },
          { fromHop: 231, untilHop: 273 },
        ]),
      ),
      recognizer: scriptedRecognizer("请介绍", "你的项目"),
      turnSettler: { settleMs: 1_000, minTurnChars: 2 },
    });

    harness.dispatch({
      id: "start-merge",
      type: "interview-start",
      sessionId: "capture-1",
      conversationId: "active-interview-conversation",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(1));
    harness.dispatch({
      id: "ready-merge",
      type: "interview-capture-ready",
      sessionId: "capture-1",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(2));

    for (let index = 0; index < 60; index += 1) {
      harness.dispatch({
        type: "interview-audio-frame",
        frame: {
          ...makeFrame("candidate", index, TEST_FRAME_SAMPLES),
          sessionId: "capture-1",
        },
      });
    }

    await vi.waitFor(
      async () => {
        const snapshot = await host.runtime.getSnapshot("active-interview-conversation");
        expect(snapshot.messages).toEqual([
          expect.objectContaining({ role: "user", text: "请介绍你的项目", status: "complete" }),
        ]);
      },
      { timeout: 5_000 },
    );
    host.dispose();
  });

  it("flushes the pending settle on interview-stop instead of waiting for the window", async () => {
    const harness = createHarness();
    const host = startAgentHost({
      transport: harness.transport,
      vad: scriptedVadEngine(hopProgram(138, [{ fromHop: 0, untilHop: 42 }])),
      recognizer: scriptedRecognizer("请介绍一下你负责的项目"),
      // 窗口远大于测试时长：只有 stop 的显式结算能把内容送进对话
      turnSettler: { settleMs: 60_000, minTurnChars: 2 },
    });

    harness.dispatch({
      id: "start-stop-flush",
      type: "interview-start",
      sessionId: "capture-1",
      conversationId: "active-interview-conversation",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(1));
    harness.dispatch({
      id: "ready-stop-flush",
      type: "interview-capture-ready",
      sessionId: "capture-1",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(2));

    for (let index = 0; index < 23; index += 1) {
      harness.dispatch({
        type: "interview-audio-frame",
        frame: {
          ...makeFrame("candidate", index, TEST_FRAME_SAMPLES),
          sessionId: "capture-1",
        },
      });
    }
    await vi.waitFor(() => {
      expect(harness.frames).toContainEqual(
        expect.objectContaining({
          type: "voice-event",
          event: expect.objectContaining({
            type: "transcript-event",
            event: expect.objectContaining({ kind: "chunk-final", text: "请介绍一下你负责的项目" }),
          }),
        }),
      );
    });

    harness.dispatch({ id: "stop-1", type: "interview-stop", sessionId: "capture-1" });
    await vi.waitFor(async () => {
      const snapshot = await host.runtime.getSnapshot("active-interview-conversation");
      expect(snapshot.messages).toEqual([
        expect.objectContaining({ role: "user", text: "请介绍一下你负责的项目" }),
      ]);
    });
    host.dispose();
  });

  it("routes assist speech to a silent coach reply instead of the rehearsal bot", async () => {
    const harness = createHarness();
    const host = startAgentHost({
      transport: harness.transport,
      vad: scriptedVadEngine(hopProgram(138, [{ fromHop: 0, untilHop: 42 }])),
      recognizer: scriptedRecognizer("面试官问我项目难点"),
      turnSettler: { settleMs: 0, minTurnChars: 2 },
    });
    const baseUrl = await startChatServer("基于本人经历的回答建议");
    host.runtime.configure({
      chat: { baseUrl, model: "text.chat" },
      answer: { baseUrl, model: "image.answer" },
    });
    const answeredTokens = new Set<string>();
    const answerPendingTokens = async () => {
      await vi.waitFor(() => {
        for (const request of harness.tokenRequests()) {
          if (answeredTokens.has(request.id)) continue;
          answeredTokens.add(request.id);
          harness.dispatch({ id: request.id, type: "token", accessToken: "fresh-token" });
        }
      });
    };

    harness.dispatch({
      id: "assist-voice-start",
      type: "interview-start",
      sessionId: "capture-assist",
      conversationId: ActiveInterviewAssistConversationId,
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(1));
    harness.dispatch({
      id: "assist-voice-ready",
      type: "interview-capture-ready",
      sessionId: "capture-assist",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(2));

    for (let index = 0; index < 23; index += 1) {
      harness.dispatch({
        type: "interview-audio-frame",
        frame: {
          ...makeFrame("candidate", index, TEST_FRAME_SAMPLES),
          sessionId: "capture-assist",
        },
      });
    }

    await vi.waitFor(async () => {
      await answerPendingTokens();
      const snapshot = await host.runtime.getSnapshot(ActiveInterviewAssistConversationId);
      expect(snapshot.messages).toEqual([
        expect.objectContaining({ role: "user", text: "面试官问我项目难点" }),
        expect.objectContaining({ role: "assistant", text: "基于本人经历的回答建议" }),
      ]);
    });
    // 落到演练 Bot 就会发 tts-speak；辅助语音必须走 coach 的静默文本回复。
    expect(harness.frames.some((frame) => frame.type === "tts-speak")).toBe(false);
    host.dispose();
  });

  it("routes voice for a newly created assist session by explicit role", async () => {
    const harness = createHarness();
    const host = startAgentHost({
      transport: harness.transport,
      vad: scriptedVadEngine(hopProgram(138, [{ fromHop: 0, untilHop: 42 }])),
      recognizer: scriptedRecognizer("这个新会话应该问教练"),
      turnSettler: { settleMs: 0, minTurnChars: 2 },
    });
    const baseUrl = await startChatServer("新会话的回答建议");
    host.runtime.configure({
      chat: { baseUrl, model: "text.chat" },
      answer: { baseUrl, model: "image.answer" },
    });
    const answeredTokens = new Set<string>();
    const answerPendingTokens = async () => {
      await vi.waitFor(() => {
        for (const request of harness.tokenRequests()) {
          if (answeredTokens.has(request.id)) continue;
          answeredTokens.add(request.id);
          harness.dispatch({ id: request.id, type: "token", accessToken: "fresh-token" });
        }
      });
    };
    const responseFor = (id: string) =>
      harness.responses().find((frame) => frame.type === "response" && frame.id === id);
    const conversationId = "iv-assist-new-session";

    harness.dispatch({
      id: "new-assist",
      type: "interview-new-conversation",
      conversationId,
      role: "assist",
    });
    await vi.waitFor(() => expect(responseFor("new-assist")).toMatchObject({ ok: true }));

    harness.dispatch({
      id: "new-assist-start",
      type: "interview-start",
      sessionId: "capture-new-assist",
      conversationId,
      role: "assist",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(2));
    harness.dispatch({
      id: "new-assist-ready",
      type: "interview-capture-ready",
      sessionId: "capture-new-assist",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(3));

    for (let index = 0; index < 23; index += 1) {
      harness.dispatch({
        type: "interview-audio-frame",
        frame: {
          ...makeFrame("candidate", index, TEST_FRAME_SAMPLES),
          sessionId: "capture-new-assist",
        },
      });
    }

    await vi.waitFor(async () => {
      await answerPendingTokens();
      const snapshot = await host.runtime.getSnapshot(conversationId);
      expect(snapshot.messages).toEqual([
        expect.objectContaining({ role: "user", text: "这个新会话应该问教练" }),
        expect.objectContaining({ role: "assistant", text: "新会话的回答建议" }),
      ]);
    });
    // 新辅助会话若被按固定 ID 兜底成演练，会发 tts-speak；显式角色必须走 coach 静默回复。
    expect(harness.frames.some((frame) => frame.type === "tts-speak")).toBe(false);
    host.dispose();
  });

  it("streams rehearsal text deltas to tts-speak and closes the same stream at turn end", async () => {
    const harness = createHarness();
    const host = startAgentHost({
      transport: harness.transport,
      vad: silenceVadSource(),
      recognizer: scriptedRecognizer(""),
      turnSettler: { settleMs: 0, minTurnChars: 2 },
    });
    const replyText = "你好，我们先从自我介绍开始。";
    const baseUrl = await startChatServer(replyText);
    host.runtime.configure({
      chat: { baseUrl, model: "text.chat" },
      answer: { baseUrl, model: "image.answer" },
    });
    const answeredTokens = new Set<string>();
    const answerPendingTokens = async () => {
      await vi.waitFor(() => {
        for (const request of harness.tokenRequests()) {
          if (answeredTokens.has(request.id)) continue;
          answeredTokens.add(request.id);
          harness.dispatch({ id: request.id, type: "token", accessToken: "fresh-token" });
        }
      });
    };
    const responseFor = (id: string) =>
      harness.responses().find((frame) => frame.type === "response" && frame.id === id);

    const conversationId = "iv-rehearsal-stream";
    harness.dispatch({
      id: "new-rehearsal",
      type: "interview-new-conversation",
      conversationId,
      role: "rehearsal",
    });
    // 新会话保持空白；开场只由显式 begin 触发。
    harness.dispatch({
      id: "begin-rehearsal",
      type: "interview-rehearsal-begin",
      conversationId,
    });
    await vi.waitFor(async () => {
      await answerPendingTokens();
      expect(responseFor("begin-rehearsal")).toMatchObject({ ok: true });
      expect(harness.frames.some((frame) => frame.type === "tts-speak" && frame.final)).toBe(true);
    });

    harness.dispatch({
      id: "send-rehearsal",
      type: "interview-message",
      conversationId,
      text: "开始演练",
    });
    await vi.waitFor(async () => {
      await answerPendingTokens();
      expect(responseFor("send-rehearsal")).toMatchObject({ ok: true });
      expect(harness.frames.some((frame) => frame.type === "tts-speak" && frame.final)).toBe(true);
    });

    const speaks = harness.frames.filter(
      (frame): frame is Extract<AgentFrame, { type: "tts-speak" }> => frame.type === "tts-speak",
    );
    const groups = new Map<string, typeof speaks>();
    for (const frame of speaks) {
      const group = groups.get(frame.messageId) ?? [];
      group.push(frame);
      groups.set(frame.messageId, group);
    }
    // 取最后一条助手消息：开场消息可能先产生一组，不能把两组混在一起断言。
    const stream = [...groups.values()].at(-1);
    expect(stream).toBeDefined();
    if (stream === undefined) throw new Error("rehearsal speech stream was not emitted");
    const deltas = stream.filter((frame) => !frame.final);
    expect(deltas.length).toBeGreaterThan(0);
    expect(deltas.map((frame) => frame.sequence)).toEqual(deltas.map((_frame, index) => index));
    expect(deltas.map((frame) => frame.delta).join("")).toBe(replyText);
    const closing = stream.at(-1);
    expect(closing).toMatchObject({ delta: "", final: true });
    expect(closing?.messageId).toBe(deltas[0]?.messageId);
    host.dispose();
  });

  it("stops reading a rehearsal reply that was interrupted before it finished", async () => {
    const harness = createHarness();
    const host = startAgentHost({
      transport: harness.transport,
      vad: silenceVadSource(),
      recognizer: scriptedRecognizer(""),
      turnSettler: { settleMs: 0, minTurnChars: 2 },
    });
    const baseUrl = await startSlowChatServer("这是被打断的开场白。");
    host.runtime.configure({
      chat: { baseUrl, model: "text.chat" },
      answer: { baseUrl, model: "image.answer" },
    });
    const answeredTokens = new Set<string>();
    const answerPendingTokens = async () => {
      await vi.waitFor(() => {
        for (const request of harness.tokenRequests()) {
          if (answeredTokens.has(request.id)) continue;
          answeredTokens.add(request.id);
          harness.dispatch({ id: request.id, type: "token", accessToken: "fresh-token" });
        }
      });
    };

    const conversationId = "iv-rehearsal-interrupted";
    harness.dispatch({
      id: "new-interrupted",
      type: "interview-new-conversation",
      conversationId,
      role: "rehearsal",
    });
    harness.dispatch({
      id: "begin-interrupted",
      type: "interview-rehearsal-begin",
      conversationId,
    });
    // 等到回复确实已经在朗读（有增量帧），再打断：这才是用户遇到的「读了一半被打断」。
    await vi.waitFor(async () => {
      await answerPendingTokens();
      expect(harness.frames.some((frame) => frame.type === "tts-speak" && !frame.final)).toBe(true);
    });

    harness.dispatch({
      id: "clear-interrupted",
      type: "interview-clear-conversation",
      conversationId,
      role: "rehearsal",
    });

    const abortedFrames = () =>
      harness.frames.filter(
        (frame): frame is Extract<AgentFrame, { type: "tts-speak" }> =>
          frame.type === "tts-speak" && frame.aborted === true,
      );
    await vi.waitFor(() => expect(abortedFrames()).toHaveLength(1));
    // 中止收口只关流：不带文本尾巴，且必须指向同一条消息流。
    expect(abortedFrames()[0]).toMatchObject({
      conversationId,
      delta: "",
      final: true,
      aborted: true,
    });
    host.dispose();
  });

  it("stops reading and cancels the reply when the candidate starts speaking", async () => {
    const harness = createHarness();
    // 0–42 hop 连续判为语音：3 帧（18 hop）后跨过 250ms 起点确认。
    const host = startAgentHost({
      transport: harness.transport,
      vad: scriptedVadEngine(hopProgram(138, [{ fromHop: 0, untilHop: 42 }])),
      recognizer: scriptedRecognizer(""),
      turnSettler: { settleMs: 0, minTurnChars: 2 },
    });
    const baseUrl = await startSlowChatServer("这是一段会被开口打断的朗读。");
    host.runtime.configure({
      chat: { baseUrl, model: "text.chat" },
      answer: { baseUrl, model: "image.answer" },
    });
    const answeredTokens = new Set<string>();
    const answerPendingTokens = async () => {
      for (const request of harness.tokenRequests()) {
        if (answeredTokens.has(request.id)) continue;
        answeredTokens.add(request.id);
        harness.dispatch({ id: request.id, type: "token", accessToken: "fresh-token" });
      }
    };
    const responseFor = (id: string) =>
      harness.responses().find((frame) => frame.type === "response" && frame.id === id);

    const conversationId = "iv-rehearsal-barge-in";
    harness.dispatch({
      id: "new-barge-in",
      type: "interview-new-conversation",
      conversationId,
      role: "rehearsal",
    });
    harness.dispatch({
      id: "start-barge-in",
      type: "interview-start",
      sessionId: "capture-1",
      conversationId,
    });
    await vi.waitFor(() => expect(responseFor("start-barge-in")).toMatchObject({ ok: true }));
    harness.dispatch({
      id: "ready-barge-in",
      type: "interview-capture-ready",
      sessionId: "capture-1",
    });
    await vi.waitFor(() => expect(responseFor("ready-barge-in")).toMatchObject({ ok: true }));

    harness.dispatch({
      id: "begin-barge-in",
      type: "interview-rehearsal-begin",
      conversationId,
    });
    // 等到回复确实已经在朗读，再让 VAD 报开口。
    await vi.waitFor(async () => {
      await answerPendingTokens();
      expect(harness.frames.some((frame) => frame.type === "tts-speak" && !frame.final)).toBe(true);
    });

    for (let index = 0; index < 3; index += 1) {
      harness.dispatch({
        type: "interview-audio-frame",
        frame: {
          ...makeFrame("candidate", index, TEST_FRAME_SAMPLES),
          sessionId: "capture-1",
        },
      });
    }

    const abortedFrames = () =>
      harness.frames.filter(
        (frame): frame is Extract<AgentFrame, { type: "tts-speak" }> =>
          frame.type === "tts-speak" && frame.aborted === true,
      );
    await vi.waitFor(() => expect(abortedFrames()).toHaveLength(1));
    // 开口打断必须同时发会话级停止：文字已收口的回复不会再有开放流，但仍可能有音频在合成或播放。
    expect(
      harness.frames.filter(
        (frame) => frame.type === "tts-stop" && frame.conversationId === conversationId,
      ),
    ).toHaveLength(1);
    // 打断只关流：不带文本尾巴，且指向被打断的那条消息。
    const [aborted] = abortedFrames();
    expect(aborted).toMatchObject({
      conversationId,
      delta: "",
      final: true,
      aborted: true,
    });
    // 取消后迟到的增量不能再开一条新流。
    expect(
      harness.frames.filter(
        (frame) => frame.type === "tts-speak" && frame.aborted !== true && !frame.final,
      ),
    ).toHaveLength(1);
    host.dispose();
  });

  it("keeps sub-threshold short utterances out of the conversation", async () => {
    const harness = createHarness();
    const host = startAgentHost({
      transport: harness.transport,
      vad: scriptedVadEngine(hopProgram(138, [{ fromHop: 0, untilHop: 42 }])),
      recognizer: scriptedRecognizer("嗯"),
      turnSettler: { settleMs: 0, minTurnChars: 2 },
    });

    harness.dispatch({
      id: "start-short",
      type: "interview-start",
      sessionId: "capture-1",
      conversationId: "active-interview-conversation",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(1));
    harness.dispatch({
      id: "ready-short",
      type: "interview-capture-ready",
      sessionId: "capture-1",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(2));

    for (let index = 0; index < 23; index += 1) {
      harness.dispatch({
        type: "interview-audio-frame",
        frame: {
          ...makeFrame("candidate", index, TEST_FRAME_SAMPLES),
          sessionId: "capture-1",
        },
      });
    }
    await vi.waitFor(() => {
      expect(harness.frames).toContainEqual(
        expect.objectContaining({
          type: "voice-event",
          event: expect.objectContaining({
            type: "transcript-event",
            event: expect.objectContaining({ kind: "chunk-final", text: "嗯" }),
          }),
        }),
      );
    });

    const snapshot = await host.runtime.getSnapshot("active-interview-conversation");
    expect(snapshot.messages).toEqual([]);
    host.dispose();
  });

  async function startUnauthorizedServer(): Promise<string> {
    const server = createServer((_request, response) => {
      response.writeHead(401, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          error: { message: "unauthorized", type: "authentication_error", code: "unauthorized" },
        }),
      );
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("test server did not bind");
    return `http://127.0.0.1:${address.port}/v1`;
  }

  it("executes commands and answers with a response frame carrying the same id", async () => {
    const harness = createHarness();
    const host = startAgentHost({
      transport: harness.transport,
      vad: silenceVadSource(),
      recognizer: scriptedRecognizer("识别文本"),
    });

    harness.dispatch({ id: "1", type: "create-conversation", conversationId: "c1" });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(1));

    harness.dispatch({ id: "2", type: "snapshot", conversationId: "c1" });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(2));

    const [created, snapshot] = harness.responses();
    expect(created).toMatchObject({ id: "1", ok: true });
    expect(snapshot).toMatchObject({
      id: "2",
      ok: true,
      value: { conversationId: "c1", lastSeq: 0, messages: [] },
    });

    harness.dispatch({
      id: "3",
      type: "append-user-message",
      conversationId: "c1",
      text: "面试问题",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(3));
    expect(harness.responses()[2]).toMatchObject({
      id: "3",
      ok: true,
      value: {
        conversationId: "c1",
        messages: [{ role: "user", text: "面试问题" }],
      },
    });
    host.dispose();
  });

  it("lists selectable Bots and creates a conversation from a Bot selection", async () => {
    const harness = createHarness();
    startAgentHost({
      transport: harness.transport,
      vad: silenceVadSource(),
      recognizer: scriptedRecognizer("识别文本"),
    });

    harness.dispatch({ id: "bots-1", type: "bot-list" });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(1));
    expect(harness.responses()[0]).toMatchObject({
      id: "bots-1",
      ok: true,
      value: [
        expect.objectContaining({
          id: "conversation.general",
          name: "通用助手",
          role: "general",
        }),
      ],
    });

    harness.dispatch({
      id: "create-1",
      type: "create-conversation",
      conversationId: "selected",
      selection: { kind: "bot", botId: "conversation.general" },
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(2));
    expect(harness.responses()[1]).toMatchObject({
      id: "create-1",
      ok: true,
      value: {
        conversationId: "selected",
        activeAgentId: "conversation.general",
        participantAgentIds: ["conversation.general"],
      },
    });

    harness.dispatch({
      id: "create-2",
      type: "create-conversation",
      conversationId: "missing",
      selection: { kind: "bot", botId: "missing" },
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(3));
    expect(harness.responses()[2]).toMatchObject({
      id: "create-2",
      ok: false,
      error: "Bot 未注册：missing",
    });
  });

  it("lists and deletes interview sessions by persisted role only", async () => {
    const harness = createHarness();
    const list = vi.fn(async () => ({ items: [] }));
    const getSession = vi.fn(
      async (): Promise<ConversationSessionSummary | undefined> => undefined,
    );
    const remove = vi.fn(async () => undefined);
    const host = startAgentHost({
      transport: harness.transport,
      vad: silenceVadSource(),
      recognizer: scriptedRecognizer("识别文本"),
      catalog: { list, getSession, delete: remove } as unknown as ConversationSessionCatalog,
    });
    const summary = (
      mode: "rehearsal" | "assist",
      scope: "interview" | "conversation",
    ): ConversationSessionSummary => ({
      conversationId: "iv-1",
      scope,
      mode,
      title: "面试会话",
      messageCount: 1,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    });

    harness.dispatch({
      id: "iv-list",
      type: "interview-session-list",
      role: "rehearsal",
      cursor: "cursor-1",
      limit: 20,
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(1));
    expect(harness.responses()[0]).toMatchObject({ id: "iv-list", ok: true });
    // 角色是持久化模式，不是运行时作者：列表必须把 scope 与 mode 一起下推到存储。
    expect(list).toHaveBeenCalledWith({
      scope: "interview",
      mode: "rehearsal",
      cursor: "cursor-1",
      limit: 20,
    });

    getSession.mockResolvedValueOnce(summary("assist", "interview"));
    harness.dispatch({
      id: "iv-delete-1",
      type: "interview-session-delete",
      conversationId: "iv-1",
      role: "rehearsal",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(2));
    expect(harness.responses()[1]).toMatchObject({
      id: "iv-delete-1",
      ok: false,
      error: "会话不存在或不属于当前 scope",
    });

    getSession.mockResolvedValueOnce(summary("rehearsal", "conversation"));
    harness.dispatch({
      id: "iv-delete-2",
      type: "interview-session-delete",
      conversationId: "iv-1",
      role: "rehearsal",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(3));
    expect(harness.responses()[2]).toMatchObject({
      id: "iv-delete-2",
      ok: false,
      error: "会话不存在或不属于当前 scope",
    });
    expect(remove).not.toHaveBeenCalled();

    getSession.mockResolvedValueOnce(summary("rehearsal", "interview"));
    harness.dispatch({
      id: "iv-delete-3",
      type: "interview-session-delete",
      conversationId: "iv-1",
      role: "rehearsal",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(4));
    expect(harness.responses()[3]).toMatchObject({ id: "iv-delete-3", ok: true });
    expect(remove).toHaveBeenCalledWith("iv-1");
    host.dispose();
  });

  it("deletes persisted rows before releasing the conversation runtime", async () => {
    const harness = createHarness();
    const order: string[] = [];
    const host = startAgentHost({
      transport: harness.transport,
      vad: silenceVadSource(),
      recognizer: scriptedRecognizer("识别文本"),
      catalog: {
        list: async () => ({ items: [] }),
        getSession: async () => ({
          conversationId: "chat-1",
          scope: "conversation",
          title: "对话",
          messageCount: 1,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        }),
        delete: async () => {
          order.push("delete");
        },
      } as unknown as ConversationSessionCatalog,
    });
    vi.spyOn(host.runtime, "releaseConversation").mockImplementation(async () => {
      order.push("release");
    });

    harness.dispatch({ id: "delete-1", type: "session-delete", conversationId: "chat-1" });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(1));

    expect(harness.responses()[0]).toMatchObject({ id: "delete-1", ok: true });
    // 删除顺序是契约：先删持久化条目，再释放领域运行时。
    expect(order).toEqual(["delete", "release"]);
    host.dispose();
  });

  it("refuses to delete a scope this worker does not host", async () => {
    const harness = createHarness();
    const remove = vi.fn(async () => undefined);
    const host = startAgentHost({
      transport: harness.transport,
      vad: silenceVadSource(),
      recognizer: scriptedRecognizer("识别文本"),
      catalog: {
        list: async () => ({ items: [] }),
        getSession: async () => ({
          conversationId: "coding-1",
          scope: "coding",
          title: "coding",
          messageCount: 1,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        }),
        delete: remove,
      } as unknown as ConversationSessionCatalog,
    });

    harness.dispatch({ id: "delete-2", type: "session-delete", conversationId: "coding-1" });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(1));

    // coding 会话由 CLI 宿主持有，桌面 worker 不能只删库而留下运行时。
    expect(harness.responses()[0]).toMatchObject({
      id: "delete-2",
      ok: false,
      error: "当前宿主不支持删除该会话",
    });
    expect(remove).not.toHaveBeenCalled();
    host.dispose();
  });

  it("routes wait-queue-start through the conversation queue", async () => {
    const harness = createHarness();
    const host = startAgentHost({
      transport: harness.transport,
      vad: silenceVadSource(),
      recognizer: scriptedRecognizer("识别文本"),
    });
    const waitForStart = vi
      .spyOn(host.runtime, "waitForQueueStart")
      .mockRejectedValue(new Error("queue missing"));

    harness.dispatch({
      id: "wait-start-1",
      type: "wait-queue-start",
      conversationId: "conversation-1",
      queueId: "queue-missing",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(1));

    expect(waitForStart).toHaveBeenCalledWith("conversation-1", "queue-missing");
    expect(harness.responses()[0]).toMatchObject({ id: "wait-start-1", ok: false });
    host.dispose();
  });

  it("reports a command failure in the response frame instead of throwing", async () => {
    const harness = createHarness();
    startAgentHost({
      transport: harness.transport,
      vad: silenceVadSource(),
      recognizer: scriptedRecognizer("识别文本"),
    });

    harness.dispatch({
      id: "1",
      type: "chat-send",
      operation: "chat.send",
      botId: "conversation.general",
      conversationId: "missing",
      request: { text: "hi", images: [] },
      accessToken: "test-token",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(1));

    expect(harness.responses()[0]).toMatchObject({
      id: "1",
      ok: false,
      error: "云端模型服务尚未就绪",
    });
  });

  it("forwards durable frames and replays them from a seq cursor", async () => {
    const baseUrl = await startChatServer("收到");
    const harness = createHarness();
    const host = startAgentHost({
      transport: harness.transport,
      vad: silenceVadSource(),
      recognizer: scriptedRecognizer("识别文本"),
    });
    host.runtime.configure({
      chat: { baseUrl, model: "text.chat" },
      answer: { baseUrl, model: "image.answer" },
    });

    harness.dispatch({ id: "create", type: "create-conversation", conversationId: "c-frames" });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(1));
    harness.dispatch({
      id: "send",
      type: "chat-send",
      operation: "chat.send",
      conversationId: "c-frames",
      request: { text: "你好", images: [] },
      accessToken: "test-token",
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(2));
    expect(harness.responses()[1]).toMatchObject({ id: "send", ok: true });

    // 帧随事实写入实时上行；send 返回时 Turn 仍在执行，因此等收口条目再断言。
    await vi.waitFor(() => {
      const last = harness.sessionFrames().at(-1);
      expect(
        last?.event.type === "session-item" && last.event.item.payload.kind === "turn-end",
      ).toBe(true);
    });
    const pushed = harness.sessionFrames();
    expect(pushed[0]?.event.type).toBe("session-item");
    const baseSeq = pushed[0]?.seq ?? 0;
    expect(pushed.map((frame, index) => frame.seq - index)).toEqual(pushed.map(() => baseSeq));
    expect(harness.liveFrames().length).toBeGreaterThan(0);

    // read-frames 按 seq 边界补齐：只返回严格大于游标的事实。
    const lastSeq = pushed.at(-1)?.seq;
    expect(lastSeq).toBeDefined();
    harness.dispatch({
      id: "read",
      type: "read-frames",
      conversationId: "c-frames",
      afterSeq: (lastSeq ?? 0) - 1,
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(3));
    const oneFrame = harness.responses()[2];
    if (oneFrame?.ok !== true) throw new Error("read-frames 未成功");
    expect(oneFrame.value).toEqual([pushed.at(-1)]);

    harness.dispatch({
      id: "read-all",
      type: "read-frames",
      conversationId: "c-frames",
      afterSeq: 0,
    });
    await vi.waitFor(() => expect(harness.responses()).toHaveLength(4));
    const allFrames = harness.responses()[3];
    if (allFrames?.ok !== true) throw new Error("read-frames 未成功");
    const replayed = allFrames.value as SessionFrame[];
    // 用户条目在提交时落库但不广播；replay 包含它，已推送的帧必须全部在内。
    const replayedSeqs = new Set(replayed.map((frame) => frame.seq));
    expect(pushed.every((frame) => replayedSeqs.has(frame.seq))).toBe(true);
    expect(replayed.at(-1)).toEqual(pushed.at(-1));
    host.dispose();
  });

  it("asks the host for a fresh token on 401 and answers its own reverse request", async () => {
    const baseUrl = await startUnauthorizedServer();
    const harness = createHarness();
    const host = startAgentHost({
      transport: harness.transport,
      vad: silenceVadSource(),
      recognizer: scriptedRecognizer("识别文本"),
    });
    host.runtime.configure({
      chat: { baseUrl, model: "text.chat" },
      answer: { baseUrl, model: "image.answer" },
    });

    harness.dispatch({
      id: "1",
      type: "chat-send",
      operation: "chat.send",
      botId: "conversation.general",
      conversationId: "c1",
      request: { text: "hi", images: [] },
      accessToken: "stale-token",
    });

    // 反向请求必须由宿主（desktop main）回答：agent 自己不持有刷新能力。
    let answered = false;
    await vi.waitFor(() => {
      const [request] = harness.tokenRequests();
      expect(request).toBeDefined();
      if (answered || request?.type !== "token-request") return;
      answered = true;
      expect(request.forceRefresh).toBe(true);
      harness.dispatch({ id: request.id, type: "token", accessToken: "fresh-token" });
    });

    await vi.waitFor(() => expect(harness.responses()).toHaveLength(1));
    expect(harness.responses()[0]).toMatchObject({ id: "1", ok: true });
  });

  it("ignores a token answer that no run is waiting for", () => {
    const harness = createHarness();
    const host = startAgentHost({
      transport: harness.transport,
      vad: silenceVadSource(),
      recognizer: scriptedRecognizer("识别文本"),
    });
    const dispose = vi.spyOn(host.runtime, "dispose");

    harness.dispatch({ id: "token-request:999", type: "token", accessToken: "fresh-token" });

    expect(harness.responses()).toHaveLength(0);
    expect(dispose).not.toHaveBeenCalled();
  });

  it("disposes the runtime and closes the transport on shutdown without a response", async () => {
    const harness = createHarness();
    const host = startAgentHost({
      transport: harness.transport,
      vad: silenceVadSource(),
      recognizer: scriptedRecognizer("识别文本"),
    });
    const dispose = vi.spyOn(host.runtime, "dispose");

    harness.dispatch({ id: "1", type: "shutdown" });

    await vi.waitFor(() => expect(harness.close).toHaveBeenCalledTimes(1));
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(harness.responses()).toHaveLength(0);
  });

  it("routes the assist session to its own application instead of the rehearsal bot", async () => {
    const harness = createHarness();
    const host = startAgentHost({
      transport: harness.transport,
      vad: silenceVadSource(),
      recognizer: scriptedRecognizer("识别文本"),
    });
    const baseUrl = await startChatServer("这是基于画像的回答建议");
    host.runtime.configure({
      chat: { baseUrl, model: "text.chat" },
      answer: { baseUrl, model: "image.answer" },
    });
    const answeredTokens = new Set<string>();
    const answerPendingTokens = async () => {
      await vi.waitFor(() => {
        for (const request of harness.tokenRequests()) {
          if (answeredTokens.has(request.id)) continue;
          answeredTokens.add(request.id);
          harness.dispatch({ id: request.id, type: "token", accessToken: "fresh-token" });
        }
      });
    };
    const responseFor = (id: string) =>
      harness.responses().find((frame) => frame.type === "response" && frame.id === id);
    let snapshotRequest = 0;
    const waitForAssistIdle = async () => {
      await vi.waitFor(async () => {
        for (const request of harness.tokenRequests()) {
          if (answeredTokens.has(request.id)) continue;
          answeredTokens.add(request.id);
          harness.dispatch({ id: request.id, type: "token", accessToken: "fresh-token" });
        }
        const id = `assist-idle-${++snapshotRequest}`;
        harness.dispatch({
          id,
          type: "interview-assist-snapshot",
          conversationId: "interview-assist",
        });
        await new Promise<void>((resolve) => setImmediate(resolve));
        const response = responseFor(id);
        expect(response).toMatchObject({ ok: true });
        // 快照只投影存在的事实：没有活动 Turn 时该字段整体缺席，不能断言 undefined。
        expect(response).toMatchObject({ value: { messages: [] } });
      });
    };

    harness.dispatch({
      id: "assist-open",
      type: "interview-assist-open",
      conversationId: "interview-assist",
    });
    await answerPendingTokens();
    await vi.waitFor(() => expect(responseFor("assist-open")).toBeDefined());
    expect(responseFor("assist-open")).toMatchObject({
      ok: true,
      value: {
        snapshot: {
          conversationId: "interview-assist",
          messages: [],
        },
      },
    });
    await waitForAssistIdle();

    harness.dispatch({
      id: "assist-message",
      type: "interview-assist-message",
      conversationId: "interview-assist",
      text: "面试官问我项目难点",
    });
    await answerPendingTokens();
    await vi.waitFor(() => expect(responseFor("assist-message")).toBeDefined());
    expect(responseFor("assist-message")).toMatchObject({
      ok: true,
      value: {
        snapshot: {
          conversationId: "interview-assist",
          activeAgentId: "interview.coach",
        },
      },
    });

    harness.dispatch({
      id: "assist-snapshot",
      type: "interview-assist-snapshot",
      conversationId: "interview-assist",
    });
    await vi.waitFor(() => expect(responseFor("assist-snapshot")).toBeDefined());
    expect(responseFor("assist-snapshot")).toMatchObject({
      ok: true,
      value: {
        conversationId: "interview-assist",
        activeAgentId: "interview.coach",
      },
    });
    host.dispose();
  });
});
