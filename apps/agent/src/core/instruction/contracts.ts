/** AGENTS.md 索引的唯一契约：索引结果与加载器。 */

/** 一步之内看到的指令索引。 */
export interface InstructionIndex {
  /** system 片段：只有路径索引与一行硬指令；没有任何 AGENTS.md 时为空字符串。 */
  readonly system: string;
  /** 本步检测到内容变化的绝对路径；没有变化时为空数组。 */
  readonly changed: readonly string[];
}

/** 按工作区加载 AGENTS.md 索引；只取路径与文件元数据，不读正文。 */
export interface InstructionLoader {
  load(workspaceRoot: string | null): Promise<InstructionIndex>;
}
