import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clearPendingImages, takePendingImages } from "../../../src/core/attachment/pendingImages";
import { probeImage } from "../../../src/core/image/probe";
import { decodeImage, encodeJpeg, freeImage } from "../../../src/core/image/transform";
import type { ToolContext } from "../../../src/core/tool";
import { formatReadOutput, type ReadImageOutput } from "../../../src/core/tool/builtin/read/output";
import { executeRead } from "../../../src/core/tool/builtin/read/tool";
import { gifBytes, pngBytes, withJpegOrientation } from "../image/fixtures";

const SESSION = "session-read-image";

function context(workspaceRoot: string): ToolContext {
  return {
    toolCallId: "tool-call-image",
    signal: new AbortController().signal,
    workspaceRoot,
    runId: "run-image",
    sessionId: SESSION,
  };
}

describe("Read tool image branch", () => {
  const roots: string[] = [];

  const createRoot = async (): Promise<string> => {
    // Windows CI 的 TEMP 可能是 8.3 短路径；工具目标会 realpath 成长路径，
    // 夹具不先 realpath 会让展示路径算不出相对路径。
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "answra-read-image-")));
    roots.push(root);
    return root;
  };

  afterEach(async () => {
    clearPendingImages(SESSION);
    await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
  });

  it("returns image metadata and queues the bytes for the next request", async () => {
    const root = await createRoot();
    const bytes = pngBytes({ width: 320, height: 200 });
    await fs.writeFile(path.join(root, "chart.png"), bytes);

    const output = (await executeRead(context(root), {
      file_path: "chart.png",
    })) as ReadImageOutput;

    expect(output).toMatchObject({
      type: "image",
      filePath: "chart.png",
      mediaType: "image/png",
      sourceWidth: 320,
      sourceHeight: 200,
      width: 320,
      height: 200,
      sourceBytes: bytes.byteLength,
      encodedBytes: bytes.byteLength,
      animated: false,
    });
    const batch = takePendingImages(SESSION);
    expect(batch.images).toHaveLength(1);
    expect(batch.images[0]).toMatchObject({
      source: "read",
      mediaType: "image/png",
      path: "chart.png",
    });
    const queued = Buffer.from(batch.images[0]?.base64 ?? "", "base64");
    expect(probeImage(queued)).toMatchObject({ width: 320, height: 200 });
    expect(formatReadOutput(output)).toContain("已读取图片 chart.png");
  });

  it("scales a whole image down to the model edge limit", async () => {
    const root = await createRoot();
    await fs.writeFile(path.join(root, "wide.png"), pngBytes({ width: 2_100, height: 100 }));

    const output = (await executeRead(context(root), { file_path: "wide.png" })) as ReadImageOutput;

    expect(output).toMatchObject({
      type: "image",
      sourceWidth: 2_100,
      sourceHeight: 100,
      width: 2_000,
      height: 95,
    });
    const batch = takePendingImages(SESSION);
    const queued = Buffer.from(batch.images[0]?.base64 ?? "", "base64");
    expect(probeImage(queued)).toMatchObject({ width: 2_000, height: 95 });
  });

  it("orients an EXIF-rotated JPEG instead of passing it through", async () => {
    const root = await createRoot();
    const source = await decodeImage(pngBytes({ width: 1_600, height: 1_000 }));
    const jpeg = withJpegOrientation(encodeJpeg(source, 90), 6);
    freeImage(source);
    await fs.writeFile(path.join(root, "phone.jpg"), jpeg);

    const output = (await executeRead(context(root), {
      file_path: "phone.jpg",
    })) as ReadImageOutput;

    // orientation 6 把 1600×1000 摆成 1000×1600；元数据与字节必须都是摆正后的结果。
    expect(output).toMatchObject({
      type: "image",
      mediaType: "image/jpeg",
      sourceWidth: 1_000,
      sourceHeight: 1_600,
      width: 1_000,
      height: 1_600,
    });
    const batch = takePendingImages(SESSION);
    const queued = Buffer.from(batch.images[0]?.base64 ?? "", "base64");
    expect(probeImage(queued)).toMatchObject({ width: 1_000, height: 1_600 });
  });

  it("applies region coordinates in the display space of an EXIF-rotated JPEG", async () => {
    const root = await createRoot();
    const source = await decodeImage(pngBytes({ width: 1_600, height: 1_000 }));
    const jpeg = withJpegOrientation(encodeJpeg(source, 90), 6);
    freeImage(source);
    await fs.writeFile(path.join(root, "phone.jpg"), jpeg);

    const output = (await executeRead(context(root), {
      file_path: "phone.jpg",
      region: [0, 0, 100, 100],
      pad: 0,
    })) as ReadImageOutput;

    // 竖拍后显示尺寸是 1000×1600，region 按显示坐标解释，裁完再放大到 1024。
    expect(output).toMatchObject({
      sourceWidth: 1_000,
      sourceHeight: 1_600,
      region: { x: 0, y: 0, width: 100, height: 100 },
      width: 1_024,
      height: 1_024,
    });
  });

  it("crops the requested region, enlarges it for legibility and reports both sizes", async () => {
    const root = await createRoot();
    await fs.writeFile(path.join(root, "screen.png"), pngBytes({ width: 2_000, height: 1_000 }));

    const output = (await executeRead(context(root), {
      file_path: "screen.png",
      region: [500, 200, 900, 600],
      pad: 0,
    })) as ReadImageOutput;

    expect(output).toMatchObject({
      type: "image",
      sourceWidth: 2_000,
      sourceHeight: 1_000,
      width: 1_024,
      height: 1_024,
      region: { x: 500, y: 200, width: 400, height: 400 },
    });
    expect(formatReadOutput(output)).toContain("区域 500,200,900,600 → 1024×1024");
    const batch = takePendingImages(SESSION);
    const queued = Buffer.from(batch.images[0]?.base64 ?? "", "base64");
    expect(probeImage(queued)).toMatchObject({ width: 1_024, height: 1_024 });
  });

  it("applies the default pad before cropping", async () => {
    const root = await createRoot();
    await fs.writeFile(path.join(root, "small.png"), pngBytes({ width: 400, height: 300 }));

    const output = (await executeRead(context(root), {
      file_path: "small.png",
      region: [100, 100, 200, 200],
    })) as ReadImageOutput;

    expect(output.region).toEqual({ x: 80, y: 80, width: 140, height: 140 });
    // 源图最长边只有 400，放大不会超过原始像素范围。
    expect(output).toMatchObject({ width: 400, height: 400 });
  });

  it("passes an animated image through without re-encoding", async () => {
    const root = await createRoot();
    const bytes = gifBytes({ width: 32, height: 32, frames: 2 });
    await fs.writeFile(path.join(root, "anim.gif"), bytes);

    const output = (await executeRead(context(root), {
      file_path: "anim.gif",
    })) as ReadImageOutput;

    expect(output).toMatchObject({ type: "image", mediaType: "image/gif", animated: true });
    const batch = takePendingImages(SESSION);
    expect(Buffer.from(batch.images[0]?.base64 ?? "", "base64")).toEqual(Buffer.from(bytes));
  });

  it("rejects region on an animated image", async () => {
    const root = await createRoot();
    await fs.writeFile(path.join(root, "anim.gif"), gifBytes({ width: 32, height: 32, frames: 2 }));

    await expect(
      executeRead(context(root), { file_path: "anim.gif", region: [0, 0, 16, 16] }),
    ).rejects.toThrow("动图不支持 region");
  });

  it("rejects text with region and images with offset/limit", async () => {
    const root = await createRoot();
    await fs.writeFile(path.join(root, "a.txt"), "a\nb\nc", "utf8");
    await fs.writeFile(path.join(root, "shot.png"), pngBytes({ width: 40, height: 40 }));

    await expect(
      executeRead(context(root), { file_path: "a.txt", region: [0, 0, 10, 10] }),
    ).rejects.toThrow("region/pad 只用于图片");
    await expect(executeRead(context(root), { file_path: "shot.png", offset: 1 })).rejects.toThrow(
      "offset/limit 只用于文本",
    );
    await expect(executeRead(context(root), { file_path: "shot.png", pad: 10 })).rejects.toThrow(
      "pad 只能和 region 一起使用",
    );
  });

  it("rejects an empty region after clamping", async () => {
    const root = await createRoot();
    await fs.writeFile(path.join(root, "tiny.png"), pngBytes({ width: 100, height: 100 }));

    await expect(
      executeRead(context(root), { file_path: "tiny.png", region: [500, 500, 600, 600], pad: 0 }),
    ).rejects.toMatchObject({
      code: "invalid-input",
      message: expect.stringContaining("裁剪区域为空"),
    });
  });

  it("rejects images whose header declares too many pixels before decoding", async () => {
    const root = await createRoot();
    const bytes = pngBytes({ width: 10, height: 10 });
    const view = new DataView(bytes.buffer);
    view.setUint32(16, 10_000);
    view.setUint32(20, 6_000);
    await fs.writeFile(path.join(root, "bomb.png"), bytes);

    await expect(executeRead(context(root), { file_path: "bomb.png" })).rejects.toThrow("像素");
  });

  it("rejects a source file above the 20 MB read limit", async () => {
    const root = await createRoot();
    const file = path.join(root, "huge.png");
    await fs.writeFile(file, pngBytes({ width: 10, height: 10 }));
    await fs.truncate(file, 20 * 1024 * 1024 + 1);

    await expect(executeRead(context(root), { file_path: "huge.png" })).rejects.toThrow(
      "超过单张读取上限",
    );
  });

  it("keeps unsupported binary formats on the binary error path", async () => {
    const root = await createRoot();
    await fs.writeFile(path.join(root, "icon.bmp"), Buffer.from([0x42, 0x4d, 0, 0, 0, 0]));

    await expect(executeRead(context(root), { file_path: "icon.bmp" })).rejects.toThrow("PNG");
  });
});
