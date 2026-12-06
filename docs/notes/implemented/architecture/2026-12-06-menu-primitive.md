# Note：菜单控件各自实现，结构与键盘行为分叉

状态：已实施

## 问题

悬浮条「工作模式」与消息操作「更多」是两个真实在用的菜单，但它们没有共用结构：

- 模式菜单用 `role="menu"` + `mode-menu-item`，消息操作菜单用另一套 `role="menu"` + CSS module 的 `.item`。
- 两者的间距、行高、字号、圆角、选中态各写一遍：模式菜单 28px/11px，消息操作菜单 26px/12px。
- 消息操作菜单没有方向键导航，也没有打开后的初始焦点；两个菜单的 Esc 收起与焦点归还逻辑分属不同组件。
- ARIA 角色散落在业务组件里，新增菜单只能靠复制现有写法。

上一轮虽然把“点击外部 / Esc”收敛到 `useDismissableOpen`，但菜单本身仍没有原语，样式与键盘行为会继续分叉。

## 涉及范围

- 代码/模块：
  - `packages/ui/src/components/controls/Menu.tsx`、`Menu.css`：新增菜单原语。
  - `packages/ui/src/components/floating-bar/ModePicker.tsx`、`ModePicker.css`：模式菜单改用原语，只保留锚定。
  - `packages/ui/src/components/floating-bar/FloatingBar.tsx`：传入模式触发器 ref。
  - `packages/ui/src/components/chat/MessageActions.tsx`、`MessageActions.module.css`：「更多」菜单改用原语，只保留业务动作与定位。
  - `packages/ui/src/hooks/useDismissableOpen.ts`：Esc 收起时归还焦点。
  - `packages/ui/src/components/controls/Select.tsx`：复用归还焦点参数。
  - `packages/ui/test/controlsContract.test.tsx`、新增 `uiPrimitiveUsage.test.ts`。
- UI/进程/协议/持久化表面：只改菜单渲染与键盘交互；不改菜单项数据、业务动作、会话状态、IPC 或持久化。
- 不涉及目录重排与领域分层，那属于后续独立变更。
- 未修改根 `AGENTS.md`；规则由守卫测试固定。

## 根因

1. `@answra/ui` 已有 `SurfaceButton`、`IconButton`、`Select` 等原语，但菜单没有对应原语，于是每个业务菜单都自己声明 `role`、菜单项样式和关闭监听。
2. 关闭逻辑虽然收口到 `useDismissableOpen`，但该 hook 只负责“关”，不负责“Esc 后焦点回到哪”，调用方只能各自补。
3. 没有静态守卫阻止新的菜单结构出现，因此“下一次新增菜单继续复制”没有任何失败信号。

## 修复

- 新增 `Menu`：`role="menu"` 容器，统一外壳令牌（`--panel`、`--glass-line`、`--shadow-pop`、`--menu-item-h`、`--hover`、`--field-strong`）与方向键循环、Home/End。
- 新增 `MenuItem`：默认 `menuitem`；传入 `checked` 时自动切换为 `menuitemradio` 并输出 `aria-checked`，业务组件不再直接写 ARIA 角色。支持图标、危险色与尾部勾选。
- 新增 `MenuRule`：统一分组线，不参与键盘导航。
- `Menu` 支持 `initialFocus`：首项、末项或当前选中项；模式菜单打开后落在当前模式，消息操作菜单落在第一项。
- `useDismissableOpen` 增加可选 `returnFocusRef`：Esc 收起时把焦点还给触发器，点击外部不抢焦点；`Select`、消息操作条、模式菜单共用。
- 两个菜单只保留各自的定位、宽度与入场动画；删除重复的菜单项样式和 ARIA 角色声明。
- 新增守卫测试 `uiPrimitiveUsage.test.ts`：原生 `<select>` 清零；`role="listbox"` 只允许 `controls/Select.tsx`；`role="menu"` / `menuitem` 只允许 `controls/Menu.tsx`；`pointerdown` 监听不得出现在 `components/`；未接入的 `panels/message-actions/` 不得被生效代码引用。

## 决定

- 菜单打开状态仍由调用方持有：模式菜单归表面协调器，消息操作菜单归组件本地；`Menu` 不引入第二份 open 状态。
- 菜单继续绝对定位在触发点附近，不引入 portal 或全局浮层协调器，与 `Select` 的锚定方式一致。
- `MenuItem` 不暴露 `role` 参数，避免业务组件重新掌握 ARIA 细节。
- `panels/message-actions/` 继续隔离：多份既有 Note 已确认它带有表情选择器等额外能力，删除风险高于收益；守卫测试显式排除它，同时禁止生效代码引用。
- 菜单的选中态只表达“当前项”，不承担业务状态色；危险操作只换前景色。

## 模块边界

- `components/controls/Menu.tsx`：只负责菜单容器、菜单项与键盘导航；不读业务数据、不持有打开状态、不监听 window。
- `hooks/useDismissableOpen.ts`：唯一的弹层关闭与 Esc 焦点归还策略；不感知菜单项内容。
- `components/floating-bar/`、`components/chat/`：只组合原语并保留业务动作与锚定；不得重新声明 menu 角色或菜单项样式。
- `test/uiPrimitiveUsage.test.ts`：唯一的结构守卫；新增豁免必须写明原因并同步 Note。

## 曾考虑的替代方案

- **把菜单并入 `Select`：** 舍弃。`listbox` 是值选择语义，`menu` 是命令语义，键盘模型和读屏播报不同；合并会让两个场景都变模糊。
- **只抽一份菜单 CSS，保留各自的 JSX：** 舍弃。样式统一了，但 ARIA、键盘导航和初始焦点仍会分叉，守卫测试也无法只放行一个入口。
- **引入 Radix / Headless UI 菜单：** 舍弃。为两个菜单增加整套浮层依赖，且现有 `useDismissableOpen` 已经覆盖关闭策略；当前规模用几十行原语更可控。
- **删除 `panels/message-actions/` 变体：** 舍弃。既有 Note 明确保留其表情选择器等能力；本次只做隔离与引用守卫。
- **把菜单改成 portal + fixed 定位：** 暂不做。当前菜单都在触发器附近，portal 会引入新的层级与滚动跟随问题；若以后出现裁切，再统一升级定位策略。

## 后果与防回退

- 新菜单必须使用 `controls/Menu`；守卫测试会拦住原生 `<select>`、重复 `role="menu"` / `listbox` 和组件内 `pointerdown` 监听。
- 消息操作菜单的行高与字号从 26px/12px 收敛到 28px/11px，与模式菜单、`Select` 的展开层一致；这是有意的视觉统一。
- `Menu` 只处理菜单内部的方向键与初始焦点；Tab 离开菜单、点击外部与 Esc 收起仍由调用方和 `useDismissableOpen` 负责。
- `Menu` 不感知菜单项数据来源；业务动作、provider 规则和会话状态仍留在各自的领域组件。
- 未接入的 `panels/message-actions/` 仍不受守卫约束，但一旦被引用，守卫测试会失败，迫使先收编其私有色板与菜单结构。

## 验证

- `pnpm --filter @answra/ui typecheck`：通过。
- `pnpm --filter @answra/ui exec vitest run test/controlsContract.test.tsx test/uiPrimitiveUsage.test.ts test/FloatingBarApp.navigation.test.tsx test/FloatingBarApp.settings.test.tsx test/AssistantMessage.test.tsx test/MessageTimeline.test.tsx test/tts/messageAloud.test.tsx test/interview/RehearsalMicrophone.test.tsx`：8 个文件、71 个用例通过。
- 控件契约覆盖：菜单打开后落在选中项、方向键循环、Home/End、点击提交并更新 `aria-checked`。
- 守卫覆盖：原生 select、listbox 唯一入口、menu 唯一入口、组件内 pointerdown、隔离变体引用。
- Windows 11 实机验收待执行：检查模式菜单与消息操作菜单的间距、行高、选中态、危险色，以及键盘打开/Esc 收起后的焦点位置。
