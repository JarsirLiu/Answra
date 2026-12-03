/** CLI 应用层依赖端口；main.ts 注入真实实现，测试注入 fake。 */
import type { AnyToolEntry } from "@answra/agent/composition";
import type { ModelCredentialStore } from "@answra/credentials";
import type { RemoteCredentialStore, RemoteHostKeyStore } from "@answra/remote";
import type { RemoteRuntimeDependencies } from "@answra/remote-node";
import type { ConversationSnapshot, LiveFrame, SessionFrame } from "@answra/shared";
import type { McpRuntime } from "../mcp/contracts";
import type { ModelCatalog } from "../model/catalog";
import type { ModelSettings, ProviderKeyStore } from "../model/ports";
import type { RemoteAuthPort } from "../remote/auth/remoteAuthService";
import type { RemoteControllerStateStore } from "../remote/controller/stateStore";
import type { RemoteCodingHost, RemoteCodingHostOptions } from "../remote/host/commandPort";
import type { CodingSessionHost } from "../session/codingSession";
import type { InputPort } from "../transport/input";
import type { OpenBrowser } from "../transport/openBrowser";
import type { OutputPort } from "../transport/output";
import type { TuiRunner } from "../tui/runTui";

export interface SessionHostOptions {
  onSessionFrame: (frame: SessionFrame) => void;
  onLiveFrame: (frame: LiveFrame) => void;
  onSnapshot?: (snapshot: ConversationSnapshot) => void;
  workspaceRoot: string;
  /** 宿主按工作区解析好的 MCP 工具条目；缺省表示该宿主没有 MCP。 */
  mcpTools?: readonly AnyToolEntry[];
}

export interface RemoteKeyDependencies {
  hostKeys: RemoteHostKeyStore;
  now?(): Date;
}

export interface CliDependencies {
  env: Readonly<Record<string, string | undefined>>;
  input: InputPort;
  output: OutputPort;
  cwd: string;
  modelSettings: ModelSettings;
  modelCredentials: ModelCredentialStore;
  /** 按厂商读写 Key；缺省表示该宿主不支持在本面板改 Key。 */
  providerKeys?: ProviderKeyStore;
  modelCatalog: ModelCatalog;
  createSessionHost(options: SessionHostOptions): CodingSessionHost;
  /** MCP 运行时（按工作区持有连接并可重载）；缺省表示该宿主不支持 MCP。 */
  mcp?: McpRuntime;
  createConversationId(): string;
  onInterrupt(handler: () => void): () => void;
  runTui: TuiRunner;
  remoteKeys?: RemoteKeyDependencies;
  remoteAuth?: RemoteAuthPort;
  remoteRuntime?: RemoteRuntimeDependencies;
  /** 已保存的远程 controller 连接码；缺省表示 CLI 不支持 /connect。 */
  remoteCredentials?: RemoteCredentialStore;
  /** 远程 controller 的非 secret 本地状态；缺省表示不恢复上次会话。 */
  remoteControllerState?: RemoteControllerStateStore;
  createRemoteHost?(options: RemoteCodingHostOptions): RemoteCodingHost;
  openBrowser?: OpenBrowser;
}
