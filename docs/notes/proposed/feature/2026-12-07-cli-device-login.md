# Note：CLI 设备码登录与凭据存储

状态：提案

## 问题

CLI 现在的账号登录只支持「浏览器授权 + `127.0.0.1` 一次性回调 + OS keychain」：

- `apps/cli/src/remote/auth/remoteAuthService.ts` 通过 `createAuthorizationCallback` 注入本地回调；组合根没有注入时才走 `promptCode`。
- `apps/cli/src/remote/auth/keychainServiceAuthStore.ts` 在 keychain 不可用时 fail-closed，不回退文件。
- `apps/cli/src/cli/authCommand.ts` 与 TUI `/login` 都会尝试打开系统浏览器，打不开就报错。

这导致 CLI 部署在无浏览器的服务器上时无法登录：服务器上没有可打开的浏览器，回调监听的 `127.0.0.1` 也不是用户浏览器所在机器的回环。即使把 CLI 装在 Answra 网站服务器上，结论也一样——浏览器回调永远到不了服务器进程。

同时，桌面端和 CLI 各自保存一份 token：

- 桌面：`safeStorage` 加密的 `userData/desktop-auth.bin`。
- CLI：OS keychain 的 `Answra/remote-service-auth`。

用户希望「登录一次，桌面和 CLI 都能用」，但把桌面 token 直接复制给 CLI 在这套后端里是错的：

1. `gateway/internal/service/auth_service.go` 的 `RefreshTokenPair` 每次刷新都轮换并删除旧 refresh token；两个进程共享同一个 refresh token 会互相作废，甚至触发 reuse detection 撤销整个 token family。
2. `gateway/internal/server/middleware/session_binding.go` 在开启会话绑定时按 IP/UA 校验；桌面和 CLI 的 UA 必然不同，第二个客户端一请求就会 401 并撤销 family。

所以需要一条正确的统一登录链路：**网页会话是唯一登录源，每个客户端各自换取自己的 token**。桌面继续使用现有回调；CLI 改为设备码（Device Authorization Grant），并只使用一个明确的凭据存储实现，不做运行时回退。

本提案接续并替代旧否决记录中「暂不采用 Device Code」的部分：[CLI 设备登录与远程服务准入旧提案](../../rejected/architecture/2026-11-14-cli-device-login-and-remote-service-auth.md)。旧提案否决的是「用设备码替换自动回调、退化成手动复制授权码」；本提案不要求复制授权码，设备码由 CLI 轮询自动完成。

## 涉及范围

### Answra（本仓库，CLI 侧）

- `apps/cli/src/remote/auth/remoteAuthService.ts`：设备码登录编排、加锁刷新与登出，移除 CLI 的本地回调分支。
- `apps/cli/src/remote/auth/deviceAuth.ts`（新增）：设备码申请与单次轮询的状态映射。
- `apps/cli/src/remote/auth/authPayload.ts`（新增）：token 对与账户字段解析。
- `apps/cli/src/remote/auth/serviceAuthHttp.ts`（新增）：超时、envelope 解包与 HTTP 错误分类。
- `apps/cli/src/remote/auth/serviceAuthErrors.ts`（新增）：登录错误类型。
- `apps/cli/src/remote/auth/store/fileServiceAuthStore.ts`（新增）：单一 0600 文件存储。
- `apps/cli/src/remote/auth/store/authStoreLock.ts`（新增）：跨进程锁。
- `apps/cli/src/remote/auth/store/serviceAuthStore.ts`：凭据端口，含 `withLock`。
- `apps/cli/src/remote/auth/legacyKeychainCleanup.ts`（新增）：登录成功后清理旧 keychain 条目。
- `apps/cli/src/remote/auth/serviceEndpoints.ts`：设备码端点常量，删除回调 URL 构造。
- `apps/cli/src/main.ts`：注入文件存储，不再注入 keychain 服务准入存储。
- `apps/cli/src/cli/authCommand.ts`、`apps/cli/src/tui/runTui.tsx`：`/login` 的设备码交互与 notice。
- `apps/cli/src/remote/auth/localAuthCallback.ts`、`keychainServiceAuthStore.ts`：删除。
- `scripts/architecture/architecture-check.mjs`：移除 CLI 回调白名单与断言。
- `apps/cli/test/remote/**`、`apps/cli/test/tui/**`、`apps/cli/test/cli/**`：设备码、存储、刷新锁、TUI notice 与 CLI 输出测试。

### AnswraSite（由网站侧同步实现，本 Note 给出契约）

- `gateway/ent/schema/device_authorization.go`（新增）。
- `gateway/internal/deviceauth/`（新增领域包：状态机、码生成、Store 端口、用例）。
- `gateway/internal/repository/device_authorization_repo.go`（新增 Ent 适配器）。
- `gateway/internal/handler/auth_device.go`（新增投递层）。
- `gateway/internal/server/routes/device_auth.go`（新增路由与限流）。
- `gateway/internal/pkg/pkce/`（新增，桌面端与设备码共用）。
- `web/src/app/[locale]/device/page.tsx`（新增）：授权确认页；`next.config.mjs` 把 `/device` 短链重定向到默认语言页面并保留查询参数。
- `web/src/app/api/cli/device/{approve,deny}/route.ts`（新增）：BFF（lookup 由服务端页面直连网关，不设 BFF）。
- `web/src/features/auth/device/{model,api}.ts`、`web/src/features/auth/components/device-authorize.tsx`（新增）。
- `web/messages/**`：中英文文案。

### 表面

- UI：CLI `/login`、TUI 欢迎区与 notice、网站 `/device` 页。
- 协议：新增 5 个设备码端点；不修改 `AgentCommand` / `AgentFrame` / IPC / remote frame。
- 持久化：新增 `device_authorizations` 表；CLI 新增 `service-auth.json` 文件；不改 transcript / SQLite 会话库。
- 桌面端：**不改**。桌面继续走 `/desktop/authorize` + `127.0.0.1` 回调。
- 相关 Note：
  - [CLI 欢迎页与账号登录交互](../../implemented/feature/2026-11-14-cli-welcome-and-auth-flow.md)
  - [CLI 一次性 OAuth 环回回调例外](../../implemented/architecture/2026-11-14-cli-loopback-auth-callback.md)
  - [CLI 设备登录与远程服务准入旧提案](../../rejected/architecture/2026-11-14-cli-device-login-and-remote-service-auth.md)

## 提案

### 1. 边界：账号统一，凭据不共享

| 客户端 | 登录方式 | token 存储 | 是否共享 token |
| --- | --- | --- | --- |
| 桌面 | 系统浏览器 + `127.0.0.1` 回调 + PKCE | `safeStorage` 文件 | 否 |
| CLI（有浏览器/服务器） | 设备码 + 轮询 + PKCE | CLI 自己的 0600 文件 | 否 |
| 网站 | 邮箱/密码、OAuth、2FA | httpOnly Cookie | — |

「统一登录」的含义是：

- 同一个 Answra 账号；
- 同一个网页登录会话（浏览器 cookie）；
- 每个客户端各自拿一份 token 和 refresh token；
- 不做跨机共享。

同一台机器上，桌面登录后浏览器已有 cookie，CLI `/login` 只需在 `/device` 页点一次「允许」，不输密码。服务器上没有共享 cookie，必须在手机或另一台电脑上确认一次；这是设备码要解决的场景。

### 2. CLI 只保留一条登录链路

不保留「有浏览器走回调、没浏览器走设备码」的双路径：

- 删除 CLI 的 `localAuthCallback.ts` 与 `createAuthorizationCallback` 注入；
- 删除 `remoteAuthService` 的 `promptCode` 分支；
- `/login` 与 `answra auth login` 统一走设备码；
- 桌面端的回调逻辑不受影响（桌面有自己的 `callbackChannel`）。

这样 CLI 只有一条实现、一套错误语义，不靠环境探测决定登录协议。

### 3. 设备码流程

```text
CLI                                              Gateway / Web
 │  POST /api/v1/auth/device/code                  │
 │  { client_id, device, code_challenge }          │
 │ ──────────────────────────────────────────────> │
 │  { device_code, user_code,                      │
 │    verification_uri, verification_uri_complete, │
 │    expires_in, interval }                       │
 │ <────────────────────────────────────────────── │
 │                                                 │
 │ 终端打印 URL + 代码；TTY 下 best-effort 打开浏览器 │
 │                                                 │
 │ 用户在任何设备打开 /device?user_code=...         │
 │   → 未登录则跳 /sign-in，登录/注册后回到 /device  │
 │   → 页面显示设备名、系统、请求时间                │
 │   → 点「允许」→ POST /auth/device/approve        │
 │                                                 │
 │  每 interval 秒 POST /auth/device/token         │
 │ ──────────────────────────────────────────────> │
 │  { status: "pending" }                          │
 │  { status: "slow_down", interval }              │
 │  { status: "approved", tokens... }              │
 │  { status: "expired" | "denied" | "invalid" }   │
 │ <────────────────────────────────────────────── │
 │                                                 │
 │ 写入 CLI 0600 文件，完成                         │
```

关键点：

- CLI 不监听端口、不要求浏览器访问 `127.0.0.1`；
- 服务器只发出站 HTTPS；
- 用户在任意设备确认，不需要把浏览器会话交给 CLI；
- 设备码是轮询换取，不是最终凭据。

### 4. 服务端契约（AnswraSite）

#### 4.1 通用

- Base：`https://colorect.cloud/api/v1`
- 响应封装：`{ code: number, message: string, data: T | null }`
- `code === 0` 表示成功。
- 所有设备码响应加 `Cache-Control: no-store`。
- 不记录 `device_code` / `user_code` 明文日志。

#### 4.2 数据模型

新增 `device_authorizations`：

```text
id                     int64 primary key
device_code_hash       text unique not null      -- SHA-256(device_code)
user_code_hash         text unique not null      -- SHA-256(normalized user_code)
client_id              text not null             -- 当前只允许 "answra-cli"
device_id              text not null
device_name            text not null
device_os              text not null
code_challenge         text not null
code_challenge_method  text not null             -- "S256"
status                 text not null             -- pending / approved / denied / expired / consumed
user_id                int64 nullable
interval_seconds       int not null default 5
last_polled_at         timestamptz nullable
expires_at             timestamptz not null
approved_at            timestamptz nullable
consumed_at            timestamptz nullable
created_at             timestamptz not null
updated_at             timestamptz not null
```

索引：`device_code_hash`、`user_code_hash` 唯一索引；`expires_at`、`user_id`、`status` 普通索引。

保留：过期/已消费记录保留 7 天供审计，之后由清理任务删除。不要无限增长。

#### 4.3 状态机

```text
pending ──approve──> approved ──token──> consumed
pending ──deny─────> denied
pending ──过期─────> expired
approved ──过期────> expired
```

- `approve` 只接受 `pending`；同一用户重复批准幂等返回成功，其他用户批准返回无效。
- `token` 只接受 `approved`，原子地改为 `consumed` 并签发 token；重复请求返回 `invalid`。
- `deny` 只接受 `pending`；同一用户重复拒绝幂等。
- 任何终态都不再签发 token。

#### 4.4 `POST /auth/device/code`（公开）

请求：

```json
{
  "client_id": "answra-cli",
  "device": { "id": "sha256-or-uuid", "name": "prod-01", "os": "linux" },
  "code_challenge": "43-char-base64url",
  "code_challenge_method": "S256"
}
```

校验：

- `client_id` 必须等于 `answra-cli`；
- `device.id/name/os` 非空，长度与现有 `desktopDevice` 一致；
- `code_challenge` 使用与桌面端相同的 S256 校验；
- `device.id` 只用于展示和审计，不作为安全边界。

响应 200：

```json
{
  "code": 0,
  "message": "ok",
  "data": {
    "device_code": "32-byte-base64url",
    "user_code": "ABCD-EFGH",
    "verification_uri": "https://colorect.cloud/device",
    "verification_uri_complete": "https://colorect.cloud/device?user_code=ABCD-EFGH",
    "expires_in": 600,
    "interval": 5
  }
}
```

生成规则：

- `device_code`：32 字节 CSPRNG，base64url，不显示给用户；
- `user_code`：8 位标准 Crockford Base32（`0123456789ABCDEFGHJKMNPQRSTVWXYZ`），格式 `XXXX-XXXX`；规范化时 `O→0`、`I/L→1`；
- 只存 SHA-256 哈希；
- TTL 10 分钟；`interval` 默认 5 秒。

限流：

- 10 次/分钟/IP；
- 3 次/分钟/`device.id`；
- 使用现有 `RateLimitFailClose`。

#### 4.5 `POST /auth/device/token`（公开）

请求：

```json
{
  "device_code": "...",
  "client_id": "answra-cli",
  "code_verifier": "43-128-char"
}
```

响应 200，按 `data.status` 区分：

```json
{ "code": 0, "data": { "status": "pending" } }
{ "code": 0, "data": { "status": "slow_down", "interval": 10 } }
{ "code": 0, "data": { "status": "expired" } }
{ "code": 0, "data": { "status": "denied" } }
{ "code": 0, "data": { "status": "invalid" } }
```

成功：

```json
{
  "code": 0,
  "data": {
    "status": "approved",
    "device_access_token": "...",
    "device_refresh_token": "...",
    "expires_in": 86400,
    "token_type": "Bearer",
    "user": { "...": "dto.User" }
  }
}
```

行为：

- `device_code` 不存在、哈希不匹配、`client_id` 不匹配、PKCE 不匹配：`invalid`；
- 已过期：`expired`；
- 已拒绝：`denied`；
- 待批准：`pending`，并更新 `last_polled_at`；
- 距上次轮询小于 `interval_seconds`：`slow_down`，`interval` 加 5 秒（上限 60 秒）；
- 已批准：原子消费，调用现有 `GenerateTokenPair(ctx, user, "")`，返回与 `DesktopExchange` 相同的 token 字段；
- 已消费：`invalid`。

`device_code` 是 256 位随机值，返回 `invalid` 不会造成有意义的枚举风险。

限流：

- 60 次/分钟/IP；
- 20 次/分钟/`device_code`；
- 使用 `RateLimitFailClose`。

Token 签发：

- 复用 `AuthService.GenerateTokenPair`；
- 新的 token family；
- session binding 从本次 CLI 请求上下文读取（现有全局 `SessionBindingContext`）；
- 不把桌面端的 token 或 family 交给 CLI。

#### 4.6 `GET /auth/device/lookup?user_code=...`（需登录）

用于授权页在用户点「允许」之前展示设备信息。

响应 200：

```json
{
  "code": 0,
  "data": {
    "device": { "id": "...", "name": "prod-01", "os": "linux" },
    "requested_at": "2026-12-07T10:00:00Z",
    "expires_at": "2026-12-07T10:10:00Z",
    "status": "pending"
  }
}
```

错误：

- 无效、过期、已消费、已拒绝：统一 400 `{ code: 400, message: "授权码无效或已过期", data: null }`，不区分具体原因，避免枚举。

限流：20 次/分钟/IP，10 次/分钟/用户。

#### 4.7 `POST /auth/device/approve`（需登录）

请求：

```json
{ "user_code": "ABCD-EFGH" }
```

响应 200：

```json
{ "code": 0, "data": { "status": "approved" } }
```

规则：

- 只接受 `pending`；
- 绑定 `user_id`，写 `approved_at`；
- 同一用户重复批准：幂等成功；
- 已被其他用户批准：400，统一文案；
- 过期/已消费：400，统一文案。

限流：10 次/分钟/用户，20 次/分钟/IP。

#### 4.8 `POST /auth/device/deny`（需登录）

请求同上，响应：

```json
{ "code": 0, "data": { "status": "denied" } }
```

只接受 `pending`；同一用户重复拒绝幂等。

#### 4.9 安全要求

- `user_code` 规范化：去空格、去 `-`、转大写后再哈希；
- 授权页设置 `Referrer-Policy: no-referrer`，该页不接第三方统计；
- 批准页显示设备名、系统、请求时间，明确写「只有你本人发起的登录才允许」；
- 批准 POST 必须做同源校验（照 `web/src/app/api/desktop/authorize/route.ts`）；
- 不允许 GET 批准；
- 所有设备码端点 `no-store`；
- `client_id` 目前只允许 `answra-cli`，为未来其他客户端保留扩展点；
- 授权页要求网页登录；未登录先跳 `/sign-in`，登录后带 `callbackUrl` 回到 `/device`。

### 5. 网站页面（AnswraSite）

#### 5.1 授权页 `/{locale}/device`

- `getServerSession()` 为 null：`redirect('/{locale}/sign-in?callbackUrl=/{locale}/device?user_code=...')`。
- 读取 `searchParams.user_code`：
  - 有：服务端直接调用网关 `GET /api/v1/auth/device/lookup`，显示设备信息与「允许/拒绝」；
  - 无：显示 8 位代码输入框（自动大写、自动插入 `-`）。
- 状态：
  - `pending`：显示设备 + 两个按钮；
  - `approved`：显示「已授权，请回到终端」；
  - `denied`：显示「已拒绝」；
  - 无效/过期：显示统一文案 + 「重新输入」。
- 不显示 token、不显示用户邮箱以外的敏感信息。

#### 5.2 BFF

新增：

- `POST /api/cli/device/approve` `{ user_code }`
- `POST /api/cli/device/deny` `{ user_code }`

不新增 lookup BFF：页面是服务端组件，直接调网关少一次内部往返，也少一个公开面。路径使用 `/api/cli/device/*`，避免与现有 `api/auth/[...all]` catch-all 语义重叠。

实现方式与 `web/src/app/api/desktop/authorize/route.ts` 一致：

- `cookies()` 取 `ACCESS_COOKIE`；
- 无 token 返回 401；
- `gatewayRequest("/auth/device/...", { method, accessToken, body })`；
- 原样透传 `{ code, message, data }`；
- `Cache-Control: no-store`。

#### 5.3 文案

至少覆盖中英文：

- 「Answra CLI 请求访问你的账号」
- 「设备」「系统」「请求时间」
- 「允许」「拒绝」
- 「已授权，请回到终端」
- 「已拒绝」
- 「授权码无效或已过期」

### 6. CLI 契约

#### 6.1 登录流程

```text
/login 或 answra auth login
  1. 生成 PKCE verifier/challenge 与设备描述（复用现有 device 端口）
  2. POST /auth/device/code
  3. 打印：
       请在浏览器打开：
         https://colorect.cloud/zh/device?user_code=ABCD-EFGH
       授权码：ABCD-EFGH
       等待授权中……
  4. TTY 下 best-effort 打开 verification_uri_complete；失败只提示手动打开
  5. 每 interval 秒轮询 /auth/device/token
       pending    → 继续等
       slow_down  → interval = data.interval
       approved   → 写 store，打印账号
       expired    → 报「授权已过期，请重新登录」
       denied     → 报「已拒绝授权」
       invalid    → 报「授权码无效」
  6. Ctrl+C 中断，不清理服务端记录（TTL 自动过期）
```

- 不再依赖 `openBrowser` 成功；URL 永远先打印。
- 不再使用 `promptCode`。
- 不新增 `--device` 开关；设备码是唯一实现。
- 每次 `/login` 都新建一次设备授权，不做已登录短路：登录是用户显式动作，隐式跳过会让「重新授权」无路可走；需要退出用 `/logout`。

#### 6.2 凭据存储

单一实现：`FileServiceAuthStore`。

路径：

- Linux/macOS：`<configDir>/cli/service-auth.json`
- Windows：`%APPDATA%/Answra/cli/service-auth.json`（沿用 `resolveDefaultConfigDir()`）

格式：

```json
{
  "version": 1,
  "accessToken": "...",
  "refreshToken": "...",
  "expiresAt": 1760000000000,
  "account": "you@example.com"
}
```

约束：

- 目录 `0700`，文件 `0600`（POSIX）；Windows 依赖用户目录 ACL；
- 原子写：同目录临时文件 + `rename`；
- 解析失败视为未登录并删除坏文件；
- 不再使用 keychain；不做 `env → keychain → file` 回退；
- 首次设备码登录成功后，best-effort 删除旧 keychain 条目 `Answra/remote-service-auth`（清理，不导入）。

#### 6.3 跨进程刷新锁

多个 CLI 进程可能同时使用同一个 refresh token。轮换语义下必须避免并发刷新：

- 锁由 `ServiceAuthStore.withLock` 暴露，文件实现是凭据文件同目录的派生锁文件 `service-auth.json.lock`，`O_EXCL` 创建，`0600`；内存 fake 直接执行传入的工作；
- 获取失败每 100ms 重试，最多 10 秒；
- 锁文件 mtime 超过 30 秒视为陈旧，删除后重试；
- 拿到锁后重新读 store：
  - 如果 `expiresAt` 已足够新（其他进程刚刷新），直接使用；
  - 否则调用 `/auth/refresh`，写回新 token，释放锁；
- 登录写入与登出清理同样在锁内执行，避免与刷新交错覆盖；
- 刷新返回 401/无效：清空 store，抛 `RemoteAuthRequiredError`。

#### 6.4 错误文案

- `授权已过期，请重新登录。`
- `已拒绝授权。`
- `授权码无效，请重新登录。`
- `无法连接 Answra 登录服务，请稍后重试。`
- `系统凭据不可用` 不再出现（不再依赖 keychain）

#### 6.5 移除内容

- `apps/cli/src/remote/auth/localAuthCallback.ts`
- `RemoteAuthService` 的 `createAuthorizationCallback` / `promptCode` 分支
- 对应的架构守护白名单与断言
- 相关测试替换为设备码测试

注意：桌面端 `apps/desktop/src/main/auth/*` 的回调链路保留，不在此次移除范围。

### 7. 明确不做

- 不把桌面 token 复制给 CLI；
- 不做 keychain 与文件之间的运行时回退；
- 不做跨机登录态共享；
- 不做终端内注册账号；
- 不做桌面进程作为 CLI 的本地凭据 broker；
- 不做网站配对码（本次选择设备码，理由见替代方案）；
- 不把设备码写进 transcript、SQLite 或模型上下文。

### 8. 落地顺序

1. Gateway：表、service、handler、路由、限流、测试。
2. Web：`/device` 页、BFF、文案。
3. CLI：设备码登录、文件存储、刷新锁、移除回调、TUI 文案、测试。
4. 联调：服务器无浏览器环境跑通 `answra auth login` 与 `answra remote host`。
5. 清理：删除旧 CLI keychain 条目；更新架构守护；按实施结果把本 Note 迁到 `implemented/`。

### 9. CLI 实施状态

CLI 侧已完成并通过 `apps/cli` typecheck、82 个测试文件（589 个用例）与全量 `pnpm verify`：

- 新增 `deviceAuth.ts`、`authPayload.ts`、`serviceAuthHttp.ts`、`serviceAuthErrors.ts`；
- 新增 `store/{serviceAuthStore,fileServiceAuthStore,authStoreLock}.ts`，锁在端口上，由文件实现落地；
- 删除 `localAuthCallback.ts` 与 `keychainServiceAuthStore.ts`，架构守护不再为 CLI 保留监听白名单；
- `/login` 与 `answra auth login` 只走设备码，URL 与代码先打印，浏览器打不开只提示手动打开；
- 登录成功后 best-effort 删除旧 keychain 条目，不读取、不导入；
- TUI 不再有登录码输入分支，`authCodeResolver` 与 `login-code` notice 已移除。

网站侧（`device_authorizations` 表、4 个设备码端点、`/{locale}/device` 页与 BFF）尚未实现，因此本 Note 仍保持「提案」；联调通过后再迁移到 `implemented/`。

## 影响表面

- 用户行为：
  - 服务器上可以完成 CLI 登录，不再依赖 `xdg-open` 和 keychain；
  - 同机 CLI 登录从「自动回调」变为「浏览器点一次允许」，不输密码；
  - 桌面端行为不变。
- CLI 命令：
  - `/login` 与 `answra auth login` 保留；
  - 移除本地回调监听。
- API：新增 4 个设备码端点；不改现有 desktop 端点。
- 持久化：新增 `device_authorizations` 表；CLI 新增 0600 文件。
- 打包：CLI bundle 不再包含 `localAuthCallback`；不新增原生依赖。
- 文档：本 Note；CLI 登录说明与故障排查需补充服务器场景。

## 曾考虑的替代方案

- **共享桌面 token 给 CLI：** 舍弃。`RefreshTokenPair` 轮换旧 token，两个进程会互相作废；`enforceSessionBinding` 开启时 UA/IP 不一致会撤销整个 family。
- **keychain 优先、文件兜底：** 舍弃。用户明确要求不做兜底；两套存储意味着两套失败语义，且服务器上 keychain 永远不可用。
- **网站生成配对码，CLI `--code` 兑换：** 可行，但本次不采用。用户需要把码从网页复制到终端，违背「终端是操作起点」的体验；设备码让用户留在终端、用手机确认。若未来需要「网页先发起」，可复用同一张表与兑换逻辑。
- **网页回调 + 粘贴 URL：** 舍弃。Gateway 的 `validDesktopRedirectURI` 目前只允许 `answra://auth/callback` 与 `127.0.0.1`，要放开网页 callback 需要额外白名单；体验也不如设备码。
- **桌面端作为本地 broker：** 舍弃。要求桌面常驻，增加本地接口和攻击面；服务器场景完全不适用。
- **CLI 内注册账号：** 舍弃。需要新的注册接口、邮箱验证、限流和防滥用；Codex/opencode 也不做。
- **同机零点击 handoff：** 暂缓。桌面登录后写入一次性 grant，CLI 兑换自己的 token；可以减少一次点击，但需要桌面运行、共享文件和额外端点。主链路跑通后再评估。
- **保留 CLI 回调 + 仅服务器走设备码：** 舍弃。正是用户否决的双路径/兜底；两套登录语义会长期分叉。

## 验收标准

- 可观察结果：
  - 无浏览器的 Linux 服务器上，`answra auth login` 打印 URL 与代码，手机确认后 CLI 自动完成；
  - `answra remote host` 能使用该登录态启动；
  - 同一台机器上，桌面登录后 CLI `/login` 只需在网页点一次「允许」；
  - 桌面端登录流程与 token 存储不变；
  - CLI 不再监听本地端口，`architecture:check` 通过；
  - CLI 只读写 `service-auth.json`，不再写 keychain。
- 自动化验证：
  - Gateway：创建/轮询/批准/拒绝/过期/消费/重复消费/PKCE 不匹配/限流；
  - Gateway：数据库中只有哈希，没有明文 code；
  - Web：授权页未登录跳转、lookup/approve/deny、错误状态；
  - CLI：pending → approved、slow_down、expired、denied、invalid；文件 0600/原子写/坏文件；并发刷新只发一次网络请求；
  - `pnpm verify`、`pnpm architecture:check`、CLI 单测与类型检查通过。
- 需要的实机验证：
  - 真实服务器（无 `DISPLAY`、无 keychain）完成一次设备码登录；
  - 手机浏览器完成授权；
  - Windows CLI 与桌面端同机登录；
  - 生产网关限流与会话绑定开关下的行为。

## 风险

- **旧 CLI 兼容：** 已发布的 CLI `v0.1.16` 仍使用 `/desktop/authorize` + `/{locale}/cli/authorize/callback` + `/auth/desktop/exchange`。网站旧的 web 回调链路与网关回调白名单必须保留到最低 CLI 版本升级后再清理；设备码链路是新增，不是替换网站旧页面。
- **会话绑定：** 若网站开启 `session_binding_enabled`，CLI 的 IP/UA 变化会让 refresh 失败并撤销 family。服务器部署应默认关闭该开关，或在后续单独评审「设备 token 不参与 IP/UA 绑定」。本次不改绑定语义。
- **文件明文：** CLI token 以 0600 明文落盘（Windows 靠 ACL）。这是 Codex/opencode 的默认取舍；如果需要更强保护，后续单独做加密，不影响登录协议。
- **并发刷新：** 没有锁会触发 refresh token 轮换竞态；必须实现并测试文件锁。
- **设备码钓鱼：** 攻击者可诱导用户批准自己的设备码。缓解：短 TTL、一次性、授权页展示设备信息、明确文案、限流、不自动批准。
- **URL 泄露：** `verification_uri_complete` 带 `user_code`；页面必须 `no-referrer`、不接统计、不写日志。
- **NAT 限流误伤：** 大量用户共享出口 IP 时，`/device/code` 的 10 次/分钟可能过紧；上线后观察并调整。
- **清理任务：** `device_authorizations` 目前靠 `Create` 时删除 `expires_at < now-24h` 的行；若登录量异常增长，需要补独立清理任务。
- **时钟偏差：** 客户端只用 `expires_in` 的相对时间；服务端以自身时间为准。
- **旧凭据残留：** 切换后旧 keychain 条目不会被读取；登录成功后 best-effort 删除，失败也不影响主流程。
