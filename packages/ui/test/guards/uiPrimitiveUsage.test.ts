import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * UI 原语使用守卫：这些结构一旦复制，视觉与键盘行为就会分叉，
 * 但编译器不会报错。这里把“唯一入口”变成可失败的测试。
 */

const sourceRoot = resolve(process.cwd(), "src");

/**
 * 未接入的操作条变体：多份既有 Note 明确决定隔离保留（含表情选择器），
 * 不是死代码。它不参与本次守卫，但也不允许被生效代码引用。
 */
const ISOLATED_VARIANT = "components/panels/message-actions/";

function collectSources(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) files.push(...collectSources(path));
    else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) files.push(path);
  }
  return files;
}

/** 只匹配生效代码：注释里可以讨论 <select>、role 等失效写法。 */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

const liveSources = collectSources(sourceRoot)
  .map((file) => ({
    path: relative(sourceRoot, file).split(sep).join("/"),
    text: stripComments(readFileSync(file, "utf8")),
  }))
  .filter((file) => !file.path.startsWith(ISOLATED_VARIANT));

function owners(pattern: RegExp): string[] {
  return [
    ...new Set(liveSources.filter((file) => pattern.test(file.text)).map((file) => file.path)),
  ].sort();
}

describe("UI primitive usage", () => {
  it("keeps native select out of the DOM UI", () => {
    expect(owners(/<select\b/)).toEqual([]);
  });

  it("renders listboxes only through controls/Listbox", () => {
    expect(owners(/role="listbox"/)).toEqual(["components/controls/Listbox.tsx"]);
  });

  it("renders menus and menu items only through controls/Menu", () => {
    expect(owners(/role="menu"/)).toEqual(["components/controls/Menu.tsx"]);
    expect(owners(/role="menuitem/)).toEqual(["components/controls/Menu.tsx"]);
  });

  it("keeps pointer-down listeners out of components", () => {
    const pointerOwners = owners(/addEventListener\("pointerdown"/);
    expect(pointerOwners.filter((file) => !file.startsWith("hooks/"))).toEqual([]);
    expect(pointerOwners).toContain("hooks/useDismissableOpen.ts");
  });

  it("keeps the unreferenced message-actions variant isolated", () => {
    expect(owners(/from "\.{1,2}\/message-actions/)).toEqual([]);
  });

  it("sizes the window only through the shell measurement hooks", () => {
    // 组件内部读尺寸（Tooltip 定位、滚动跟随、预览适配）是正当用途；
    // 这里锁定的是窗口尺寸与面板宽度的唯一写者。
    expect(owners(/\.fitContent\(/)).toEqual(["hooks/useFitContent.ts"]);
    expect(owners(/setProperty\("--surface-w"/)).toEqual(["hooks/useSurfaceWidth.ts"]);
  });
});
