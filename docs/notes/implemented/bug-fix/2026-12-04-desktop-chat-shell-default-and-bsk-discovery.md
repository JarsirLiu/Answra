# Note：桌面无工作区时 shell 回退主目录，并修正 browser-skill 的 bsk 定位

状态：已实施

> 2026-12-18 起本 Note 中的 bsk 定位与安装指引随 BrowserSkill 退役。无工作区时 shell 默认目录的决定继续有效。当前 Skill 退役见[退役决定](../feature/2026-12-18-retire-tencent-browser-skill.md)。

## 问题

桌面 AI 对话默认不选「笔记本」工作区，`workspaceRoot` 为 `null`。`RunCommand` 原先在这种状态下直接拒绝执行：

```text
执行命令前请先选择工作区目录，或提供绝对 workdir
```

browser-skill 的第一步是 `bsk --version` / `bsk status` / `bsk doctor`，都依赖 `RunCommand`。因此用户只是想用真实浏览器时，流程会在环境检查阶段就失败，必须先回到「笔记本」选一个目录，和「快速对话」的产品预期冲突。

另一个独立问题是 bsk 已经装在已知位置，skill 却用裸命令判断：

- 本机实际路径：`C:\Users\341596\AppData\Local\Answra\bsk\bsk.exe`
- `SKILL.md` 第一步写的是 `bsk --version`，依赖 PATH；安装脚本明确不要求用户改 PATH
- 模型因此误判「没有找到 bsk」，又走了一次下载/安装，增加时间和网络失败面

## 根因

1. `resolveShellWorkdir` 把 `workspaceRoot === null` 当成“没有默认 cwd”，直接抛 `invalid-input`；桌面 AI 对话默认不选工作区，于是任何不带绝对 `workdir` 的命令都会失败。
2. `browser-skill` 的环境检查用了裸 `bsk --version`，而安装脚本只把 bsk 放到固定目录、不写 PATH；模型无法在 PATH 里找到已安装的 bsk，误判为未安装并重复下载。

## 修复

1. `resolveShellWorkdir` 在无工作区时用 `os.homedir()` 作为默认根目录，空 `workdir` 和相对 `workdir` 都以主目录为基线；绝对 `workdir` 行为不变。
2. `workspaceContext.ts` 和 RunCommand 描述同步说明“命令默认主目录、文件读取仍用绝对路径”。
3. `browser-skill/SKILL.md` 第一步改为先查 Windows `%LOCALAPPDATA%\Answra\bsk` 或 macOS/Linux `~/.local/bin`，找到后用绝对路径；`references/commands.md`、`references/install.md` 同步同一规则。

## 涉及范围

- 代码/模块：
  - `apps/agent/src/core/tool/builtin/runCommand/shell/workdir.ts`：无工作区时默认 cwd 改为用户主目录；相对 `workdir` 以主目录为基线。
  - `apps/agent/src/core/tool/builtin/runCommand/environment.ts`、`tool.ts`：`workdir` 描述同步默认规则。
  - `apps/agent/src/conversation/turn/workspaceContext.ts`：无工作区上下文说明命令默认在主目录运行，但查看文件仍用绝对路径。
  - `packages/skills/browser-skill/SKILL.md`、`references/commands.md`、`references/install.md`：先用已知绝对路径找 bsk，找不到再安装；所有命令继续用绝对路径。
- UI/进程/协议/持久化表面：不改频道、事件、transcript 或持久化；只改工具执行默认值与 skill 正文。
- 相关 Note：
  - [Shell 工具与 Session Runtime](../feature/2026-11-09-shell-tools-and-session-runtime.md)
  - [内置 BrowserSkill skill](../feature/2026-11-30-browser-skill-integration.md)
  - 桌面 WebSearch 与 BrowserUse 工具（独立 feature Note）

## 影响表面

- **用户行为**：桌面 AI 对话没选工作区时，`bsk --version` 等命令会直接在用户主目录运行，不再先报「请选择工作区」。
- **Agent 行为**：browser-skill 先查 Windows `%LOCALAPPDATA%\Answra\bsk` / macOS、Linux `~/.local/bin`，找到后所有命令用绝对路径；只有确实不存在时才安装。
- **安全边界**：工作区仍然只是默认 cwd，不是访问边界；shell 本身没有 sandbox 或审批，回退主目录不扩大权限，只改变默认起点。
- **不触及**：browser-skill 的 bsk 协议、浏览器扩展、内置 BrowserUse、WebSearch/WebFetch 均不变。

## 决定

1. **无工作区时 `RunCommand` 回退到用户主目录**：桌面快速对话不应为了跑一条环境检查命令强制用户先选工作区。相对 `workdir` 也以主目录为基线；绝对 `workdir` 行为不变。
2. **文件读取仍要求绝对路径**：`Read`/`Grep` 没有主目录兜底，避免模型在未选择工作区时误扫整个用户目录；工作区上下文明确区分「命令默认」和「文件必须绝对路径」。
3. **browser-skill 先定位已安装的绝对路径**：安装脚本本来就把 bsk 放在固定位置，skill 不应依赖 PATH；先查已知位置，找不到或版本命令失败才重新安装。

## 曾考虑的替代方案

- **保持失败，提示用户先选工作区：** 舍弃。桌面 AI 对话是快速入口，为了 `bsk --version` 强制切到「笔记本」选目录，使用成本高于收益。
- **只支持 `workdir: "~"` 展开：** 舍弃。模型仍要记得传 `workdir`，第一次调用照样失败；直接给默认 cwd 更稳。
- **无工作区时用进程 cwd 或临时目录：** 舍弃。进程 cwd 是 Answra 安装目录，临时目录对用户没有意义；用户主目录是更自然的默认位置。
- **让 `RunCommand` 扫描 PATH 找 bsk：** 舍弃。安装脚本明确不写 PATH，扫描结果不确定；已知安装目录才是稳定事实。
- **把 bsk 绝对路径写死进 skill 正文：** 舍弃。路径跨平台不同，写规则而不是写某一台机器的路径。

## 后果与防回退

- 桌面无工作区时命令会落在用户主目录；如果后续要增加命令审批或沙箱，必须把「默认 cwd」和「访问边界」分开设计，不能把主目录回退误当成安全边界。
- `workspaceContext.ts` 的「无工作区」文案必须同时保留两条事实：命令默认主目录、文件读取必须绝对路径；删掉任何一条都会让模型产生错误预期。
- browser-skill 的环境检查不得再改回裸 `bsk`；新增平台安装路径时同步更新 `SKILL.md` 与 `references/install.md`。
- 本次没有增加代理、多 IP 回退或更长重试预算；模型 API 连接超时仍按独立网络问题处理。

## 验证

- `pnpm --filter @answra/agent exec vitest run test/core/tool/shell test/core/skill/browserSkillBuiltin.test.ts test/conversation/turn/workspaceContext.test.ts`：覆盖主目录回退、相对 workdir、skill 绝对路径检查与无工作区上下文。
- `pnpm --filter @answra/agent typecheck`：无 TS 错误。
- `pnpm notes:hint`：Note 检查通过。
- 待实机验证：桌面 AI 对话不选工作区，直接要求用真实浏览器，模型应先找到 `%LOCALAPPDATA%\Answra\bsk\bsk.exe` 并执行 `--version`，不再触发下载。
