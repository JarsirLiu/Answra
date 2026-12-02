# Note：修复 Bot 装配层丢弃宿主注入的 profile

状态：已实施

## 问题

`912c7b1`（browser tools）让 desktop 在 `apps/agent/src/host.ts` 里给 Conversation Bot 注入 `BROWSER_CHAT_PROFILE`，用它给 `general-chat` 追加 `browser.js` 工具授权。但这条链在中间层断掉了：

```
host.ts  profile: BROWSER_CHAT_PROFILE
  → conversation/bots/index.ts  createConversationBots(profile)
    → bots/registry.ts  createGeneralConversationBot(BotFactoryDeps)   ← 没有 profile 字段
      → bots/general/bot.ts  createGeneralBot()   ← profile 已丢失
        → profile 永远是 CHAT_PROFILES["general-chat"]
```

后果：

- desktop 注册了 `browser.js` 工具，但会话 Bot 的 profile 从未包含它，`tools.authorize` 不会授权，模型调用不到该工具。浏览器工具在 desktop 会话中实际不可用。
- CLI 与测试不注入浏览器端口，行为看起来正常，因此没有暴露问题。
- 同时存在的 `conversation/agent.ts` 与 `conversation/bots/{create,general}.ts` 是 `ce3d034`（bot 注册中心重构）遗留的重复定义：前者的工厂没有任何调用者，后两者已无引用。它们让“profile 从哪一层进来”更难判断，也容易让人误以为 `conversation/` 仍是 Bot 定义的归属地。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/bots/registry.ts`：`BotFactoryDeps` 增加 `profile?: ConversationAgentProfile`，由 `createGeneralConversationBot` 原样转发。
  - `apps/agent/src/conversation/bots/index.ts`：显式转发 `profile`，不再依赖对象展开携带未声明字段。
  - `apps/agent/src/conversation/application.ts`：`CONVERSATION_TEAM_ID`、`CONVERSATION_AGENT_ID` 改从 `../bots/general/agent` 导入。
  - 删除 `apps/agent/src/conversation/agent.ts`、`apps/agent/src/conversation/bots/create.ts`、`apps/agent/src/conversation/bots/general.ts`。
- 测试：新增 `apps/agent/test/conversation/conversationBots.test.ts`。
- UI/进程/协议/持久化表面：无变化；desktop 会话的 `browser.js` 授权从“注册了但不可用”恢复为可用。
- 相关 Note：
  - [Browser 工具接入](../../implemented/feature/2026-11-29-browser-agent-tools.md)
  - [Bot 注册中心架构重构](../../proposed/architecture/2026-11-20-bot-registry-refactoring.md)
  - [删除重复的 coding Bot 定义](../../implemented/simplification/2026-12-01-coding-bot-definition-dedup.md)

## 根因

1. `BotFactoryDeps` 只声明了 `agentRuntime/store/tools/skills/instructions`，没有 `profile`。
2. `conversation/bots/index.ts` 用 `...(profile === undefined ? {} : { profile })` 传入。对象展开会携带多余属性，TypeScript 不做多余属性检查，所以 `typecheck` 通过，运行时被 `createGeneralConversationBot` 的形参丢弃。
3. 现有测试只断言 `BROWSER_CHAT_PROFILE.systemPrompt` 与 `general-chat` 相同，没有任何测试断言 profile 真的到达 Bot 的 `policy`。

## 修复

- `BotFactoryDeps` 显式声明 `profile?: ConversationAgentProfile`；`createGeneralConversationBot` 直接把 `deps` 交给 `createGeneralBot`，由 `ConversationBotOptions.profile` 接收。
- `createConversationBots` 把宿主传入的 `profile` 显式转发，保持“宿主注入什么就用什么”。
- 删除三份无引用/重复的 Bot 定义，`conversation/` 只保留会话编排与装配入口，常量从 `bots/general/agent` 取。
- 新增回归测试：注入 `BROWSER_CHAT_PROFILE` 时 Bot 的 `policy` 必须是该对象且 `tools` 含 `browser.js`；不注入时回落到 `general-chat` 且不含 `browser.js`。

## 决定

- 宿主可注入的装配字段必须在接收方类型中显式声明并由装配层原样转发；`BotFactoryDeps` 现在包含 `profile?`。
- Bot 定义与常量只保留在 `bots/general/`；`conversation/` 只做会话编排和装配入口，不再持有第二份定义。
- 以测试保护这条链：断言 Bot 的 `policy` 引用，而不是 profile 的文本内容。

## 影响表面

- desktop Conversation 会话：`browser.js` 真正进入授权工具集，浏览器操作工具可用。
- CLI 与其它未注入浏览器端口的宿主：仍用 `general-chat`，工具面不变。
- `@answra/agent/composition` 导出的 `createGeneralConversationBot` 现在接受 `profile`，不再静默丢弃。

## 移除内容

- `apps/agent/src/conversation/agent.ts`：`bots/general/agent.ts` 的重复定义（`GENERAL_IDENTITY`、`GENERAL_DISCOVERY`、`CONVERSATION_AGENT_ID`、`createConversationAgentDefinition`）。工厂无调用者，仅 `CONVERSATION_AGENT_ID` / `CONVERSATION_TEAM_ID` 被 `conversation/application.ts` 使用，已改指 `bots/general/agent`。
- `apps/agent/src/conversation/bots/create.ts`、`apps/agent/src/conversation/bots/general.ts`：`bots/general/bot.ts` 的重复工厂，`conversation/bots/index.ts` 已改指 `bots/registry`，两者无引用。

## 重新引入条件

- `conversation/` 下不得重新出现 Bot 定义或第二套 Bot 工厂；需要新 Bot 时在 `bots/<domain>` 定义，由 `bots/registry` 装配。
- 装配层新增宿主可注入字段时，必须在接收方的类型里显式声明并转发；不得依赖对象展开把未声明字段“顺带”传下去。

## 曾考虑的替代方案

- **只改 `conversation/bots/index.ts`，直接调 `createGeneralBot` 并传 profile**：舍弃。`bots/registry.createGeneralConversationBot` 通过 `composition.ts` 对外导出，其它客户端仍会踩同一个坑；根因在 `BotFactoryDeps` 缺字段，不在某一个调用点。
- **保留 `conversation/agent.ts` 作为兼容适配层**：舍弃。它的工厂没有调用者，保留只会继续与 `bots/general/agent.ts` 漂移；常量直接改指 `bots/general/agent` 即可。
- **开启 `exactOptionalPropertyTypes` 或禁用对象展开来让类型系统报错**：舍弃。前者不能阻止“未声明字段经 spread 传入”，后者改动面覆盖全仓；显式声明字段 + 一条断言 profile 到达 Bot 的测试更直接。
- **把 `browser.js` 塞进 `general-chat` 默认 profile**：舍弃。没有注入浏览器端口的宿主会在 `authorize` 处 fail-fast，`2026-11-29-browser-agent-tools.md` 已明确禁止。

## 后果与防回退

- desktop 的浏览器工具依赖 `host.ts` → `createConversationBots` → `BotFactoryDeps.profile` → `createGeneralBot` 这条链；任何一层去掉 `profile` 转发，`browser.js` 会重新变成“注册了但不可用”，且 `typecheck` 不会报错。
- `apps/agent/test/conversation/conversationBots.test.ts` 是这条链的守卫：它断言的是 Bot 的 `policy`，不是 profile 文本。
- `conversation/` 不再拥有 Bot 定义；看到该目录新增 `create*AgentDefinition` 或 `create*Bot` 即视为回退。

## 验证

- `apps/agent/test/conversation/conversationBots.test.ts`：2 项通过。
- 回归有效性：临时让 `createGeneralConversationBot` 丢弃 `profile` 后重跑，该测试失败（`policy` 为 `general-chat`、`tools` 缺少 `browser.js`），恢复转发后通过。
- `pnpm --filter @answra/agent typecheck` 与 `pnpm verify`：见本次提交门禁结果。

## 风险

- 本次只修复 profile 转发，没有实机验证 desktop 浏览器工具调用链；`browser.js` 仍需要桌面注入浏览器端口，缺端口时按既有约定不注入该 profile。
- 删除 `conversation/agent.ts` 后，`2026-11-12-bot-catalog-and-conversation-selection.md` 等早期提案中对该路径的描述已成为历史；以代码和本 Note 为准。
