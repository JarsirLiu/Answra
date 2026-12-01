# Note：任务中心纯领域最小切片

状态：已实施

## 问题

任务需要拥有独立于 Agent runtime 和会话 transcript 的生命周期。若从 `apps/agent` 开始实现，任务账本和生命周期会被误认为 Agent 底座的一部分，后续更换执行器或复用在其他系统时会产生错误依赖。

## 涉及范围

- 代码/模块：`packages/task-center/`
- UI/进程/协议/持久化表面：无宿主接线、无 UI、无 worker DTO、无 durable 数据库；内存 store 只用于测试/早期组合。
- 相关 Note：[任务中心架构提案](../../proposed/architecture/2026-12-01-agent-task-center.md)、[任务中心 PRD](../../proposed/feature/2026-12-01-agent-task-center-prd.md)

## 决定

- 新建 `@answra/task-center` 纯 TypeScript 包，只依赖 `@answra/shared`，与 Agent、CLI、desktop、UI、Node 内置和具体数据库解耦。
- 包持有用户任务记录、生命周期状态、任务摘要和检查历史；通过 `TaskStore` 与 `TaskExecutionPort` 端口连接存储和执行者。
- `TaskCenter` 提供任务创建、列表、取消和手动执行一次检查；单个实例内阻止同一任务重复启动检查，结果通过 revision compare-and-set 写回，取消或其他写入先完成时，迟到结果不能覆盖。该内存级机制不提供跨实例的原子 claim。
- `MemoryTaskStore` 仅从 `@answra/task-center/testing` 暴露。它不是持久化实现，不支持重启恢复或跨进程 claim。
- Agent 暂不适配 `TaskExecutionPort`。实际回到关联会话的 task-trigger 需要另行核实并实现，不以普通 user Turn 冒充。

## 影响表面

- 新增 `@answra/task-center` workspace 包及其公开领域入口。
- 更新仓库依赖方向与 README 包结构目录。
- Agent runtime、desktop、CLI、worker 协议和用户界面没有接入变化。

## 曾考虑的替代方案

- **把任务域放进 `apps/agent/src/task/`：** 舍弃。任务实体和生命周期不依赖 Agent；Agent 是可替换执行方。放在 Agent 会让应用层产品事实与运行时强耦合。
- **直接在首刀实现 SQLite 和宿主面板：** 舍弃。当前先验证纯领域契约和执行结果语义；持久化生命周期、迁移和跨宿主 claim 要独立 Note 与测试，避免把尚未稳定的领域模型写入用户数据。

## 验收标准

- 可观察结果：调用方可独立创建并查询任务，委托一次检查，并保存摘要、检查结果和完成/等待用户状态。
- 自动化验证：测试覆盖字段校验、执行结果写回、执行失败不改任务、同实例重复执行保护及执行期间取消后丢弃迟到结果；架构检查验证 package 依赖边界。
- 需要的实机验证：无；本切片没有宿主或系统能力。

## 后果与防回退

- 该包当前是易替换的领域内核，不构成可供用户使用的任务中心，也不声称数据 durable 或支持自动扫描。
- 不得从 Agent、CLI、desktop 或数据库类型反向依赖进 `@answra/task-center`；适配只能由上层组合根持有。
- 增加 SQLite、Agent session adapter、任务调度或 UI 前，分别补足对应的实现 Note 与行为测试。

## 验证

- `pnpm --filter @answra/task-center typecheck`
- `pnpm --filter @answra/task-center test`
- `pnpm architecture:check`
