import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PetBubble } from "../src/pet/PetBubble";

describe("PetBubble", () => {
  it("renders inline markdown without exposing raw syntax", () => {
    render(
      <PetBubble text="**完成**：运行 `npm test` 并看 [文档](https://example.com)" tone="reply" />,
    );

    const bubble = document.querySelector(".pet-bubble");
    expect(bubble?.querySelector("strong")?.textContent).toBe("完成");
    expect(bubble?.querySelector(".pet-bubble-code")?.textContent).toBe("npm test");
    expect(bubble?.querySelector(".pet-bubble-link")?.textContent).toBe("文档");
    expect(bubble?.textContent).not.toContain("**");
    expect(bubble?.textContent).not.toContain("https://example.com");
    expect(bubble?.getAttribute("aria-hidden")).toBe("true");
  });

  it("flattens block markdown into one inline span", () => {
    render(<PetBubble text="**标题** • 第一项 · 第二项" tone="error" />);

    const bubble = document.querySelector(".pet-bubble");
    expect(bubble?.getAttribute("data-tone")).toBe("error");
    expect(bubble?.querySelectorAll("p, ul, ol, li, h1, h2, h3")).toHaveLength(0);
  });
});
