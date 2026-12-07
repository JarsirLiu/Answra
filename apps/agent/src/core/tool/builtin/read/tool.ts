/**
 * 读取有大小/token 上限的 UTF-8/UTF-16 文本，或 PNG/JPEG/WebP/GIF 图片（可选 region 裁切）；
 * 相对路径以当前工作区为基线。
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import type { JSONSchema7 } from "ai";
import { enqueuePendingImages } from "../../../attachment/pendingImages";
import { formatBytes } from "../../../image/format";
import { IMAGE_SOURCE_MAX_BYTES } from "../../../image/limits";
import { probeImage } from "../../../image/probe";
import { defineTool, type ToolContext, toolId } from "../../contracts";
import { assertNotAborted } from "../../executor/abort";
import { ToolExecutionError } from "../../executor/result";
import { READ_TOOL_NAME } from "../../names";
import { BINARY_TEXT_UNSUPPORTED_MESSAGE, BinaryTextUnsupportedError } from "../../text/encoding";
import {
  isLikelyBinaryFile,
  READ_FILE_MAX_BYTES,
  READ_SCAN_MAX_BYTES,
  readToolTextFile,
  statToolFile,
  type ToolFileStat,
} from "../../workspace";
import { readDocumentText } from "./documents/documentText";
import { processReadImage, ReadImageInputError, type ReadImageResult } from "./image/index";
import {
  createReadTextOutput,
  formatReadOutput,
  type ReadImageOutput,
  type ReadOutput,
  ReadOutputTooLargeError,
} from "./output";

interface ReadInput {
  file_path: string;
  offset?: number;
  limit?: number;
  region?: number[];
  pad?: number;
}

const BINARY_READ_MESSAGE = `${BINARY_TEXT_UNSUPPORTED_MESSAGE} Read 只支持纯文本（UTF-8/UTF-16）、PNG/JPEG/WebP/GIF 图片、PDF、DOC、DOCX；重复用 offset/limit 读取不会成功。若要定位其中的字符串，请改用支持文本搜索且在二进制文件上开启 text 模式的工具，不要用 shell 直接读取或打印原始字节；若要查看结构，请让生成该文件的软件导出为 CSV/XML 后再读取。`;

const REGION_IMAGE_ONLY_MESSAGE =
  "region/pad 只用于图片；当前文件不是可识别的 PNG/JPEG/WebP/GIF。若想读文本的指定范围，请使用 offset/limit。";
const IMAGE_PROBE_BYTES = 128 * 1024;

const READ_TOOL_DESCRIPTION = [
  "Reads text content or an image from a file. This is not a search tool: it returns whole-file or range content, not matches.",
  "",
  "Supported inputs:",
  "- Plain text: UTF-8, or UTF-16 with a BOM; any file extension.",
  "- Images: PNG, JPEG, WebP, GIF, identified by file content; static and animated.",
  "- Documents: PDF (text layer only), DOC, DOCX (body text only; headers, footers, comments, and images are excluded).",
  "",
  "Not supported (the call fails immediately; retrying with `offset`/`limit` will also fail):",
  "- Binary or private formats such as .opf, .xlsx, .db, .zip, .psd, .exe, archives.",
  "- BMP, SVG and TIFF images; convert them to PNG or JPEG first.",
  "- Scanned PDFs without a text layer.",
  "",
  "When a file is not supported:",
  "- To locate strings inside it, use text search in binary mode; do not dump raw bytes or hex through shell commands.",
  "- To inspect its structure, export it to CSV/XML/text with the application that created it.",
  "",
  "- `file_path` should be an absolute path; a path relative to the workspace root is also accepted.",
  "- If you do not already know which file or line contains the target, search first; use Read only for content you have already located.",
  "- Reads the whole file by default; long files return a partial view with continuation information.",
  "- Use `offset` and `limit` to read a specific line range of extracted text; they are text-only.",
  "- Results use cat -n format, with line numbers starting at 1.",
  "- PDF text is returned page by page with page markers; scanned pages without a text layer are reported as empty.",
  "- Reading a directory or a missing file returns an error instead of content.",
  "- Do not re-read a file you just edited to verify.",
  "",
  "Images:",
  "- With no `region`, the whole image is read and scaled down only when it exceeds the model limit.",
  "- Use `region` = [x1,y1,x2,y2] in image pixels to read a crop; the points may be given in any order.",
  "- `pad` (0-100, default 20) expands the region by that percentage of its width and height before clamping to the image.",
  "- Crops are enlarged toward 1024px on the long edge when the source image has enough pixels, so small text stays legible.",
  "- `offset`/`limit` with an image, or `region`/`pad` with text, fail instead of guessing intent.",
  "- Image input requires a model with native image support. If you are not certain the current model can see images, do not read them; ask the user to describe or paste the image instead.",
  "- Image bytes are attached only to the next model request as observation data; they are not stored in the transcript. Re-read the file to look again.",
].join("\n");

const READ_INPUT_SCHEMA: JSONSchema7 = {
  type: "object",
  properties: {
    file_path: {
      type: "string",
      minLength: 1,
      maxLength: 1024,
      description:
        "The path to the file to read. Absolute paths are preferred; workspace-relative paths are also accepted.",
    },
    offset: {
      type: "integer",
      minimum: 1,
      description: "The 1-based line number to start reading from.",
    },
    limit: {
      type: "integer",
      minimum: 1,
      description: "The number of lines to read.",
    },
    region: {
      type: "array",
      items: { type: "integer" },
      minItems: 4,
      maxItems: 4,
      description:
        "Image-only crop rectangle [x1,y1,x2,y2] in image pixels; points may be in any order.",
    },
    pad: {
      type: "integer",
      minimum: 0,
      maximum: 100,
      description:
        "Image-only expansion of the region, as a percentage of its width and height. Defaults to 20.",
    },
  },
  required: ["file_path"],
  additionalProperties: false,
};

export const readTool = defineTool<ReadInput, ReadOutput>({
  id: toolId("workspace.read"),
  metadata: {
    name: READ_TOOL_NAME,
    description: READ_TOOL_DESCRIPTION,
    readOnly: true,
    destructive: false,
    concurrentSafe: true,
    sideEffectScope: "none",
    timeoutMs: 60_000,
    maxOutputBytes: READ_FILE_MAX_BYTES,
    resultBudget: { strategy: "truncate", maxModelChars: READ_FILE_MAX_BYTES },
  },
  inputSchema: READ_INPUT_SCHEMA,
  exposeOutput: true,
  handler: (input, context) => executeRead(context, input),
  formatModelContent: formatReadOutput,
});

export async function executeRead(context: ToolContext, input: ReadInput): Promise<ReadOutput> {
  const root = context.workspaceRoot;
  const offset = normalizeOffset(input.offset);
  const limit = normalizeLimit(input.limit);

  try {
    assertNotAborted(context.signal);
    const stat = await statToolFile(root, input.file_path);

    // 图片先于文档与文本判断：二进制探测只读文件头（最多 128KB），命中后不再走文本解码。
    if ((await probeImageFile(stat.target)) !== undefined)
      return await readImage(context, input, stat);
    if (input.region !== undefined || input.pad !== undefined)
      throw new ToolExecutionError("invalid-input", REGION_IMAGE_ONLY_MESSAGE);

    const document = await readDocumentText(stat.target, stat.sizeBytes, context.signal);
    if (document) {
      assertNotAborted(context.signal);
      const output = createReadTextOutput({
        bytesRead: stat.sizeBytes,
        document: document.metadata,
        filePath: stat.target,
        limit,
        offset,
        sizeBytes: stat.sizeBytes,
        text: document.text,
      });
      return output;
    }

    const maxBytes = limit === undefined ? READ_FILE_MAX_BYTES : READ_SCAN_MAX_BYTES;
    // 大文件先判二进制，避免把 .opf 这类二进制误报成“超过单次读取上限”。
    if (stat.sizeBytes > READ_FILE_MAX_BYTES && (await isLikelyBinaryFile(stat.target))) {
      throw new ToolExecutionError("invalid-input", BINARY_READ_MESSAGE);
    }
    if (stat.sizeBytes > maxBytes) {
      throw new ToolExecutionError(
        "output-too-large",
        `文件 ${stat.sizeBytes} 字节，超过单次读取上限 ${maxBytes} 字节`,
      );
    }

    const read = await readToolTextFile(stat.target, maxBytes);
    assertNotAborted(context.signal);
    const output = createReadTextOutput({
      bytesRead: read.bytesRead,
      filePath: stat.target,
      limit,
      offset,
      sizeBytes: stat.sizeBytes,
      text: read.text,
    });
    return output;
  } catch (error) {
    if (error instanceof ToolExecutionError) throw error;
    if (context.signal.aborted) throw new ToolExecutionError("aborted", "工具调用已取消");
    if (error instanceof ReadOutputTooLargeError) {
      throw new ToolExecutionError("output-too-large", error.message);
    }
    if (isFileNotFoundError(error)) {
      throw new ToolExecutionError(
        "invalid-input",
        await createMissingReadFileMessage(root, input.file_path),
      );
    }
    if (error instanceof BinaryTextUnsupportedError) {
      throw new ToolExecutionError("invalid-input", BINARY_READ_MESSAGE);
    }
    if (error instanceof Error) throw new ToolExecutionError("handler-failed", error.message);
    throw error;
  }
}

async function readImage(
  context: ToolContext,
  input: ReadInput,
  stat: ToolFileStat,
): Promise<ReadImageOutput> {
  if (input.offset !== undefined || input.limit !== undefined)
    throw new ToolExecutionError(
      "invalid-input",
      "offset/limit 只用于文本；读取图片请只传 file_path（可选 region/pad）",
    );
  if (stat.sizeBytes > IMAGE_SOURCE_MAX_BYTES)
    throw new ToolExecutionError(
      "invalid-input",
      `图片 ${formatBytes(stat.sizeBytes)}，超过单张读取上限 ${formatBytes(IMAGE_SOURCE_MAX_BYTES)}`,
    );

  // Buffer 本身就是 Uint8Array，不再复制一份；上限由 stat 与 processReadImage 双重拦截。
  const bytes = await fs.readFile(stat.target);
  let result: ReadImageResult;
  try {
    result = await processReadImage({ bytes, region: input.region, pad: input.pad });
  } catch (error) {
    if (error instanceof ReadImageInputError)
      throw new ToolExecutionError("invalid-input", error.message);
    throw error;
  }
  assertNotAborted(context.signal);

  const display = displayPath(context.workspaceRoot, stat.target);
  enqueuePendingImages(context.sessionId, [
    {
      source: "read",
      mediaType: result.mediaType,
      base64: Buffer.from(result.bytes).toString("base64"),
      path: display,
    },
  ]);

  return {
    type: "image",
    filePath: display,
    mediaType: result.mediaType,
    sourceWidth: result.sourceWidth,
    sourceHeight: result.sourceHeight,
    width: result.width,
    height: result.height,
    sourceBytes: stat.sizeBytes,
    encodedBytes: result.bytes.byteLength,
    animated: result.animated,
    ...(result.region === undefined ? {} : { region: result.region }),
  };
}

/** 只读文件头判断图片；避免为了识别格式把大文件整体读进内存。 */
async function probeImageFile(target: string) {
  const handle = await fs.open(target, "r");
  try {
    const buffer = Buffer.alloc(IMAGE_PROBE_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, IMAGE_PROBE_BYTES, 0);
    return probeImage(buffer.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}

function normalizeOffset(offset: number | undefined): number {
  return offset === undefined ? 1 : Math.max(1, Math.trunc(offset));
}

function normalizeLimit(limit: number | undefined): number | undefined {
  return limit === undefined ? undefined : Math.max(1, Math.trunc(limit));
}

async function createMissingReadFileMessage(
  root: string | null,
  inputPath: string,
): Promise<string> {
  const target = path.isAbsolute(inputPath)
    ? path.resolve(inputPath)
    : path.resolve(root ?? process.cwd(), inputPath);
  const suggestion = await findSimilarFilename(target);
  const displaySuggestion = suggestion
    ? displayPath(root, path.join(path.dirname(target), suggestion))
    : undefined;
  const rootDescription = root
    ? `当前工作区根目录是 ${root}。`
    : "尚未选择工作区目录，已按绝对路径查找。";
  return `文件不存在。${rootDescription}${
    displaySuggestion ? ` 是否想找 ${displaySuggestion}？` : ""
  }`;
}

function displayPath(root: string | null, target: string): string {
  if (root) {
    const relative = path.relative(path.resolve(root), target);
    if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
      return relative.split(path.sep).join("/");
  }
  return target.split(path.sep).join("/");
}

async function findSimilarFilename(target: string): Promise<string | undefined> {
  const targetName = path.basename(target);
  const targetStem = path.basename(target, path.extname(target));
  let entries: string[];
  try {
    entries = (await fs.readdir(path.dirname(target), { withFileTypes: true }))
      .filter((entry) => entry.isFile() || entry.isSymbolicLink())
      .map((entry) => entry.name)
      .filter((name) => name !== targetName && !name.startsWith("."))
      .sort();
  } catch {
    return undefined;
  }

  const sameStem = entries.find((name) => path.basename(name, path.extname(name)) === targetStem);
  if (sameStem) return sameStem;
  return entries.find((name) => levenshteinDistance(name, targetName) <= 3);
}

function levenshteinDistance(left: string, right: string): number {
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  const current = Array.from({ length: right.length + 1 }, () => 0);

  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    current[0] = leftIndex;
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      const cost = left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1;
      const insertion = (current[rightIndex - 1] ?? 0) + 1;
      const deletion = (previous[rightIndex] ?? 0) + 1;
      const substitution = (previous[rightIndex - 1] ?? 0) + cost;
      current[rightIndex] = Math.min(insertion, deletion, substitution);
    }
    for (let index = 0; index < previous.length; index += 1) {
      previous[index] = current[index] ?? 0;
    }
  }

  return previous[right.length] ?? 0;
}

function isFileNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}
