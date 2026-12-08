/** Glob 工具描述与结果投影；文件搜索由 tool.ts 调用 ripgrep 完成。 */

import type { GrepFilesOutput } from "../grep/output";

export const GLOB_DEFAULT_LIMIT = 100;

export const GLOB_TOOL_DESCRIPTION = [
  "- Fast file pattern matching tool that works with any codebase size",
  '- Supports glob patterns like "**/*.js" or "src/**/*.ts"',
  "- Returns matching file paths sorted by path",
  "- Use this tool when you need to find files by name patterns",
  `- Results are limited to ${GLOB_DEFAULT_LIMIT} files; narrow the pattern or path when truncated`,
].join("\n");

/** 与 Grep 的 files_with_matches 输出同形，UI 与分组逻辑无需第二套解析。 */
export type GlobOutput = GrepFilesOutput;

export function formatGlobOutput(output: GlobOutput): string {
  if (output.files.length === 0) return "未找到匹配文件";
  return `${output.files.join("\n")}${output.truncated ? "\n[结果达到上限]" : ""}`;
}
