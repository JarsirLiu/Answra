import { describe, expect, it, vi } from "vitest";
import {
  defineTool,
  type ToolEntry,
  ToolExecutionContractError,
  type ToolMetadata,
  ToolRegistry,
  type ToolSessionContext,
  toolId,
} from "../../../src/core/tool";

const BASE_METADATA: ToolMetadata = {
  name: "Test",
  description: "test tool",
  readOnly: true,
  destructive: false,
  concurrentSafe: true,
  sideEffectScope: "none",
  timeoutMs: 1_000,
  maxOutputBytes: 1_024,
  resultBudget: { strategy: "inline", maxModelChars: 1_024 },
};

function testTool(id: string, name: string): ToolEntry<string, string> {
  return defineTool<string, string>({
    id: toolId(id),
    metadata: { ...BASE_METADATA, name },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    handler: async () => "ok",
  });
}

function sessionContext(): ToolSessionContext {
  return {
    signal: new AbortController().signal,
    workspaceRoot: null,
    runId: "run-1",
    sessionId: "session-1",
  };
}

describe("tool registry", () => {
  it("registers definitions once and rejects duplicate ids", () => {
    const registry = new ToolRegistry();
    registry.register(testTool("test.one", "One"));

    expect(() => registry.register(testTool("test.one", "Other"))).toThrow("工具已注册：test.one");
  });

  it("authorizes only requested ids and fails closed for unregistered ids", () => {
    const registry = new ToolRegistry();
    registry.register(testTool("test.one", "One"));
    registry.register(testTool("test.two", "Two"));

    expect(
      Object.keys(registry.authorize({ tools: [toolId("test.two")] }, sessionContext())),
    ).toEqual(["Two"]);
    expect(() => registry.authorize({ tools: [toolId("test.missing")] }, sessionContext())).toThrow(
      "工具未注册：test.missing",
    );
  });

  it("returns model-visible failure content instead of throwing for business failures", async () => {
    const registry = new ToolRegistry();
    registry.register(
      defineTool<string, string>({
        id: toolId("test.fail"),
        metadata: { ...BASE_METADATA, name: "Fail" },
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        handler: async () => ({
          ok: false as const,
          code: "handler-failed" as const,
          message: "nope",
        }),
      }),
    );

    const execute = registry.authorize({ tools: [toolId("test.fail")] }, sessionContext()).Fail
      ?.execute;
    if (!execute) throw new Error("test tool must be executable");

    await expect(execute({}, { toolCallId: "call-1", messages: [] })).resolves.toEqual({
      success: false,
      modelContent: "工具调用失败（handler-failed）：nope",
      error: { code: "handler-failed", message: "nope" },
    });
  });

  it("keeps the model text when the handler result is a business failure", async () => {
    const registry = new ToolRegistry();
    registry.register(
      defineTool<string, string>({
        id: toolId("test.result-failure"),
        metadata: { ...BASE_METADATA, name: "ResultFailure" },
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        handler: async () => "Exit code: 7\nboom",
        failureOf: () => ({ code: "operation-failed", message: "命令退出码 7" }),
      }),
    );

    const execute = registry.authorize({ tools: [toolId("test.result-failure")] }, sessionContext())
      .ResultFailure?.execute;
    if (!execute) throw new Error("test tool must be executable");

    await expect(execute({}, { toolCallId: "call-1", messages: [] })).resolves.toEqual({
      success: false,
      output: "Exit code: 7\nboom",
      modelContent: "Exit code: 7\nboom",
      error: { code: "operation-failed", message: "命令退出码 7" },
    });
  });

  it("exposes structured output only when requested and keeps the model text", async () => {
    const registry = new ToolRegistry();
    registry.register(
      defineTool<string, { readonly value: string }>({
        id: toolId("test.expose"),
        metadata: { ...BASE_METADATA, name: "Expose" },
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        exposeOutput: true,
        handler: async () => ({ value: "structured" }),
        formatModelContent: (output) => `model:${output.value}`,
      }),
    );
    registry.register(testTool("test.plain", "Plain"));

    const exposed = registry.authorize({ tools: [toolId("test.expose")] }, sessionContext()).Expose;
    const plain = registry.authorize({ tools: [toolId("test.plain")] }, sessionContext()).Plain;
    if (!exposed?.execute || !exposed.toModelOutput || !plain?.execute || !plain.toModelOutput) {
      throw new Error("test tools must be executable");
    }

    const output = await exposed.execute({}, { toolCallId: "call-1", messages: [] });
    expect(output).toEqual({
      success: true,
      output: { value: "structured" },
      modelContent: "model:structured",
    });
    expect(exposed.toModelOutput({ toolCallId: "call-1", input: {}, output })).toEqual({
      type: "text",
      value: "model:structured",
    });

    const plainOutput = await plain.execute({}, { toolCallId: "call-2", messages: [] });
    expect(plainOutput).toEqual({ success: true, output: "ok", modelContent: "ok" });
    expect(plain.toModelOutput({ toolCallId: "call-2", input: {}, output: plainOutput })).toEqual({
      type: "text",
      value: "ok",
    });
  });

  it("fails closed when toModelOutput receives a value outside the executor contract", () => {
    const registry = new ToolRegistry();
    registry.register(testTool("test.plain", "Plain"));
    const plain = registry.authorize({ tools: [toolId("test.plain")] }, sessionContext()).Plain;

    expect(() =>
      plain?.toModelOutput?.({ toolCallId: "call-1", input: {}, output: "raw output" }),
    ).toThrow(ToolExecutionContractError);
  });

  it("rejects two authorized tools that share the same model name", () => {
    const registry = new ToolRegistry();
    registry.register(testTool("test.one", "Same"));
    registry.register(testTool("test.two", "Same"));

    expect(() =>
      registry.authorize({ tools: [toolId("test.one"), toolId("test.two")] }, sessionContext()),
    ).toThrow("工具名重复：Same");
  });

  it("allows an empty group only when the caller declares it optional", () => {
    const registry = new ToolRegistry();

    expect(() => registry.authorize({ tools: [toolId("test:*")] }, sessionContext())).toThrow(
      "工具组为空：test:*",
    );
    expect(
      registry.authorize(
        { tools: [toolId("test:*")], optionalGroups: [toolId("test:*")] },
        sessionContext(),
      ),
    ).toEqual({});
  });

  it("passes the session worker path and combines it with the SDK abort signal", async () => {
    const registry = new ToolRegistry({ workerPaths: { grep: "registry-worker" } });
    registry.register(
      defineTool<string, string>({
        id: toolId("test.worker"),
        metadata: { ...BASE_METADATA, name: "Worker" },
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        handler: async (_input, context) => context.workerPaths?.grep ?? "none",
      }),
    );
    const execute = registry.authorize({ tools: [toolId("test.worker")] }, sessionContext()).Worker
      ?.execute;
    if (!execute) throw new Error("test tool must be executable");
    const overridden = registry.authorize(
      { tools: [toolId("test.worker")] },
      {
        ...sessionContext(),
        workerPaths: { grep: "session-worker" },
      },
    ).Worker?.execute;
    if (!overridden) throw new Error("test tool must be executable");

    await expect(execute({}, { toolCallId: "call-1", messages: [] })).resolves.toMatchObject({
      success: true,
      modelContent: "registry-worker",
    });
    await expect(overridden({}, { toolCallId: "call-1", messages: [] })).resolves.toMatchObject({
      success: true,
      modelContent: "session-worker",
    });

    const controller = new AbortController();
    controller.abort();
    await expect(
      execute({}, { toolCallId: "call-1", messages: [], abortSignal: controller.signal }),
    ).resolves.toEqual({
      success: false,
      modelContent: "工具调用失败（aborted）：工具调用已取消",
      error: { code: "aborted", message: "工具调用已取消" },
    });
  });

  it("disposes registered tool resources and clears the registry", async () => {
    const dispose = vi.fn();
    const registry = new ToolRegistry();
    registry.register(
      defineTool<string, string>({
        ...testTool("test.dispose", "Dispose"),
        dispose,
      }),
    );

    await registry.dispose();

    expect(dispose).toHaveBeenCalledTimes(1);
    expect(registry.list()).toEqual([]);
    expect(() => registry.require(toolId("test.dispose"))).toThrow("工具未注册");
  });
});
