/** 模型类命令：/model、/provider 与 /effort；只执行，不判断运行状态。 */
import { normalizeReasoningLevel, type ReasoningLevel, reasoningLabel } from "@answra/shared";
import { reasoningStatusLabel } from "../../../model/reasoning";
import type { TuiModelDeps } from "../ports";

const MODEL_NOTICE_KEY = "model";

export function handleProvider(args: readonly string[], deps: TuiModelDeps): void {
  if (args.length > 0) {
    deps.store.notify({
      key: MODEL_NOTICE_KEY,
      text: "/provider 不接受参数。",
      tone: "warning",
    });
    return;
  }
  deps.openPanel("provider");
}

export async function handleModel(args: readonly string[], deps: TuiModelDeps): Promise<void> {
  const [action, ...rest] = args;
  if (action === undefined) {
    deps.openPanel("model");
    return;
  }
  if (action === "add") throw new Error("已改用 /provider 添加厂商与模型。");
  if (rest.length > 0) throw new Error("用法：/model <ID>。");
  const model = await deps.modelSettings.switchChatModel(action);
  const session = deps.getSession();
  if (session !== undefined) {
    session.setModel(model);
  } else {
    await deps.configureSession(model);
  }
  deps.store.setModelLabel(model.chat.model);
  // 档位按模型存：切到新模型后状态行必须按它自己的记录重算。
  deps.store.setReasoningLabel(reasoningStatusLabel(await deps.modelSettings.snapshot()));
  deps.store.notify({
    key: MODEL_NOTICE_KEY,
    text: `已切换模型：${model.chat.model}`,
    tone: "success",
  });
}

/** `/effort`：无参打开面板；带参直接写入，档位候选只来自 `reasoningOptions`。 */
export async function handleEffort(args: readonly string[], deps: TuiModelDeps): Promise<void> {
  if (args.length > 1) throw new Error("用法：/effort [档位|default]。");
  const snapshot = await deps.modelSettings.snapshot();
  if (!snapshot.configured) throw new Error("尚未配置本地模型，请先运行 `answra config set`。");

  const raw = args[0];
  if (raw === undefined) {
    deps.openPanel("effort");
    return;
  }

  const level = parseEffortArgument(raw);
  const model = await deps.modelSettings.setReasoning(level);
  const session = deps.getSession();
  if (session !== undefined) {
    session.setModel(model);
  } else {
    await deps.configureSession(model);
  }
  deps.store.setModelLabel(model.chat.model);
  deps.store.setReasoningLabel(level === undefined ? undefined : reasoningLabel(level));
  deps.store.notify({
    key: MODEL_NOTICE_KEY,
    text:
      level === undefined
        ? "推理强度已恢复为厂商默认（不发送参数）。"
        : `推理强度已设为：${reasoningLabel(level)}（${level}）。`,
    tone: "success",
  });
}

function parseEffortArgument(raw: string): ReasoningLevel | undefined {
  const text = raw.trim().toLowerCase();
  if (text === "default") return undefined;
  const level = normalizeReasoningLevel(text);
  if (level === undefined) throw new Error(`未知推理强度：${raw}。`);
  return level;
}
