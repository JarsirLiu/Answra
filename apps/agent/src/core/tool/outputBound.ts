/**
 * 单次工具结果的模型可见字节预算：唯一上界、唯一截断实现。
 *
 * 只做纯字符串变换；不读文件、不读 store、不依赖上下文模块。
 * 所有工具与 `core/transcript` 的旧条目回退都调用这里，避免出现第二套数字。
 */

/** 单次工具结果的模型可见字节上限；所有工具共用，不接受逐工具覆盖。 */
export const TOOL_OUTPUT_MAX_BYTES = 16 * 1024;

/**
 * 执行器保护内存的硬上限。超过时工具失败，不截断、不进入模型；
 * 正常输出远低于该值，触发即说明工具实现没有做语义上限。
 */
export const TOOL_OUTPUT_CAPTURE_BYTES = 16 * 1024 * 1024;

const MIDDLE_MARKER_PREFIX = "\n…[输出过长，已省略中间部分：原始 ";
const MIDDLE_MARKER_SUFFIX = " 字节]…\n";

/**
 * 超过上限时保留头部与尾部各一半，中间插入省略标记；标记本身计入上限。
 *
 * 头尾都按 UTF-8 字符边界切分：不产生替换符，不把多字节字符拆成两半。
 * 尾部必须保留，因为命令的错误信息与退出码通常出现在末尾。
 */
export function boundToolOutput(text: string): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.byteLength <= TOOL_OUTPUT_MAX_BYTES) return text;

  // 行数与字节数是给模型的唯一线索：它据此决定重新读取哪一段或改用搜索。
  const marker = `${MIDDLE_MARKER_PREFIX}${countLines(text)} 行 / ${bytes.byteLength}${MIDDLE_MARKER_SUFFIX}`;
  const markerBytes = Buffer.byteLength(marker, "utf8");
  const available = Math.max(0, TOOL_OUTPUT_MAX_BYTES - markerBytes);
  const headBudget = Math.floor(available / 2);
  const tailBudget = available - headBudget;

  const head = utf8Prefix(bytes, headBudget);
  const tail = utf8Suffix(bytes, tailBudget);
  return `${head}${marker}${tail}`;
}

/**
 * 取不超过 `maxBytes` 的 UTF-8 前缀，停在字符边界上。
 *
 * 供 `read` 的单页裁剪复用；与 `boundToolOutput` 共用同一套边界规则，
 * 避免两处各自处理多字节字符而出现替换符。
 */
export function clipUtf8Prefix(text: string, maxBytes: number): string {
  return utf8Prefix(Buffer.from(text, "utf8"), maxBytes);
}

/** 取不超过 `maxBytes` 的 UTF-8 前缀，停在字符边界上。 */
function utf8Prefix(bytes: Buffer, maxBytes: number): string {
  if (bytes.byteLength <= maxBytes) return bytes.toString("utf8");
  let end = maxBytes;
  while (end > 0 && isContinuationByte(bytes[end])) end -= 1;
  return bytes.subarray(0, end).toString("utf8");
}

/** 取不超过 `maxBytes` 的 UTF-8 后缀，起点落在字符边界上。 */
function utf8Suffix(bytes: Buffer, maxBytes: number): string {
  if (bytes.byteLength <= maxBytes) return bytes.toString("utf8");
  let start = bytes.byteLength - maxBytes;
  while (start < bytes.byteLength && isContinuationByte(bytes[start])) start += 1;
  return bytes.subarray(start).toString("utf8");
}

/** UTF-8 续字节：0b10xxxxxx。 */
function isContinuationByte(value: number | undefined): boolean {
  return value !== undefined && (value & 0xc0) === 0x80;
}

function countLines(text: string): number {
  let lines = 1;
  for (let index = text.indexOf("\n"); index >= 0; index = text.indexOf("\n", index + 1)) {
    lines += 1;
  }
  return lines;
}
