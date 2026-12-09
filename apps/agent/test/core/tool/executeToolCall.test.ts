import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defineTool,
  executeToolCall,
  type ToolContext,
  type ToolEntry,
  ToolExecutionError,
  type ToolMetadata,
  toolId,
} from "../../../src/core/tool";
import {
  TOOL_OUTPUT_CAPTURE_BYTES,
  TOOL_OUTPUT_MAX_BYTES,
} from "../../../src/core/tool/outputBound";

const BASE_METADATA: ToolMetadata = {
  name: "Test",
  description: "test tool",
  readOnly: true,
  destructive: false,
  concurrentSafe: true,
  sideEffectScope: "none",
  timeoutMs: 1_000,
};

function metadata(name: string, overrides: Partial<ToolMetadata> = {}): ToolMetadata {
  return { ...BASE_METADATA, name, ...overrides };
}

function testTool<Input, Output>(
  handler: ToolEntry<Input, Output>["handler"],
  overrides: Partial<ToolEntry<Input, Output>> = {},
): ToolEntry<Input, Output> {
  return defineTool<Input, Output>({
    id: toolId("test.tool"),
    metadata: metadata("Test"),
    inputSchema: { type: "object" },
    handler,
    ...overrides,
  });
}

function context(signal: AbortSignal = new AbortController().signal): ToolContext {
  return {
    toolCallId: "tool-call-1",
    signal,
    workspaceRoot: null,
    runId: "run-1",
    sessionId: "session-1",
  };
}

describe("executeToolCall", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the handler output and its model content", async () => {
    const result = await executeToolCall(
      testTool(async () => "hello"),
      {},
      context(),
    );

    expect(result).toMatchObject({
      success: true,
      output: "hello",
      modelContent: "hello",
    });
  });

  it("serializes non-string outputs for the model by default", async () => {
    const result = await executeToolCall(
      testTool(async () => ({ value: 1 })),
      {},
      context(),
    );

    expect(result).toMatchObject({ success: true, modelContent: '{"value":1}' });
  });

  it("applies resolveInput before the handler sees the input", async () => {
    const result = await executeToolCall(
      testTool(async (input: { value: string }) => input.value, {
        resolveInput: (input) => ({ value: input.value.trim() }),
      }),
      { value: "  x  " },
      context(),
    );

    expect(result).toMatchObject({ success: true, modelContent: "x" });
  });

  it("uses formatModelContent for the model projection", async () => {
    const result = await executeToolCall(
      testTool(async () => ({ value: 1 }), {
        formatModelContent: (output: { value: number }) => `value=${output.value}`,
      }),
      {},
      context(),
    );

    expect(result).toMatchObject({ success: true, modelContent: "value=1" });
  });

  it("returns a failure that still carries the model-visible output", async () => {
    const result = await executeToolCall(
      testTool(async () => ({ stdout: "boom" }), {
        formatModelContent: (output: { stdout: string }) => `Exit code: 7\n${output.stdout}`,
        failureOf: () => ({ code: "operation-failed", message: "命令退出码 7" }),
      }),
      {},
      context(),
    );

    expect(result).toMatchObject({
      success: false,
      error: { code: "operation-failed", message: "命令退出码 7" },
      output: "Exit code: 7\nboom",
      modelContent: "Exit code: 7\nboom",
    });
  });

  it("keeps the structured output for an exposed business failure", async () => {
    const snapshot = { status: "completed", stdout: "", stderr: "boom", exitCode: 7 };
    const result = await executeToolCall(
      testTool(async () => snapshot, {
        exposeOutput: true,
        formatModelContent: (output) => `Exit code: ${output.exitCode}\n${output.stderr}`,
        failureOf: () => ({ code: "operation-failed", message: "命令退出码 7" }),
      }),
      {},
      context(),
    );

    expect(result).toMatchObject({
      success: false,
      error: { code: "operation-failed", message: "命令退出码 7" },
      output: snapshot,
      modelContent: "Exit code: 7\nboom",
    });
  });

  it("returns a structured failure when validateInput rejects the call", async () => {
    const result = await executeToolCall(
      testTool(async () => "hello", {
        validateInput: () => ({ ok: false, code: "invalid-input", message: "bad input" }),
      }),
      {},
      context(),
    );

    expect(result).toMatchObject({
      success: false,
      error: { code: "invalid-input", message: "bad input" },
      modelContent: "工具调用失败（invalid-input）：bad input",
    });
  });

  it("returns a structured failure when the handler reports a business failure", async () => {
    const result = await executeToolCall(
      testTool(async () => ({
        ok: false as const,
        code: "handler-failed" as const,
        message: "nope",
      })),
      {},
      context(),
    );

    expect(result).toMatchObject({
      success: false,
      error: { code: "handler-failed", message: "nope" },
      modelContent: "工具调用失败（handler-failed）：nope",
    });
  });

  it("propagates infrastructure errors instead of turning them into tool results", async () => {
    await expect(
      executeToolCall(
        testTool(async () => {
          throw new Error("disk failed");
        }),
        {},
        context(),
      ),
    ).rejects.toThrow("disk failed");
  });

  it("turns a handler timeout into a timeout failure", async () => {
    vi.useFakeTimers();
    const pending = executeToolCall(
      testTool(async () => new Promise<string>(() => {}), {
        metadata: metadata("Slow", { timeoutMs: 10 }),
      }),
      {},
      context(),
    );

    await vi.advanceTimersByTimeAsync(20);
    const result = await pending;

    expect(result).toMatchObject({
      success: false,
      error: { code: "timeout" },
      modelContent: "工具调用失败（timeout）：工具执行超过 10ms",
    });
  });

  it("returns aborted before starting when the run signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();

    const result = await executeToolCall(
      testTool(async () => "hello"),
      {},
      context(controller.signal),
    );

    expect(result).toMatchObject({ success: false, error: { code: "aborted" } });
  });

  it("maps an abort raised while the handler runs to an aborted failure", async () => {
    const controller = new AbortController();
    const pending = executeToolCall(
      testTool(
        (_input, toolContext) =>
          new Promise<string>((_resolve, reject) => {
            toolContext.signal.addEventListener("abort", () => reject(new Error("aborted")), {
              once: true,
            });
          }),
      ),
      {},
      context(controller.signal),
    );

    controller.abort();

    expect(await pending).toMatchObject({ success: false, error: { code: "aborted" } });
  });

  it("keeps model content that fits the shared byte budget unchanged", async () => {
    const result = await executeToolCall(
      testTool(async () => "abcdef"),
      {},
      context(),
    );

    expect(result).toMatchObject({ success: true, modelContent: "abcdef" });
  });

  it("allows structured output whose JSON is large when its model projection fits", async () => {
    const result = await executeToolCall(
      testTool(async () => ({ content: "x".repeat(100) }), {
        formatModelContent: () => "small",
      }),
      {},
      context(),
    );

    expect(result).toMatchObject({ success: true, modelContent: "small" });
  });

  it("truncates over-budget model content with a head/tail marker", async () => {
    const text = `HEAD\n${"x".repeat(TOOL_OUTPUT_MAX_BYTES)}\nTAIL`;
    const result = await executeToolCall(
      testTool(async () => text),
      {},
      context(),
    );

    if (!result.success) throw new Error("expected success");
    expect(result.output).toBe(text);
    expect(result.modelContent).toContain("HEAD");
    expect(result.modelContent).toContain("TAIL");
    expect(result.modelContent).toContain("输出过长");
    expect(Buffer.byteLength(result.modelContent, "utf8")).toBeLessThanOrEqual(
      TOOL_OUTPUT_MAX_BYTES,
    );
  });

  it("truncates CJK content on a UTF-8 boundary without replacement characters", async () => {
    const result = await executeToolCall(
      testTool(async () => "中".repeat(10_000)),
      {},
      context(),
    );

    if (!result.success) throw new Error("expected success");
    expect(result.modelContent).not.toContain("\uFFFD");
    expect(result.modelContent).toContain("输出过长");
    expect(Buffer.byteLength(result.modelContent, "utf8")).toBeLessThanOrEqual(
      TOOL_OUTPUT_MAX_BYTES,
    );
  });

  it("fails closed when a tool produces more than the capture limit", async () => {
    const result = await executeToolCall(
      testTool(async () => "x".repeat(TOOL_OUTPUT_CAPTURE_BYTES + 1)),
      {},
      context(),
    );

    expect(result).toMatchObject({
      success: false,
      error: { code: "output-too-large", message: expect.stringContaining("捕获上限") },
    });
  });

  it("maps a ToolExecutionError thrown by resolveInput to a structured failure", async () => {
    const result = await executeToolCall(
      testTool(async () => "unused", {
        resolveInput: () => {
          throw new ToolExecutionError("invalid-input", "cannot resolve");
        },
      }),
      {},
      context(),
    );

    expect(result).toMatchObject({
      success: false,
      error: { code: "invalid-input", message: "cannot resolve" },
    });
  });

  it("propagates unexpected errors thrown by resolveInput", async () => {
    await expect(
      executeToolCall(
        testTool(async () => "unused", {
          resolveInput: () => {
            throw new Error("resolver crashed");
          },
        }),
        {},
        context(),
      ),
    ).rejects.toThrow("resolver crashed");
  });

  it("falls back to String for outputs without a JSON representation", async () => {
    const undef = await executeToolCall(
      testTool(async () => undefined),
      {},
      context(),
    );
    const nul = await executeToolCall(
      testTool(async () => null),
      {},
      context(),
    );

    expect(undef).toMatchObject({ success: true, modelContent: "undefined" });
    expect(nul).toMatchObject({ success: true, modelContent: "null" });
  });

  it("validates input before resolving it or invoking the handler", async () => {
    const validateInput = vi.fn(() => ({
      ok: false as const,
      code: "invalid-input" as const,
      message: "rejected",
    }));
    const resolveInput = vi.fn((input: unknown) => input);
    const handler = vi.fn(async () => "unused");

    const result = await executeToolCall(
      testTool(handler, { validateInput, resolveInput }),
      {},
      context(),
    );

    expect(result).toMatchObject({ success: false, error: { message: "rejected" } });
    expect(validateInput).toHaveBeenCalledTimes(1);
    expect(resolveInput).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it("skips validation and the handler when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const validateInput = vi.fn(() => undefined);
    const handler = vi.fn(async () => "unused");

    const result = await executeToolCall(
      testTool(handler, { validateInput }),
      {},
      context(controller.signal),
    );

    expect(result).toMatchObject({ success: false, error: { code: "aborted" } });
    expect(validateInput).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it("turns a non-positive tool timeout into an invalid-input failure", async () => {
    const result = await executeToolCall(
      testTool(async () => "unused", {
        metadata: metadata("NoTimeout", { timeoutMs: 0 }),
      }),
      {},
      context(),
    );

    expect(result).toMatchObject({
      success: false,
      error: { code: "invalid-input", message: "工具超时必须为正数" },
    });
  });

  it("reports a non-negative duration for both success and failure", async () => {
    const success = await executeToolCall(
      testTool(async () => "ok"),
      {},
      context(),
    );
    const failure = await executeToolCall(
      testTool(async () => "ok", {
        validateInput: () => ({ ok: false, code: "invalid-input", message: "bad" }),
      }),
      {},
      context(),
    );

    expect(success.durationMs).toBeGreaterThanOrEqual(0);
    expect(failure.durationMs).toBeGreaterThanOrEqual(0);
  });
});
