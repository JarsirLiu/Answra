/** 远程类命令：/remote（host）、/connect（controller）与 /disconnect；只执行，不判断运行状态。 */
import { RemoteAuthRequiredError } from "../../../remote/auth/remoteAuthService";
import type { TuiNotification } from "../../notices/notification";
import type {
  RemoteHostHandle,
  RemoteHostInfo,
  TuiCommandBase,
  TuiHostDeps,
  TuiRemoteConnectInput,
  TuiRemoteDeps,
} from "../ports";

const REMOTE_NOTICE_KEY = "remote";
const REMOTE_NOTICE_TIMEOUT_MS = 30_000;
const TARGET_NOTICE_KEY = "remote-target";

export async function handleRemote(args: readonly string[], deps: TuiHostDeps): Promise<void> {
  if (args.length > 0) {
    await handleRemoteAction(args, deps);
    return;
  }
  if (deps.startRemoteHost === undefined) {
    notify(deps, "当前环境未配置远程连接。", "warning");
    return;
  }
  const existing = deps.activeRemote?.();
  if (existing !== undefined) {
    deps.store.notify(remoteNotice(existing));
    return;
  }
  if (deps.remoteAuth === undefined) {
    notify(deps, "当前环境未配置账号登录，无法开启远程连接。", "warning");
    return;
  }
  const authStatus = await deps.remoteAuth.status();
  deps.store.setAuthStatus(authStatus);
  if (!authStatus.signedIn) {
    notify(deps, "远程连接需要登录。请先运行 /login 登录，成功后再运行 /remote。", "warning");
    return;
  }
  let remote: RemoteHostHandle;
  try {
    remote = await deps.startRemoteHost();
  } catch (error) {
    if (error instanceof RemoteAuthRequiredError) {
      notify(deps, "登录已过期。请先运行 /login 重新登录，成功后再运行 /remote。", "warning");
      return;
    }
    throw error;
  }
  deps.store.notify(remoteNotice(remote));
}

async function handleRemoteAction(args: readonly string[], deps: TuiHostDeps): Promise<void> {
  if (args.length !== 1 || args[0] !== "revoke") {
    notify(deps, "用法：/remote 或 /remote revoke。", "warning");
    return;
  }
  if (deps.revokeRemoteHost === undefined) {
    notify(deps, "当前环境不支持撤销远程连接码。", "warning");
    return;
  }
  if (deps.activeRemote?.() === undefined) {
    notify(deps, "当前没有开启远程 host。", "info");
    return;
  }
  await deps.revokeRemoteHost();
  notify(deps, "已撤销远程连接码并停止 host。", "success");
}

export async function handleConnect(args: readonly string[], deps: TuiRemoteDeps): Promise<void> {
  if (deps.connectRemote === undefined) {
    notify(deps, "当前环境未配置远程连接。", "warning");
    return;
  }
  const input = parseConnectArgs(args);
  const info = await deps.connectRemote(input);
  deps.store.notify({
    key: TARGET_NOTICE_KEY,
    text: [
      `已连接远程：${info.label}`,
      `工作区：${info.workspaceRoot}`,
      "之后的 /provider、/model、会话与消息都在远端执行；/disconnect 回到本机。",
    ].join("\n"),
    tone: "success",
  });
}

export async function handleDisconnect(
  args: readonly string[],
  deps: TuiRemoteDeps,
): Promise<void> {
  if (args.length > 0) {
    notify(deps, "/disconnect 不接受参数。", "warning");
    return;
  }
  if (deps.disconnectRemote === undefined) {
    notify(deps, "当前环境未配置远程连接。", "warning");
    return;
  }
  if (deps.activeRemoteTarget?.() === undefined) {
    notify(deps, "当前没有连接远程 host。", "info");
    return;
  }
  await deps.disconnectRemote();
  deps.store.notify({
    key: TARGET_NOTICE_KEY,
    text: "已断开远程，回到本机会话。",
    tone: "info",
  });
}

function parseConnectArgs(args: readonly string[]): TuiRemoteConnectInput {
  if (args.length === 0) return { forceCode: false };
  if (args.length > 1) throw new Error("用法：/connect [连接码|--code]");
  const arg = args[0] ?? "";
  if (arg === "--code") return { forceCode: true };
  if (arg.startsWith("--")) throw new Error("用法：/connect [连接码|--code]");
  return { code: arg, forceCode: false };
}

function remoteNotice(remote: RemoteHostInfo): TuiNotification {
  const lines =
    remote.code === undefined
      ? ["已恢复持久远程连接。其他设备可以继续使用原连接码。"]
      : ["远程连接已开启。请在其他设备输入下面的连接码：", remote.code];
  return {
    key: REMOTE_NOTICE_KEY,
    text: [
      ...lines,
      `Key ID: ${remote.keyId}`,
      "连接码会持久保存，直到在 host 上撤销。",
      `撤销命令：answra remote key revoke ${remote.keyId}`,
    ].join("\n"),
    tone: "info",
    timeoutMs: REMOTE_NOTICE_TIMEOUT_MS,
  };
}

function notify(deps: TuiCommandBase, text: string, tone: "info" | "success" | "warning"): void {
  deps.store.notify({ key: REMOTE_NOTICE_KEY, text, tone });
}
