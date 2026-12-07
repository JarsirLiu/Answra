/** CLI 服务登录错误分类：调用方按类型决定重试、重新登录或直接展示原因。 */

/** 本机没有可用登录态，或服务端已判定登录态失效。 */
export class RemoteAuthRequiredError extends Error {
  constructor(message = "请先运行 `answra auth login` 登录。") {
    super(message);
    this.name = "RemoteAuthRequiredError";
  }
}

/** 网络或服务端暂时不可用；重试可能成功。 */
export class RemoteAuthTransientError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RemoteAuthTransientError";
  }
}

export type RemoteAuthLoginFailure = "expired" | "denied" | "invalid";

/** 设备码授权被服务端终止；reason 供测试与上层文案选择。 */
export class RemoteAuthLoginError extends Error {
  constructor(
    readonly reason: RemoteAuthLoginFailure,
    message: string,
  ) {
    super(message);
    this.name = "RemoteAuthLoginError";
  }
}

/** 登录服务返回非成功 HTTP 状态；status 用于区分可重试与需重新登录。 */
export class ServiceAuthHttpError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
    message: string,
  ) {
    super(message);
    this.name = "ServiceAuthHttpError";
  }
}
