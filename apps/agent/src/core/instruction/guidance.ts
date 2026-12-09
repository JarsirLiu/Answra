/** 把 AGENTS.md 路径渲染成 system prompt 索引块；不读盘、不判断来源。 */

const INDEX_TAG = "available_instructions";
const INDEX_GUIDE = "修改文件前先阅读上面列出的 AGENTS.md；其中的项目约定优先于默认习惯。";

export function renderInstructionIndex(paths: readonly string[]): string {
  if (paths.length === 0) return "";
  return [
    `<${INDEX_TAG}>`,
    ...paths.map((filePath) => `  <file path="${filePath}" />`),
    `</${INDEX_TAG}>`,
    INDEX_GUIDE,
  ].join("\n");
}
