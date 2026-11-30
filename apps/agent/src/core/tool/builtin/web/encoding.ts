/** WebFetch 响应体解码：BOM → HTTP charset → HTML meta charset → UTF-8 → GBK 回退。 */

const WEB_CHARSET_SNIFF_BYTES = 1_024;

const UTF8_BOM = [0xef, 0xbb, 0xbf] as const;
const UTF16LE_BOM = [0xff, 0xfe] as const;
const UTF16BE_BOM = [0xfe, 0xff] as const;

export interface DecodedWebBody {
  readonly text: string;
  /** 实际用于解码的编码标签，供 UI 与测试核对，不进入模型文本。 */
  readonly charset: string;
}

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return prefix.every((byte, index) => bytes[index] === byte);
}

function decodeWith(charset: string, bytes: Uint8Array, fatal: boolean): string | undefined {
  try {
    return new TextDecoder(charset, { fatal }).decode(bytes);
  } catch {
    // 未知标签或非法字节序列：交给调用方走下一条候选。
    return undefined;
  }
}

function charsetFromContentType(contentType: string): string | undefined {
  const match = /charset\s*=\s*"?([^;\s"]+)/iu.exec(contentType);
  return match?.[1]?.toLowerCase();
}

/**
 * 在 HTML 前 1 KiB 里找 `<meta charset>` 或 `<meta http-equiv="content-type" ...>`。
 * 这段字节用 latin1 读即可，charset 标签本身总是 ASCII。
 */
function charsetFromHtmlMeta(bytes: Uint8Array): string | undefined {
  const head = new TextDecoder("windows-1252").decode(bytes.subarray(0, WEB_CHARSET_SNIFF_BYTES));
  for (const tag of head.matchAll(/<meta\b[^>]*>/giu)) {
    const charset = /charset\s*=\s*["']?\s*([\w-]+)/iu.exec(tag[0] ?? "")?.[1];
    if (charset !== undefined) return charset.toLowerCase();
  }
  return undefined;
}

/** 解码网络响应体；确定性优先于"猜得更聪明"，候选顺序固定且对外暴露实际使用的标签。 */
export function decodeWebBody(
  bytes: Uint8Array,
  contentType: string,
  isHtml: boolean,
): DecodedWebBody {
  if (startsWith(bytes, UTF8_BOM)) {
    return {
      text: new TextDecoder("utf-8").decode(bytes.subarray(UTF8_BOM.length)),
      charset: "utf-8",
    };
  }
  if (startsWith(bytes, UTF16LE_BOM)) {
    return {
      text: new TextDecoder("utf-16le").decode(bytes.subarray(UTF16LE_BOM.length)),
      charset: "utf-16le",
    };
  }
  if (startsWith(bytes, UTF16BE_BOM)) {
    return {
      text: new TextDecoder("utf-16be").decode(bytes.subarray(UTF16BE_BOM.length)),
      charset: "utf-16be",
    };
  }

  const declared =
    charsetFromContentType(contentType) ?? (isHtml ? charsetFromHtmlMeta(bytes) : undefined);
  if (declared !== undefined && declared !== "utf-8" && declared !== "utf8") {
    const decoded = decodeWith(declared, bytes, false);
    if (decoded !== undefined) return { text: decoded, charset: declared };
  }

  // 没有显式 charset 或明确声明 UTF-8 时，先用严格 UTF-8；失败才回退 GBK。
  // 这样 UTF-8 页面不会被误判，中文 Windows 上常见的 GBK/GB2312 页面也不会成片乱码。
  const utf8 = decodeWith("utf-8", bytes, true);
  if (utf8 !== undefined) return { text: utf8, charset: "utf-8" };

  const gbk = decodeWith("gbk", bytes, false);
  if (gbk !== undefined) return { text: gbk, charset: "gbk" };

  return { text: new TextDecoder().decode(bytes), charset: "utf-8" };
}
