/**
 * 设置表单里的统一选择器：触发器 + 产品自绘 listbox。
 *
 * 原生 <select> 的展开层由 Chromium/OS 绘制，不消费 --panel / --hover / --field-strong，
 * 会和同一张面板里的供应商菜单分叉。这里把两者收敛成同一原语：
 * 触发器负责当前值，菜单负责选项与选中态，打开后键盘焦点进入 listbox。
 *
 * 菜单必须留在 `.select` 内部：它靠 `font: inherit` 跟随表单字号，
 * portal 到 body 会丢掉这层继承，控件文字会突然变大一圈。
 */
import { ChevronDown } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { useDismissableOpen } from "../../hooks/useDismissableOpen";
import "./Select.css";

/** 菜单与触发器之间的间距，与 --space-1 同档。 */
const MENU_GAP = 4;
/** 浮层离视口边缘的最小留白，避免贴边被裁。 */
const MENU_EDGE = 8;
/** 菜单最高 5 行：超出在列表内部滚动，不再把面板撑长，也不占掉半屏。 */
const MENU_MAX_HEIGHT = 160;
/** 下方不够 4 行时优先向上展开，避免只露出两三个选项。 */
const MENU_MIN_OPEN_HEIGHT = 120;

/** 菜单的展开方向与高度上限，由触发器当前位置推导。 */
interface MenuBox {
  readonly openUp: boolean;
  readonly maxHeight: number;
}

export interface SelectOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly icon?: ReactNode;
}

export interface SelectProps<T extends string> {
  /** 触发器和 listbox 共用的无障碍名称。 */
  readonly ariaLabel: string;
  readonly className?: string;
  readonly disabled?: boolean;
  readonly onChange: (value: T) => void;
  readonly options: readonly SelectOption<T>[];
  /** 当前值不在 options 中时显示的文本。 */
  readonly placeholder?: string;
  readonly value: T;
}

export function Select<T extends string>({
  ariaLabel,
  className,
  disabled = false,
  onChange,
  options,
  placeholder = "",
  value,
}: SelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [menuBox, setMenuBox] = useState<MenuBox | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const listboxId = useId();
  const selectedIndex = options.findIndex((option) => option.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const close = useCallback(() => {
    setOpen(false);
    setMenuBox(null);
  }, []);

  useDismissableOpen(rootRef, open, close, { returnFocusRef: triggerRef });

  /**
   * 只算展开方向与高度上限，菜单仍绝对定位在 `.select` 里跟随触发器。
   *
   * 菜单不能随选项数长高：超出上限后在菜单内部滚动；下方空间不够时向上展开，
   * 避免列表顶到面板底部被裁掉。
   */
  function measureMenu(): MenuBox | null {
    const trigger = triggerRef.current;
    if (trigger === null) return null;
    const rect = trigger.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - MENU_GAP - MENU_EDGE;
    const above = rect.top - MENU_GAP - MENU_EDGE;
    const openUp = below < MENU_MIN_OPEN_HEIGHT && above > below;
    const space = openUp ? above : below;
    return { openUp, maxHeight: Math.max(0, Math.min(MENU_MAX_HEIGHT, space)) };
  }

  useEffect(() => {
    if (!open) return;
    // 先把焦点交给当前项：方向键与读屏都落在 listbox 内，而不是停在触发器上。
    // preventScroll 阻止聚焦顺带滚动外层容器；需要可见时由下面的代码只滚菜单自己。
    const option = optionRefs.current[activeIndex];
    if (option === undefined || option === null) return;
    option.focus({ preventScroll: true });
    const menu = menuRef.current;
    if (menu === null) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < menu.scrollTop) menu.scrollTop = top;
    else if (bottom > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = bottom - menu.clientHeight;
    }
  }, [activeIndex, open]);

  function openMenu(): void {
    if (options.length === 0) return;
    setMenuBox(measureMenu());
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  }

  function choose(index: number): void {
    const option = options[index];
    if (option === undefined) return;
    onChange(option.value);
    setOpen(false);
    setMenuBox(null);
    triggerRef.current?.focus();
  }

  function moveActive(step: 1 | -1): void {
    if (options.length === 0) return;
    setActiveIndex((activeIndex + step + options.length) % options.length);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>): void {
    if (!open) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        openMenu();
      }
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      setActiveIndex(0);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      setActiveIndex(options.length - 1);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      choose(activeIndex);
      return;
    }
    if (event.key === "Tab") close();
  }

  return (
    <div className={`select${className ? ` ${className}` : ""}`} ref={rootRef}>
      <button
        aria-controls={open ? listboxId : undefined}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        className="select-trigger"
        disabled={disabled}
        onClick={() => (open ? close() : openMenu())}
        onKeyDown={handleKeyDown}
        ref={triggerRef}
        type="button"
      >
        {selected?.icon}
        <span className="select-trigger-label">{selected?.label ?? placeholder}</span>
        <ChevronDown aria-hidden="true" className="select-chevron" size={14} />
      </button>
      {open && (
        <div
          aria-label={ariaLabel}
          className={`select-menu${menuBox?.openUp === true ? " is-up" : ""}`}
          id={listboxId}
          ref={menuRef}
          role="listbox"
          style={{ maxHeight: menuBox?.maxHeight ?? MENU_MAX_HEIGHT }}
        >
          {options.map((option, index) => (
            <button
              aria-selected={option.value === value}
              className={`select-option${index === activeIndex ? " is-active" : ""}`}
              id={`${listboxId}-option-${index}`}
              key={option.value}
              onClick={() => choose(index)}
              onKeyDown={handleKeyDown}
              ref={(node) => {
                optionRefs.current[index] = node;
              }}
              role="option"
              tabIndex={-1}
              type="button"
            >
              {option.icon}
              <span>{option.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
