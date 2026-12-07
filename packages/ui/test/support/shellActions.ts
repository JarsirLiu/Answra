/**
 * 浮条外壳的 DOM 动作：需要先切到某个模式再点按钮的入口。
 * 只做点击编排，不持有帧或快照状态。
 */
import { fireEvent, screen } from "@testing-library/react";

export function clickAnswerScreenshot() {
  if (!screen.queryByRole("button", { name: "截图提问" })) {
    fireEvent.click(screen.getByRole("button", { name: /^(对话|答题|面试)$/ }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "答题" }));
  }
  fireEvent.click(screen.getByRole("button", { name: "截图提问" }));
}
