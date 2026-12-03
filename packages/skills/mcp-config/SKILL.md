---
name: mcp-config
description: 用户要接入、修改、禁用或移除 MCP server（Model Context Protocol），或粘贴了一段 MCP 配置 JSON 时使用。负责写 Answra 的 mcp.json 并说明生效方式；不负责编写或调试 MCP server 本身。
---

# 配置 Answra 的 MCP server

Answra 的 MCP 配置是两份独立的 `mcp.json`，与模型配置（`config.json`）无关。你直接用 `workspace.read` / `workspace.edit` 读写它们；不需要调用任何专用工具。

## 文件位置

| 层级 | 路径 |
| --- | --- |
| 全局（所有项目） | Windows：`%APPDATA%\Answra\mcp.json`（`APPDATA` 缺省时是 `%USERPROFILE%\AppData\Roaming\Answra\mcp.json`）<br>macOS：`~/Library/Application Support/Answra/mcp.json`<br>Linux：`$XDG_CONFIG_HOME/Answra/mcp.json`，缺省 `~/.config/Answra/mcp.json` |
| 项目（当前仓库） | `<项目根>/.answra/mcp.json` |

- 项目根 = 从当前工作目录向上最近的含 `.git` 的目录；没有 `.git` 时就是当前工作目录。
- 默认写**项目层**；用户明确说「全局」「所有项目都用」时才写全局文件。
- 路径不确定时先用 `workspace.run-command` 打印目录（`Test-Path` / `ls`）确认，不要猜。

## 文件结构

```json
{
  "version": 1,
  "servers": {
    "files": {
      "enabled": true,
      "transport": "stdio",
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "D:/work"],
      "env": { "MCP_TOKEN": "${env:MCP_TOKEN}" }
    }
  }
}
```

```json
{
  "version": 1,
  "servers": {
    "remote-docs": {
      "enabled": true,
      "transport": "http",
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "${env:MCP_AUTH}" }
    }
  }
}
```

- `version` 必须是 `1`；`servers` 是「名字 → 配置」的对象，**名字就是 id**，条目里不要再写 `id`。
- 名字只能是小写字母、数字、短横线，最长 32 字符（如 `files`、`remote-docs`）。
- `enabled` 必填，布尔值；`false` 表示保留定义但不连接。
- 可选的顶层 `disabled` 是「只在当前项目禁用」的 server 名数组；只在**项目层**生效，通常由 `/mcp` 面板写入，不要手动复制 server 定义来表达禁用。
- `transport` 必填，只能是 `stdio` 或 `http`，不接受省略后推断。
- `stdio` 必填 `command`；可选 `args`、`env`、`cwd`。
- `http` 必填 `url`；可选 `headers`。
- 两者都可选 `label`（展示名）与 `allowedTools`（只暴露列出的工具名）。
- server 条目里没有列出的字段会被判为非法，不要写别的键；文档顶层只允许 `version`、`servers`、`disabled`。

## 合并规则

- 项目层与全局层按 id 合并：项目同名项覆盖全局项。
- 项目层里写 `"名字": null` 表示在本项目移除该全局 server。
- 项目层 `disabled` 里的名字仍保留定义，只是不在本项目连接；全局文件里的 `disabled` 不生效。
- 两层都没写的 server 不存在。

## secret 规则（不可协商）

`env` 和 `headers` 的值**只能**是 `${env:变量名}` 形式的环境变量引用。明文 Key、token、密码一律不接受，写进去会直接报错。

因此流程是：先让用户把值设置成环境变量，再在配置里引用它；不要替用户把真实值写进文件，也不要写进对话。

```text
$env:MCP_TOKEN = "..."        # Windows PowerShell
export MCP_TOKEN="..."        # macOS / Linux
```

环境变量在 CLI 启动时读取，新增变量后需要重启 CLI 才生效。

## 操作流程

1. **先读现有文件。** 存在就 `workspace.read`；不存在就跳过。
2. **合并，不要整份覆盖。** 保留用户已有的 server、`label`、`allowedTools` 等字段；只增加或修改目标条目。
3. **写入。** 文件不存在时，用 `workspace.edit` 且 `old_string` 传空字符串创建；存在时用精确替换。
4. **读回验证。** 写入后再 `workspace.read` 一次，确认 JSON 结构完整、目标条目存在。
5. **说明结果。** 告诉用户写了哪个文件、加了哪些 server、需要设置哪些环境变量，以及「下一条消息生效」。

## 生效方式

- 每次用户发送消息前，CLI 会重读两层 `mcp.json`；定义变化时只重连变化过的 server。
- 因此**本轮刚写完的 MCP 工具在当前轮不可用**，下一轮才可用；不要声称「现在就能调用」，也不要建议重启。
- 配置有语法错误或非法字段时，旧连接会被保留并在下一条消息提示问题；修好文件后下一条消息自动恢复。
- 失败信息只保留定义，不会自动重试；定义发生变化（或 CLI 重启）才会再次连接。需要立即重试时让用户运行 `/mcp reconnect <name>`，或在 `/mcp` 面板按 `r`。
- 临时停用某个 server 时，优先建议用户用 `/mcp` 面板 Space 或 `/mcp disable <name>`（写项目层 `disabled`），不要改全局文件或复制定义。

## 边界

- 只改 `mcp.json`，不要动 `config.json`、`settings.json` 一类的其他配置。
- 桌面端目前没有接入 MCP 工具；只在 CLI（`answra code`）里承诺可用。
- 写全局文件会影响所有项目，先确认用户确实要全局。
- 判断某个 server 是否连上，不要靠猜：让用户看 `/mcp` 面板或下一条消息里的提示。
