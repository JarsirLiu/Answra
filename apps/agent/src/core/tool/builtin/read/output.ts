/**
 * Read 的结构化文本输出、单页字节分页与模型可见投影；不读写文件系统。
 *
 * 分页与执行器共用同一个字节上界：一页必须能完整放进模型可见预算，
 * 并且给出明确的续读 offset；不在这里维护第二套 token 估算。
 */

import { formatBytes } from "../../../image/format";
import { type ImageMediaType, imageMediaTypeLabel } from "../../../image/mediaType";
import { clipUtf8Prefix, TOOL_OUTPUT_MAX_BYTES } from "../../outputBound";
import type { ReadDocumentMetadata } from "./documents/contracts";
import type { ImageRegion } from "./image/region";

/** 续读提示、文档提醒与行号位数的字节预留；保证一页加上包装后仍不超过执行器上界。 */
const READ_PAGE_NOTICE_RESERVE_BYTES = 1_024;
const EMPTY_FILE_REMINDER = "<system-reminder>文件存在，但内容为空。</system-reminder>";

export interface ReadTextOutput {
  readonly type: "text";
  readonly filePath: string;
  readonly content: string;
  readonly numLines: number;
  readonly startLine: number;
  readonly totalLines: number;
  readonly sizeBytes?: number;
  readonly bytesRead?: number;
  /** 本页没有覆盖到文件末尾（或首行本身被截断）。 */
  readonly truncated: boolean;
  readonly partialViewNotice?: string;
  readonly document?: ReadDocumentMetadata;
}

export interface ReadImageOutput {
  readonly type: "image";
  /** 模型可见展示路径（工作区内相对路径，否则绝对路径）。 */
  readonly filePath: string;
  readonly mediaType: ImageMediaType;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly width: number;
  readonly height: number;
  /** 原始文件字节数。 */
  readonly sourceBytes: number;
  /** 实际交给模型的字节数。 */
  readonly encodedBytes: number;
  readonly animated: boolean;
  readonly region?: ImageRegion;
}

export type ReadOutput = ReadTextOutput | ReadImageOutput;

export function createReadTextOutput(input: {
  bytesRead: number;
  filePath: string;
  limit?: number;
  offset?: number;
  sizeBytes: number;
  text: string;
  document?: ReadDocumentMetadata;
}): ReadTextOutput {
  const lines = splitLines(input.text);
  const startLine = normalizeOffset(input.offset);
  const startIndex = startLine - 1;
  const base = {
    type: "text" as const,
    filePath: input.filePath,
    sizeBytes: input.sizeBytes,
    bytesRead: input.bytesRead,
    ...(input.document ? { document: input.document } : {}),
  };

  if (startIndex >= lines.length) {
    return {
      ...base,
      content: "",
      numLines: 0,
      startLine,
      totalLines: lines.length,
      truncated: false,
    };
  }

  const requestedEnd = resolveRequestedEnd(lines.length, startIndex, input.limit);
  const page = selectPage(lines, startIndex, requestedEnd);
  const byteLimited = page.endIndex < requestedEnd;
  const truncated = byteLimited || page.clippedContent !== undefined;
  const selected = lines.slice(startIndex, page.endIndex);
  return {
    ...base,
    content: page.clippedContent ?? selected.join("\n"),
    numLines: page.clippedContent === undefined ? selected.length : 1,
    startLine,
    totalLines: lines.length,
    truncated,
    ...(truncated
      ? {
          partialViewNotice: buildPartialViewNotice({
            clipped: page.clippedContent !== undefined,
            startLine,
            endLine: page.endIndex,
            totalLines: lines.length,
          }),
        }
      : {}),
  };
}

export function formatReadOutput(output: ReadOutput): string {
  return output.type === "image" ? formatReadImageOutput(output) : formatReadTextOutput(output);
}

function formatReadImageOutput(output: ReadImageOutput): string {
  const details: string[] = [`原图 ${output.sourceWidth}×${output.sourceHeight}`];
  if (output.region !== undefined) {
    const region = output.region;
    details.push(
      `区域 ${region.x},${region.y},${region.x + region.width},${region.y + region.height} → ${output.width}×${output.height}`,
    );
  } else if (output.width !== output.sourceWidth || output.height !== output.sourceHeight) {
    details.push(`缩放为 ${output.width}×${output.height}`);
  }
  details.push(`${imageMediaTypeLabel(output.mediaType)} ${formatBytes(output.encodedBytes)}`);
  if (output.animated) details.push("动图未重编码");
  return [
    `已读取图片 ${output.filePath}（${details.join("，")}）。`,
    formatReadToolResultWarning(
      "图片已作为观察数据附加到下一次模型请求，只对该次可见；需要再次查看时重新读取。",
    ),
  ].join("\n\n");
}

function formatReadTextOutput(output: ReadTextOutput): string {
  const prefixParts: string[] = [];
  if (output.document) prefixParts.push(formatDocumentContext(output.document));
  if (output.partialViewNotice) {
    prefixParts.push(formatReadToolResultWarning(output.partialViewNotice));
  }
  const prefix = prefixParts.length > 0 ? `${prefixParts.join("\n\n")}\n\n` : "";
  if (!output.content) {
    const warning =
      output.totalLines === 0
        ? EMPTY_FILE_REMINDER
        : formatReadToolResultWarning(
            `文件只有 ${output.totalLines} 行，offset=${output.startLine} 超出范围。`,
          );
    return `${prefix}${warning}`;
  }
  return `${prefix}${addReadLineNumbers({ content: output.content, startLine: output.startLine })}`;
}

function addReadLineNumbers(input: { content: string; startLine: number }): string {
  return input.content
    .split("\n")
    .map((line, index) => `${index + input.startLine}\t${line}`)
    .join("\n");
}

interface PageSelection {
  /** 本页最后一个已选行之后的索引；等于 startIndex 表示一行都放不下。 */
  readonly endIndex: number;
  /** 首行本身超过预算时的截断前缀。 */
  readonly clippedContent?: string;
}

/**
 * 按模型可见字节预算选取连续行；行号前缀参与计算，保证格式化后的整页不越界。
 * 首行独占超预算时截断该行，而不是返回空页。
 */
function selectPage(
  lines: readonly string[],
  startIndex: number,
  requestedEnd: number,
): PageSelection {
  const budget = TOOL_OUTPUT_MAX_BYTES - READ_PAGE_NOTICE_RESERVE_BYTES;
  let used = 0;
  let endIndex = startIndex;
  for (let index = startIndex; index < requestedEnd; index += 1) {
    const separator = endIndex === startIndex ? 0 : 1;
    const lineBytes = Buffer.byteLength(numberedLine(index + 1, lines[index] ?? ""), "utf8");
    if (used + separator + lineBytes > budget) break;
    used += separator + lineBytes;
    endIndex += 1;
  }
  if (endIndex > startIndex) return { endIndex };

  const prefix = `${startIndex + 1}\t`;
  const available = Math.max(0, budget - Buffer.byteLength(prefix, "utf8"));
  return {
    endIndex: startIndex + 1,
    clippedContent: clipUtf8Prefix(lines[startIndex] ?? "", available),
  };
}

function buildPartialViewNotice(input: {
  clipped: boolean;
  startLine: number;
  endLine: number;
  totalLines: number;
}): string {
  if (input.clipped) {
    return `第 ${input.startLine} 行本身超过单页上限，已截断；如需该行其余内容，请改用文本搜索或缩小读取范围。`;
  }
  return `仅显示第 ${input.startLine}-${input.endLine} 行（共 ${input.totalLines} 行）。继续读取请使用 offset=${input.endLine + 1}。`;
}

function numberedLine(lineNumber: number, text: string): string {
  return `${lineNumber}\t${text}`;
}

function splitLines(text: string): string[] {
  const normalized = text.replaceAll("\r\n", "\n");
  return normalized.length === 0 ? [] : normalized.split("\n");
}

function resolveRequestedEnd(
  lineCount: number,
  startIndex: number,
  limit: number | undefined,
): number {
  const normalizedLimit = normalizeLimit(limit);
  if (normalizedLimit === undefined) return lineCount;
  return Math.min(lineCount, startIndex + normalizedLimit);
}

function normalizeOffset(offset: number | undefined): number {
  return offset === undefined ? 1 : Math.max(1, Math.trunc(offset));
}

function normalizeLimit(limit: number | undefined): number | undefined {
  return limit === undefined ? undefined : Math.max(1, Math.trunc(limit));
}

function formatDocumentContext(metadata: ReadDocumentMetadata): string {
  if (metadata.format === "pdf") {
    const pageCount = metadata.pageCount ?? 0;
    const emptyPageCount = metadata.emptyPageCount ?? 0;
    const emptySuffix = emptyPageCount > 0 ? `，其中 ${emptyPageCount} 页没有可提取文本` : "";
    return formatReadToolResultWarning(`已从 PDF 抽取文本（共 ${pageCount} 页${emptySuffix}）。`);
  }
  const notice =
    metadata.notices.length > 0 ? metadata.notices.join(" ") : "已从 Word 文档抽取正文文本。";
  return formatReadToolResultWarning(notice);
}

function formatReadToolResultWarning(body: string): string {
  return `<system-reminder>${body}</system-reminder>`;
}
