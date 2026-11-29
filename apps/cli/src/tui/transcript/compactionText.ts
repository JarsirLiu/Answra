/** Claude Code 对齐的压缩文案；只服务 CLI/TUI，不进入共享 snapshot。 */
export const COMPACTION_HISTORY_SHORTCUT = "ctrl+o";
export const COMPACTION_SPINNER_MESSAGE = "Compacting conversation";
export const COMPACTION_FAILURE_TEXT = "Error compacting conversation";
export const COMPACTION_BOUNDARY_TEXT = `✻ Conversation compacted (${COMPACTION_HISTORY_SHORTCUT} for history)`;
/** Claude Code default compact summary；局部压缩的 summarizeMetadata 分支在 Answra 不存在。 */
export const COMPACTION_SUMMARY_TITLE = "Conversation summarized to free up context";
