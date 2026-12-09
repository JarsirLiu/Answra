# Note：MCP http 端点拒绝局域网与 localhost 地址

状态：已实施

## 问题

在全局 `mcp.json` 里配置一个局域网 MCP server：

```json
{
  "version": 1,
  "servers": {
    "sql-agent": {
      "label": "SQL Agent",
      "enabled": true,
      "transport": "http",
      "url": "http://10.76.13.161:4041/mcp"
    }
  }
}
```

CLI 每次发送前重载配置都提示：

```
MCP 配置 C:\Users\<user>\AppData\Roaming\Answra\mcp.json 的 servers.sql-agent 无效：
url: Invalid URL；已忽略该条目。
```

配置本身完全合法：`new URL("http://10.76.13.161:4041/mcp")` 可解析，协议是 `http:`。被拒绝的是校验规则，不是用户输入。同类地址（`http://localhost:3000/mcp`、`http://[::1]:8080/mcp`、`http://192.168.1.20:8080/mcp`）全部同样被拒，等于让本地/内网 MCP server 无法配置。

## 涉及范围

- 代码/模块：`packages/shared/src/schema/mcp.ts`（`httpServerSchema.url`）、`packages/shared/test/mcp.test.ts`
- UI/进程/协议/持久化表面：CLI `/mcp` 面板诊断、`codeCommand.ts` 的重载提示；配置格式本身不变
- 相关 Note：[2026-12-03-cli-mcp-panel.md](../feature/2026-12-03-cli-mcp-panel.md)、[2026-12-03-cli-mcp-hot-reload.md](../feature/2026-12-03-cli-mcp-hot-reload.md)

## 根因

`url` 字段用的是 `z.httpUrl()`。zod 4.6 起该格式除了「可解析 + http/https」之外，还要求主机名是「至少两段、带两位以上字母 TLD 的域名」：

```text
^(?=.{1,253}$)([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$
```

IP 字面量、`localhost`、IPv6 方括号地址都不匹配该正则，
于是被统一报成 `Invalid URL`——报错文案指向 URL 语法，实际失败的是主机名形态，误导排查。

MCP 的 http 传输面向内网/本机服务是常态（`localhost`、局域网 IP、容器网络），这条规则与产品场景直接冲突。

## 决定

`url` 的校验口径改为「可被 `new URL` 解析且协议为 `http:` / `https:`」，主机名形态不设限；
内网、`localhost`、IPv6 与公网域名一律等价接受。拒绝范围只保留真正不可用的值（非 URL、非 http/https、超长）。

## 修复

`url` 改为 `z.url({ protocol: /^https?$/, error: "url 必须是 http/https 地址" }).max(2_048)`：
zod 只校验「可被 URL 解析 + 协议匹配」，主机名形态（域名、IPv4、IPv6、`localhost`）不在这里限制，
交给传输层在实际连接时判定。

保留 `2_048` 长度上限和 http/https 协议限制，仍然拒绝 `ftp://`、裸主机名（`mcp.example.test/mcp`）等真正不可用的值。

## 后果与防回退

- 校验从「主机名必须是公网域名」放宽到「可解析的 http/https URL」，包含局域网、`localhost`、IPv6 端点。
- 错误文案改为 `url 必须是 http/https 地址`，不再把主机名问题伪装成语法问题。
- 不引入 DNS/host 可达性校验：配置期无法判断网络可达性，连接失败仍由 MCP client 的运行时诊断负责。
- 禁止再次用 `z.httpUrl()` 校验用户可配置的端点地址；任何需要「http/https URL」的地方都应复用同一 refine 语义。

## 验证

- 新增 `packages/shared/test/mcp.test.ts` 用例：
  - `accepts LAN, localhost and IPv6 http endpoints`：`10.76.13.161`、`localhost`、`[::1]`、域名四种主机全部解析成功且无诊断；
  - `rejects non-http and unparseable urls`：裸主机名与 `http://` 仍进 `diagnostics`。
- `pnpm --filter @answra/shared exec vitest run test/mcp.test.ts`：11 项通过。
- 实机验证：把上述 `mcp.json` 放回 `%APPDATA%\Answra\mcp.json`，CLI 启动后不再出现 `servers.sql-agent 无效`。

## 曾考虑的替代方案

- **保留 `z.httpUrl()`、要求用户把 MCP server 暴露成域名：** 舍弃。内网服务本来没有域名，强制反代/TLS 域名是把校验便利转嫁成部署成本，与 MCP 的本地工具定位相悖。
- **用 `z.url()` 再自己判断协议前缀：** 舍弃。`HTTP://` 这类大写协议与 `http://` 缺主机的边界要自己维护，容易比 zod 的 `protocol` 选项更松或更严；直接传 `protocol` 正则由 zod 统一处理。
- **完全去掉 URL 校验，交给传输层：** 舍弃。`ftp://`、裸字符串这类明显错误应在配置解析期给出可定位的诊断，而不是等到连接时报底层错误。
- **解析期做可达性探测（DNS/TCP）：** 舍弃。解析是纯函数、每次发送前都会执行，加网络探测会让配置加载变慢且不确定；可达性属于运行时职责。
