# 暂停自动保真校验设计

## 目标

暂时关闭所有生图流程中的自动保真校验。图片保存成功后直接视为生成成功，并立即允许查看、选择和保存。现有保真 Provider、校验服务、报告、人工确认和重试代码全部保留，未来可通过配置重新启用。

## 范围

本次覆盖所有会自动进入保真校验的生成流程，包括：

- 最终套图生成；
- 单图位生成；
- 精确编辑生成；
- 服务重启后对待校验任务的恢复。

普通单张生成如果本来就不需要保真校验，其行为保持不变。

## 功能开关

新增环境变量：

```env
FIDELITY_VERIFICATION_ENABLED=false
```

只有值明确为 `true` 时才启用自动保真校验。变量缺失、为空或为其他值时均视为关闭，确保当前部署无需先修改真实 `.env` 也会停止自动校验。

项目根目录 `.env.example` 增加该变量及中文说明。

## 关闭时的生成流程

生成供应商返回图片并完成本地保存后：

1. 不进入 `verifying` 状态；
2. 不调用商品保真或精确编辑保真 Provider；
3. 不创建新的保真报告；
4. Slot 直接进入 `succeeded`；
5. Job 按现有汇总规则进入 `succeeded` 或相应终态；
6. Version 写入 `verificationStatus: "not_required"`；
7. 记录普通的 `generation.succeeded` 审计事件；
8. UI 立即显示生成图，并允许选择和保存。

## 开启时的生成流程

当 `FIDELITY_VERIFICATION_ENABLED=true` 时，保持现有行为：

- Prompt 套图进入商品保真校验；
- 精确编辑进入精确编辑保真校验；
- 校验结果仍可能为 `passed`、`manual_review_required` 或 `failed`；
- 报告、人工确认和重新校验接口继续工作。

## 版本使用规则

需要保真状态的生成版本在以下任一条件成立时可以被选择、保存或采用：

- `verificationStatus === "passed"`；
- `verificationStatus === "not_required"` 且自动保真开关当前关闭。

开关重新开启后，新版本必须走正常保真流程。历史 `not_required` 版本仍保留其生成时语义，不自动补做校验。

## 服务重启恢复

当开关关闭时，如果恢复逻辑发现已保存图片但 Slot 仍处于 `verifying`：

- 不再调用保真服务；
- 将版本改为 `not_required`；
- 将 Slot 完成为 `succeeded`；
- 保留已有 Asset、Version 和上游任务信息。

## 当前六张图片的定向修复

实施完成并验证代码后，对当前最新一批六个 APIMart Job 做一次定向修复。执行前重新读取数据库并确认每个目标：

- 属于同一套当前任务；
- 状态为 `manual_review_required`；
- 只有一个已完成 Slot；
- Slot 具有 `assetId` 和 `versionId`；
- 对应 Asset 与 Version 均存在。

确认后执行：

- Slot 状态改为 `succeeded`；
- 清除 Slot 的保真阻断字段，保留 `verificationReportId` 供历史追溯；
- Job 汇总状态改为 `succeeded`；
- Version 的 `verificationStatus` 改为 `not_required`；
- Prompt Suite 汇总条目同步为 `succeeded` 和 `not_required`；
- 不删除 Asset、Version、上游任务 ID、已有保真报告或审计记录。

如果目标不再满足上述条件，停止修复并报告，不扩大到其他历史记录。

## 验证

自动化测试覆盖：

- 开关缺失时保存后直接成功；
- 开关为 `false` 时不调用两类保真服务；
- 开关为 `true` 时保持原有校验行为；
- 关闭时恢复 `verifying` Slot 会直接完成；
- `not_required` 版本可以选择和保存；
- 现有 `passed`、`manual_review_required`、`failed` 行为在开关开启时不回退；
- UI 对 `succeeded/not_required` 显示图片且不展示保真阻断控件。

完成专项测试后，使用本地 PostgreSQL 运行完整 `npm run verify`。不调用真实生图或保真模型。
