/** CLI 应用层依赖端口；main.ts 注入真实实现，测试注入 fake。 */
import type { ModelCredentialStore } from "@answra/credentials";
import type { RemoteCredentialStore, RemoteHostKeyStore } from "@answra/remote";
import type { RemoteRuntimeDependencies } from "@answra/remote-node";
import type { ConversationSnapshot, LiveFrame, SessionFrame } from "@answra/shared";
import type { ModelCatalog } from "../model/catalog";
import type { ModelSettings } from "../model/ports";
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
  modelCatalog: ModelCatalog;
  createSessionHost(options: SessionHostOptions): CodingSessionHost;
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
