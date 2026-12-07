import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import png2icons from "png2icons";

/**
 * 品牌图标 = 代码生成。
 *
 * 记号：一个说话气泡形状的小 bot（两只斜眼，暂无笑脸；笑脸留给以后的 bot 中心）。
 * 修改颜色或几何后运行 `pnpm --filter @answra/desktop icons`，会重写 brand/bot.svg
 * 并导出 electron-builder 需要的 icon.png / icon.ico / icon.icns。
 * 不要手改 build/ 下的产物。
 */
const BRAND = {
  bot: "#3D5AFE",
  tile: "#EDF0FF",
  paper: "#FBFBFD",
  tileRadius: 232,
  /**
   * 记号的缩放与落点。气泡原始包围盒是 588×592（中心 512,544），只占画布的 57%，
   * 在任务栏 24px 里会显得太小；放大到约 75% 并让视觉中心对齐画布中心。
   */
  markScale: 1.3,
  markCenter: { x: 512, y: 512 },
  /** 气泡：左上/右上是圆角，左下伸出尾巴。 */
  bubble:
    "M 336 248 H 688 Q 806 248 806 366 V 640 Q 806 758 688 758 H 486 " +
    "L 372 830 Q 354 840 358 816 L 368 758 H 336 Q 218 758 218 640 V 366 Q 218 248 336 248 Z",
  eyes: [
    { x: 424, y: 436, width: 46, height: 112, rotate: 9, cx: 447, cy: 492 },
    { x: 566, y: 436, width: 46, height: 112, rotate: 9, cx: 589, cy: 492 },
  ],
};

const SIZE = 1024;

function buildBrandSvg() {
  const eyes = BRAND.eyes
    .map(
      (eye) =>
        `<rect x="${eye.x}" y="${eye.y}" width="${eye.width}" height="${eye.height}" ` +
        `rx="${eye.width / 2}" transform="rotate(${eye.rotate} ${eye.cx} ${eye.cy})"/>`,
    )
    .join("\n      ");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE} ${SIZE}" width="${SIZE}" height="${SIZE}">
  <title>Answra bot</title>
  <desc>说话气泡形状的小 bot：实色、哑光、两只斜眼。</desc>
  <rect width="${SIZE}" height="${SIZE}" rx="${BRAND.tileRadius}" fill="${BRAND.tile}"/>
  <rect x="1" y="1" width="${SIZE - 2}" height="${SIZE - 2}" rx="${BRAND.tileRadius - 1}"
    fill="none" stroke="#000000" stroke-opacity="0.06" stroke-width="2"/>
  <g transform="translate(${BRAND.markCenter.x} ${BRAND.markCenter.y}) scale(${BRAND.markScale}) translate(-512 -544)">
    <path fill="${BRAND.bot}" d="${BRAND.bubble}"/>
    <g fill="${BRAND.paper}">
      ${eyes}
    </g>
  </g>
</svg>
`;
}

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const brandPath = path.join(desktopRoot, "brand", "bot.svg");
const buildDir = path.join(desktopRoot, "build");

function renderPng(svg, width) {
  return new Resvg(svg, { fitTo: { mode: "width", value: width } }).render().asPng();
}

const svg = buildBrandSvg();
const master = renderPng(svg, SIZE);
const preview = renderPng(svg, 512);

await mkdir(buildDir, { recursive: true });
await writeFile(brandPath, svg);
await writeFile(
  path.join(buildDir, "icon.ico"),
  png2icons.createICO(master, png2icons.BILINEAR, 0, true),
);
await writeFile(
  path.join(buildDir, "icon.icns"),
  png2icons.createICNS(master, png2icons.BILINEAR, 0),
);
await writeFile(path.join(buildDir, "icon.png"), preview);
console.log("[icons] wrote brand/bot.svg, build/icon.ico, build/icon.icns, build/icon.png");
