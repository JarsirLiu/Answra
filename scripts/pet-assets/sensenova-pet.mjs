#!/usr/bin/env node
/**
 * 桌宠素材生成：调用 SenseNova U1.6 Lite，先出一张「角色基准图」，
 * 再用 /images/edits 以基准图为参考图逐帧改姿态，保证同一只猫不变样。
 *
 * 用法（PowerShell）：
 *   $env:SENSENOVA_API_KEY = "sk-..."
 *   node scripts/pet-assets/sensenova-pet.mjs master
 *   node scripts/pet-assets/sensenova-pet.mjs state idle        # 该状态的全部帧
 *   node scripts/pet-assets/sensenova-pet.mjs state idle 1 --force  # 只重出第 1 帧起的变体
 *   node scripts/pet-assets/sensenova-pet.mjs states            # 全部状态
 *   node scripts/pet-assets/sensenova-pet.mjs states --dry      # 只打印请求体，不花钱
 *
 * 已存在的帧默认跳过，避免把验收过的画面换成另一张；要重出必须显式 --force。
 *
 * 产物：pet-assets/out/raw/pose-<state>-<index>.png + manifest.json
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FRAME_SPECS } from "./frame-specs.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const OUT_DIR = join(ROOT, "pet-assets/out/raw");
const API_BASE = "https://token.sensenova.cn/v1";
const MODEL = "sensenova-u1.6-lite";

/**
 * 生成参数里最要紧的三个开关：
 * - watermark: false —— 不要官方 Logo 水印（公测期免费，显式传避免默认值变化）。
 * - prompt_extend: false —— 关掉提示词自动扩写，否则我们写死的配色/比例会被模型改写。
 * - self_correction: false —— 该开关只修「图里的文字」与整体画质，角色设定图没有文字，白白多花时间。
 */
const BASE_PARAMS = {
  model: MODEL,
  watermark: false,
  prompt_extend: false,
  self_correction: false,
  n: 1,
  response_format: "b64_json",
  output_format: "png",
};

/** 所有请求共用的画风约束：不写这一段，每张图都会变成不同风格的猫。 */
const STYLE = `画风：扁平矢量插画，均匀粗描边（约 3px @ 1024），平涂上色，允许极少量柔和暗部，禁止渐变、禁止发光、禁止纹理、禁止投影、禁止文字、禁止水印、禁止地面阴影。
角色：一只圆润的小猫。身体米白（#FFFFFF~#F4F6F5），轮廓深炭灰（#343A40），超大椭圆眼睛（深炭灰底 + 两点白色高光），三角形小耳朵、内耳灰绿（#3D9177），脖子系灰绿围巾、围巾上一个圆形小铃铛，短粗尾巴。四肢短圆，头身比约 1:1，Q 版。
构图：单一角色，正面朝向镜头，水平居中，角色高度约占画面 65%，底部留白约 10%，四周留足空白。背景为纯品红（#FF00FF）纯色，无渐变、无地面、无道具以外的元素。`;

/** 基准图：只出一次，之后所有帧都以它为参考图。 */
const MASTER_PROMPT = `${STYLE}
姿态：站立静止，双脚承重，尾巴上翘，看向镜头，微微一笑。`;

/** 改姿态时反复强调的锁：不写这些，模型会把脸、围巾和描边粗细一起换掉。 */
const LOCK = `严格保持参考图中这只猫的身份：同一张脸、同样的眼睛画法与高光位置、同样的耳朵与内耳颜色、同样的围巾与铃铛、同样的描边粗细与配色、同样的身体比例、同样的镜头角度与画面占比。
只改变下面指定的那一处。不要新增角色，不要改变背景颜色，不要加文字。`;

const apiKey = process.env.SENSENOVA_API_KEY;
const dry = process.argv.includes("--dry");
const force = process.argv.includes("--force");
const args = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const [mode, target] = args;

async function fileExists(path) {
  try {
    await readFile(path);
    return true;
  } catch {
    return false;
  }
}

async function callApi(path, body) {
  if (dry) {
    // 参考图是几 MB 的 base64，打印时只留长度，避免刷屏。
    const printable = JSON.parse(JSON.stringify(body));
    if (printable.images) {
      printable.images = printable.images.map((image) => ({
        image_url: `<data-url ${String(image.image_url).length} 字符>`,
      }));
    }
    console.log(`[dry] POST ${API_BASE}${path}\n${JSON.stringify(printable, null, 2)}`);
    return null;
  }
  if (!apiKey) throw new Error("缺少 SENSENOVA_API_KEY 环境变量");

  const response = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${path}: ${JSON.stringify(payload)}`);
  }
  const result = payload?.data?.[0];
  const base64 = result?.b64_json ?? result?.url;
  if (!base64) throw new Error(`响应缺少图片: ${JSON.stringify(payload).slice(0, 400)}`);
  return { base64, size: payload.size, usage: payload.usage };
}

async function save(name, base64) {
  const file = join(OUT_DIR, `${name}.png`);
  await mkdir(OUT_DIR, { recursive: true });
  // url 形态（24 小时有效）直接下载，b64_json 形态直接写盘。
  if (base64.startsWith("http")) {
    const response = await fetch(base64);
    await writeFile(file, Buffer.from(await response.arrayBuffer()));
  } else {
    await writeFile(file, Buffer.from(base64, "base64"));
  }
  return file;
}

async function record(entry) {
  const manifestPath = join(OUT_DIR, "manifest.json");
  let manifest = {};
  try {
    manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  } catch {
    manifest = {};
  }
  manifest[entry.name] = entry;
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

async function generateMaster() {
  const body = { ...BASE_PARAMS, prompt: MASTER_PROMPT, size: "2048x2048" };
  const result = await callApi("/images/generations", body);
  if (!result) return;
  const file = await save("master", result.base64);
  await record({
    name: "master",
    kind: "generations",
    prompt: MASTER_PROMPT,
    size: body.size,
    file,
    usage: result.usage,
  });
  console.log(`✓ master → ${file} (${result.size})`);
}

/**
 * 参考图的选择决定了这帧是「微调」还是「重画」：
 * 第 0 帧没有同状态画面可用，只能用角色基准图；之后每一帧都以同状态第 0 帧为参考，
 * 模型只需要在既有画面上改一处，而不是照着基准图的站姿重新摆一个姿势。
 */
async function loadReference(state, index) {
  const base = index === 0 ? "master" : `pose-${state}-0`;
  const path = join(OUT_DIR, `${base}.png`);
  try {
    return { dataUrl: `data:image/png;base64,${(await readFile(path)).toString("base64")}`, base };
  } catch {
    throw new Error(
      index === 0
        ? `缺少基准图 ${path}，先运行：node scripts/pet-assets/sensenova-pet.mjs master`
        : `缺少 ${state} 的第 0 帧 ${path}，先生成 ${state} 的第 0 帧`,
    );
  }
}

/** 帧变体比姿态更严格：它不允许任何「顺手重画」的空间。 */
const FRAME_LOCK = `参考图就是最终画面，只允许改下面指定的那一处，其余部分必须与参考图完全一致：
同样的构图与角色在画面中的位置和大小、同样的头身比例、同样的眼睛与耳朵、同样的围巾与铃铛、同样的道具形状与位置、同样的描边粗细与配色、同样的纯品红背景。
不要重画角色，不要移动角色，不要新增或删除道具，不要加文字。`;

async function generateFrames(state, indices) {
  const spec = FRAME_SPECS[state];
  if (!spec) throw new Error(`未知状态 ${state}，可选：${Object.keys(FRAME_SPECS).join(" / ")}`);

  for (const index of indices) {
    const pose = spec.frames[index];
    if (!pose) throw new Error(`${state} 没有第 ${index} 帧`);
    const name = `pose-${state}-${index}`;
    const file = join(OUT_DIR, `${name}.png`);
    // 已出过的帧默认跳过：重跑一个状态不应该把验收过的画面换成另一张。
    if (!force && (await fileExists(file))) {
      console.log(`· ${name} 已存在，跳过`);
      continue;
    }
    const reference = await loadReference(state, index);
    const body = {
      ...BASE_PARAMS,
      images: [{ image_url: reference.dataUrl }],
      prompt:
        index === 0
          ? `${LOCK}\n画面：${pose}\n${STYLE}`
          : `${FRAME_LOCK}\n唯一的变化：${pose}\n${STYLE}`,
      size: "1024x1024",
    };
    const result = await callApi("/images/edits", body);
    if (!result) continue;
    const saved = await save(name, result.base64);
    await record({
      name,
      kind: "edits",
      state,
      frame: index,
      reference: reference.base,
      prompt: body.prompt,
      size: body.size,
      file: saved,
      usage: result.usage,
    });
    console.log(`✓ ${name} → ${saved}`);
  }
}

async function main() {
  if (!mode) {
    console.log("用法：sensenova-pet.mjs master | state <name> | states [--dry]");
    return;
  }
  if (mode === "master") return generateMaster();
  if (mode === "state") {
    const spec = FRAME_SPECS[target];
    if (!spec) throw new Error(`未知状态 ${target}，可选：${Object.keys(FRAME_SPECS).join(" / ")}`);
    // 第三个参数是起始帧号：只想重出变体时传 `1`，第 0 帧保持验收过的画面不动。
    const from = Number(args[2] ?? 0);
    return generateFrames(
      target,
      spec.frames.map((_, index) => index).filter((index) => index >= from),
    );
  }
  if (mode === "states") {
    for (const [state, spec] of Object.entries(FRAME_SPECS)) {
      await generateFrames(
        state,
        spec.frames.map((_, index) => index),
      );
    }
    return;
  }
  throw new Error(`未知命令 ${mode}`);
}

await main();
