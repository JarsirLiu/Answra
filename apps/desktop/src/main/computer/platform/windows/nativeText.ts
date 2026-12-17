import koffi from "koffi";

/**
 * 按显式 UTF-16 code unit 数量解码 koffi 缓冲区的纯工具。
 * 不能直接把 Buffer 当 str16 交给 koffi：koffi 会把内容当字符串指针解引用并可能导致进程崩溃。
 */
export function decodeChar16Buffer(buffer: Buffer, length: number): string {
  if (!Number.isFinite(length) || length <= 0) return "";
  return koffi.decode(buffer, "char16_t", Math.trunc(length)) as string;
}
