# Note：推理强度使用原生 select，展开列表与设置面板不是同一套 UI

状态：已实施

## 问题

设置 →「模型」的「推理强度」展开后是 Windows/Chromium 原生下拉：系统蓝底选中条、系统字号与行高、无面板圆角和内边距。它上方的「供应商」是产品自绘的按钮 + 浮层菜单，两者并排出现时不像同一个产品。

触发器和输入框也不完全同源：供应商走 `--ctl-h`、`--ctl-pad-x`，推理强度走原生 select 的浏览器默认盒模型与箭头。

## 涉及范围

- 代码/模块：
  - `packages/ui/src/components/controls/Select.tsx`、`Select.css`：新增统一选择器原语。
  - `packages/ui/src/components/panels/ChatProviderForm.tsx`：推理强度与模型供应商改走 `Select`。
  - `packages/ui/src/components/panels/AsrProviderForm.tsx`、`TtsProviderForm.tsx`：原先各自复制的供应商菜单收敛到 `Select`。
  - `packages/ui/src/components/panels/SettingsPanel.css`：删除 `select` 与 `setting-vendor-*` 菜单样式，只保留供应商品牌色。
  - `packages/ui/test/controlsContract.test.tsx`、`FloatingBarApp.settings.test.tsx`：展开、选择、键盘、收起与提交流程。
- UI/进程/协议/持久化表面：只改设置面板的控件实现与交互；保存载荷、provider 归一化和推理档位映射都不变。
- 不涉及对话内容字号尺度与 Markdown 表格，它们属于另外两份 Note。

## 根因

1. 「推理强度」是全项目唯一的原生 `<select>`。展开层由 Chromium/Windows 绘制，不消费 `--panel`、`--hover`、`--field-strong`、`--menu-item-h` 等令牌，产品 CSS 只能影响收起的触发器，影响不到展开列表。
2. 「供应商」的菜单虽然视觉正确，但模型、ASR、TTS 三处各自复制了一份按钮、外部点击监听和菜单标记。继续在推理强度旁边手写第四份，只会扩大维护面，所以这次先收敛原语再替换。
3. 原测试用 `fireEvent.change(select)` 直接改值，绕过了展开层，因此「展开后像系统控件」的问题不会被测试发现。

## 修复

- 新增 `Select`：触发器 + `role="listbox"` 菜单，选项支持 `label`、`value` 与可选图标；当前值不在选项中时使用 `placeholder`，避免旧配置出现空标签。
- 菜单与供应商/模式菜单共用同一组令牌：`--panel`、`--glass-line`、`--shadow-pop`、`--menu-item-h`、`--hover`、`--field-strong`。
- 补齐键盘行为：方向键循环移动、Home/End、Enter/Space 选中、Esc 收起并把焦点还给触发器、Tab 收起、点击控件外部收起。打开后键盘焦点进入当前选项，读屏能跟随选中项。
- 弹层关闭统一复用 `useDismissableOpen`，并把关闭来源（`pointer` / `escape`）传给调用方；`Select` 只在 Esc 时归还焦点。消息操作条也改用同一 hook，删除各自的 `document` 监听。
- 推理强度保留「默认（低）」空值项与按 provider 收敛的档位；DeepSeek 仍不展示「中」。
- 模型、ASR、TTS 的供应商下拉改用同一原语；品牌图标与「已下线目录 id 按自定义展示」的兜底保持不变。
- `SettingsPanel.css` 删除已无引用的 `select` 盒模型和 `setting-vendor-*` 菜单规则，避免留下第二套选择器样式。

## 决定

- 设置面板内不再使用原生 `<select>` 作为可见控件；需要自绘表面的选择器一律走 `Select`。
- `Select` 只负责选择交互，不承载 provider 预设、Key 清理或推理档位规则；这些仍留在各表单的 `selectVendor` / `update` 中。
- 菜单继续锚定在表单内随内容滚动，与原来的供应商菜单一致，不引入全局浮层协调器或 portal。

## 曾考虑的替代方案

- **只给原生 select 加 `appearance: none` 和背景色：** 舍弃。能改触发器，改不了 Windows 绘制的展开列表，问题原样保留。
- **保留原生 select，用 `option` 背景色定制：** 舍弃。Chromium/Windows 不保证渲染 `option` 的自定义背景，蓝色系统选中条仍会出现。
- **引入 Headless UI / Radix Select：** 舍弃。为一个设置项增加整套浮层依赖，且现有供应商菜单已经证明这套交互可以由几十行原语覆盖。
- **继续在推理强度旁复制一份供应商菜单：** 舍弃。四处相同结构会继续分叉，下一次改键盘或样式仍要改四遍。
- **把菜单改成 fixed + portal 以逃出设置面板滚动区：** 暂不做。当前设置面板高度足够，供应商菜单也一直使用同一锚定方式；若以后出现极矮窗口下的裁切，再统一升级定位策略，而不是只给推理强度特判。

## 后果与防回退

- 四个下拉的触发器高度、圆角、字号、菜单间距和选中态来自同一份 CSS；新增选择器时不应再手写 `setting-vendor-menu` 一类结构。
- 原生 `<select>` 的默认键盘行为由 `Select` 自己实现；改动键盘逻辑时必须保留方向键、Home/End、Enter/Space、Esc 与外部点击五类用例。
- 菜单是绝对定位在表单流内，长列表或极矮窗口下可能被设置面板的滚动区域裁切；这是与现有供应商菜单一致的已知边界，不是本次回归。
- 选项值仍由调用方负责归一化；`Select` 不按模型名或 provider 名猜测能力。

## 验证

- `pnpm --filter @answra/ui typecheck`：通过。
- `pnpm --filter @answra/ui exec vitest run test/controlsContract.test.tsx test/FloatingBarApp.settings.test.tsx test/asr/AsrProviderForm.test.tsx test/asr/AsrSettingsGroup.test.tsx test/tts/TtsProviderForm.test.tsx test/tts/TtsSettingsGroup.test.tsx`：6 个文件、47 个用例通过。
- `test/AssistantMessage.test.tsx`、`test/MessageTimeline.test.tsx`、`test/tts/messageAloud.test.tsx`：3 个文件、15 个用例通过（消息操作菜单改用共享 hook 后）。
- `pnpm verify`：通过（biome 1411 个文件、全包 typecheck、UI 503 个用例、架构与令牌检查）。
- 控件契约覆盖：点击展开并选中、方向键 + Enter、Esc 归还焦点、点击外部收起。
- 设置面板覆盖：推理强度展开后不出现 DeepSeek 不支持的「中」，选择「关闭思考」后保存载荷带 `answerReasoning: "off"`。
- Windows 11 实机视觉验收待执行：确认展开层与供应商菜单的圆角、间距、选中底色一致，且 100%/125%/150% 缩放下不裁切。
