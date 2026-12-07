/** Validates model request text and image inputs shared by Chat, Answer and interview intake. */
import type { ConversationImage } from "@answra/shared";
import { parseDataUrl } from "./imageInput";
import { normalizeImages } from "./imageNormalize";

/** 只关心文本与图片本身；readonly 允许 worker 协议直接传入，不复制数组。 */
export interface ModelRequestContent {
  text: string;
  images: readonly ConversationImage[];
}

/** 归一化后的请求：图片是新数组且可写，可直接交给 `createUserMessage`。 */
export interface PreparedModelRequest {
  text: string;
  images: ConversationImage[];
}

/** 只校验外壳（文本、张数、name），不碰图片字节。 */
function validateEnvelope(request: ModelRequestContent): void {
  if (typeof request.text !== "string" || request.text.length > 32_000)
    throw new Error("消息内容无效或过长");
  if (!Array.isArray(request.images) || request.images.length > 8)
    throw new Error("单次最多发送 8 张图片");
  for (const image of request.images) {
    if (
      typeof image.name !== "string" ||
      image.name.length > 256 ||
      typeof image.dataUrl !== "string"
    )
      throw new Error("图片附件无效");
  }
}

export function validateModelRequest(request: ModelRequestContent): void {
  validateEnvelope(request);
  for (const image of request.images) parseDataUrl(image.dataUrl);
}

/**
 * 入口归一化 + 最终校验，四个应用入口在创建用户消息前调用。
 * 外壳非法时不进入解码，避免拿坏请求做重活。
 */
export async function prepareModelRequest(
  request: ModelRequestContent,
): Promise<PreparedModelRequest> {
  validateEnvelope(request);
  const images = await normalizeImages(request.images);
  const prepared: PreparedModelRequest = { text: request.text, images };
  validateModelRequest(prepared);
  return prepared;
}
