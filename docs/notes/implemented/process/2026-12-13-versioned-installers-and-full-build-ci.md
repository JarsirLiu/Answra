# Note：安装包文件名带版本号，发布流水线同时构建 answer 与 full

状态：已实施

## 问题

- 安装包文件名只有 `Answra-Setup-x64.exe` / `Answra-arm64.dmg`，同一下载目录里放多个版本时无法区分；用户从 GitHub Release 或本地 `release/` 取包时只能靠 release 标题猜版本。
- GitHub 发布流水线只构建 `answer` Profile；`full`（桌面完整功能 + CLI + VAD/ASR）只有本地脚本 `dist:win:full`，没有任何自动构建入口，内部验证需要人工在开发机打包。
- `answer-macos.yml` 的校验与下载链接写死了不带版本号的文件名，任何命名调整都会让工作流直接失败。

## 涉及范围

- 代码/模块：
  - `apps/desktop/package.json`：`build.nsis.artifactName`、`build.mac.artifactName` 改为带 `${version}`；新增 `dist:mac:full`。
  - `apps/desktop/release-profiles.json`：`full` 的 `nsisArtifactName` 带 `${version}`，新增 `macArtifactName`。
  - `apps/desktop/scripts/release-profile.mjs`、`electron-builder-config.mjs`：Profile `builder` 允许 `macArtifactName` 覆盖 `build.mac.artifactName`。
  - `.github/workflows/release.yml`：矩阵从「平台」扩展为「平台 × Profile」；`prepare` 输出每个组合的构建脚本与产物校验模式。
  - `.github/workflows/answer-macos.yml`：安装包校验与 Release 下载链接跟随带版本号的文件名；打包链拆成「CLI / 媒体资源 / 应用构建 / 安装器」四个具名步骤。
  - 根 `package.json`：补 `dist:win:full`、`dist:mac:full` 转发。
- UI/进程/协议/持久化表面：无运行时行为变化，只影响构建产物命名与分发流程。
- 相关 Note：[GitHub Actions 双平台发布流水线](2026-11-01-github-release-pipeline.md)、[安装包功能裁切与发布 Profile](../architecture/2026-11-01-answer-only-release-profile.md)。

## 决定

**安装包文件名统一带 `${version}`。** electron-builder 的 `${version}` 直接取 `apps/desktop/package.json` 的 version，与 tag 校验使用同一来源，不需要额外传参。产物名变为：

- answer Windows：`Answra-Setup-<version>-x64.exe`
- answer macOS：`Answra-<version>-arm64.dmg` / `Answra-<version>-x64.dmg`
- full Windows：`Answra-Internal-Setup-<version>-x64.exe`
- full macOS：`Answra-Internal-<version>-arm64.dmg` / `Answra-Internal-<version>-x64.dmg`

**full 的 macOS 产物名由 Profile 覆盖。** 两个 Profile 共用 `build.mac.artifactName`，若不覆盖会在同一 release 目录里产出同名 dmg。沿用已有的 `nsisArtifactName` 覆盖方式，新增 `macArtifactName`，仍然只允许 Profile 配置里登记过的键。

**发布流水线按「平台 × Profile」建矩阵。** tag 或手动触发时默认构建 `windows/macOS × answer/full`；`workflow_dispatch` 增加 `profile` 筛选，便于只验证一侧。构建 job 在上传前检查产物文件名确实包含当前 version，命名回退会直接失败。

**full 只随 GitHub Release 提供手工下载，仍不上传 COS。** COS 是 answer 的公开更新源；full 使用独立 `appId`，没有验证过的升级链路，保持既有约束。full 的 `latest*.yml` 不附加到 GitHub Release，避免与 answer 的同名更新清单互相覆盖；只附 `.exe` / `.dmg` 供人直接下载。

**`Build installers` 也把 full 安装包挂到同一个 Release。** 之前该流水线只发布 answer，full 只在 Actions 工件里，非仓库成员无法下载。现在 publish 作业额外下载 `answra-full-*` 工件，存在就一并上传到 `v<version>` Release 并写进下载链接；full 构建失败时跳过这两步，不影响 answer。

**打包链拆成 `build:cli` / `prepare:media` / `build*` / `package:<平台>:<Profile>` 四段。** 第一次 CI 实跑时 full 的 macOS job 在 24 秒内失败，单一步骤 `Build installer` 只给出一行 `exit code 1`，无法判断卡在下载、构建还是 electron-builder。现在 `dist:*` 仍是完整串（本地照旧），但 CI 逐段执行并在每段后用 `tail -n 10` 把失败行转成 `::error::` 注解：既能在步骤名上定位阶段，也能在 checks 注解里看到原因。

**工件根目录不是下载目录的根。** `upload-artifact` 以所有 path 的公共前缀 `apps/desktop/release` 为工件根，full 的产物在工件里带一层 `full/`。下载进 `release-assets/full/` 后实际路径是 `release-assets/full/full/...`，按固定层数的 glob 匹配不到，导致 full 安装包没进 Release。两处上传改用 `find` 按文件名收集，不再假设层数。

**同一个 `v<version>` Release 只更新附件，不会产生新的发布时间。** 只要 `apps/desktop/package.json` 的 version 不变，`Build installers` 每次都是对既有 `v0.1.1` Release 执行 `gh release upload --clobber`；`published_at` 保持首次发布时间，Release 列表看起来仍是旧日期，但附件的 `updated_at` 是本次构建。要让 Releases 列表出现新条目，必须提升 version 并让流水线创建新的 `v<version>`。2026-12-14 因此把 version 提到 `0.1.2`。

**full 的 macOS 包按架构分 job 原生打包。** 第一次实跑暴露了两个问题：`audit-packaged-app.cjs` 把 `sherpa-onnx-win-x64` 写死成 full 的必需依赖，导致 macOS full 在 `Package installer` 阶段审计失败；即使修掉，`sherpa-onnx-darwin-*` 是可选依赖、pnpm 只装宿主架构那一份，在 arm64 runner 上交叉打 x64 包会缺 ASR 原生库。现在审计按 `electronPlatformName` + `arch` 校验对应平台包，full 的 macOS 走两个 job：`macos-15`（arm64）与 `macos-15-intel`（x64，GitHub 最后一个 x86_64 镜像，支持到 2027-08）。**answer 的 macOS 双架构仍由一个 job 产出**：两份包共用同一份 `latest-mac.yml`，拆 job 会让更新清单只剩最后上传的架构。`v0.1.2` 实跑还证实：即使同一个 job 内分两次 `electron-builder` 调用（`package:mac:answer:arm64 && package:mac:answer:x64`），后一次也会覆盖前一次的 `latest-mac.yml`，清单里只剩 x64；answer 的 macOS 必须一次 `--mac --arm64 --x64` 打完。

## 流程变化

- 本地打包：`pnpm dist:win` / `pnpm dist:mac` 产出 answer 包；`pnpm dist:win:full` / `pnpm dist:mac:full` 产出 full 包（Windows 落在 `release/full/`）。两者内部按 `build:cli` → `prepare:media`（仅 full）→ `build*` → `package:<平台>:<Profile>` 顺序组合，CI 用同一组分段脚本。
- GitHub：
  - `Build installers`（每日 `main` 推送与手动触发）构建 `windows x64 × answer/full`、`macOS 双架构 answer`、`macOS arm64/x64 full`；两种安装包都挂到 `v<version>` Release 供直接下载，full 构建失败不会挡住 answer 的发布。
  - `Release`（tag 或手动触发）同样按「平台 × 架构 × Profile」构建；tag 推送时两种安装包都附加到该 tag 的 Release，COS 只接收 answer。
- 手动触发 `Release` 时新增 `profile` 选项（answer / full / all），默认 answer；上传仍要求平台与 Profile 都是 `all`。
- `answer-macos.yml` 的 Release 链接与校验跟随带版本号的文件名。

## 曾考虑的替代方案

- **用构建时间或 git sha 作后缀：** 舍弃。用户要的是可比较的版本号；sha 与时间都无法和 tag/更新清单对应。
- **在 CI 里改文件名后再上传：** 舍弃。安装包内的更新清单引用原始文件名，改名会让 `latest.yml` 与实体文件不一致，自动更新直接坏掉。
- **继续只保留本地 `dist:win:full`：** 舍弃。full 包含 VAD/ASR 资源下载与 macOS 原生依赖，开发机复现成本高，也没有可追溯的构建记录。
- **把 full 也上传 COS：** 舍弃。full 是内部包，公开更新源会把它当成 answer 的新版本推送。
- **两套独立 workflow（answer 一个、full 一个）：** 舍弃。版本、Secret 与上传逻辑会再次分叉，与既有「单一 release 流水线」的决定冲突。

## 后果与防回退

- 任何安装包文件名都必须包含 `${version}`；`answer-macos.yml` 与 `release.yml` 的校验步骤会拒绝不带版本的产物。
- 新增 Profile 除了 `release-profiles.json` 外，必须同时登记 CI 矩阵里的构建脚本与产物校验模式，否则不会被自动构建。
- full 的产物上传目标只能是 GitHub Release / Actions 工件，不得加入 `upload-to-cos.mjs` 的输入集合。
- full 的 `latest*.yml` 不得与 answer 的同名清单放入同一目录或同一 Release 上传列表。
- full 的 macOS 包必须在对应架构的 runner 上原生打包；在 arm64 机器上交叉打 x64 会因缺 `sherpa-onnx-darwin-x64` 被 `audit-packaged-app.cjs` 拒绝。审计的必需原生依赖按 `electronPlatformName` + `arch` 推导，不得再写死 `sherpa-onnx-win-x64`。
- answer 的 macOS 双架构不要拆成两个 job：两份包共用 `latest-mac.yml`，分开上传会让更新清单只保留一个架构。
- answer 的 macOS 双架构也不能拆成两次 `electron-builder` 调用：每次调用都会重写 `latest-mac.yml`，`package:mac:answer:arm64 && package:mac:answer:x64` 实测把 `v0.1.2` 的清单写成只剩 x64。必须用一次 `--mac --arm64 --x64` 产出合并清单。

## 验证

- `pnpm --filter @answra/desktop dist:win` 产出 `Answra-Setup-<version>-x64.exe`。
- `pnpm --filter @answra/desktop dist:win:full` 产出 `release/full/Answra-Internal-Setup-<version>-x64.exe`，且 `afterPack` 审计通过。
- `pnpm --filter @answra/desktop package:win:full` 在已构建产物上单独可跑通，证明分段脚本与整串等价。
- `apps/desktop/test/releaseProfile.test.ts`：两个 Profile 的 NSIS / macOS 产物名都包含 `${version}` 且互不相同。
- `node apps/desktop/scripts/upload-to-cos.mjs --dry-run` 只列出带版本的 answer 安装包、blockmap 与 `latest.yml`。
- `pnpm --filter @answra/desktop profiles:check`、`pnpm notes:check`、`pnpm roadmap:check` 通过。
- 工作流 YAML 通过 `actionlint`（若本机可用）或 GitHub 首次运行验证；macOS 产物只能由 CI 实跑确认。
