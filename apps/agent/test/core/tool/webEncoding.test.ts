import { describe, expect, it } from "vitest";
import type { ToolContext } from "../../../src/core/tool";
import { createWebTools } from "../../../src/core/tool/builtin/web/tool";
import type { ToolHandlerFailure } from "../../../src/core/tool/contracts";

function context(): ToolContext {
  return {
    toolCallId: "web-encoding-1",
    signal: new AbortController().signal,
    workspaceRoot: null,
    runId: "run-1",
    sessionId: "session-1",
  };
}

function bodyResponse(bytes: Uint8Array, contentType: string): Response {
  return new Response(bytes, { status: 200, headers: { "content-type": contentType } });
}

/**
 * 本机 Node 是 small-icu：Buffer 不能编码 GBK，但 TextDecoder("gbk") 可用。
 * 用已核对过的 GBK 字节序列构造 fixture，避免给测试引入 iconv 依赖。
 */
function gbkHtml(prefix: string, hanziHex: string, suffix: string): Uint8Array {
  const hanzi = Uint8Array.from(
    hanziHex.match(/../gu)?.map((byte) => Number.parseInt(byte, 16)) ?? [],
  );
  return Buffer.concat([
    Buffer.from(prefix, "ascii"),
    Buffer.from(hanzi),
    Buffer.from(suffix, "ascii"),
  ]);
}

async function fetchText(
  bytes: Uint8Array,
  contentType: string,
): Promise<{ text: string; charset: string; bytes: number }> {
  const { webFetch } = createWebTools({
    fetch: (async () => bodyResponse(bytes, contentType)) as typeof fetch,
  });
  const result = await webFetch.handler({ url: "https://example.com/page" }, context());
  if ("text" in result) return result;
  throw new Error(
    `expected WebFetch output, got ${JSON.stringify(result satisfies ToolHandlerFailure)}`,
  );
}

describe("web fetch response decoding", () => {
  it("honors a non-UTF-8 charset declared in Content-Type", async () => {
    const bytes = gbkHtml("<p>", "d6d0cec4b2e2cad4c4dac8dd", "</p>");
    const result = await fetchText(bytes, "text/html; charset=gb2312");
    expect(result.text).toContain("中文测试内容");
    expect(result.charset).toBe("gb2312");
    expect(result.bytes).toBe(bytes.byteLength);
  });

  it("falls back to the HTML meta charset when HTTP does not declare one", async () => {
    const bytes = gbkHtml(
      '<html><head><meta charset="gb2312"></head><body><p>',
      "d4aad0c5cfa2c9f9c3f7",
      "</p></body></html>",
    );
    const result = await fetchText(bytes, "text/html");
    expect(result.text).toContain("元信息声明");
    expect(result.charset).toBe("gb2312");
  });

  it("decodes a UTF-16 BOM and drops it from the rendered text", async () => {
    const bytes = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from("<p>bom text</p>", "utf16le"),
    ]);
    const result = await fetchText(bytes, "text/html");
    expect(result.text).toContain("bom text");
    expect(result.text).not.toContain("\ufeff");
    expect(result.charset).toBe("utf-16le");
  });

  it("recovers GBK bytes mislabelled as UTF-8 instead of emitting replacement characters", async () => {
    const bytes = gbkHtml("<p>", "b4edb1eab1e0c2eb", "</p>");
    const result = await fetchText(bytes, "text/html; charset=utf-8");
    expect(result.text).toContain("错标编码");
    expect(result.charset).toBe("gbk");
  });

  it("falls back to UTF-8 when the declared charset is unknown", async () => {
    const bytes = Buffer.from("<p>unknown charset</p>", "utf8");
    const result = await fetchText(bytes, "text/html; charset=x-not-a-real-charset");
    expect(result.text).toContain("unknown charset");
    expect(result.charset).toBe("utf-8");
  });

  it("reports raw network bytes instead of the re-encoded text length", async () => {
    const bytes = gbkHtml("<p>", "d6d0cec4", "</p>");
    const result = await fetchText(bytes, "text/html; charset=gb2312");
    expect(result.bytes).toBe(bytes.byteLength);
    expect(result.bytes).toBeGreaterThan(Buffer.byteLength(result.text, "utf8"));
  });
});
