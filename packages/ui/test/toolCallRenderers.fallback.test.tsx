import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ToolCallFallback } from "../src/components/tool-call/ToolCallFallback";
import { expand, toolPart } from "./support/toolCallFixtures";

describe("tool call fallback card", () => {
  it("keeps unknown tools behind a fallback card with formatted input and output", () => {
    const { container } = render(
      <ToolCallFallback part={toolPart("Deploy", { target: "prod" }, { ok: true })} />,
    );

    expect(screen.getByText("工具")).toBeInTheDocument();
    expect(screen.getByText("Deploy")).toBeInTheDocument();

    expand(/工具/);
    const details = [...container.querySelectorAll("pre")]
      .map((element) => element.textContent)
      .join("\n");
    expect(details).toContain('"target": "prod"');
    expect(details).toContain('"ok": true');
  });
});
