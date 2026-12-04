/** 文件工具的文本编码识别与投影；支持 UTF-8/UTF-16 BOM，拒绝二进制和未知编码。 */

import { ToolExecutionError } from "../executor/result";
import { detectLineEndings, type ToolLineEndings } from "./lineEndings";

export type ToolTextEncoding = "utf8" | "utf16le" | "utf16be";

const UTF8_BOM = [0xef, 0xbb, 0xbf] as const;
const UTF16LE_BOM = [0xff, 0xfe] as const;
const UTF16BE_BOM = [0xfe, 0xff] as const;

const DECODER_LABEL: Readonly<Record<ToolTextEncoding, string>> = {
  utf8: "utf-8",
  utf16le: "utf-16le",
  utf16be: "utf-16be",
};

/** 文本工具无法按纯文本解码时的稳定文案；二进制与未知编码共用。 */
export const BINARY_TEXT_UNSUPPORTED_MESSAGE =
  "检测到二进制内容（NUL/控制字节），或不是合法 UTF-8/UTF-16 文本，无法按纯文本解码。";

/** 纯文本解码失败的类型化信号；调用方按类型识别，不匹配 message。 */
export class BinaryTextUnsupportedError extends Error {
  constructor() {
    super(BINARY_TEXT_UNSUPPORTED_MESSAGE);
    this.name = "BinaryTextUnsupportedError";
  }
}

/** 识别开头文本 BOM；无 BOM 返回 undefined。 */
export function detectTextBom(bytes: Uint8Array): ToolTextEncoding | undefined {
  if (startsWith(bytes, UTF8_BOM)) return "utf8";
  if (startsWith(bytes, UTF16LE_BOM)) return "utf16le";
  if (startsWith(bytes, UTF16BE_BOM)) return "utf16be";
  return undefined;
}

/** 按 BOM 对应编码解码；没有 BOM 返回 undefined。 */
export function decodeBomText(bytes: Uint8Array): string | undefined {
  const encoding = detectTextBom(bytes);
  return encoding === undefined
    ? undefined
    : new TextDecoder(DECODER_LABEL[encoding]).decode(bytes);
}

/**
 * 把 NUL、C0 控制字符与 DEL 替换为 `.`，保留制表与换行。
 * 用于非文本来源的模型可见投影，不改变原始字节。
 */
export function sanitizeControlCharacters(text: string): string {
  let result = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (
      code === 0 ||
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      code === 0x7f
    ) {
      result += ".";
    } else {
      result += char;
    }
  }
  return result;
}

/**
 * 头部嗅探：只用于快速判定“明显二进制”。
 * UTF-16 正文本身含 NUL，不能按同一规则判二进制；UTF-8 BOM 只剥离标记，正文仍要检查。
 * 完整解码仍以 {@link decodeEditableText} 为准。
 */
export function sniffBinaryContent(bytes: Uint8Array): boolean {
  return textBodyLooksBinary(bytes);
}

export interface DecodedEditableText {
  readonly text: string;
  readonly encoding: ToolTextEncoding;
  readonly bom: boolean;
  readonly lineEndings: ToolLineEndings;
}

export function decodeText(bytes: Uint8Array): string {
  const bomText = decodeBomText(bytes);
  if (bomText !== undefined) {
    if (textBodyLooksBinary(bytes)) throw new BinaryTextUnsupportedError();
    return bomText;
  }
  if (looksLikeBinary(bytes)) throw new BinaryTextUnsupportedError();
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new BinaryTextUnsupportedError();
  }
}

export function decodeEditableText(bytes: Uint8Array): DecodedEditableText {
  const encoding = detectTextBom(bytes);
  if (encoding !== undefined) {
    if (textBodyLooksBinary(bytes)) {
      throw new ToolExecutionError("invalid-input", BINARY_TEXT_UNSUPPORTED_MESSAGE);
    }
    const text = new TextDecoder(DECODER_LABEL[encoding]).decode(bytes);
    return { text, encoding, bom: true, lineEndings: detectLineEndings(text) };
  }
  if (looksLikeBinary(bytes)) {
    throw new ToolExecutionError("invalid-input", BINARY_TEXT_UNSUPPORTED_MESSAGE);
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { text, encoding: "utf8", bom: false, lineEndings: detectLineEndings(text) };
  } catch {
    throw new ToolExecutionError("invalid-input", BINARY_TEXT_UNSUPPORTED_MESSAGE);
  }
}

export function encodeText(
  text: string,
  options: { readonly encoding: ToolTextEncoding; readonly bom: boolean },
): Buffer {
  switch (options.encoding) {
    case "utf8": {
      const body = Buffer.from(text, "utf8");
      return options.bom ? Buffer.concat([Buffer.from(UTF8_BOM), body]) : body;
    }
    case "utf16le": {
      const body = Buffer.from(text, "utf16le");
      return options.bom ? Buffer.concat([Buffer.from(UTF16LE_BOM), body]) : body;
    }
    case "utf16be": {
      const littleEndian = Buffer.from(text, "utf16le");
      const body = Buffer.allocUnsafe(littleEndian.length);
      for (let index = 0; index < littleEndian.length; index += 2) {
        body[index] = littleEndian[index + 1] ?? 0;
        body[index + 1] = littleEndian[index] ?? 0;
      }
      return options.bom ? Buffer.concat([Buffer.from(UTF16BE_BOM), body]) : body;
    }
  }
}

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return prefix.every((byte, index) => bytes[index] === byte);
}

function textBodyLooksBinary(bytes: Uint8Array): boolean {
  const encoding = detectTextBom(bytes);
  if (encoding === "utf16le" || encoding === "utf16be") return false;
  return looksLikeBinary(encoding === "utf8" ? bytes.subarray(UTF8_BOM.length) : bytes);
}

function looksLikeBinary(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return false;
  let controlBytes = 0;
  for (const byte of bytes) {
    if (byte === 0) return true;
    if (byte < 0x09 || (byte > 0x0d && byte < 0x20)) controlBytes += 1;
  }
  return controlBytes / bytes.length > 0.3;
}
