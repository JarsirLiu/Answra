/**
 * 自绘 listbox 的尺寸与定位规则：Select 与 ComboBox 共用同一套浮层语言。
 *
 * 菜单最高 5 行：超出在列表内部滚动，不把面板撑长；下方空间不足时向上展开。
 */
export const MENU_GAP = 4;
/** 浮层离视口边缘的最小留白，避免贴边被裁。 */
export const MENU_EDGE = 8;
export const MENU_MAX_HEIGHT = 160;
/** 下方不够 4 行时优先向上展开，避免只露出两三个选项。 */
export const MENU_MIN_OPEN_HEIGHT = 120;

/** 菜单的展开方向与高度上限，由触发器当前位置推导。 */
export interface MenuBox {
  readonly openUp: boolean;
  readonly maxHeight: number;
}

export function menuBoxFor(trigger: HTMLElement | null): MenuBox | null {
  if (trigger === null) return null;
  const rect = trigger.getBoundingClientRect();
  const below = window.innerHeight - rect.bottom - MENU_GAP - MENU_EDGE;
  const above = rect.top - MENU_GAP - MENU_EDGE;
  const openUp = below < MENU_MIN_OPEN_HEIGHT && above > below;
  const space = openUp ? above : below;
  return { openUp, maxHeight: Math.max(0, Math.min(MENU_MAX_HEIGHT, space)) };
}

/** 把当前项滚进菜单可视区：只动菜单自己的 scrollTop，不移动外层页面。 */
export function scrollOptionIntoView(menu: HTMLElement | null, option: HTMLElement | null): void {
  if (menu === null || option === null) return;
  const top = option.offsetTop;
  const bottom = top + option.offsetHeight;
  if (top < menu.scrollTop) menu.scrollTop = top;
  else if (bottom > menu.scrollTop + menu.clientHeight) {
    menu.scrollTop = bottom - menu.clientHeight;
  }
}
