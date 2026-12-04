# bsk 命令速查

所有命令用安装时记下的**绝对路径**调用（`<bsk>`）。找不到时先检查 Windows 的 `$env:LOCALAPPDATA\Answra\bsk` 或 macOS/Linux 的 `$HOME/.local/bin/bsk`；不要用裸 `bsk` 猜 PATH。`--session <id>` 用 `<bsk> open` 返回的真实 session ID。

## 环境诊断

| 命令 | 用途 |
| --- | --- |
| `<bsk> --version` | 版本 |
| `<bsk> status` / `<bsk> doctor --json` | daemon 与扩展连接状态 |
| `<bsk> browsers --json` | 列出可连接的浏览器实例 ID / label |
| `<bsk> logs -n 200` | daemon 日志（分享前脱敏） |

## 会话与标签

| 命令 | 用途 | 注意 |
| --- | --- | --- |
| `<bsk> open <url> --browser <id> --scope <任务名> --json` | 创建 Agent Window 并打开页面 | 记下 `session_id`；不要省略 `--browser` |
| `<bsk> sync --session <id>` | 同步页面与控制状态 | 只读；人工操作或导航后重新观察 |
| `<bsk> close <session_id>` | 结束自己的任务 | 不要用 `close --all` |
| `<bsk> tab list --session <id>` | 列出标签 | 借用用户标签前必查 |
| `<bsk> tab borrow <tab-id> --session <id>` | 借用已有用户标签 | 按浏览器设置确认，不能绕过 |
| `<bsk> tab return <tab-id> --session <id>` | 归还标签 | 尽早归还 |

## 观察

| 命令 | 用途 |
| --- | --- |
| `<bsk> observe --session <id>` | 带 `@eN` 引用的语义观察 |
| `<bsk> snapshot --session <id> --ref @eN` | ARIA 树 / 局部快照 |
| `<bsk> read --session <id> --selector <sel> --fields-json '[...]'` | 有界的当前 DOM 读取（不执行调用方 JS） |
| `<bsk> screenshot --session <id> --out <path> [--full-page] [--ref @eN]` | PNG 截图，写本地文件 |
| `<bsk> extract discover\|table\|list --session <id> --format csv --out <path>` | 结构化提取，不自动翻页；不可信表格数据加 `--csv-safe` 防 CSV 注入 |

## 交互

| 命令 | 用途 | 注意 |
| --- | --- | --- |
| `<bsk> click @e3 --session <id> --expect <条件>` | 点击 | 可能改变业务状态 |
| `<bsk> fill @e3 --value <text> --session <id>` | 填写 | 默认先清空 |
| `<bsk> select @e3 --value <v> --session <id>` | 选择 option | 敏感控件值会脱敏 |
| `<bsk> press Enter --ref @e3 --session <id>` | 按键 | 可能提交表单 |
| `<bsk> hover` / `scroll-to` / `wheel` / `drag` | 悬停、滚动、拖拽 | 输入送达不代表网站接受 |
| `<bsk> wait-for-element --session <id> ...` | 等待元素条件 | `satisfied:false` 时 CLI 退出码可能为 0，必须看返回值 |
| `<bsk> navigate <url> --session <id>` | 导航 | 导航后旧 ref / 上下文失效，重新观察 |
| `<bsk> navigate back\|forward --session <id>` | 后退 / 前进 | 同上 |

## 批量与恢复

| 命令 | 用途 | 注意 |
| --- | --- | --- |
| `<bsk> step --session <id> --action <name> --params <json>` | 一个动作 + 等待 + 同步 | 等待失败不会撤销已完成动作 |
| `<bsk> plan --steps '[...]' --session <id>` | 1–20 个已决定动作 | 首错即停、无回滚；不是事务 |
| `<bsk> request-help --prompt <说明> --session <id>` | 请求人工接管（登录/验证码/支付确认） | 不是“帮助已完成”的证明 |
| `<bsk> ledger status --session <id>` | 查看效果未知的写入 | 与 `sync`、业务记录一起核查 |
| `<bsk> dialog status` / `accept` / `dismiss` | 原生对话框；`accept <dialog-id>` / `dismiss <dialog-id>` | `dialog_pending` 时原动作已在跑，绝不能重复 |
| `<bsk> evaluate <expr> --session <id>` | 任意页面 JS | 最后手段；不要读秘密、不要绕过保护 |

## 明确不要用

- `<bsk> recipe approve`：只能由人在终端执行，AI 不得代批。
- `<bsk> close --all`：会关掉 daemon 上所有 session。
- `<bsk> evaluate --unverified`：绕过保护，除非用户明确要求且知情。
- 把 `<bsk> debug replay` 当只读诊断：它会发新请求，可能修改服务端数据。
