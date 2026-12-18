/**
 * 对话输入区的动作视图：宿主只提供会话事实，按钮显隐、主次与编辑权限由此唯一决定。
 * 纯函数模块，不依赖 React 或领域 hook；会话面板只做事实到阶段的映射，组件只消费状态。
 */

/** 输入框之外、由宿主会话事实决定的输入区阶段。 */
export type ComposerPhase =
  | { readonly kind: "unavailable" }
  | { readonly kind: "idle" }
  | { readonly kind: "submitting"; readonly cancellable: boolean }
  | { readonly kind: "responding" };

/** 输入区完整状态：生命周期阶段 + 当前草稿/附件是否有可发送内容。 */
export type ComposerState =
  | { readonly kind: "unavailable" }
  | { readonly kind: "idle"; readonly hasContent: boolean }
  | {
      readonly kind: "submitting";
      readonly cancellable: boolean;
      readonly hasContent: boolean;
    }
  | { readonly kind: "responding"; readonly hasContent: boolean };

export interface ComposerActionView {
  readonly editorDisabled: boolean;
  readonly submit?: { readonly disabled: boolean; readonly busy: boolean };
  readonly stop?: { readonly emphasis: "primary" | "secondary" };
}

/** 把编辑内容的有无合入宿主阶段；内容由面板统一从草稿与附件计算一次。 */
export function withComposerContent(phase: ComposerPhase, hasContent: boolean): ComposerState {
  switch (phase.kind) {
    case "unavailable":
      return phase;
    case "idle":
    case "responding":
      return { kind: phase.kind, hasContent };
    case "submitting":
      return { kind: "submitting", cancellable: phase.cancellable, hasContent };
  }
}

/**
 * 计算输入区动作视图。约束：任何时候最多一个主操作实底圆钮；
 * `responding` 且有内容时发送为主操作，停止降级为 ghost 次操作。
 */
export function resolveComposerActions(state: ComposerState): ComposerActionView {
  switch (state.kind) {
    case "unavailable":
      return { editorDisabled: true, submit: { disabled: true, busy: false } };
    case "idle":
      return {
        editorDisabled: false,
        submit: { disabled: !state.hasContent, busy: false },
      };
    case "submitting":
      return state.cancellable
        ? { editorDisabled: false, stop: { emphasis: "primary" } }
        : { editorDisabled: true, submit: { disabled: true, busy: true } };
    case "responding":
      return state.hasContent
        ? {
            editorDisabled: false,
            submit: { disabled: false, busy: false },
            stop: { emphasis: "secondary" },
          }
        : { editorDisabled: false, stop: { emphasis: "primary" } };
  }
}

/**
 * 普通聊天：提交在途时输入框仍可继续写下一句，但只允许一次在途提交；
 * 停止事实来自活动 Turn，而不是已挂上的 assistant 消息。
 */
export function chatComposerPhase(facts: {
  readonly sendPending: boolean;
  readonly activeTurnId?: string | undefined;
}): ComposerPhase {
  if (facts.sendPending) return { kind: "submitting", cancellable: true };
  if (facts.activeTurnId !== undefined) return { kind: "responding" };
  return { kind: "idle" };
}

/**
 * 面试演练/辅助与制作分身：`sendPending` 覆盖等待整轮收尾，不能直接当作
 * 不可取消的 IPC 等待；活动 Turn 已建立后视为回复中，输入保持原语义。
 */
export function interviewComposerPhase(facts: {
  readonly opening: boolean;
  readonly sendPending: boolean;
  readonly activeTurnId?: string | undefined;
}): ComposerPhase {
  if (facts.opening) return { kind: "unavailable" };
  if (facts.activeTurnId !== undefined) return { kind: "responding" };
  if (facts.sendPending) return { kind: "submitting", cancellable: false };
  return { kind: "idle" };
}
