import type { ComputerModifier } from "@answra/shared/schema";

/**
 * Windows 键名白名单与 SendInput 键盘事件规格（纯函数，可在任意平台单测）。
 * 只接受明确键名，不做任意 VK 数字透传；文本使用 KEYEVENTF_UNICODE，避免输入法/布局差异。
 */
export const KEYEVENTF_EXTENDEDKEY = 0x0001;
export const KEYEVENTF_KEYUP = 0x0002;
export const KEYEVENTF_UNICODE = 0x0004;

export interface WindowsKeyEventSpec {
  readonly vk: number;
  readonly scanCode: number;
  readonly flags: number;
}

interface VirtualKeyDefinition {
  readonly vk: number;
  readonly extended?: boolean;
  readonly modifier?: boolean;
}

const VIRTUAL_KEYS: Record<string, VirtualKeyDefinition> = {
  ctrl: { vk: 0x11, modifier: true },
  control: { vk: 0x11, modifier: true },
  shift: { vk: 0x10, modifier: true },
  alt: { vk: 0x12, modifier: true },
  win: { vk: 0x5b, modifier: true },
  meta: { vk: 0x5b, modifier: true },
  cmd: { vk: 0x5b, modifier: true },
  command: { vk: 0x5b, modifier: true },
  enter: { vk: 0x0d },
  return: { vk: 0x0d },
  esc: { vk: 0x1b },
  escape: { vk: 0x1b },
  tab: { vk: 0x09 },
  space: { vk: 0x20 },
  backspace: { vk: 0x08 },
  back: { vk: 0x08 },
  delete: { vk: 0x2e, extended: true },
  del: { vk: 0x2e, extended: true },
  insert: { vk: 0x2d, extended: true },
  ins: { vk: 0x2d, extended: true },
  home: { vk: 0x24, extended: true },
  end: { vk: 0x23, extended: true },
  pageup: { vk: 0x21, extended: true },
  pgup: { vk: 0x21, extended: true },
  pagedown: { vk: 0x22, extended: true },
  pgdn: { vk: 0x22, extended: true },
  up: { vk: 0x26, extended: true },
  down: { vk: 0x28, extended: true },
  left: { vk: 0x25, extended: true },
  right: { vk: 0x27, extended: true },
  capslock: { vk: 0x14 },
  capital: { vk: 0x14 },
  printscreen: { vk: 0x2c, extended: true },
  prtsc: { vk: 0x2c, extended: true },
  pause: { vk: 0x13 },
  numlock: { vk: 0x90, extended: true },
  scrolllock: { vk: 0x91 },
  plus: { vk: 0xbb },
  equals: { vk: 0xbb },
  minus: { vk: 0xbd },
  comma: { vk: 0xbc },
  period: { vk: 0xbe },
  slash: { vk: 0xbf },
  backslash: { vk: 0xdc },
  semicolon: { vk: 0xba },
  quote: { vk: 0xde },
  "`": { vk: 0xc0 },
  "[": { vk: 0xdb },
  "]": { vk: 0xdd },
  "\\": { vk: 0xdc },
  ";": { vk: 0xba },
  "'": { vk: 0xde },
  ",": { vk: 0xbc },
  ".": { vk: 0xbe },
  "/": { vk: 0xbf },
  "-": { vk: 0xbd },
  "=": { vk: 0xbb },
};

for (let code = 0; code < 26; code += 1) {
  VIRTUAL_KEYS[String.fromCharCode(97 + code)] = { vk: 0x41 + code };
}
for (let digit = 0; digit <= 9; digit += 1) {
  VIRTUAL_KEYS[String(digit)] = { vk: 0x30 + digit };
}
for (let index = 1; index <= 24; index += 1) {
  VIRTUAL_KEYS[`f${index}`] = { vk: 0x6f + index };
}

export function resolveVirtualKey(token: string): VirtualKeyDefinition {
  const normalized = token.trim().toLowerCase();
  const definition = VIRTUAL_KEYS[normalized];
  if (definition === undefined) throw new Error(`不支持的按键名：${token}`);
  return definition;
}

/** 修饰键按固定优先级排在前面，普通键保持原顺序；释放时严格逆序，避免组合键中途漏键。 */
export function buildKeyChordEvents(keys: readonly string[]): WindowsKeyEventSpec[] {
  if (keys.length === 0) throw new Error("按键组合不能为空");
  const resolved = keys.map((key) => resolveVirtualKey(key));
  const modifiers = resolved
    .filter((key) => key.modifier === true)
    .sort((left, right) => modifierRank(left) - modifierRank(right));
  const others = resolved.filter((key) => key.modifier !== true);
  const ordered = [...modifiers, ...others];
  const events: WindowsKeyEventSpec[] = [];
  for (const key of ordered) events.push(keyEvent(key, true));
  for (const key of [...ordered].reverse()) events.push(keyEvent(key, false));
  return events;
}

/** 修饰键在按住事件中的固定顺序，与组合键修饰键排序一致。 */
const MODIFIER_HOLD_ORDER: readonly ComputerModifier[] = ["ctrl", "alt", "shift", "win"];

export interface ModifierHoldEvents {
  readonly down: readonly WindowsKeyEventSpec[];
  readonly up: readonly WindowsKeyEventSpec[];
}

/**
 * 纯函数：为滚轮等需要“按住修饰键再发其他输入”的动作生成修饰键 down/up 事件。
 * 去重、按固定顺序按下、严格逆序释放；未传或空数组时返回空事件。
 */
export function buildModifierHoldEvents(
  modifiers: readonly ComputerModifier[] | undefined,
): ModifierHoldEvents {
  if (modifiers === undefined || modifiers.length === 0) return { down: [], up: [] };
  const unique = new Set(modifiers);
  const ordered = MODIFIER_HOLD_ORDER.filter((modifier) => unique.has(modifier));
  if (ordered.length !== unique.size) throw new Error("不支持的修饰键");
  const down = ordered.map((modifier) => keyEvent(resolveVirtualKey(modifier), true));
  const up = [...down].reverse().map((spec) => ({ ...spec, flags: spec.flags | KEYEVENTF_KEYUP }));
  return { down, up };
}

function modifierRank(key: VirtualKeyDefinition): number {
  if (key.vk === 0x11) return 0;
  if (key.vk === 0x12) return 1;
  if (key.vk === 0x10) return 2;
  return 3;
}

function keyEvent(key: VirtualKeyDefinition, down: boolean): WindowsKeyEventSpec {
  const flags = (key.extended === true ? KEYEVENTF_EXTENDEDKEY : 0) | (down ? 0 : KEYEVENTF_KEYUP);
  return { vk: key.vk, scanCode: 0, flags };
}

/**
 * 把文本拆成可分批发送的最小输入单元：每个普通字符（含完整代理对）或换行一个单元；
 * 每个单元内部保持 down/up 顺序，跨单元之间由平台层节流。
 */
export function buildTextInputUnits(text: string): WindowsKeyEventSpec[][] {
  if (text.length === 0) throw new Error("文本不能为空");
  const units: WindowsKeyEventSpec[][] = [];
  for (let index = 0; index < text.length; index += 1) {
    const codeUnit = text.charCodeAt(index);
    if (codeUnit === 0x0a) {
      units.push([
        { vk: 0x0d, scanCode: 0, flags: 0 },
        { vk: 0x0d, scanCode: 0, flags: KEYEVENTF_KEYUP },
      ]);
      continue;
    }
    if (codeUnit === 0x0d) {
      if (text.charCodeAt(index + 1) === 0x0a) continue;
      units.push([
        { vk: 0x0d, scanCode: 0, flags: 0 },
        { vk: 0x0d, scanCode: 0, flags: KEYEVENTF_KEYUP },
      ]);
      continue;
    }
    const unit: WindowsKeyEventSpec[] = [
      { vk: 0, scanCode: codeUnit, flags: KEYEVENTF_UNICODE },
      { vk: 0, scanCode: codeUnit, flags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP },
    ];
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff && index + 1 < text.length) {
      const low = text.charCodeAt(index + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        unit.push(
          { vk: 0, scanCode: low, flags: KEYEVENTF_UNICODE },
          { vk: 0, scanCode: low, flags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP },
        );
        index += 1;
      }
    }
    units.push(unit);
  }
  return units;
}

/** 逐 UTF-16 code unit 发送 Unicode 文本；换行转为回车键，保留代理对原始 code unit。 */
export function buildTextEvents(text: string): WindowsKeyEventSpec[] {
  const events: WindowsKeyEventSpec[] = [];
  for (const unit of buildTextInputUnits(text)) events.push(...unit);
  return events;
}
