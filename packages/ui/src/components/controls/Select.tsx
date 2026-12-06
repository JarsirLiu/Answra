/**
 * 设置表单里的统一选择器：触发器 + 产品自绘 listbox。
 *
 * 原生 <select> 的展开层由 Chromium/OS 绘制，不消费 --panel / --hover / --field-strong，
 * 会和同一张面板里的供应商菜单分叉。这里把两者收敛成同一原语：
 * 触发器负责当前值，菜单负责选项与选中态，打开后键盘焦点进入 listbox。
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

import { type DismissReason, useDismissableOpen } from "../../hooks/useDismissableOpen";
import "./Select.css";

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
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const listboxId = useId();
  const selectedIndex = options.findIndex((option) => option.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const close = useCallback((reason: DismissReason) => {
    setOpen(false);
    if (reason === "escape") triggerRef.current?.focus();
  }, []);

  useDismissableOpen(rootRef, open, close);

  useEffect(() => {
    if (!open) return;
    // 打开后把键盘焦点交给当前项：方向键与读屏都落在 listbox 内，而不是停在触发器上。
    optionRefs.current[activeIndex]?.focus();
  }, [open, activeIndex]);

  function openMenu(): void {
    if (options.length === 0) return;
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  }

  function choose(index: number): void {
    const option = options[index];
    if (option === undefined) return;
    onChange(option.value);
    setOpen(false);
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
    if (event.key === "Tab") setOpen(false);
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
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={handleKeyDown}
        ref={triggerRef}
        type="button"
      >
        {selected?.icon}
        <span className="select-trigger-label">{selected?.label ?? placeholder}</span>
        <ChevronDown aria-hidden="true" className="select-chevron" size={14} />
      </button>
      {open && (
        <div aria-label={ariaLabel} className="select-menu" id={listboxId} role="listbox">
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
