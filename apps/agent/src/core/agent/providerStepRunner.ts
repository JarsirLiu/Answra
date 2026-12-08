/** 单次 provider 请求的 StepRunner：准备上下文、消费模型流、写 step 级模型事件；不写 step-* 或 Turn 状态。 */
import type { ConversationCapabilityEndpoint } from "@answra/shared";
import type { AgentFinishReason, AgentStreamEvent, AgentUsage } from "@answra/shared/schema";
import type { TextStreamPart, ToolSet, UserModelMessage } from "ai";
import {
  clearPendingImages,
  formatPendingImagesText,
  type PendingImageBatch,
  takePendingImages,
} from "../attachment/pendingImages";
import { ContextLimitExceededError } from "../context/budget";
import { RequestBudgetGate, type RequestGate } from "../context/requestGate";
import type { StepContextManager } from "../context/stepContextManager";
import { isContextOverflowError } from "../model/contextOverflow";
import {
  type ModelStreamOptions,
  type ModelTransportOptions,
  streamModel,
} from "../model/modelTransport";
import type { RetryAttempt } from "../model/retryFetch";
import { createStreamPartIdScope } from "../model/streamEvents";
import { contextInputTokens, type ModelUsage, normalizeModelUsage } from "../model/usage";
import type {
  StepRunContext,
  StepRunner,
  StepRunnerResult,
  StepStart,
  TurnHandoff,
} from "../session/contracts";
import { createToolCallRepair, type ModelToolCall, unknownToolFailure } from "../tool";
import type { AgentModelRequest, AgentToolOutputEmitter } from "./definition";
import { createLiveToolOutputRelay } from "./liveToolOutput";
import { consumeModelAttempt, createModelAttemptSink } from "./modelAttempt";
import { modelToolSet } from "./modelToolSet";
import { executeModelToolCalls } from "./toolCallExecutor";

type StepModelStream = (input: {
  transport: ModelTransportOptions;
  options: ModelStreamOptions;
  signal: AbortSignal;
}) => AsyncIterable<TextStreamPart<ToolSet>>;

export interface ProviderStepRunnerOptions {
  /** 固定端点（测试与单端点宿主）；与 getEndpoint 二选一。 */
  endpoint?: ConversationCapabilityEndpoint;
  /** 延迟解析当前模型端点，供启动后才收到 configure 的宿主使用。 */
  getEndpoint?: () => ConversationCapabilityEndpoint;
  prepare: (
    step: StepStart,
    signal: AbortSignal,
    emitter: AgentToolOutputEmitter,
  ) => Promise<AgentModelRequest>;
  contextManager?: StepContextManager;
  /** 发送前的预算断言；缺省时按当前端点总容量创建只断言不裁剪的闸门。 */
  requestGate?: RequestGate;
  resolveHandoff?: (step: StepStart) => Promise<TurnHandoff | undefined>;
  tokenProvider?: (options: { forceRefresh: boolean }) => Promise<string>;
  stream?: StepModelStream;
  /**
   * 每次 provider 请求结束时报告这次请求的用量事实与上下文输入量。
   * 上下文模块只消费数字；明细留在 step 结果与事件里供展示。
   */
  onRequestFinished?: (event: {
    sessionId: string;
    usage: ModelUsage;
    contextInputTokens: number;
  }) => void | Promise<void>;
}

/** 单次模型请求；工具执行由项目在模型响应后完成。 */
export class ProviderStepRunner implements StepRunner {
  private readonly getEndpoint: () => ConversationCapabilityEndpoint;
  private readonly prepareRequest: ProviderStepRunnerOptions["prepare"];
  private readonly contextManager?: StepContextManager;
  private readonly requestGate: RequestGate;
  private readonly resolveHandoff?: ProviderStepRunnerOptions["resolveHandoff"];
  private readonly tokenProvider?: ProviderStepRunnerOptions["tokenProvider"];
  private readonly stream: StepModelStream;
  private readonly onRequestFinished?: ProviderStepRunnerOptions["onRequestFinished"];

  constructor({
    endpoint,
    getEndpoint,
    prepare,
    contextManager,
    requestGate,
    resolveHandoff,
    tokenProvider,
    stream = streamModel,
    onRequestFinished,
  }: ProviderStepRunnerOptions) {
    if (endpoint === undefined && getEndpoint === undefined)
      throw new Error("ProviderStepRunner 缺少模型端点");
    this.getEndpoint = getEndpoint ?? (() => endpoint as ConversationCapabilityEndpoint);
    this.prepareRequest = prepare;
    this.contextManager = contextManager;
    this.requestGate =
      requestGate ??
      contextManager ??
      new RequestBudgetGate(() => this.getEndpoint().contextWindow);
    this.resolveHandoff = resolveHandoff;
    this.tokenProvider = tokenProvider;
    this.stream = stream;
    this.onRequestFinished = onRequestFinished;
  }

  async run(
    step: StepStart,
    context: StepRunContext,
    signal: AbortSignal,
  ): Promise<StepRunnerResult> {
    // Turn 的第一个 step 之前清掉上一轮可能残留的图片，避免取消后串到新 Turn。
    if (step.index === 0) clearPendingImages(step.sessionId);
    if (signal.aborted) return { outcome: "aborted" };

    const liveOutput = createLiveToolOutputRelay(context.events);
    const emitter: AgentToolOutputEmitter = { toolOutput: liveOutput.emit };
    // 图片属于本次请求的最终内容，必须在预算层之前进入；否则会绕过估算与裁剪。
    const pendingImages = takePendingImages(step.sessionId);
    const prepareModelRequest = async (): Promise<AgentModelRequest> =>
      withPendingImages(
        await prepareForStep(await this.prepareRequest(step, signal, emitter), step.toolStepIndex),
        pendingImages,
      );

    let modelRequest: AgentModelRequest;
    let accessToken: string;
    try {
      modelRequest = await prepareModelRequest();
      if (this.contextManager !== undefined) {
        modelRequest = await this.contextManager.prepare({
          conversationId: step.sessionId,
          getAccessToken: context.runtime.getAccessToken,
          modelRequest,
          rebuild: prepareModelRequest,
          signal,
        });
      }
      // 发送前最后断言：闸门之后到 stream 之间不允许再追加内容。
      this.requestGate.assertWithinLimit(modelRequest);
      if (signal.aborted) {
        clearPendingImages(step.sessionId);
        return { outcome: "aborted" };
      }
      accessToken = await context.runtime.getAccessToken();
    } catch (error) {
      // 请求准备失败时不能把这一轮读到的图片留给下一个 step。
      clearPendingImages(step.sessionId);
      // 闸门/裁剪判定请求无法再缩小：这是可观察的终态，不再伪装成任意异常。
      if (error instanceof ContextLimitExceededError) {
        return {
          outcome: "failed",
          failureReason: "context-exhausted",
          errorText: error.message,
        };
      }
      throw error;
    }
    if (signal.aborted) {
      clearPendingImages(step.sessionId);
      return { outcome: "aborted" };
    }
    // 每次项目 Step 只有一次 streamModel 调用；provider 的传输层重试仍由 ModelTransport 管理。
    const scopePartId = createStreamPartIdScope(step.stepId);

    let finished: { finishReason: AgentFinishReason; usage?: AgentUsage } | undefined;
    const requestTokens: { firstInputTokens?: number } = {};
    const toolCalls: ModelToolCall[] = [];
    /** toolCallId → 模型给出的名字；用于把未下发工具的 SDK 错误改写成统一文案。 */
    const toolNamesById = new Map<string, string>();
    /** 已由 SDK 判定并写入结果的调用（未知工具 / 输入非法），不再交给本地执行器。 */
    const resolvedToolCallIds = new Set<string>();
    const attempt = createModelAttemptSink({
      append: async (event) => {
        const streamEvent = asModelStreamEvent(event);
        if (streamEvent === undefined) return;
        if (streamEvent.type === "tool-call") {
          toolNamesById.set(streamEvent.toolCallId, streamEvent.toolName);
          toolCalls.push({
            toolCallId: streamEvent.toolCallId,
            toolName: streamEvent.toolName,
            input: streamEvent.input,
          });
        }
        if (streamEvent.type === "tool-result" || streamEvent.type === "tool-error") {
          resolvedToolCallIds.add(streamEvent.toolCallId);
        }
        if (streamEvent.type === "finish") {
          finished = {
            finishReason: streamEvent.finishReason,
            ...(streamEvent.usage === undefined ? {} : { usage: streamEvent.usage }),
          };
        }
        await context.events.append(
          scopePartId(normalizeUnknownToolError(streamEvent, modelRequest.tools, toolNamesById)),
        );
      },
    });
    const transport: ModelTransportOptions = {
      endpoint: this.getEndpoint(),
      accessToken,
      conversationId: step.sessionId,
      runId: step.stepId,
      ...(this.tokenProvider === undefined ? {} : { tokenProvider: this.tokenProvider }),
      onRetry: (retry) => context.events.append(retryEvent(retry)),
    };

    let failure: { error: unknown; errorText: string } | undefined;
    try {
      const result = await consumeModelAttempt(
        this.stream({
          transport,
          signal,
          options: {
            ...modelRequest,
            tools: modelToolSet(modelRequest.tools),
            experimental_repairToolCall: createToolCallRepair(modelRequest.tools),
            prepareStep: undefined,
            onStepFinish: async (event) => {
              const usage = normalizeModelUsage(event.usage);
              if (usage === undefined) return;
              const inputTokens = contextInputTokens(usage);
              if (inputTokens === undefined) return;
              requestTokens.firstInputTokens ??= inputTokens;
              await this.onRequestFinished?.({
                sessionId: step.sessionId,
                usage,
                contextInputTokens: inputTokens,
              });
            },
          },
        }),
        attempt,
      );
      if (result.kind === "finished") {
        await flush(liveOutput, attempt);
        if (finished?.finishReason === "tool-calls") {
          const toolOutcome = await executeModelToolCalls({
            tools: modelRequest.tools,
            calls: toolCalls.filter((call) => !resolvedToolCallIds.has(call.toolCallId)),
            messages: modelRequest.messages,
            signal,
            events: context.events,
            flushOutput: liveOutput.flush,
          });
          if (toolOutcome === "aborted") {
            clearPendingImages(step.sessionId);
            return { outcome: "aborted" };
          }
        }
        return this.finish(step, finished, requestTokens);
      }
      if (result.kind === "aborted") {
        clearPendingImages(step.sessionId);
        await flush(liveOutput, attempt);
        return { outcome: "aborted" };
      }
      failure = { error: result.error, errorText: result.errorText };
    } catch (error) {
      failure = { error, errorText: errorText(error) };
    }

    if (signal.aborted) {
      clearPendingImages(step.sessionId);
      await flush(liveOutput, attempt);
      return { outcome: "aborted" };
    }

    let contextExhausted = false;
    if (failure !== undefined && !attempt.hasContent && isContextOverflowError(failure.error)) {
      contextExhausted = true;
      try {
        const recovered =
          this.contextManager === undefined
            ? undefined
            : await this.contextManager.recover({
                conversationId: step.sessionId,
                getAccessToken: context.runtime.getAccessToken,
                modelRequest,
                rebuild: prepareModelRequest,
                signal,
              });
        if (recovered !== undefined && !signal.aborted) {
          attempt.discard();
          return { outcome: "completed", continuation: "context-recovered" };
        }
      } catch (recoveryError) {
        failure = {
          error: recoveryError,
          errorText: `上下文压缩恢复失败：${errorText(recoveryError)}`,
        };
      }
      // 没有可重试的请求：给出可读终态，而不是把 provider 原文当成唯一线索。
      failure = { ...failure, errorText: "上下文超限，自动压缩未能缩小请求。" };
    }

    if (signal.aborted) {
      clearPendingImages(step.sessionId);
      await flush(liveOutput, attempt);
      return { outcome: "aborted" };
    }

    await flush(liveOutput, attempt);
    clearPendingImages(step.sessionId);
    const finalErrorText = failure?.errorText ?? "模型流未提供终态";
    await context.events.append({ type: "error", errorText: finalErrorText });
    return {
      outcome: "failed",
      errorText: finalErrorText,
      ...(contextExhausted ? { failureReason: "context-exhausted" as const } : {}),
    };
  }

  private async finish(
    step: StepStart,
    finished: { finishReason: AgentFinishReason; usage?: AgentUsage } | undefined,
    requestTokens: { firstInputTokens?: number },
  ): Promise<StepRunnerResult> {
    if (finished === undefined) {
      return { outcome: "failed", errorText: "模型流未提供终态" };
    }
    if (finished.finishReason === "error") {
      return { outcome: "failed", finishReason: "error", errorText: "模型返回错误" };
    }
    // 输出达到上限：这是可观察的失败，不是正常完成；也不能在这里触发交接。
    // 本 Step 没有执行工具（工具只在 finishReason === "tool-calls" 时执行），
    // 未完成的 tool-call 由 Turn 收口补一条 error 结果，投影仍然成对。
    if (finished.finishReason === "length") {
      return {
        outcome: "failed",
        finishReason: "length",
        failureReason: "output-truncated",
        errorText: "模型输出达到输出上限被截断，本轮未完成；请把任务拆成更小步骤后重试。",
        ...telemetry(finished, requestTokens),
      };
    }
    const handoff =
      this.resolveHandoff === undefined || finished.finishReason === "tool-calls"
        ? undefined
        : await this.resolveHandoff(step);
    return {
      outcome: "completed",
      finishReason: finished.finishReason,
      ...telemetry(finished, requestTokens),
      ...(handoff === undefined ? {} : { handoff }),
    };
  }
}

/** provider 已报告的用量事实；截断的 Step 也真实产生了输入/输出 token，不能丢。 */
function telemetry(
  finished: { usage?: AgentUsage },
  requestTokens: { firstInputTokens?: number },
): Pick<StepRunnerResult, "usage" | "requestTokens"> {
  return {
    ...(finished.usage === undefined ? {} : { usage: finished.usage }),
    ...(requestTokens.firstInputTokens === undefined
      ? {}
      : { requestTokens: { firstInputTokens: requestTokens.firstInputTokens } }),
  };
}

function retryEvent(retry: RetryAttempt): AgentStreamEvent {
  return { type: "retry", ...retry };
}

async function prepareForStep(
  request: AgentModelRequest,
  toolStepIndex: number,
): Promise<AgentModelRequest> {
  const policy = await request.prepareStep?.({
    stepNumber: toolStepIndex,
    messages: request.messages,
  });
  if (policy === undefined) return request;
  return { ...request, ...policy };
}

async function flush(
  liveOutput: { flush(): Promise<void> },
  attempt: { flush(): Promise<void> },
): Promise<void> {
  await liveOutput.flush();
  await attempt.flush();
}

/** AI SDK 内部的 step framing 属于 provider 流，不进入 Session 的 step-*；SessionStepExecutor 独占这些事件。 */
function asModelStreamEvent(event: AgentStreamEvent): AgentStreamEvent | undefined {
  return event;
}

/**
 * 未下发工具的 SDK 错误改写成 `No such tool available: <name>`。
 * SDK 原文会列出全部可用工具；展示与模型上下文只需要稳定、可断言的失败原因。
 */
function normalizeUnknownToolError(
  event: AgentStreamEvent,
  tools: ToolSet | undefined,
  toolNamesById: ReadonlyMap<string, string>,
): AgentStreamEvent {
  if (event.type !== "tool-error") return event;
  const toolName = toolNamesById.get(event.toolCallId);
  if (toolName === undefined || tools?.[toolName] !== undefined) return event;
  return { ...event, errorText: unknownToolFailure(toolName).message };
}

function errorText(error: unknown): string {
  return error instanceof Error
    ? error.message
    : typeof error === "string"
      ? error
      : "工具执行失败";
}

/** 工具附带的图片是临时多模态观察：只注入本次请求，不写 transcript。 */
function withPendingImages(
  request: AgentModelRequest,
  pendingImages: PendingImageBatch,
): AgentModelRequest {
  if (pendingImages.images.length === 0) return request;
  const imageContent: UserModelMessage["content"] = [
    { type: "text", text: formatPendingImagesText(pendingImages) },
    ...pendingImages.images.map((image) => ({
      type: "image" as const,
      image: image.base64,
      mediaType: image.mediaType,
    })),
  ];
  return {
    ...request,
    messages: [...request.messages, { role: "user", content: imageContent }],
  };
}
