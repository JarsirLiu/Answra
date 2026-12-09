# 功能路线图

`docs/roadmap/` 是交付状态索引，不是工程 Note。

- **Note**（`docs/notes/`）回答“为什么做、怎么做、放弃了什么”；
- **Roadmap**（`docs/roadmap/`）回答“做到哪、下一步是什么、还缺什么”；
- **Git** 只提供活动证据：commit body 里的 `Roadmap-Item: RM-xxxx` trailer。

两者只有单向、可选的引用：路线图条目可以用 `ref` 指向提案或设计 Note，但 Note 不记录路线图 ID，也不会因为 Note 迁移而自动改路线图状态。

## 目录

```text
docs/roadmap/
  README.md                 # 本文件
  ROADMAP.md                # 自动生成的总览，请勿手改
  items/
    _TEMPLATE.md            # 条目模板，脚本会忽略下划线开头的文件
    RM-0001-screen-question-answering.md
```

每条路线图一个文件，文件名格式为 `RM-<四位序号>-<slug>.md`。ID 稳定，永不复用；slug 只用于可读性，可以在不改 ID 的前提下调整。

## 条目格式

```md
---
id: RM-0001
title: 屏幕问答
status: done
parent: null
depends: []
milestone: M1
ref: docs/notes/implemented/architecture/2026-10-13-screenshot-ephemeral-conversations.md
updated: 2026-12-09
shipped:
  - ad88c99f506cb4978c98021b61d69d612f945b46
external: null
---
```

字段说明：

| 字段 | 说明 |
| --- | --- |
| `id` | `RM-0001`，稳定且唯一 |
| `title` | 一句话标题 |
| `status` | `idea` / `planned` / `in-progress` / `blocked` / `done` / `dropped` |
| `parent` | 父条目 ID，空表示顶层；用于表达功能分岔 |
| `depends` | 前置条目 ID 列表 |
| `milestone` | 里程碑，如 `M1`、`2026-Q4` |
| `ref` | 可选的单向引用，指向提案/设计 Note 或外部文档 |
| `updated` | 最后人工更新日期，`YYYY-MM-DD` |
| `shipped` | 完成证据，commit SHA 列表 |
| `external` | 跨仓库证据链接，可选 |

正文固定章节：`## 目标`、`## 进展`、`## 下一步`、`## 验收`、`## 风险 / 阻塞`。

- `in-progress` / `blocked` 必须填写 `## 下一步`；
- `blocked` 必须填写 `## 风险 / 阻塞`；
- `done` 必须把 `## 进展` 里的复选框全部勾完，并至少给出一个 `shipped` SHA 或 `external` 链接；
- `parent` 标 `done` 时，所有子项必须为 `done` 或 `dropped`。

## 命令

```bash
pnpm roadmap                                   # 查看看板：在途、阻塞、待办、停滞、未映射提案
pnpm roadmap:new "<标题>" [--slug <ascii>]     # 新建条目，默认状态 idea
pnpm roadmap:render                            # 重新生成 docs/roadmap/ROADMAP.md
pnpm roadmap:render --check                    # 只检查生成文件是否最新
pnpm roadmap:check                             # 严格校验，进入 pnpm verify 与 CI
```

`pnpm roadmap` 会读取 `git log`，按 `Roadmap-Item` trailer 汇总每项的最近提交和停滞天数。`ROADMAP.md` 不包含提交时间，避免每次提交都产生无意义的生成差异。

## Git 提交

在 commit body 末尾加 trailer，可多行引用多个条目：

```text
feat(interview): add streaming ASR

Roadmap-Item: RM-0002
Roadmap-Item: RM-0006
```

不需要每个 commit 都带 trailer；文档、重构、测试可以没有。只要求“声明完成的项有证据”。

## 与提案的边界

- 一个提案可以对应多个路线图条目（架构提案拆成多个功能）；
- 一个路线图条目可以完全没有提案（小改动、纯排期）；
- `ref` 只做跳转，不参与状态判定；
- `done` 不要求 `ref` 指向的 Note 已经 `implemented`；如果仍指向 `proposed`，`pnpm roadmap` 只提示，不阻断；
- “未映射的 proposed Note”只是提醒，不是门禁。

## 防回退

- 不要在 `ROADMAP.md` 里手写内容，它会被下一次 `pnpm roadmap:render` 覆盖；
- 不要用脚本根据 commit 自动改状态，状态只由人工维护；
- 不要把子功能堆进父条目，分岔用独立条目 + `parent`；
- 不要为了过门禁随意改 `updated`，停滞 warning 是提醒，不是错误。
