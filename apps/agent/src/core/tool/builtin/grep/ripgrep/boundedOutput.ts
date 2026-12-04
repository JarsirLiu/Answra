/** ripgrep 输出的有界收集：超过字节上限后丢弃剩余块，避免大文件把 Agent 内存撑爆。 */

export const GREP_MAX_RAW_OUTPUT_BYTES = 16 * 1024 * 1024;

export interface RipgrepOutputCollector {
  readonly stream: { write(chunk: Uint8Array): boolean };
  result(): { readonly text: string; readonly overflow: boolean };
}

/**
 * 只保留前 `maxBytes` 字节；超限后继续消费但不累积，并标记 `overflow`。
 * 截断可能落在 JSON 行中间，调用方必须把 `overflow` 当作“结果不完整”处理，不能当成功解析。
 */
export function createRipgrepOutputCollector(maxBytes: number): RipgrepOutputCollector {
  const chunks: Buffer[] = [];
  let size = 0;
  let overflow = false;

  return {
    stream: {
      write(chunk) {
        if (overflow) return true;
        const buffer = Buffer.from(chunk);
        const remaining = maxBytes - size;
        if (buffer.length > remaining) {
          chunks.push(buffer.subarray(0, remaining));
          size = maxBytes;
          overflow = true;
          return true;
        }
        chunks.push(buffer);
        size += buffer.length;
        return true;
      },
    },
    result() {
      return { text: Buffer.concat(chunks).toString(), overflow };
    },
  };
}
