/**
 * 产品自绘的下拉候选表面：Select 与 ComboBox 共用的 listbox 结构与样式。
 *
 * 菜单必须留在控件内部：它靠 `font: inherit` 跟随表单字号，portal 到 body
 * 会丢掉这层继承，控件文字会突然变大一圈。高度上限由调用方按可用空间收口。
 */
import type { KeyboardEvent, ReactNode, RefObject } from "react";

import "./Listbox.css";

export interface ListboxOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly icon?: ReactNode;
}

export interface ListboxProps<T extends string = string> {
  readonly ariaLabel: string;
  readonly id: string;
  readonly activeIndex: number;
  readonly maxHeight: number;
  readonly openUp: boolean;
  readonly options: readonly ListboxOption<T>[];
  readonly selectedValue: string;
  readonly onChoose: (index: number) => void;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
  readonly menuRef?: RefObject<HTMLDivElement | null>;
  readonly optionRefs?: { current: Array<HTMLButtonElement | null> };
  /** 没有候选时显示的说明（加载中、读取失败或端点没有模型）。 */
  readonly emptyContent?: ReactNode;
}

export function Listbox<T extends string = string>({
  ariaLabel,
  id,
  activeIndex,
  maxHeight,
  openUp,
  options,
  selectedValue,
  onChoose,
  onKeyDown,
  menuRef,
  optionRefs,
  emptyContent,
}: ListboxProps<T>) {
  return (
    <div
      aria-label={ariaLabel}
      className={`listbox-menu${openUp ? " is-up" : ""}`}
      id={id}
      ref={menuRef}
      role="listbox"
      style={{ maxHeight }}
    >
      {options.length === 0
        ? emptyContent
        : options.map((option, index) => (
            <button
              aria-selected={option.value === selectedValue}
              className={`listbox-option${index === activeIndex ? " is-active" : ""}`}
              id={`${id}-option-${index}`}
              key={option.value}
              onClick={() => onChoose(index)}
              onKeyDown={onKeyDown}
              ref={(node) => {
                if (optionRefs !== undefined) optionRefs.current[index] = node;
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
  );
}
