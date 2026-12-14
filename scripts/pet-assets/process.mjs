#!/usr/bin/env node
/**
 * 把 SenseNova 出的品红底原图处理成可直接上屏的桌宠帧：
 * 键色抠除 → 去溢色 → 按不透明包围盒裁切 → 缩放到统一画框 → 底部中心锚点对齐。
 *
 * 用法：node scripts/pet-assets/process.mjs
 * 输入：pet-assets/out/raw/pose-<state>-<i>.png
 * 输出：packages/ui/src/pet/frames/<state>-<i>.png（256×256 RGBA）
 *       packages/ui/src/pet/frames/index.ts（帧表 + 播放节奏，生成物，勿手改）
 *       pet-assets/out/frames/ 与 frames-review.html（本地审图用）
 */
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FRAME_SPECS } from "./frame-specs.mjs";
import { decodePng, encodePng } from "./png.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const RAW_DIR = join(ROOT, "pet-assets/out/raw");
const FRAME_DIR = join(ROOT, "packages/ui/src/pet/frames");
const REVIEW_DIR = join(ROOT, "pet-assets/out/frames");
const CONFIG_PATH = join(ROOT, "scripts/pet-assets/frames.config.json");

const FRAME_SIZE = 256;
const PADDING = 10;

/** 品红键：k = min(r,b) - g。品红 k≈255，米白 / 墨色 / 灰绿都 k<0，阈值很安全。 */
const KEY_SOLID = 56;
const KEY_CLEAR = 10;

/**
 * 帧间缩放比允许的偏差。超过它就不是「动了一下」，而是模型把角色重画成了另一个大小；
 * 这种帧播放时会周期性胀缩，直接丢弃比留下更难看得多。
 */
const FRAME_SCALE_TOLERANCE = 0.06;

/** 与 `PET_STATES` 同序；生成的帧表按这个顺序输出。 */
const STATE_ORDER = [
  "offline",
  "idle",
  "listening",
  "thinking",
  "working",
  "replying",
  "waiting",
  "done",
  "error",
  "speaking",
];

/** 键色抠除 + 去溢色，原地修改 RGBA。 */
function keyOutMagenta(data) {
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const key = Math.min(r, b) - g;

    if (key >= KEY_SOLID) {
      data[i + 3] = 0;
      continue;
    }
    if (key > KEY_CLEAR) {
      const alpha = Math.round((255 * (KEY_SOLID - key)) / (KEY_SOLID - KEY_CLEAR));
      data[i + 3] = Math.min(data[i + 3], alpha);
    }
    // 去溢色：边缘混进来的品红会让 r/b 高于 g，把这部分压回 g 附近。
    const spill = Math.min(r, b) - g;
    if (spill > 0) {
      data[i] = Math.max(0, r - spill);
      data[i + 2] = Math.max(0, b - spill);
    }
  }
}

/** 不透明像素的包围盒。阈值 16 忽略几乎透明的边缘噪点。 */
function opaqueBounds(data, width, height) {
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] <= 16) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < 0) throw new Error("抠完之后整张图都是透明的");
  return { left, top, right: right + 1, bottom: bottom + 1 };
}

/**
 * 分离式盒式重采样（先横后纵，带小数权重）。
 * 在预乘 alpha 上做平均，避免透明边缘出现黑边或白边。
 */
function resizeCrop(src, srcWidth, bounds, dstWidth, dstHeight) {
  const { left, top, right, bottom } = bounds;
  const cropWidth = right - left;
  const cropHeight = bottom - top;

  const premul = new Float32Array(cropWidth * cropHeight * 4);
  for (let y = 0; y < cropHeight; y += 1) {
    for (let x = 0; x < cropWidth; x += 1) {
      const s = ((top + y) * srcWidth + left + x) * 4;
      const d = (y * cropWidth + x) * 4;
      const alpha = src[s + 3] / 255;
      premul[d] = src[s] * alpha;
      premul[d + 1] = src[s + 1] * alpha;
      premul[d + 2] = src[s + 2] * alpha;
      premul[d + 3] = src[s + 3];
    }
  }

  const horizontal = new Float32Array(dstWidth * cropHeight * 4);
  const scaleX = cropWidth / dstWidth;
  for (let y = 0; y < cropHeight; y += 1) {
    for (let x = 0; x < dstWidth; x += 1) {
      const start = x * scaleX;
      const end = start + scaleX;
      const from = Math.floor(start);
      const to = Math.min(cropWidth, Math.ceil(end));
      let weightSum = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sx = from; sx < to; sx += 1) {
        const weight = Math.min(end, sx + 1) - Math.max(start, sx);
        if (weight <= 0) continue;
        const s = (y * cropWidth + sx) * 4;
        r += premul[s] * weight;
        g += premul[s + 1] * weight;
        b += premul[s + 2] * weight;
        a += premul[s + 3] * weight;
        weightSum += weight;
      }
      const d = (y * dstWidth + x) * 4;
      horizontal[d] = r / weightSum;
      horizontal[d + 1] = g / weightSum;
      horizontal[d + 2] = b / weightSum;
      horizontal[d + 3] = a / weightSum;
    }
  }

  const out = new Uint8Array(dstWidth * dstHeight * 4);
  const scaleY = cropHeight / dstHeight;
  for (let y = 0; y < dstHeight; y += 1) {
    const start = y * scaleY;
    const end = start + scaleY;
    const from = Math.floor(start);
    const to = Math.min(cropHeight, Math.ceil(end));
    for (let x = 0; x < dstWidth; x += 1) {
      let weightSum = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = from; sy < to; sy += 1) {
        const weight = Math.min(end, sy + 1) - Math.max(start, sy);
        if (weight <= 0) continue;
        const s = (sy * dstWidth + x) * 4;
        r += horizontal[s] * weight;
        g += horizontal[s + 1] * weight;
        b += horizontal[s + 2] * weight;
        a += horizontal[s + 3] * weight;
        weightSum += weight;
      }
      const d = (y * dstWidth + x) * 4;
      const alpha = a / weightSum;
      const unpremultiply = alpha > 0 ? 255 / alpha : 0;
      out[d] = Math.min(255, Math.round((r / weightSum) * unpremultiply));
      out[d + 1] = Math.min(255, Math.round((g / weightSum) * unpremultiply));
      out[d + 2] = Math.min(255, Math.round((b / weightSum) * unpremultiply));
      out[d + 3] = Math.round(alpha);
    }
  }

  return out;
}

/**
 * 每状态的手工校正：模型给的画面占比不可能天然一致，
 * 这里用 scale 补头身大小，offsetX/Y 补构图偏左偏右。
 */
async function loadConfig() {
  try {
    return JSON.parse(await readFile(CONFIG_PATH, "utf8"));
  } catch {
    return {};
  }
}

/**
 * 同一状态的所有帧共用第 0 帧算出的缩放比。
 * 逐帧各自归一化会让「星星变大」这类变化把整只猫一起缩放，播放时成心跳式脉动。
 */
function buildFrame(source, bounds, fit, tune) {
  const offsetX = tune.offsetX ?? 0;
  const offsetY = tune.offsetY ?? 0;
  const cropWidth = bounds.right - bounds.left;
  const cropHeight = bounds.bottom - bounds.top;
  const drawWidth = Math.max(1, Math.round(cropWidth * fit));
  const drawHeight = Math.max(1, Math.round(cropHeight * fit));

  const sprite = resizeCrop(source.data, source.width, bounds, drawWidth, drawHeight);

  const frame = new Uint8Array(FRAME_SIZE * FRAME_SIZE * 4);
  const originX = Math.round((FRAME_SIZE - drawWidth) / 2) + offsetX;
  const originY = FRAME_SIZE - PADDING - drawHeight + offsetY;
  for (let y = 0; y < drawHeight; y += 1) {
    const ty = originY + y;
    if (ty < 0 || ty >= FRAME_SIZE) continue;
    for (let x = 0; x < drawWidth; x += 1) {
      const tx = originX + x;
      if (tx < 0 || tx >= FRAME_SIZE) continue;
      frame.set(
        sprite.subarray((y * drawWidth + x) * 4, (y * drawWidth + x) * 4 + 4),
        (ty * FRAME_SIZE + tx) * 4,
      );
    }
  }
  return { frame, drawWidth, drawHeight };
}

async function existingFrameCount(state) {
  const names = new Set(await readdir(RAW_DIR));
  let count = 0;
  while (names.has(`pose-${state}-${count}.png`)) count += 1;
  return count;
}

function buildFrameManifest(processed) {
  const lines = [
    "// 由 scripts/pet-assets/process.mjs 生成，请勿手改。",
    'import type { PetState } from "@answra/shared";',
  ];

  const imports = [];
  for (const state of STATE_ORDER) {
    processed[state].forEach((_index, slot) => {
      imports.push([`${state}-${slot}.png`, `${state}${slot}`]);
    });
  }
  imports.sort((a, b) => a[0].localeCompare(b[0]));
  for (const [file, identifier] of imports) {
    lines.push(`import ${identifier} from "./${file}?url";`);
  }

  lines.push(
    "",
    "export interface PetFrameSet {",
    "  /** 每帧显示时长（毫秒），与 `frames` 一一对应。 */",
    "  readonly durations: readonly number[];",
    "  readonly frames: readonly string[];",
    "}",
    "",
    "export const PET_FRAMES: Record<PetState, PetFrameSet> = {",
  );
  for (const state of STATE_ORDER) {
    const frames = processed[state].map((_, slot) => `${state}${slot}`);
    const durations = processed[state].map((index) => FRAME_SPECS[state].durations[index]);
    lines.push(
      `  ${state}: { durations: [${durations.join(", ")}], frames: [${frames.join(", ")}] },`,
    );
  }
  lines.push("};", "");
  return lines.join("\n");
}

function buildReviewHtml(processed) {
  const cards = STATE_ORDER.map((state) => {
    const images = processed[state]
      .map((index, slot) => {
        const sizes = ["s128", "s96", "s48"]
          .map((cls) => `<img class="${cls}" src="./frames/${state}-${slot}.png" alt="" />`)
          .join("");
        return `<div class="strip"><span class="idx">${slot} ← 源 ${index}</span>
        <div class="stage"><img src="./frames/${state}-${slot}.png" alt="${state} ${slot}" /></div>
        <div class="sizes">${sizes}</div></div>`;
      })
      .join("");
    return `<div class="card"><h2>${state} · ${processed[state].length} 帧</h2><div class="frames">${images}</div></div>`;
  }).join("");

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8" /><title>桌宠帧 · 抠图后</title>
<style>
  body { margin:0; padding:20px; font-family:"Segoe UI",system-ui,sans-serif; background:#eef2f4; color:#343a40; }
  h1 { margin:0 0 14px; font-size:15px; }
  .grid { display:grid; grid-template-columns:1fr; gap:12px; }
  .card { background:#fff; border:1px solid #dfe4e6; border-radius:10px; padding:8px; }
  h2 { margin:0 0 6px; font-size:12px; }
  .frames { display:flex; gap:10px; }
  .strip { flex:1; max-width:320px; }
  .idx { font-size:10px; color:#8a9399; }
  .stage { aspect-ratio:1; border-radius:6px; display:grid; place-items:center;
    background: conic-gradient(from 90deg at 50% 50%, #e4e9eb 25%, #f4f7f8 0 50%, #e4e9eb 0 75%, #f4f7f8 0);
    background-size:16px 16px; }
  .stage img { width:72%; }
  .sizes { display:flex; align-items:flex-end; gap:6px; margin-top:6px; }
  .sizes img { display:block; }
  .s128 { width:128px; } .s96 { width:96px; } .s48 { width:48px; }
</style></head><body>
<h1>抠图 + 归一化后的 256×256 帧（棋盘格为透明区）</h1>
<div class="grid">${cards}</div></body></html>`;
}

async function main() {
  const config = await loadConfig();
  await mkdir(FRAME_DIR, { recursive: true });
  await mkdir(REVIEW_DIR, { recursive: true });

  // frames/ 是纯生成目录：先清掉上一轮的产物，避免改名后残留旧帧。
  for (const name of await readdir(FRAME_DIR)) {
    if (name.endsWith(".png") || name === "index.ts") await rm(join(FRAME_DIR, name));
  }

  const processed = {};
  const report = [];
  for (const state of STATE_ORDER) {
    const count = await existingFrameCount(state);
    if (count === 0) {
      throw new Error(
        `缺少 ${state} 的帧：先运行 node scripts/pet-assets/sensenova-pet.mjs state ${state}`,
      );
    }
    const tune = config[state] ?? {};
    const box = FRAME_SIZE - PADDING * 2;

    // 逐帧量包围盒并算出「每帧各自装进画框」的缩放比。
    // 再拿第 0 帧的比值当基准：偏离超过阈值的帧说明模型把整只猫重画成了另一个大小，
    // 这种帧留在序列里会变成周期性胀缩，比少一帧动画难看得多，所以直接丢掉。
    const candidates = [];
    for (let index = 0; index < count; index += 1) {
      const source = decodePng(await readFile(join(RAW_DIR, `pose-${state}-${index}.png`)));
      keyOutMagenta(source.data);
      const bounds = opaqueBounds(source.data, source.width, source.height);
      const width = bounds.right - bounds.left;
      const height = bounds.bottom - bounds.top;
      candidates.push({
        index,
        source,
        bounds,
        fit: Math.min(box / width, box / height) * (tune.scale ?? 1),
      });
    }

    const base = candidates[0].fit;
    const kept = candidates.filter(
      (frame) => Math.abs(frame.fit / base - 1) <= FRAME_SCALE_TOLERANCE,
    );
    for (const frame of candidates) {
      if (kept.includes(frame)) continue;
      console.log(
        `! ${state} 第 ${frame.index} 帧缩放比偏离 ${((frame.fit / base - 1) * 100).toFixed(0)}%，已丢弃（重新出这一帧或确认后降低阈值）`,
      );
    }

    for (const [slot, frame] of kept.entries()) {
      const { frame: pixels } = buildFrame(frame.source, frame.bounds, frame.fit, tune);
      const png = encodePng(FRAME_SIZE, FRAME_SIZE, pixels);
      await writeFile(join(FRAME_DIR, `${state}-${slot}.png`), png);
      await writeFile(join(REVIEW_DIR, `${state}-${slot}.png`), png);
    }

    processed[state] = kept.map((frame) => frame.index);
    report.push({
      state,
      frames: `${kept.length}/${count}`,
      durations: kept.map((frame) => FRAME_SPECS[state].durations[frame.index]).join("/"),
      dropped: candidates.length - kept.length,
    });
  }

  await writeFile(join(FRAME_DIR, "index.ts"), buildFrameManifest(processed));
  await writeFile(join(ROOT, "pet-assets/out/frames-review.html"), buildReviewHtml(processed));
  console.table(report);
  console.log(
    `✓ ${Object.values(processed).reduce((sum, frames) => sum + frames.length, 0)} 帧 → packages/ui/src/pet/frames/`,
  );
}

await main();
