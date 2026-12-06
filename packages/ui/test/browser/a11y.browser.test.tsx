/**
 * 可访问性夹具：对三个稳定外壳状态做 axe-core 扫描。
 *
 * 这是 L4 的唯一职责——角色、名称、ARIA 关系这类可机检规则。对比度不在范围内
 * （透明层上没有可判定的背景，理由见 `a11y.ts`），也不替代实机验收。
 * 对应 docs/notes/implemented/testing/2026-12-06-ui-a11y-axe-layer.md。
 */
import { fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { describeResults, scanShell } from "./a11y";
import { installLayoutBridge, openSettingsPanel, renderShell } from "./harness";

beforeEach(() => {
  installLayoutBridge();
});

/**
 * 一次断言两层：先看有没有违规，再看引擎能不能判定。
 * `incomplete` 必须单独失败——否则规则退化成「无法判定」时这门禁会静默放行。
 */
async function expectCleanScan(): Promise<void> {
  const report = await scanShell();

  expect(describeResults(report.violations)).toEqual([]);
  expect(describeResults(report.incomplete)).toEqual([]);
}

describe("shell accessibility", () => {
  it("flags a planted violation, so a clean scan is evidence", async () => {
    const image = document.createElement("img");
    document.body.append(image);
    try {
      const ids = (await scanShell()).violations.map((violation) => violation.id);
      expect(ids).toContain("image-alt");
    } finally {
      image.remove();
    }
  });

  it("has no WCAG A/AA violations while collapsed", async () => {
    await renderShell();
    await expectCleanScan();
  });

  it("has no WCAG A/AA violations with the settings panel open", async () => {
    await renderShell();
    await openSettingsPanel();
    await expectCleanScan();
  });

  it("has no WCAG A/AA violations with the mode menu open", async () => {
    await renderShell();
    await openSettingsPanel();
    fireEvent.click(screen.getByRole("button", { name: "对话" }));
    await screen.findByRole("menu", { name: "工作模式" });
    await expectCleanScan();
  });
});
