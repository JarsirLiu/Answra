/** Glob：用 ripgrep 的 --files 列出匹配文件，复用 Grep 的 worker 与结果形态。 */

import { defineTool, type ToolContext, toolId } from "../../contracts";
import { ToolExecutionError } from "../../executor/result";
import { GLOB_TOOL_NAME } from "../../names";
import { resolveToolTarget, toDisplayPath } from "../../workspace";
import { VCS_DIR_GLOBS } from "../grep/ripgrep/args";
import { GREP_MAX_RAW_OUTPUT_BYTES } from "../grep/ripgrep/boundedOutput";
import { createRipgrepError, runRipgrep } from "../grep/ripgrep/runner";
import {
  formatGlobOutput,
  GLOB_DEFAULT_LIMIT,
  GLOB_TOOL_DESCRIPTION,
  type GlobOutput,
} from "./output";
import { GLOB_INPUT_SCHEMA, type GlobInput } from "./schema";

export const globTool = defineTool<GlobInput, GlobOutput>({
  id: toolId("workspace.glob"),
  metadata: {
    name: GLOB_TOOL_NAME,
    description: GLOB_TOOL_DESCRIPTION,
    readOnly: true,
    destructive: false,
    concurrentSafe: true,
    sideEffectScope: "none",
    timeoutMs: 30_000,
    maxOutputBytes: GREP_MAX_RAW_OUTPUT_BYTES,
    resultBudget: {
      strategy: "truncate",
      maxModelChars: 20_000,
      maxModelBytes: 20_000,
    },
  },
  inputSchema: GLOB_INPUT_SCHEMA,
  exposeOutput: true,
  handler: (input, context) => executeGlob(context, input),
  formatModelContent: formatGlobOutput,
});

export async function executeGlob(context: ToolContext, input: GlobInput): Promise<GlobOutput> {
  if (context.signal.aborted) throw new ToolExecutionError("aborted", "工具调用已取消");
  const target = await resolveTarget(context.workspaceRoot, input.path);
  // 与 Claude Code 的 Glob 一致：默认不读 .gitignore（--no-ignore），但仍排除版本库目录。
  // 用户 glob 必须排在 VCS 排除之前，后出现的 --glob 才会生效。
  const args = [
    "--files",
    "--no-config",
    "--hidden",
    "--no-ignore",
    "--color",
    "never",
    "--glob",
    input.pattern,
    ...VCS_DIR_GLOBS,
    "--",
    target.guestPath,
  ];
  const result = await runRipgrep(
    args,
    target.searchRoot,
    context.workerPaths?.grep,
    context.signal,
  );
  if (context.signal.aborted) throw new ToolExecutionError("aborted", "工具调用已取消");
  if (result.code === 2) throw createRipgrepError(result.stderr);
  // --files 在没有匹配时返回 1，与 grep 的无匹配退出码一致。
  if (result.code !== 0 && result.code !== 1) {
    throw new ToolExecutionError(
      "handler-failed",
      result.stderr.trim() || `ripgrep 退出码 ${result.code}`,
    );
  }
  if (result.code === 1 && result.stdout.trim().length === 0) {
    return { type: "files_with_matches", files: [], truncated: false };
  }
  if (result.overflow) {
    throw new ToolExecutionError(
      "output-too-large",
      `文件列表超过 ${GREP_MAX_RAW_OUTPUT_BYTES} 字节上限，已中止；请用更具体的 pattern 或 path 缩小范围。`,
    );
  }

  const files = result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((filePath) => toDisplayPath(target.searchRoot, context.workspaceRoot, filePath))
    .sort((left, right) => left.localeCompare(right));
  return {
    type: "files_with_matches",
    files: files.slice(0, GLOB_DEFAULT_LIMIT),
    truncated: files.length > GLOB_DEFAULT_LIMIT,
  };
}

async function resolveTarget(
  workspaceRoot: string | null,
  inputPath: string | undefined,
): Promise<Awaited<ReturnType<typeof resolveToolTarget>>> {
  let target: Awaited<ReturnType<typeof resolveToolTarget>>;
  try {
    target = await resolveToolTarget(workspaceRoot, inputPath ?? ".");
  } catch (error) {
    if (error instanceof ToolExecutionError) throw error;
    throw new ToolExecutionError(
      "invalid-input",
      isNotFoundError(error) ? `路径不存在：${inputPath ?? "."}` : errorMessage(error),
    );
  }
  if (target.kind !== "directory") {
    throw new ToolExecutionError("invalid-input", "Glob 的 path 必须是目录");
  }
  return target;
}

function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Glob 执行失败";
}
