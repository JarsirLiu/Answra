import { describe, expect, it } from "vitest";
import {
  buildKeyChordEvents,
  buildModifierHoldEvents,
  buildTextEvents,
  buildTextInputUnits,
  KEYEVENTF_EXTENDEDKEY,
  KEYEVENTF_KEYUP,
  KEYEVENTF_UNICODE,
  resolveVirtualKey,
} from "../../src/main/computer/platform/windows/keyMap";

describe("Windows key map", () => {
  it("resolves whitelisted key names case-insensitively and rejects unknown tokens", () => {
    expect(resolveVirtualKey("Ctrl").vk).toBe(0x11);
    expect(resolveVirtualKey("ENTER").vk).toBe(0x0d);
    expect(resolveVirtualKey("f12").vk).toBe(0x7b);
    expect(resolveVirtualKey("A").vk).toBe(0x41);
    expect(resolveVirtualKey("7").vk).toBe(0x37);
    expect(() => resolveVirtualKey("ctrl;rm")).toThrow("不支持的按键名");
    expect(() => resolveVirtualKey("")).toThrow("不支持的按键名");
  });

  it("orders modifiers first and releases in strict reverse order", () => {
    const events = buildKeyChordEvents(["c", "shift", "ctrl"]);
    expect(events.map((event) => event.vk)).toEqual([0x11, 0x10, 0x43, 0x43, 0x10, 0x11]);
    expect(events.map((event) => event.flags)).toEqual([
      0,
      0,
      0,
      KEYEVENTF_KEYUP,
      KEYEVENTF_KEYUP,
      KEYEVENTF_KEYUP,
    ]);
  });

  it("marks extended navigation keys and rejects empty chords", () => {
    const events = buildKeyChordEvents(["delete"]);
    expect(events).toEqual([
      { vk: 0x2e, scanCode: 0, flags: KEYEVENTF_EXTENDEDKEY },
      { vk: 0x2e, scanCode: 0, flags: KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP },
    ]);
    expect(() => buildKeyChordEvents([])).toThrow("按键组合不能为空");
  });

  it("builds modifier hold events in canonical order and releases in reverse", () => {
    expect(buildModifierHoldEvents(undefined)).toEqual({ down: [], up: [] });
    expect(buildModifierHoldEvents([])).toEqual({ down: [], up: [] });
    const hold = buildModifierHoldEvents(["win", "shift", "ctrl", "ctrl"]);
    expect(hold.down.map((event) => event.vk)).toEqual([0x11, 0x10, 0x5b]);
    expect(hold.down.every((event) => event.flags === 0)).toBe(true);
    expect(hold.up.map((event) => event.vk)).toEqual([0x5b, 0x10, 0x11]);
    expect(hold.up.every((event) => event.flags === KEYEVENTF_KEYUP)).toBe(true);
    expect(() => buildModifierHoldEvents(["meta" as never])).toThrow("不支持的修饰键");
  });

  it("sends Unicode code units including surrogate pairs and converts newlines to enter", () => {
    expect(buildTextEvents("A")).toEqual([
      { vk: 0, scanCode: 0x41, flags: KEYEVENTF_UNICODE },
      { vk: 0, scanCode: 0x41, flags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP },
    ]);

    const events = buildTextEvents("中😀");
    expect(events.map((event) => event.scanCode)).toEqual([
      0x4e2d, 0x4e2d, 0xd83d, 0xd83d, 0xde00, 0xde00,
    ]);
    expect(events.every((event) => (event.flags & KEYEVENTF_UNICODE) !== 0)).toBe(true);

    const newline = buildTextEvents("a\r\nb\nc");
    const enterEvents = newline.filter((event) => event.scanCode === 0 && event.vk === 0x0d);
    expect(enterEvents).toHaveLength(4);
    expect(enterEvents.map((event) => event.flags)).toEqual([
      0,
      KEYEVENTF_KEYUP,
      0,
      KEYEVENTF_KEYUP,
    ]);
    expect(() => buildTextEvents("")).toThrow("文本不能为空");
  });

  it("groups text into per-character units with surrogate pairs kept together", () => {
    const units = buildTextInputUnits("a😀\r\n中");
    expect(units.map((unit) => unit.length)).toEqual([2, 4, 2, 2]);
    expect(units[1]?.map((event) => event.scanCode)).toEqual([0xd83d, 0xd83d, 0xde00, 0xde00]);
    expect(buildTextEvents("a😀\r\n中")).toEqual(units.flat());
  });
});
