#!/usr/bin/node
/**
 * Design-token guard for @answra/ui.
 *
 * Scans component CSS for values that bypass the token layer:
 * - literal colors (#hex, rgb(), hsl())
 * - direct raw-token references (--*-tint / --*-base)
 * - Tailwind opacity modifiers on surface utilities (bg-panel/80)
 * - the brand mint token used as a foreground (text, icon, border color)
 * - spacing literals (gap / padding / margin) that skip --space-*
 * - control size literals (font-size / height / min-height) in controls
 *
 * tokens.css is the only allowed color source. The unreferenced
 * panels/message-actions variant is explicitly isolated until it is connected;
 * its private palette must be folded into semantic tokens before that changes.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const ROOT = path.resolve(import.meta.dirname, "../..");
const UI_SRC = path.join(ROOT, "packages", "ui", "src");
const TOKENS_CSS = path.join(UI_SRC, "styles", "tokens.css");
const ISOLATED_VARIANT = path.join(
  UI_SRC,
  "components",
  "panels",
  "message-actions",
  "MessageActions.module.css",
);

const COLOR_LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/gi;
const RAW_TOKEN = /var\(--[a-z0-9-]+-(?:tint|base)\b/gi;
const SURFACE_ALPHA = /\b(?:bg|border|text|ring|outline|shadow)-(?:glass|panel|paper)\/\d+/g;
/** 控件尺寸必须走 --control-* / --space-* / --font-*，不能回到 px 字面量。 */
const CONTROL_SIZE_LITERAL = /\b(?:font-size|height|min-height)\s*:\s*[^;{}]*\b\d+(?:\.\d+)?px\b/gi;
/**
 * 间距必须来自 --space-*。存量例外用行内注释标注类别，类别是封闭集合：
 * 守卫只认这五个值，写别的理由等于没写。
 *
 * - chip：紧凑控件与行内元素的内边距（角标、提示、代码块头）；
 * - border：扣除 1px 描边后与外沿栅格对齐（7 = 8 - 1，9 = 10 - 1）；
 * - optical：两档之间的光学值，改到最近档会明显变挤或变散；
 * - content：markdown 等内容的排版节奏，属于内容尺度而非界面栅格；
 * - geometry：固定占位与避让尺寸，不是间距。
 */
const SPACING_LITERAL =
  /^[ \t]*(?:gap|row-gap|column-gap|padding|padding-[a-z-]+|margin|margin-[a-z-]+)[ \t]*:[^;{}]*?\b\d+(?:\.\d+)?px\b/;
const SPACING_EXEMPT = /\/\*\s*space-exempt:\s*([a-z-]+)\s*\*\//;
const SPACING_EXEMPT_TAGS = new Set(["chip", "border", "optical", "content", "geometry"]);
/**
 * 品牌薄荷只允许做面（实底、进度、开关、滑杆、选中填充），不得用作文字、图标或
 * 描边前景色；文字用 `--mint-text`，描边用 `--mint-line`。
 *
 * 只匹配完整的前景色属性名：`background-color` / `accent-color` 是面，必须放行；
 * `border` 简写算描边；`(?<![\w-])` 阻止从 `background-color` 里截出 `color`。
 */
const ACCENT_FOREGROUND =
  /(?<![\w-])(?:border(?:-(?:top|right|bottom|left))?(?:-color)?|color|fill|stroke)\s*:\s*[^;{}]*var\(--mint\)/gi;

const CONTROL_SIZE_ROOTS = [
  path.join(UI_SRC, "components", "controls"),
  path.join(UI_SRC, "components", "floating-bar"),
];

const errors = [];

function walk(directory, extensions) {
  for (const entry of readdirSync(directory)) {
    const full = path.join(directory, entry);
    if (statSync(full).isDirectory()) {
      walk(full, extensions);
    } else if (extensions.some((extension) => entry.endsWith(extension))) {
      checkFile(full);
    }
  }
}

function stripCssComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "");
}

function isUnder(file, root) {
  const relative = path.relative(root, file);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function locate(text, pattern) {
  const matches = [...text.matchAll(pattern)];
  return matches.map((match) => {
    const before = text.slice(0, match.index);
    const line = before.split(/\r?\n/).length;
    return `${line}: ${match[0]}`;
  });
}

function checkSpacing(relative, source) {
  const hits = [];
  const badTags = [];
  source.split(/\r?\n/).forEach((line, index) => {
    if (!SPACING_LITERAL.test(line)) return;
    const exempt = line.match(SPACING_EXEMPT);
    if (exempt) {
      if (!SPACING_EXEMPT_TAGS.has(exempt[1])) {
        badTags.push(`${index + 1}: ${exempt[1]}`);
      }
      return;
    }
    hits.push(`${index + 1}: ${line.trim()}`);
  });

  if (hits.length > 0) {
    errors.push(
      `${relative}: 间距必须使用 --space-* 令牌；确需例外时标注 space-exempt 类别\n  ${hits.join("\n  ")}`,
    );
  }
  if (badTags.length > 0) {
    errors.push(
      `${relative}: space-exempt 只接受 ${[...SPACING_EXEMPT_TAGS].join(" / ")}\n  ${badTags.join("\n  ")}`,
    );
  }
}

function checkFile(file) {
  const relative = path.relative(ROOT, file).replaceAll("\\", "/");
  const source = readFileSync(file, "utf8");

  if (file.endsWith(".css")) {
    if (file === TOKENS_CSS) return;
    if (file === ISOLATED_VARIANT) return;

    const css = stripCssComments(source);
    const colorHits = locate(css, COLOR_LITERAL);
    const rawHits = locate(css, RAW_TOKEN);
    if (colorHits.length > 0) {
      errors.push(`${relative}: 组件 CSS 不得出现颜色字面量\n  ${colorHits.join("\n  ")}`);
    }
    if (rawHits.length > 0) {
      errors.push(`${relative}: 组件 CSS 不得直接引用原始令牌\n  ${rawHits.join("\n  ")}`);
    }

    const sizeGuarded = CONTROL_SIZE_ROOTS.some((root) => isUnder(file, root));
    if (sizeGuarded) {
      const sizeHits = locate(css, CONTROL_SIZE_LITERAL);
      if (sizeHits.length > 0) {
        errors.push(
          `${relative}: 控件 CSS 不得出现尺寸字面量，请改用 --control-* / --space-* / --font-*\n  ${sizeHits.join("\n  ")}`,
        );
      }
    }

    checkSpacing(relative, source);

    const accentHits = locate(css, ACCENT_FOREGROUND);
    if (accentHits.length > 0) {
      errors.push(
        `${relative}: 薄荷绿只能做实底/填充，不得用作文字、图标或描边前景色（文字用 --mint-text，描边用 --mint-line）\n  ${accentHits.join("\n  ")}`,
      );
    }
    return;
  }

  const alphaHits = locate(source, SURFACE_ALPHA);
  if (alphaHits.length > 0) {
    errors.push(`${relative}: 表面令牌不得用 Tailwind /xx 二次 alpha\n  ${alphaHits.join("\n  ")}`);
  }
}

walk(UI_SRC, [".css", ".ts", ".tsx"]);

if (errors.length > 0) {
  console.error(`✗ 设计令牌检查失败（${errors.length} 项）：\n\n${errors.join("\n\n")}`);
  process.exit(1);
}

console.log("✓ 设计令牌检查通过：组件 CSS 只消费语义令牌。");
