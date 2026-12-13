import type { LiveFrame } from "@answra/shared/schema";
import { describe, expect, it, vi } from "vitest";
import type { InterviewApplication } from "../../src/interview/application";
import type { VoiceSurface } from "../../src/voice/contracts";
import type { RecognizerSource } from "../../src/voice/input/transcription/local/recognizerPort";
import { SpeechProjector } from "../../src/voice/projector";
import { VoiceSession } from "../../src/voice/session";
import { InterviewVoiceTarget } from "../../src/voice/targets/interview";
import { scriptedVadEngine } from "../interview/vad/fixtures";

function liveDelta(sessionId: string, messageId: string, delta: string): LiveFrame {
  return { sessionId, messageId, event: { type: "text-delta", partId: "part-1", delta } };
}

function projectorFor(surface: VoiceSurface | undefined) {
  const intents: Array<{ messageId: string; delta: string; final: boolean; aborted?: boolean }> =
    [];
  const projector = new SpeechProjector({
    resolveSurface: () => surface,
    noteBargeEpoch: () => 1,
    emit: (intent) => {
      intents.push({
        messageId: intent.messageId,
        delta: intent.delta,
        final: intent.final,
        ...(intent.aborted === true ? { aborted: true } : {}),
      });
    },
    emitStop: () => undefined,
  });
  return { projector, intents };
}

describe("SpeechProjector", () => {
  it("speaks only surfaces whose policy enables replies", () => {
    for (const surface of ["rehearsal", "conversation", "intake"] as const) {
      const { projector, intents } = projectorFor(surface);
      projector.onLiveFrame(liveDelta("c", "m", "你好"));
      expect(intents).toHaveLength(1);
      expect(intents[0]).toMatchObject({ messageId: "m", delta: "你好", final: false });
    }
    for (const surface of ["assist", "meeting"] as const) {
      const { projector, intents } = projectorFor(surface);
      projector.onLiveFrame(liveDelta("c", "m", "你好"));
      expect(intents).toHaveLength(0);
    }
    const unregistered = projectorFor(undefined);
    unregistered.projector.onLiveFrame(liveDelta("c", "m", "你好"));
    expect(unregistered.intents).toHaveLength(0);
  });

  it("mutes an interrupted message and drops its late text deltas until turn end", () => {
    const { projector, intents } = projectorFor("rehearsal");
    projector.onLiveFrame(liveDelta("c", "m", "前半"));
    projector.abort("c");
    projector.onLiveFrame(liveDelta("c", "m", "后半"));
    expect(intents).toHaveLength(2);
    expect(intents[0]?.delta).toBe("前半");
    expect(intents[1]).toMatchObject({ delta: "", final: true, aborted: true });
    // Turn 收口后解除静音：新的增量属于新流，不再被上一轮的代际压住。
    projector.onTurnFinished("c", "aborted");
    projector.onLiveFrame(liveDelta("c", "m", "again"));
    expect(intents).toHaveLength(3);
    expect(intents[2]).toMatchObject({ delta: "again", final: false });
  });

  it("flushes the buffered tail only for a completed turn", () => {
    const completed = projectorFor("conversation");
    completed.projector.onLiveFrame(liveDelta("c", "m", "你好"));
    completed.projector.onTurnFinished("c", "completed");
    expect(completed.intents.at(-1)).toMatchObject({ delta: "", final: true });
    expect(completed.intents.at(-1)?.aborted).toBeUndefined();

    const aborted = projectorFor("conversation");
    aborted.projector.onLiveFrame(liveDelta("c", "m", "你好"));
    aborted.projector.onTurnFinished("c", "aborted");
    expect(aborted.intents.at(-1)).toMatchObject({ delta: "", final: true, aborted: true });
  });
});

describe("VoiceSession", () => {
  it("increments barge epoch monotonically per conversation", () => {
    const recognizer: RecognizerSource = {
      async load() {
        return {
          module: { create: () => ({ transcribeOnce: () => "" }) },
          recipe: { modelPath: "fake", tokensPath: "fake", numThreads: 1 },
        };
      },
    };
    const target = new InterviewVoiceTarget(
      { createConversation: vi.fn() } as unknown as InterviewApplication,
      "rehearsal",
    );
    const session = new VoiceSession({
      resolveTarget: () => target,
      vad: scriptedVadEngine([]),
      recognizer,
      emit: () => undefined,
    });
    expect(session.bargeEpochFor("c")).toBe(0);
    expect(session.noteBarge("c")).toBe(1);
    expect(session.noteBarge("c")).toBe(2);
    expect(session.bargeEpochFor("c")).toBe(2);
    expect(session.bargeEpochFor("other")).toBe(0);
    session.dispose();
  });
});

describe("InterviewVoiceTarget", () => {
  it("delegates prepare, submit, cancel and stop to the interview application", async () => {
    const prepare = vi.fn(async () => undefined);
    const submit = vi.fn(async () => undefined);
    const cancel = vi.fn(() => true);
    const stop = vi.fn(() => undefined);
    const app = {
      createConversation: prepare,
      turnSettled: submit,
      interruptReply: cancel,
      stop,
      start: vi.fn(),
    } as unknown as InterviewApplication;
    const target = new InterviewVoiceTarget(app, "assist");
    expect(target.surface).toBe("assist");
    await target.prepare("c");
    target.activate();
    await target.submitUserTurn("c", [], "你好");
    expect(target.cancelReply("c")).toBe(true);
    target.stop();
    expect(prepare).toHaveBeenCalledWith("c");
    expect(submit).toHaveBeenCalledWith("c", [], "你好");
    expect(cancel).toHaveBeenCalledWith("c");
    expect(stop).toHaveBeenCalledOnce();
  });
});
