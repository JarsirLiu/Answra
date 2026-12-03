import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { parseMcpDocument } from "@answra/shared/schema";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);

/** 内置 skill 与运行时校验器必须同步：skill 里的示例就是用户会复制粘贴的配置。 */
async function readSkill(): Promise<string> {
  const packageRoot = path.dirname(require.resolve("@answra/skills/package.json"));
  return readFile(path.join(packageRoot, "mcp-config", "SKILL.md"), "utf8");
}

describe("mcp-config skill", () => {
  it("only contains JSON examples the config parser accepts", async () => {
    const text = await readSkill();
    const blocks = [...text.matchAll(/```json\n([\s\S]*?)```/g)].map((match) => match[1] ?? "");

    expect(blocks.length).toBeGreaterThanOrEqual(2);
    for (const block of blocks) {
      const parsed = parseMcpDocument(JSON.parse(block));
      expect(parsed.diagnostics).toEqual([]);
      expect(parsed.servers.length).toBeGreaterThan(0);
    }
  });

  it("documents both transports, the env reference rule and the reload boundary", async () => {
    const text = await readSkill();

    expect(text).toContain("stdio");
    expect(text).toContain("http");
    expect(text).toContain("${env:");
    expect(text).toContain("下一条消息");
  });
});
