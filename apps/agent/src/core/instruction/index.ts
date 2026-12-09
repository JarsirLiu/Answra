/** AGENTS.md 索引的公开入口：创建加载器、渲染索引、挂变更提示。 */

export { createInstructionIndex, type InstructionIndexOptions } from "./catalog";
export type { InstructionIndex, InstructionLoader } from "./contracts";
export { renderInstructionIndex } from "./guidance";
export { buildInstructionChangeNotice, withInstructionNotice } from "./notice";
