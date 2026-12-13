/** 用户输入到共享本地模型字段的校验与组装；不读写文件、不解析 argv。 */
import { type LocalModelPatch, normalizeBaseUrl } from "@answra/config";
import type { LocalModelInput } from "./ports";

/**
 * 只产出用户实际提交的字段：`providerId` 缺省交给 `mergeLocalModel` 按端点推断，
 * `answerModel` 缺省交给它按端点是否变化决定保留还是丢弃。
 */
export function selectLocalModel(input: LocalModelInput): LocalModelPatch {
  const baseUrl = normalizeBaseUrl(requiredText(input.baseUrl, "请填写本地模型地址"));
  const chatModel = requiredText(input.chatModel, "请填写模型 ID");
  const answerModel = optionalText(input.answerModel);
  return {
    // 归一（含整段身份收敛到 `custom`）只在 `mergeLocalModel` 里做一次。
    ...(input.providerId === undefined ? {} : { providerId: input.providerId }),
    baseUrl,
    chatModel,
    ...(answerModel === undefined ? {} : { answerModel }),
  };
}

export function selectChatModel(value: string): string {
  return requiredText(value, "请填写模型 ID");
}

function requiredText(value: string, message: string): string {
  const text = value.trim();
  if (text === "") throw new Error(`${message}。`);
  return text;
}

function optionalText(value: string | undefined): string | undefined {
  const text = value?.trim() ?? "";
  return text === "" ? undefined : text;
}
