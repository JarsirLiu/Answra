import { ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";
import styles from "./MessageProcess.module.css";
import type { ProcessSummary } from "./processSummary";

interface MessageProcessProps {
  summary: ProcessSummary;
  /** 展开后的完整过程，保持事件顺序。 */
  children: ReactNode;
}

/**
 * 已完成回复的“工作过程”折叠条：默认收起为一行摘要，正文只留最终回复。
 * 只在折叠态挂载（过程里至少有一个工具），运行中由宿主直接展示实时工具行。
 */
export function MessageProcess({ summary, children }: MessageProcessProps) {
  const [open, setOpen] = useState(false);
  const counts = summaryText(summary);

  return (
    <section className={styles.process}>
      <button
        aria-expanded={open}
        aria-label={`工作过程：${counts}，${open ? "收起" : "展开"}`}
        className={styles.header}
        onClick={() => setOpen((value) => !value)}
        type="button"
      >
        <ChevronRight aria-hidden="true" className={styles.chevron} size={12} />
        <span className={styles.label}>工作过程</span>
        <span aria-hidden="true" className={styles.separator} />
        <span className={styles.meta}>
          {summary.steps} 步
          {summary.counts.map(({ category, label, count }) => (
            <span key={category}>
              {" · "}
              {label} {count}
            </span>
          ))}
        </span>
        {summary.failedSteps > 0 ? (
          <span className={styles.failed}>{summary.failedSteps} 步失败</span>
        ) : null}
        {summary.interruptedSteps > 0 ? (
          <span className={styles.interrupted}>{summary.interruptedSteps} 步中断</span>
        ) : null}
      </button>
      {open ? <div className={styles.body}>{children}</div> : null}
    </section>
  );
}

/** 可访问名称里复述完整摘要，避免 `aria-label` 把计数藏掉。 */
function summaryText(summary: ProcessSummary): string {
  return [
    `${summary.steps} 步`,
    ...summary.counts.map(({ label, count }) => `${label} ${count}`),
    ...(summary.failedSteps > 0 ? [`${summary.failedSteps} 步失败`] : []),
    ...(summary.interruptedSteps > 0 ? [`${summary.interruptedSteps} 步中断`] : []),
  ].join(" · ");
}
