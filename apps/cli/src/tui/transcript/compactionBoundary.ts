/** TUI 压缩边界投影：来源 conversation snapshot，只用于展示，不进入模型上下文。 */
export interface TuiCompactionBoundary {
  readonly id: string;
  /** 边界锚定的消息；缺省表示出现在 transcript 开头。 */
  readonly afterMessageId?: string;
  /**
   * 边界相对锚点消息的展示侧。压缩时锚点消息仍在增长时为 `before`，
   * 否则（含旧快照）为 `after`。
   */
  readonly anchorSide?: "after" | "before";
  /** 摘要正文；旧 snapshot 没有边界列表时缺省。 */
  readonly summary?: string;
  /** 截至该边界的累计摘要消息数；CLI 只透传，不按它切换展示分支。 */
  readonly summarizedMessages?: number;
  /** 本次手动压缩附带的一次性摘要指令；CLI 只透传，不按它切换展示分支。 */
  readonly instructions?: string;
}
