/** 上下文压缩状态的稳定文案；桌面与 CLI 共用，不绑定渲染方式。 */
import type { ContextCompactionStatus } from "@answra/shared";
import { formatContextTokens } from "./contextUsage";

export function contextCompactionLabel(status: ContextCompactionStatus): string {
  switch (status.state) {
    case "idle":
      return "";
    case "started":
      return startedLabel(status);
    case "failed":
      return `上下文压缩失败：${status.errorText ?? "未知错误"}；继续使用原历史。`;
    case "succeeded":
      return "上下文压缩完成";
    case "aborted":
      return "上下文压缩已取消";
  }
}

function startedLabel(status: ContextCompactionStatus): string {
  const action =
    status.reason === "provider-overflow"
      ? "上下文超出 provider 限制，开始压缩"
      : status.trigger === "auto"
        ? "开始自动压缩上下文"
        : "开始压缩上下文";
  const detail = tokenDetail(status);
  return detail === undefined ? `${action}…` : `${action}（${detail}）…`;
}

/** 触发判定的三个数字；旧记录没有这些字段时不展示。 */
function tokenDetail(status: ContextCompactionStatus): string | undefined {
  const parts = [
    status.estimatedTokens === undefined
      ? undefined
      : `估算 ${formatContextTokens(status.estimatedTokens)}`,
    status.measuredTokens === undefined
      ? undefined
      : `实报 ${formatContextTokens(status.measuredTokens)}`,
    status.triggerTokens === undefined
      ? undefined
      : `阈值 ${formatContextTokens(status.triggerTokens)}`,
  ].filter((part): part is string => part !== undefined);
  return parts.length === 0 ? undefined : parts.join(" / ");
}
