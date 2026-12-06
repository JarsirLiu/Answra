/**
 * 菜单原语：role="menu" 容器 + 菜单项，统一键盘导航与视觉层级。
 *
 * 这里只负责菜单内部的方向键 / Home / End 与打开后的初始焦点。
 * 收起与 Esc 归还焦点由调用方的 useDismissableOpen 负责，避免两份关闭逻辑
 * 各自监听 window 后互相抢状态。
 */
import { type KeyboardEvent, type ReactNode, useEffect, useRef } from "react";

import "./Menu.css";

/** 打开后焦点落在哪一项：首项、末项，或当前选中项（单选菜单）。 */
export type MenuInitialFocus = "first" | "last" | "selected";

export interface MenuProps {
  /** 与触发器 aria-label 对应的菜单名称。 */
  readonly ariaLabel: string;
  readonly children: ReactNode;
  readonly className?: string;
  /** 触发器 aria-controls 指向的 id。 */
  readonly id?: string;
  readonly initialFocus?: MenuInitialFocus;
}

export interface MenuItemProps {
  readonly children: ReactNode;
  readonly icon?: ReactNode;
  readonly onSelect: () => void;
  /** 提供时渲染为 menuitemradio 并输出 aria-checked；省略则是普通 menuitem。 */
  readonly checked?: boolean;
  /** 危险操作用红色文字，不新增第二套菜单结构。 */
  readonly tone?: "default" | "danger";
  /** 尾部装饰，例如单选菜单的勾选图标。 */
  readonly trailing?: ReactNode;
}

const ITEM_SELECTOR = '[role="menuitem"], [role="menuitemradio"]';

function itemsOf(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>(ITEM_SELECTOR));
}

export function Menu({ ariaLabel, children, className, id, initialFocus = "first" }: MenuProps) {
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const items = itemsOf(rootRef.current);
    if (initialFocus === "last") {
      items.at(-1)?.focus();
      return;
    }
    if (initialFocus === "selected") {
      const checked = items.find((item) => item.getAttribute("aria-checked") === "true");
      (checked ?? items[0])?.focus();
      return;
    }
    items[0]?.focus();
  }, [initialFocus]);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    const items = itemsOf(rootRef.current);
    if (items.length === 0) return;

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const current = items.indexOf(document.activeElement as HTMLElement);
      const base = current < 0 ? (step === 1 ? -1 : 0) : current;
      items[(base + step + items.length) % items.length]?.focus();
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      items.at(-1)?.focus();
    }
  }

  return (
    <div
      aria-label={ariaLabel}
      className={className ? `menu ${className}` : "menu"}
      id={id}
      onKeyDown={handleKeyDown}
      ref={rootRef}
      role="menu"
    >
      {children}
    </div>
  );
}

export function MenuItem({
  checked,
  children,
  icon,
  onSelect,
  tone = "default",
  trailing,
}: MenuItemProps) {
  const radio = checked !== undefined;
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: role 由 checked 同步决定，aria-checked 只在 menuitemradio 上输出
    <button
      aria-checked={radio ? checked : undefined}
      className="menu-item"
      data-tone={tone === "danger" ? "danger" : undefined}
      onClick={onSelect}
      role={radio ? "menuitemradio" : "menuitem"}
      type="button"
    >
      {icon}
      <span className="menu-item-label">{children}</span>
      {trailing}
    </button>
  );
}

/** 菜单内的分组线；不参与键盘导航。 */
export function MenuRule() {
  return <hr className="menu-rule" />;
}
