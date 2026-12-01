/** 远程 controller 常驻运行时：组合信令、WebRTC 与 RemoteControllerConnection。 */
import {
  type RemoteControllerAttempt,
  RemoteControllerConnection,
  type RemoteControllerConnectionState,
  RemoteControllerSession,
  type RemoteCredentialRecord,
  RemoteOperationError,
  type RemoteReconnectPolicy,
  remoteError,
  type Unsubscribe,
} from "@answra/remote";
import type { RemoteCapability, RemoteWelcome } from "@answra/shared/schema";
import { connectRemoteSignaling } from "./connectRemoteSignaling";
import type { RemoteRuntimeDependencies } from "./runtimeDependencies";

/** `/connect` 首次握手的最长等待；建立后的断线恢复走连接自身的 120 秒预算。 */
export const REMOTE_CONTROLLER_INITIAL_CONNECT_TIMEOUT_MS = 15_000;

export interface StartRemoteControllerOptions {
  runtime: RemoteRuntimeDependencies;
  credential: RemoteCredentialRecord;
  onStatus?: (line: string) => void;
  policy?: RemoteReconnectPolicy;
  initialConnectTimeoutMs?: number;
}

export interface RemoteControllerHandle {
  readonly controllerId: string;
  readonly sessionId: string;
  state(): RemoteControllerConnectionState;
  welcome(): RemoteWelcome | undefined;
  capabilities(): readonly RemoteCapability[];
  /** 已建立的连接协调器；重连、命令与事实流都经由它。 */
  connection(): RemoteControllerConnection;
  onState(listener: (state: RemoteControllerConnectionState) => void): Unsubscribe;
  onError(listener: (error: RemoteOperationError) => void): Unsubscribe;
  close(): void;
}

/**
 * 返回时已完成首次握手；之后断线由 `RemoteControllerConnection` 在 120 秒预算内自愈。
 * 首次握手超过 `initialConnectTimeoutMs` 直接失败，避免 `/connect` 卡在长轮。
 */
export async function startRemoteController({
  runtime,
  credential,
  onStatus,
  policy,
  initialConnectTimeoutMs = REMOTE_CONTROLLER_INITIAL_CONNECT_TIMEOUT_MS,
}: StartRemoteControllerOptions): Promise<RemoteControllerHandle> {
  const controllerId = runtime.createId();
  const sessionId = runtime.createId();
  const connection = new RemoteControllerConnection({
    timers: runtime.timers,
    ...(policy === undefined ? {} : { policy }),
    createAttempt: async (): Promise<RemoteControllerAttempt> => {
      const signaling = await connectRemoteSignaling({
        service: runtime.signaling,
        timers: runtime.timers,
        role: "controller",
        roomId: credential.roomId,
        peerId: runtime.createId(),
      });
      if (signaling.ignoredIceServers > 0) {
        onStatus?.(`已忽略 ${signaling.ignoredIceServers} 条不可用的 STUN 地址；连接继续。`);
      }
      let session: RemoteControllerSession;
      try {
        const link = runtime.createLink({
          role: "controller",
          signaling: signaling.session,
          iceServers: signaling.iceServers,
        });
        session = new RemoteControllerSession({
          link,
          sessionId,
          peerId: controllerId,
          credential,
        });
      } catch (error) {
        signaling.session.close();
        throw error;
      }
      const unsubscribeSignaling = signaling.session.onState((state) => {
        if (state === "closed") session.close();
      });
      return {
        session,
        close() {
          unsubscribeSignaling();
          session.close();
          signaling.session.close();
        },
      };
    },
  });

  const connectPromise = connection.connect();
  // 超时后 connectPromise 仍可能以 remote-disconnected 收口，提前挂接避免未处理拒绝。
  connectPromise.catch(() => undefined);
  let cancelTimeout: (() => void) | undefined;
  let timedOut = false;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    cancelTimeout = runtime.timers.after(initialConnectTimeoutMs, () => {
      timedOut = true;
      reject(
        new RemoteOperationError(
          remoteError("remote-unreachable", "远程主机没有在限定时间内响应连接。", true),
        ),
      );
    });
  });

  try {
    await Promise.race([connectPromise, timeoutPromise]);
  } catch (error) {
    connection.close();
    throw error;
  } finally {
    cancelTimeout?.();
    if (timedOut) connection.close();
  }

  return {
    controllerId,
    sessionId,
    state: () => connection.state(),
    welcome: () => connection.welcome(),
    capabilities: () => connection.capabilities(),
    connection: () => connection,
    onState: (listener) => connection.onState(listener),
    onError: (listener) => connection.onError(listener),
    close: () => connection.close(),
  };
}
