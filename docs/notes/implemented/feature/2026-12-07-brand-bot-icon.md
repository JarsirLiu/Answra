# Note：品牌图标改为代码生成的 Bot 记号

状态：已实施

## 问题

原图标是外部生成的低多边形猫头鹰，质感和辨识度都不符合预期；`brand/owl.svg` 与 `build/icon.png` 也已经对不上，图标没有唯一来源。需要一个简单、克制、可以持续微调的品牌记号，并且能从代码一键导出各平台图标。

## 涉及范围

- 代码/模块：`apps/desktop/scripts/generate-icons.mjs`
- 资源：`apps/desktop/brand/bot.svg`（生成产物）、`apps/desktop/build/icon.png`、`icon.ico`、`icon.icns`
- UI/进程/协议/持久化表面：开发态窗口图标与安装包图标；不涉及运行时逻辑、IPC 或持久化
- 相关 Note：[品牌图标资源与开发窗口图标](./2026-11-19-brand-icon-assets-and-dev-window-icon.md)

## 决定

- 记号是一个**说话气泡形状的小 bot**：实色、哑光、只有两只倾斜的眼睛。
- 暂时不加笑脸；笑脸留给以后的 bot 中心再启用，当前先保持中性、安静。
- 颜色：钴蓝 `#3D5AFE` 作为 bot 主体，浅蓝 `#EDF0FF` 作为圆角底座，底座加 6% 黑细描边；不使用渐变、玻璃、光晕或 3D。
- 几何与颜色以 `generate-icons.mjs` 顶部的 `BRAND` 常量为唯一来源；脚本先写出 `brand/bot.svg`，再用 `@resvg/resvg-js` 渲染 1024 母版与 512 预览，最后用 `png2icons` 导出 `icon.ico` / `icon.icns`。
- 不手改 `build/` 下的产物；换色或改形只改脚本常量，然后重跑 `pnpm --filter @answra/desktop icons`。

## 影响表面

- 开发态窗口、任务栏/Dock 与安装包统一使用新的 Bot 图标。
- `brand/bot.svg` 是可读的设计源文件，但由脚本生成；手工修改会在下次运行 `icons` 时被覆盖。

## 曾考虑的替代方案

- **字母 A / 小写 a 字标：** 舍弃；用户明确不要字母，且 32px 下字母镂空容易糊成实心块。
- **通用符号（聊天气泡、四角星、声波、取景框、棱镜）：** 舍弃；更像系统图标而不是品牌记号，用户认为没有特色。
- **渐变/玻璃质感或真 3D 渲染：** 舍弃；用户认为太炫、不沉稳，小尺寸也不如实色稳定。
- **猫头鹰角色：** 舍弃；用户要的是更简单的 bot 形象，旧的低多边形猫头鹰已经被否定。
- **手写静态 SVG 作为唯一来源：** 舍弃；颜色和比例调整要手改，容易再次出现「源文件和产物不一致」。

## 后果与防回退

- 图标的唯一来源是脚本里的 `BRAND` 常量；`brand/bot.svg` 只是生成产物，需要调整时改脚本重跑。
- 底座颜色很浅，白色桌面上主要靠 bot 本体辨识；不要为了让图标「更醒目」重新引入渐变、发光或阴影。
- 当前没有笑脸是有意为之，不是遗漏；未来做 bot 中心时再作为角色表情扩展。
- 导出仍沿用现有平台约定：PNG 512 通用，ICO 供 Windows，ICNS 供 macOS；三者必须来自同一次脚本运行。

## 验证

- `pnpm --filter @answra/desktop icons` 成功写出 `brand/bot.svg` 与 `build/icon.png` / `icon.ico` / `icon.icns`。
- `build/icon.png` 为 512×512，母版 1024×1024；目视检查 512/64/32px，32px 仍能读出气泡轮廓与两只眼睛。
- 图标资源不进入运行时，本次未改动 `apps/desktop/src`；相关 typecheck 与测试不受影响。
