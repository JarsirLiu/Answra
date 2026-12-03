/** `answra code` 应用用例：配置、输入、宿主、会话与呈现的接线，不含协议实现。 */

import type { AnyToolEntry, SkillRefreshResult } from "@answra/agent/composition";
import {
  AI_SERVICE_BASE_URL,
  CLI_API_KEY,
  CLI_MODEL,
  type ConversationModelConfig,
} from "@answra/shared";
import type { CliOptions } from "../config/cliOptions";
import { resolveWorkspaceRoot } from "../config/workspace";
import type { McpPanelPort, McpRefreshResult } from "../mcp/contracts";
import { resolveModelAccessToken } from "../model/accessToken";
import { MissingModelConfigError } from "../model/errors";
import type { ModelOverrides } from "../model/ports";
import { createStreamPresenter } from "../presentation/streamPresenter";
import { CodingSession, type CodingSessionHost } from "../session/codingSession";
import { TuiViewStore } from "../tui/app/viewStore";
import type { RemoteHostHandle, TuiRemoteConnectInput } from "../tui/commands/ports";
import { connectRemoteTarget } from "../tui/targets/remoteTarget";
import type { CliDependencies } from "./dependencies";
import { CliUsageError } from "./errors";
import {
  revokeRemoteHostKey as revokeHostKey,
  startRemoteHostWithConnectionCode,
} from "./remoteSessionCommands";

type CodeOptions = Extract<CliOptions, { kind: "code" }>;

export async function runCodeCommand(options: CodeOptions, deps: CliDependencies): Promise<number> {
  const workspaceRoot = await resolveWorkspaceRoot(options.cwd ?? deps.cwd);
  const mcpTools = deps.mcp === undefined ? undefined : await deps.mcp.load(workspaceRoot);
  const explicitAccessToken = (options.apiKey ?? deps.env[CLI_API_KEY] ?? "").trim();
  const interactive = options.prompt === undefined && deps.input.isTTY;
  const text = (await resolvePrompt(options.prompt, deps)).trim();
  if (!interactive) {
    if (text.length === 0) throw new CliUsageError("没有可发送的输入。");
    const model = await deps.modelSettings.resolve(modelOverrides(options, deps));
    const accessToken = await resolveAccessToken(explicitAccessToken, deps);
    return runOnce(text, workspaceRoot, model, accessToken, mcpTools, deps);
  }
  const model = await resolveInteractiveModel(options, deps);
  const accessToken =
    model === undefined ? explicitAccessToken : await resolveAccessToken(explicitAccessToken, deps);
  return runInteractive(
    workspaceRoot,
    model,
    accessToken,
    options.altScreen !== false,
    mcpTools,
    deps,
  );
}

async function resolveInteractiveModel(
  options: CodeOptions,
  deps: CliDependencies,
): Promise<ConversationModelConfig | undefined> {
  try {
    return await deps.modelSettings.resolve(modelOverrides(options, deps));
  } catch (error) {
    if (error instanceof MissingModelConfigError) return undefined;
    throw error;
  }
}

function modelOverrides(options: CodeOptions, deps: CliDependencies): readonly ModelOverrides[] {
  return [
    { baseUrl: options.baseUrl, chatModel: options.model },
    { baseUrl: deps.env[AI_SERVICE_BASE_URL], chatModel: deps.env[CLI_MODEL] },
  ];
}

async function resolveAccessToken(
  explicitAccessToken: string,
  deps: CliDependencies,
): Promise<string> {
  return resolveModelAccessToken(explicitAccessToken, deps.modelCredentials);
}

async function runOnce(
  text: string,
  workspaceRoot: string,
  model: ConversationModelConfig,
  accessToken: string,
  mcpTools: readonly AnyToolEntry[] | undefined,
  deps: CliDependencies,
): Promise<number> {
  const presenter = createStreamPresenter(deps.output);
  const host = deps.createSessionHost({
    onSessionFrame: (frame) => presenter.presentFrame(frame),
    onLiveFrame: (frame) => presenter.presentLive(frame),
    workspaceRoot,
    ...(mcpTools === undefined ? {} : { mcpTools }),
  });
  const session = new CodingSession({
    host,
    conversationId: deps.createConversationId(),
    createConversationId: deps.createConversationId,
    model,
    accessToken,
    workspaceRoot,
  });
  const removeInterrupt = deps.onInterrupt(() => {
    session.cancel();
  });

  try {
    await session.open();
    const turnId = await session.send(text);
    await session.wait(turnId);
    return presenter.exitCode;
  } finally {
    removeInterrupt();
    session.close();
    if (host.shutdown) await host.shutdown();
    else host.dispose();
    presenter.finish();
  }
}

async function runInteractive(
  workspaceRoot: string,
  initialModel: ConversationModelConfig | undefined,
  accessToken: string,
  altScreen: boolean,
  mcpTools: readonly AnyToolEntry[] | undefined,
  deps: CliDependencies,
): Promise<number> {
  let session: CodingSession | undefined;
  let host: CodingSessionHost | undefined;
  let mcpEntries = mcpTools;
  let lastSkillWarning = "";
  let activeRemoteHost: RemoteHostHandle | undefined;
  const store = new TuiViewStore({
    readFrames: (conversationId, afterSeq) => {
      if (host === undefined) throw new Error("Agent host 尚未创建");
      return host.readFrames(conversationId, afterSeq);
    },
  });

  /** 每次发送前重读磁盘配置；变更后同步本机与远程 host 的工具注册表。 */
  const refreshMcp = async (): Promise<void> => {
    if (deps.mcp === undefined) return;
    let result: McpRefreshResult;
    try {
      result = await deps.mcp.refresh(workspaceRoot);
    } catch (error) {
      store.notify({
        key: "mcp",
        text: `MCP 重载失败：${messageOf(error)}`,
        tone: "warning",
      });
      return;
    }
    if (!result.changed && result.diagnostics.length === 0) return;
    if (result.changed) {
      mcpEntries = result.entries;
      host?.setMcpTools?.(result.entries);
      activeRemoteHost?.setMcpTools?.(result.entries);
    }
    store.notify({
      key: "mcp",
      text: mcpNotice(result),
      tone: result.diagnostics.length === 0 ? "info" : "warning",
    });
  };

  /**
   * 发送前重扫 skill 目录，让 AI 刚写入的 skill 在下一轮可见。
   * 扫描失败只提示并沿用旧目录；告警按内容去重，避免每条消息重复刷屏。
   */
  const refreshSkills = async (target: CodingSessionHost): Promise<void> => {
    if (target.refreshSkills === undefined) return;
    let result: SkillRefreshResult;
    try {
      result = await target.refreshSkills();
    } catch (error) {
      store.notify({
        key: "skill-warnings",
        text: `Skill 重载失败：${messageOf(error)}`,
        tone: "warning",
      });
      return;
    }
    if (result.error !== undefined) {
      store.notify({
        key: "skill-warnings",
        text: `Skill 重载失败，沿用上一份目录：${result.error}`,
        tone: "warning",
      });
      return;
    }
    const warnings = result.warnings.join("\n");
    if (warnings !== lastSkillWarning) {
      lastSkillWarning = warnings;
      if (result.warnings.length > 0) {
        store.notify({
          key: "skill-warnings",
          text: skillWarningNotice(result.warnings),
          tone: "warning",
        });
      }
    }
    if (result.changed) {
      store.notify({ key: "skills", text: skillNotice(result), tone: "info" });
    }
  };

  const ensureHost = (): CodingSessionHost => {
    host ??= deps.createSessionHost({
      onSessionFrame: (frame) => store.applyFrame(frame),
      onLiveFrame: (frame) => store.applyLiveFrame(frame),
      onSnapshot: (snapshot) => store.applySnapshot(snapshot),
      workspaceRoot,
      ...(mcpEntries === undefined ? {} : { mcpTools: mcpEntries }),
    });
    return host;
  };

  /** 面板动作后的工具集同步：本机与远程 host 都要换，否则远程目标仍用旧工具。 */
  const applyMcpEntries = (entries: readonly AnyToolEntry[]): void => {
    mcpEntries = entries;
    host?.setMcpTools?.(entries);
    activeRemoteHost?.setMcpTools?.(entries);
  };

  const mcpRuntime = deps.mcp;
  const mcpPort: McpPanelPort | undefined =
    mcpRuntime === undefined
      ? undefined
      : {
          snapshot: () => mcpRuntime.snapshot(workspaceRoot),
          reconnect: async (target) => {
            const result = await mcpRuntime.reconnect(workspaceRoot, target);
            applyMcpEntries(result.entries);
            return result.snapshot;
          },
          setEnabled: async (serverId, enabled) => {
            const result = await mcpRuntime.setEnabled(workspaceRoot, serverId, enabled);
            applyMcpEntries(result.entries);
            return result.snapshot;
          },
        };

  /** 发送前重载 MCP；宿主未创建时只更新待创建条目。 */
  const sessionHost = (): CodingSessionHost => {
    const target = ensureHost();
    return {
      ...target,
      send: async (conversationId, request, token) => {
        await refreshMcp();
        await refreshSkills(target);
        return target.send(conversationId, request, token);
      },
      enqueue: async (conversationId, request, token) => {
        await refreshMcp();
        await refreshSkills(target);
        return target.enqueue(conversationId, request, token);
      },
    };
  };

  const createSession = (
    model: ConversationModelConfig,
    accessTokenOverride?: string,
    conversationId?: string,
  ): CodingSession => {
    const next = new CodingSession({
      host: sessionHost(),
      conversationId: conversationId ?? deps.createConversationId(),
      createConversationId: deps.createConversationId,
      model,
      accessToken: accessTokenOverride ?? accessToken,
      workspaceRoot,
    });
    session = next;
    return next;
  };

  const initial =
    initialModel === undefined
      ? undefined
      : { session: createSession(initialModel), model: initialModel.chat.model };

  const remoteRuntime = deps.remoteRuntime;
  const remoteCredentials = deps.remoteCredentials;
  const connectRemote =
    remoteRuntime === undefined || remoteCredentials === undefined
      ? undefined
      : async (input: TuiRemoteConnectInput, requestCode: (label: string) => Promise<string>) => {
          const { target } = await connectRemoteTarget({
            store,
            runtime: remoteRuntime,
            credentials: remoteCredentials,
            ...(deps.remoteControllerState === undefined
              ? {}
              : { state: deps.remoteControllerState }),
            createConversationId: deps.createConversationId,
            ...(input.code === undefined ? {} : { code: input.code }),
            forceCode: input.forceCode,
            requestCode,
            onStatus: (line) =>
              store.notify({
                key: "remote-status",
                text: line,
                tone: "info",
                timeoutMs: 30_000,
              }),
          });
          return target;
        };

  const startRemoteHost =
    deps.remoteKeys === undefined || deps.remoteRuntime === undefined
      ? undefined
      : async (): Promise<RemoteHostHandle> => {
          const handle = await startRemoteHostWithConnectionCode(deps, workspaceRoot, (line) =>
            store.notify({
              key: "remote-status",
              text: line,
              tone: "info",
              timeoutMs: 30_000,
            }),
          );
          const clear = (): void => {
            if (activeRemoteHost === tracked) activeRemoteHost = undefined;
          };
          const tracked: RemoteHostHandle = {
            ...handle,
            done: handle.done.then(clear, (error: unknown) => {
              clear();
              throw error;
            }),
            stop: async () => {
              try {
                await handle.stop();
              } finally {
                clear();
              }
            },
          };
          activeRemoteHost = tracked;
          return tracked;
        };

  try {
    return await deps.runTui({
      ...(initial ?? {}),
      createSession,
      onInterrupt: deps.onInterrupt,
      store,
      modelSettings: deps.modelSettings,
      modelCredentials: deps.modelCredentials,
      ...(deps.providerKeys === undefined ? {} : { providerKeys: deps.providerKeys }),
      modelCatalog: deps.modelCatalog,
      ...(mcpPort === undefined ? {} : { mcp: mcpPort }),
      botName: "coding.engineer",
      workspaceRoot,
      altScreen,
      remoteAuth: deps.remoteAuth,
      openBrowser: deps.openBrowser,
      readFrames: (conversationId, afterSeq) =>
        host === undefined ? Promise.resolve([]) : host.readFrames(conversationId, afterSeq),
      ...(connectRemote === undefined ? {} : { connectRemote }),
      ...(startRemoteHost === undefined ? {} : { startRemoteHost }),
      ...(deps.remoteKeys === undefined
        ? {}
        : { revokeRemoteHostKey: (keyId: string) => revokeHostKey(deps, keyId) }),
    });
  } finally {
    store.dispose();
    session?.close();
    if (host?.shutdown) await host.shutdown();
    else host?.dispose();
  }
}

async function resolvePrompt(prompt: string | undefined, deps: CliDependencies): Promise<string> {
  if (prompt !== undefined) return prompt;
  if (deps.input.isTTY) return "";
  return deps.input.readAll();
}

/** 重载结果压成一条可读通知；问题最多列三条，避免撑爆通知区。 */
function mcpNotice(result: McpRefreshResult): string {
  const problems = result.diagnostics.slice(0, 3);
  const omitted = result.diagnostics.length - problems.length;
  const tail = omitted > 0 ? [`…另 ${omitted} 条问题`] : [];
  if (!result.changed) {
    return ["MCP 配置有问题，继续使用上一次的连接：", ...problems, ...tail].join("\n");
  }
  return [`MCP 配置已更新：${result.entries.length} 个工具`, ...problems, ...tail].join("\n");
}

/** skill 变化摘要；名字最多列三个，其余只报数量。 */
function skillNotice(result: SkillRefreshResult): string {
  const parts = [
    skillChange("新增", result.added),
    skillChange("更新", result.updated),
    skillChange("移除", result.removed),
  ].filter((part): part is string => part !== undefined);
  return `Skill 已更新：${parts.join("；")}`;
}

function skillChange(label: string, names: readonly string[]): string | undefined {
  if (names.length === 0) return undefined;
  const shown = names.slice(0, 3).join("、");
  return names.length > 3 ? `${label} ${shown} 等 ${names.length} 个` : `${label} ${shown}`;
}

function skillWarningNotice(warnings: readonly string[]): string {
  const shown = warnings.slice(0, 3).join("\n");
  const omitted = warnings.length - 3;
  return [
    "Skill 目录有问题，已跳过：",
    shown,
    ...(omitted > 0 ? [`…另 ${omitted} 条问题`] : []),
  ].join("\n");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
