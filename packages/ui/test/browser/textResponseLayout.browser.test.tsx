/**
 * L2 排版几何：宽表在固定宽度的会话面板里必须横向滚动，而不是把面板或窗口撑宽。
 *
 * 回归对象是 2026-12-06 的 markdown 表格横向溢出：jsdom 只能读 CSS 文本，
 * 「列被压到按字母断行」这类结论必须由真实排版证明。断言只比较关系，不写绝对像素。
 */
import type { ConversationSnapshot } from "@answra/shared";
import { ActiveChatConversationId } from "@answra/shared";
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { createConversationBridge } from "../support/floatingBarHarness";
import { renderShell, shellElement } from "./harness";

/** 三列长文案：单列受 13em 上限保护，三列合计仍应超过面板宽度。 */
const WIDE_TABLE = [
  "| 字段 | 说明 | 示例 |",
  "| --- | --- | --- |",
  "| identifier | 用来定位一条记录的稳定字段，长度通常超过面板单列上限 | alpha-beta-gamma-delta |",
  "| description | 面向用户的补充说明，允许换行但不允许把列压得过窄 | 一段足够长的示例文本 |",
].join("\n");

function seededConversation(): ConversationSnapshot {
  return {
    conversationId: ActiveChatConversationId,
    lastSeq: 1,
    messages: [
      {
        id: "run-1",
        role: "assistant",
        text: WIDE_TABLE,
        images: [],
        status: "complete",
      },
    ],
  };
}

describe("markdown table layout", () => {
  it("scrolls a wide table instead of widening the panel", async () => {
    await renderShell(createConversationBridge([seededConversation()]));
    fireEvent.click(screen.getByRole("button", { name: "打开对话" }));

    const table = await screen.findByRole("table");
    const scroller = table.parentElement;
    if (!scroller) throw new Error("表格未包在滚动容器里：找不到 table 的父节点");

    const shell = shellElement();

    expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);
    expect(table.getBoundingClientRect().width).toBeGreaterThan(scroller.clientWidth);
    expect(shell.scrollWidth).toBeLessThanOrEqual(shell.clientWidth);
    expect(shell.getBoundingClientRect().width).toBeLessThanOrEqual(window.innerWidth);
  });
});
