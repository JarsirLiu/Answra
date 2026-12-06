import type { RefObject } from "react";
import type { Mode, ModeDefinition } from "../../model";
import { ICON, ICON_SM, ICON_STROKE } from "../../tokens";
import { Menu, MenuItem } from "../controls/Menu";
import { CheckGlyph, ChevronDownGlyph } from "../icons";
import "./ModePicker.css";

interface ModePickerProps {
  modes: readonly ModeDefinition[];
  mode: Mode;
  /** 菜单开关状态由根级表面协调器持有。 */
  open: boolean;
  onToggle: () => void;
  /** Esc 收起菜单时把焦点还给这个触发器。 */
  triggerRef?: RefObject<HTMLButtonElement | null>;
}

/** 第一段：工作模式选择器（菜单由导航浮层层级锚定渲染）。 */
export function ModePicker({ modes, mode, open, onToggle, triggerRef }: ModePickerProps) {
  const active = modes.find((item) => item.id === mode) ?? modes[0];
  if (!active) return null;
  const ActiveIcon = active.icon;

  return (
    <button
      aria-expanded={open}
      aria-haspopup="menu"
      className="mode-picker-trigger"
      onClick={onToggle}
      ref={triggerRef}
      type="button"
    >
      <ActiveIcon aria-hidden="true" size={ICON} strokeWidth={ICON_STROKE} />
      <span>{active.label}</span>
      <ChevronDownGlyph className="mode-picker-chevron" />
    </button>
  );
}

/** 模式菜单列表；外壳、间距与选中态由 controls/Menu 提供，这里只管锚定。 */
export function ModeMenu({
  modes,
  mode,
  onModeChange,
}: {
  modes: readonly ModeDefinition[];
  mode: Mode;
  onModeChange: (mode: Mode) => void;
}) {
  return (
    <Menu ariaLabel="工作模式" className="mode-menu" initialFocus="selected">
      {modes.map((item) => {
        const Icon = item.icon;
        const checked = mode === item.id;
        return (
          <MenuItem
            checked={checked}
            icon={<Icon aria-hidden="true" size={ICON_SM} strokeWidth={ICON_STROKE} />}
            key={item.id}
            onSelect={() => onModeChange(item.id)}
            trailing={checked ? <CheckGlyph className="mode-menu-check" /> : undefined}
          >
            {item.label}
          </MenuItem>
        );
      })}
    </Menu>
  );
}
