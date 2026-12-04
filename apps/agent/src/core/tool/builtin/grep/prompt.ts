/** Grep 的模型可见说明；只描述能力与适用场景，参数语义由 inputSchema 持有。 */

export const GREP_TOOL_DESCRIPTION = [
  "Content search built on ripgrep. Use this to find text or byte strings across the workspace, including inside files that Read rejects as binary or unsupported.",
  "",
  '- Full regex syntax (e.g. "log.*Error", "function\\s+\\w+"). This is ripgrep, not grep; escape literal braces (`interface\\{\\}`).',
  '- Filter with `glob` (e.g. "**/*.tsx") or `type` (e.g. "js", "py", "rust").',
  '- `output_mode`: "content" (matching lines), "files_with_matches" (paths only, default), or "count".',
  "- `path` is a file or directory; defaults to the workspace root.",
  "- Set `text: true` for binary/private formats and files without newlines (e.g. .opf, .db, logs, exports). Prefer this over reading raw bytes or hex through shell commands; results are readable snippets, not a structural parse.",
].join("\n");
