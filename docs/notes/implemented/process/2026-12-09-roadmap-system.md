# Note：功能路线图与 Git 提交联动

状态：已实施

## 问题

仓库已经有成熟的工程 Note 体系：决策时 `docs/notes/` 下有 453 份 implemented、62 份 proposed，覆盖决策、替代方案和防回退。但 Note 回答的是“为什么这样做”，不回答“现在做到哪、还剩什么、哪些分支被搁置”。此前只能靠 `answra-vision` 的五条支柱看粗粒度状态，具体功能散落在 proposed Note 里，时间一长会出现：

- 提案写完后没有统一入口回看，容易忘记“还没做”；
- 一个大功能拆成多个子能力后，父子关系只存在于对话或 commit 里；
- 同一个功能跨多次会话、多个 AI 协作时，下一次不知道上次停在哪一步；
- 已完成的项和仍在途的项混在 Note 生命周期里，无法一眼看出当前焦点。

需要一个轻量的路线图索引层，把“待办、在途、分岔、完成”集中起来，并能从 git 提交自动看到每项最近的活动。

## 涉及范围

已落地：

- `docs/roadmap/README.md`：路线图规则、字段和命令说明。
- `docs/roadmap/ROADMAP.md`：脚本生成的总览看板，提交入库但禁止手改。
- `docs/roadmap/items/`：每条路线图一个 Markdown 文件；已种子化五条支柱（RM-0001–RM-0005）和一个分岔示例（RM-0006）。
- `scripts/roadmap/roadmap.mjs`：`new` / `report` / `render` / `check` 四个子命令，无第三方依赖。
- `package.json`：`roadmap`、`roadmap:new`、`roadmap:render`、`roadmap:check`；`roadmap:check` 已接入 `pnpm verify`。
- `.github/workflows/ci.yml`：增加路线图检查步骤。
- `AGENTS.md`、`docs/README.md`、`.agents/skills/answra-change/SKILL.md`、`.agents/skills/answra-vision/SKILL.md`：补入口、边界和流程。
- 不涉及运行时、IPC、协议、数据库或 UI。

## 决定

### 三层职责

- **Note（`docs/notes/`）**：决策事实。继续按现有生命周期、模板和门禁维护；
- **Roadmap（`docs/roadmap/`）**：交付状态。只记录目标、进展、下一步、父子/依赖和完成证据；
- **Git**：活动证据。commit trailer 引用条目，脚本读取 `git log` 展示最近提交与停滞时间，不反向修改条目状态。

路线图不是 Note：它不写问题、替代方案和防回退，只写“做到哪、下一步、还缺什么”。`docs/notes/` 仍是决策与复盘的唯一存放处，`docs/roadmap/` 只承担状态索引；`AGENTS.md` 和 `docs/README.md` 已补边界说明。

### 条目格式

每条路线图是一个文件 `docs/roadmap/items/RM-<四位序号>-<slug>.md`，ID 稳定且永不复用。frontmatter 字段：

- `id`：`RM-0001`；
- `title`：一句话标题；
- `status`：`idea` / `planned` / `in-progress` / `blocked` / `done` / `dropped`；
- `parent`：父条目 ID，空表示顶层；用于表达功能分岔；
- `depends`：前置条目 ID 列表；
- `milestone`：里程碑，如 `M1`、`2026-Q4`；
- `ref`：可选的单向引用，指向提案/设计 Note 或外部文档；只用于跳转，不参与状态判定；
- `updated`：最后人工更新日期；
- `shipped`：完成证据，commit SHA 列表；
- `external`：跨仓库证据链接，可选。

正文固定章节：`## 目标`、`## 进展`、`## 下一步`、`## 验收`、`## 风险 / 阻塞`。`in-progress` / `blocked` 必须填写 `## 下一步`；`blocked` 必须填写 `## 风险 / 阻塞`；`done` 必须勾完进展并给出 `shipped` SHA 或 `external` 链接。

### 分岔规则

大功能不把所有子能力塞进一个文件。子功能各自建条目，`parent` 指向父项；生成的看板按父子关系缩进成树。父项标 `done` 时，所有子项必须为 `done` 或 `dropped`，否则 `roadmap:check` 失败。这样“父项宣布完成、子项被遗忘”会在门禁处暴露。

### 状态与依赖

- 状态只由人工维护，禁止脚本根据 commit 自动推断，避免出现“提交了但没验收”被误标完成；
- `depends` 未全部 `done` 时，子项可以提前 `in-progress`（并行探索），但不能标 `done`；
- `blocked` 必须写清阻塞原因和解除条件；
- `dropped` 必须写放弃原因，并保留条目，方便以后反悔时查历史。

### 与提案的边界

路线图不是提案的附属品，两者是两条独立的轴：

- **提案 Note** 的生命周期是 `proposed → implemented / rejected`，回答“为什么做、怎么做”；
- **路线图条目** 的生命周期是 `idea → planned → in-progress → blocked → done / dropped`，回答“做到哪、下一步”；
- 两者只有**单向、可选**的引用：路线图条目可以写 `ref` 指向提案，但提案里不记录路线图 ID，也不因提案迁移而自动改路线图状态；
- 一个提案可以对应多个路线图条目（一个架构提案拆成多个功能），一个路线图条目也可以完全没有提案（小改动、纯排期）；
- `done` 只要求交付证据（commit SHA 或外部链接），不要求 `ref` 指向的 Note 已经 `implemented`。如果 `ref` 仍指向 `proposed`，`pnpm roadmap` 只提示“关联提案仍在评审”，不阻断。

这样，路线图负责“有没有做、做到哪”，提案负责“为什么这么做”；二者可以互相跳转，但不会互相绑架。`pnpm roadmap` 里的“未映射 proposed Note”只是提醒，不是门禁，不会强迫每份提案都先排期。

### Git 提交联动

- commit body 增加 trailer：`Roadmap-Item: RM-0007`，可多行引用多个条目；
- `pnpm roadmap` 读取 `git log`，按 trailer 汇总每项的最近提交时间、提交标题和停滞天数；
- 标 `done` 的条目必须有 `shipped` 中的 commit SHA，或 `external` 的外部证据；SHA 必须存在于当前仓库历史；`ref` 只做跳转，不参与完成判定；
- 不要求每个 commit 都有 trailer；文档、重构、测试可以没有，只要求“声明完成的项有证据”；
- `ROADMAP.md` 不写入提交时间，只写入状态、进展和父子关系，避免每次提交都产生无意义的生成差异；提交活动只在 `pnpm roadmap` 的输出里展示。

### 命令与防忘记

- `pnpm roadmap:new "<标题>"`：分配下一个 ID 并生成条目骨架，默认 `status: idea`；非 ASCII 标题会落到 `item` slug，可用 `--slug` 指定英文短名；
- `pnpm roadmap`：输出看板，包含在途项 + 下一步 + 停滞天数、阻塞项 + 原因、待办列表，以及“有 proposed Note 但未映射到任何条目”的清单；
- `pnpm roadmap:render`：生成 `docs/roadmap/ROADMAP.md`；`--check` 只比较是否最新；
- `pnpm roadmap:check`：校验 ID 唯一、status 合法、parent/depends 存在、无环、父子一致、done 有证据、`ref` 指向的文件存在（若填写）、生成文件是否最新；停滞超过 21 天和无 trailer 提交只 warning，不阻断。

`roadmap:check` 已进入 `pnpm verify` 和 CI 的严格模式；`pnpm roadmap` 是日常入口。

### 与现有体系的衔接

- `answra-vision` 的五条支柱对应顶层条目（屏幕问答、实时语音、会议助理、文档共创、跨应用微功能），具体状态以路线图为准；
- `answra-change` 开工前先查 roadmap 对应条目，完成后更新状态、进展和 `updated`，并在 commit 上加 trailer；
- Note 的规则不变：真正的方案、替代方案、防回退仍写在 `docs/notes/`，roadmap 只放链接和状态；
- 跨仓库（如 AnswraSite）不复制第二份 roadmap，用 `external` 指向对方 commit 或 Issue。

## 流程变化

1. 新想法：`pnpm roadmap:new "<标题>"`，状态 `idea`，先记下来；
2. 决定做：补 `## 目标` / `## 验收`，状态改为 `planned`；需要方案评审时同步写 `docs/notes/proposed/` Note 并在 `ref` 字段引用，也可以先不写提案、直接排期；
3. 开工：状态改 `in-progress`，写清 `## 下一步` 和进展清单；
4. 每次提交：在 commit body 加 `Roadmap-Item: RM-xxxx`；
5. 完成后：勾完进展，填 `shipped`，状态改 `done`；对应提案若已实施，按 Note 规则迁到 `implemented/`，两者互不强制；
6. 放弃：状态改 `dropped`，写清原因，不删条目；
7. 每周或每次会话开始：运行 `pnpm roadmap`，优先处理在途、阻塞和长期未动项。

## 曾考虑的替代方案

- **直接用 GitHub Issues / Projects 管理路线图**：可视化好、和 PR 联动强，但路线图事实会离开仓库，离线或本地 AI 协作需要额外网络与权限；本仓库已有强文档门禁，把状态留在 git 里更容易审计。舍弃，但保留跨仓库用 Issue 链接作为外部证据。
- **把路线图直接塞进 `docs/notes/proposed/`**：可以复用现有目录，但 Note 模板要求问题、替代方案、验收等重章节，不适合频繁改状态的待办；而且 `notes:check` 会要求每条都满足 Note 结构，维护成本过高。舍弃。
- **放到 `docs/notes/roadmap/` 作为 Note 的子目录**：表面上更符合“文档都在 notes 下”，但 `notes:check` 要求每份 Markdown 都处于 `<生命周期>/<类别>/` 且具备 Note 章节，必须为路线图额外开一条豁免分支；同时会把“状态索引”和“决策记录”混在同一棵树里，日后难以区分。舍弃，改用独立的 `docs/roadmap/` 并在 `AGENTS.md` 明确边界。
- **要求每份 proposed Note 必须绑定一个路线图条目**：看似能保证“提案都有落地计划”，实际会把决策和交付绑死：提案可能只是架构方向，不需要排期；一个提案也可能拆成多个功能。绑定后要么产生大量占位条目，要么让 Note 被路线图状态反向绑架。舍弃，保持单向可选引用。
- **单文件 `docs/roadmap.md` 表格**：实现最简单，但功能分岔后表格会迅速变长，多个分支并行修改同一文件容易冲突，也不利于按条目引用 commit。舍弃，改为每项一个文件。
- **脚本根据 commit / Note 生命周期自动推断状态**：看似省事，但会把“提交了代码”误当成“验收完成”，也会让状态来源变得不可解释，违反仓库“状态必须有显式来源”的约束。舍弃，git 只做活动证据。
- **用 YAML/JSON 作为唯一数据源，再渲染 Markdown**：结构化程度更高，但需要引入解析依赖，且人读、diff、AI 直接编辑都不如 Markdown frontmatter 直观。舍弃。

## 后果与防回退

- `docs/roadmap/` 是状态索引，不是第二套 Note；决策、替代方案和防回退仍然只写在 `docs/notes/`。
- `ROADMAP.md` 是生成物，禁止手改；改完条目运行 `pnpm roadmap:render`，CI 用 `roadmap:check` 校验是否最新。
- 状态只由人工维护；不要写脚本根据 commit 或 Note 生命周期自动改状态，否则“提交了代码”会被误当成“验收完成”。
- `ref` 只读不写、单向引用；不要在提案 Note 里反向记录路线图 ID，也不要因为提案迁移而自动改条目状态。
- 父项 `done` 必须等子项全部 `done` 或 `dropped`；子功能不要堆进父条目。
- 停滞 warning 是提醒，不是错误；不要为了过门禁随意改 `updated`。
- 不要求每份 proposed Note 都有路线图条目，也不要求每个 commit 都有 trailer；否则会退化成过度治理。
- v2 的“每周摘要”只生成提醒，不自动改状态；v3 的 GitHub Issues 双向同步尚未实现，不在当前能力范围内。

## 验证

- `node scripts/roadmap/roadmap.mjs render`：成功生成 `docs/roadmap/ROADMAP.md`，包含 6 个条目、状态概览和分岔树。
- `node scripts/roadmap/roadmap.mjs check`：通过，输出“路线图检查通过（6 个条目）”；RM-0002 因尚无 `Roadmap-Item` trailer 提交给出 warning，不影响退出码。
- `node scripts/roadmap/roadmap.mjs report`：能列出在途、待办、想法、已完成，以及 60 份未映射的 proposed Note。
- `pnpm notes:check`：通过，Note 结构与替代方案要求满足。
- `pnpm verify`：通过；lint、notes:hint、roadmap:check、typecheck、db:check、测试、Profile、架构与令牌检查全部通过。
- 人工检查：`docs/roadmap/ROADMAP.md` 在 GitHub 上可读，条目链接指向对应 `items/*.md`，分岔树能看出 RM-0002 → RM-0006 的父子关系。

## 分阶段落地

- **v1（已完成）**：目录、模板、四个命令、五条支柱种子、一个分岔示例、process Note、接入 `pnpm verify` 与 CI；
- **v2（未实施）**：每周自动生成“停滞 / 未映射提案”摘要（本地或 GitHub Action），不自动改状态；
- **v3（未实施）**：如确有需要，再评估和 GitHub Issues 双向同步；不在 v1 预支。
