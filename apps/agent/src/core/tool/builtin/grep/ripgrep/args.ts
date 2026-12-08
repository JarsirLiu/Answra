/** ripgrep 参数构造；把 GrepInput 投影为固定 CLI 契约。 */

import { ToolExecutionError } from "../../../executor/result";
import type { GrepInput } from "../schema";

const VCS_DIRS = [".git", ".svn", ".hg", ".bzr", ".jj", ".sl"] as const;

/** 文件搜索与内容搜索共用的版本库排除规则。 */
export const VCS_DIR_GLOBS = VCS_DIRS.flatMap((directory) => ["--glob", `!**/${directory}/**`]);

const TYPE_GLOBS: Readonly<Record<string, string>> = {
  c: "*.{c,h}",
  cpp: "*.{cc,cpp,cxx,h,hpp,hxx}",
  cs: "*.cs",
  css: "*.css",
  go: "*.go",
  html: "*.{html,htm}",
  java: "*.java",
  js: "*.{js,jsx,mjs,cjs}",
  json: "*.json",
  jsx: "*.jsx",
  kotlin: "*.{kt,kts}",
  md: "*.{md,mdx}",
  php: "*.php",
  py: "*.py",
  rb: "*.rb",
  rs: "*.rs",
  ruby: "*.rb",
  rust: "*.rs",
  scss: "*.scss",
  sh: "*.{sh,bash,zsh}",
  sql: "*.sql",
  swift: "*.swift",
  toml: "*.toml",
  ts: "*.{ts,tsx,mts,cts}",
  tsx: "*.tsx",
  xml: "*.xml",
  yaml: "*.{yaml,yml}",
  yml: "*.{yaml,yml}",
};

export function buildRipgrepArgs(
  input: GrepInput,
  guestPath: string,
  context: { readonly afterContext: number; readonly beforeContext: number },
): string[] {
  const args = [
    "--json",
    "--no-config",
    "--hidden",
    "--color",
    "never",
    // --max-columns/--max-columns-preview 对 --json 输出无效；行长度统一由 output.ts 截断。
    ...VCS_DIR_GLOBS,
  ];
  if (input.glob) args.push("--glob", input.glob);
  if (input.type) args.push("--glob", typeToGlob(input.type));
  if (input["-i"]) args.push("--ignore-case");
  if (input.text) args.push("--text");
  if (input.fixed_strings) args.push("--fixed-strings");
  if (input.word) args.push("--word-regexp");
  if (input.no_ignore) args.push("--no-ignore");
  if (input.multiline) args.push("--multiline", "--multiline-dotall");
  if (context.beforeContext > 0) args.push("--before-context", String(context.beforeContext));
  if (context.afterContext > 0) args.push("--after-context", String(context.afterContext));
  args.push("--regexp", input.pattern, "--", guestPath);
  return args;
}

function typeToGlob(type: string): string {
  const normalized = type.trim().replace(/^\./, "").toLowerCase();
  if (!/^[a-z0-9_+.-]+$/.test(normalized))
    throw new ToolExecutionError("invalid-input", "type 参数无效");
  return TYPE_GLOBS[normalized] ?? `*.${normalized}`;
}
