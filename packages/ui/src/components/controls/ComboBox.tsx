/**
 * 自由输入 + 候选列表的组合框：用于「模型 ID 可以手写，也可以从端点读取」。
 *
 * 手写始终可用；展开时才读取候选。菜单与 Select 共用 Listbox 与定位规则
 * （5 行上限、内部滚动、贴底向上），焦点留在输入框，活动项用
 * `aria-activedescendant` 标记，方向键 / Enter 不需要把焦点移进列表。
 */
import { ChevronDown } from "lucide-react";
import { type KeyboardEvent, useCallback, useEffect, useId, useRef, useState } from "react";

import { useDismissableOpen } from "../../hooks/useDismissableOpen";
import { IconButton } from "./IconButton";
import { Listbox } from "./Listbox";
import { MENU_MAX_HEIGHT, type MenuBox, menuBoxFor, scrollOptionIntoView } from "./menuPlacement";
import "./ComboBox.css";

export type ComboBoxOptionsState = "idle" | "loading" | "ready";

export interface ComboBoxProps {
  /** 输入框与 listbox 共用的无障碍名称。 */
  readonly ariaLabel: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** 已读取到的候选；用户手写不受它限制。 */
  readonly options: readonly string[];
  /** 每次展开时触发读取；未提供时只展示已有候选。 */
  readonly onRequestOptions?: () => void;
  readonly optionsState?: ComboBoxOptionsState;
  /** 读取失败或端点没有模型时的说明；为空时按「没有可选模型」提示。 */
  readonly optionsNotice?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly inputId?: string;
}

export function ComboBox({
  ariaLabel,
  value,
  onChange,
  options,
  onRequestOptions,
  optionsState = "idle",
  optionsNotice = "",
  placeholder = "",
  disabled = false,
  inputId,
}: ComboBoxProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [menuBox, setMenuBox] = useState<MenuBox | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const listboxId = useId();
  const active = options.length === 0 ? 0 : Math.min(activeIndex, options.length - 1);

  const close = useCallback(() => {
    setOpen(false);
    setMenuBox(null);
  }, []);

  useDismissableOpen(rootRef, open, close, { returnFocusRef: inputRef });

  function openMenu(): void {
    setMenuBox(menuBoxFor(inputRef.current));
    const current = options.indexOf(value);
    setActiveIndex(current < 0 ? 0 : current);
    setOpen(true);
    onRequestOptions?.();
  }

  useEffect(() => {
    if (!open) return;
    scrollOptionIntoView(menuRef.current, optionRefs.current[active] ?? null);
  }, [active, open]);

  function choose(index: number): void {
    const option = options[index];
    if (option === undefined) return;
    onChange(option);
    close();
    inputRef.current?.focus();
  }

  function moveActive(step: 1 | -1): void {
    if (options.length === 0) return;
    setActiveIndex((active + step + options.length) % options.length);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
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
    if (event.key === "Enter" && options.length > 0) {
      event.preventDefault();
      choose(active);
      return;
    }
    if (event.key === "Tab") close();
  }

  return (
    <div className="combo" ref={rootRef}>
      <input
        aria-activedescendant={
          open && options.length > 0 ? `${listboxId}-option-${active}` : undefined
        }
        aria-autocomplete="list"
        aria-controls={open ? listboxId : undefined}
        aria-expanded={open}
        aria-label={ariaLabel}
        autoComplete="off"
        className="combo-input"
        disabled={disabled}
        id={inputId}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        ref={inputRef}
        role="combobox"
        spellCheck={false}
        value={value}
      />
      <IconButton
        aria-expanded={open}
        className="combo-toggle"
        disabled={disabled}
        icon={ChevronDown}
        label={`选择${ariaLabel}`}
        onClick={() => (open ? close() : openMenu())}
        size="xs"
        variant="quiet"
      />
      {open && (
        <Listbox
          activeIndex={active}
          ariaLabel={ariaLabel}
          emptyContent={
            <div className="listbox-empty" role="status">
              {emptyTextOf(optionsState, optionsNotice)}
            </div>
          }
          id={listboxId}
          maxHeight={menuBox?.maxHeight ?? MENU_MAX_HEIGHT}
          menuRef={menuRef}
          onChoose={choose}
          openUp={menuBox?.openUp === true}
          optionRefs={optionRefs}
          options={options.map((model) => ({ value: model, label: model }))}
          selectedValue={value}
        />
      )}
    </div>
  );
}

function emptyTextOf(state: ComboBoxOptionsState, notice: string): string {
  if (state === "loading") return "正在读取模型列表…";
  if (notice !== "") return notice;
  return state === "ready" ? "端点没有返回模型。" : "展开以读取模型列表。";
}
