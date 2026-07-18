# 生成效果与成本统计设计

## 背景

FRAME 已能保存生成任务、图片版本、AI 返修、审核结果和审计日志，但尚未形成完整、稳定的逐图业务结果和成本口径。部分前端反馈仍是演示数据；现有“保存到历史”也不能等同于最终采纳。

第一阶段预计由 3～10 名公司内部人员使用。统计的目的不是建设独立数据仓库，而是在 PostgreSQL 中可靠记录每张生成图片的最终去向、返修路径和全部 AI 调用费用，以便评估生成效率、模型效果和实际成本。

## 目标

- 以每张生成图片为最小统计单位记录业务结果。
- 区分直接采纳、AI 返修后采纳、人工修改后采纳和完全不通过。
- 保留结果变化的完整历史，不用可变字段覆盖旧决定。
- 记录图片生成、Prompt 优化和保真验证三类 AI 调用成本。
- 实际费用优先；没有实际费用时使用有版本的价格规则生成预估费用。
- 提供可筛选的效率、成本、模型对比和原因统计，并支持 CSV 导出。

## 非目标

- 第一阶段不建设独立数据仓库、OLAP 服务或定时 ETL 流水线。
- 第一阶段不要求上传人工修改后的成品，也不统计 Photoshop 等工具中的实际操作时长。
- 第一阶段不自动同步供应商月度账单；Provider 返回的用量或费用可自动记录，人工账单核对作为后续能力。
- 第一阶段不重构现有统一 `records` 表为完整关系型业务表。

## 方案选择

采用“追加式结果事件 + 独立成本记录 + 有版本价格规则”。

结果事件只追加，不删除或覆盖，能还原图片从首次生成到返修、采纳或放弃的过程。成本记录以每次 AI 操作为单位，既保存供应商实际值，也保存系统预估值。统计服务在请求时从 PostgreSQL 聚合；当前规模不维护容易失真的汇总缓存。

## 数据集合

PostgreSQL collection catalog 增加：

```text
generationOutcomeEvents
generationCostRecords
providerPricingRules
```

这些集合继续存储在统一 `records` 表中，并使用现有事务化 Repository 读写。统计子项目依赖 PostgreSQL 并发安全改造先完成。

## 图片结果事件

每次图片结果变化新增一条 `generationOutcomeEvents` 记录：

```text
id
taskId
jobId
slotId
versionId
rootVersionId
outcome
reasonCodes[]
note
actorId
idempotencyKey
createdAt
```

`outcome` 只允许：

- `direct_adopted`：生成版本未经 AI 返修，直接采用。
- `ai_revision_requested`：当前版本需要 AI 返修。
- `ai_revision_adopted`：位于 AI 返修版本链中的版本最终采用。
- `manual_edit_adopted`：生成版本经外部人工处理后采用。
- `rejected`：当前图片完全不采用。
- `decision_reopened`：撤销此前最终结果，重新进入待处理状态。

每张版本的当前结果取该版本最新的有效事件。`decision_reopened` 使此前最终结果失效，但不删除历史。AI 返修通过 `parentVersionId` 连接版本，并用稳定的 `rootVersionId` 聚合同一版本链。

`idempotencyKey` 在同一版本范围内唯一，防止按钮重复点击或网络重试产生相同事件。所有事件记录当前登录用户和时间，并同步追加审计日志。

## 原因标签

`reasonCodes` 允许多选，第一阶段固定为：

```text
product_mismatch
logo_or_text_error
composition_issue
style_mismatch
image_quality_issue
platform_compliance_issue
requirement_changed
other
```

`ai_revision_requested` 和 `rejected` 至少需要一个原因标签。`direct_adopted` 不要求原因。`ai_revision_adopted` 和 `manual_edit_adopted` 可选原因，用于说明原图需要处理的原因。选择 `other` 时必须填写 `note`。

## 用户操作流程

“保存到历史”继续表示暂存候选图，不产生采纳事件。每张生成图片提供明确的结果操作：

1. 直接采纳：写入 `direct_adopted`。
2. AI 修改：要求修改说明和原因，写入 `ai_revision_requested`，再调用现有返修流程。
3. AI 返修版本采纳：写入 `ai_revision_adopted`。
4. 人工修改后采纳：写入 `manual_edit_adopted`。
5. 完全不通过：要求原因，写入 `rejected`。
6. 重新处理：写入 `decision_reopened`，再允许选择新结果。

普通设计人员可以记录自己有权访问任务的结果；管理员和审核角色按现有权限矩阵访问相关任务。结果事件不可由普通用户物理删除。

## AI 成本记录

每次 AI 操作创建一条 `generationCostRecords`：

```text
id
operationType
taskId
jobId
slotId
versionId
provider
model
size
quality
requestCount
outputCount
status
actualAmount
estimatedAmount
effectiveAmount
currency
pricingRuleId
pricingVersion
pricingStatus
upstreamTaskId
idempotencyKey
startedAt
completedAt
createdAt
updatedAt
```

`operationType` 只允许：

- `image_generation`
- `prompt_optimization`
- `fidelity_verification`

在发起 Provider 操作前创建成本记录；操作完成后补充成功或失败状态、输出数量、供应商用量和实际费用。失败调用仍保留，因为供应商可能计费。API Key、Authorization Header、完整上游响应和包含敏感素材的请求体不得进入成本记录。

`idempotencyKey` 和可用时的 `upstreamTaskId + operationType` 用于避免重试、轮询恢复或重复回调导致重复计费。恢复已有上游任务时更新原成本记录，不创建新的提交费用。

## 价格规则与有效费用

`providerPricingRules` 保存：

```text
id
provider
model
operationType
size
quality
unit
unitPrice
currency
version
effectiveFrom
effectiveTo
status
createdBy
createdAt
updatedAt
```

第一阶段支持图片按请求或输出计价，以及文本/验证模型按供应商可提供的用量单位计价。规则按照操作发生时间匹配 Provider、模型、操作类型和可选的尺寸、质量。

成本计算规则：

1. Provider 返回实际金额时，`effectiveAmount = actualAmount`。
2. 没有实际金额但匹配价格规则时，保存 `estimatedAmount`，并令 `effectiveAmount = estimatedAmount`。
3. 找不到价格规则时，`pricingStatus = pricing_missing`，`effectiveAmount` 为空，不得按零元统计。
4. 实际金额后来补齐时更新同一成本记录，保留原预估金额用于差异核对。
5. 实际金额与预估金额的差异超过配置阈值时标记异常。

计算完成时必须把价格规则 ID、版本、币种和金额快照写入成本记录。后续价格变化不得重算历史记录。价格规则修改和人工成本校正必须写入审计日志。

## 版本链成本归集

每次 AI 操作首先归集到对应任务、job 和 slot。图片生成输出完成后补充 `versionId`。Prompt 优化和保真验证成本可以没有独立图片版本，但必须关联任务和对应业务对象。

最终采纳图片的完整成本包括其 `rootVersionId` 版本链上的全部图片生成费用，以及能够明确关联到该任务或图片的 Prompt 优化和保真验证费用。共享于多张图片的调用费用按实际输出数平均分摊；无法合理分摊的费用保留在任务总成本中，不强行进入单张成本。

## 统计口径

默认时间范围按生成版本的 `createdAt` 建立 cohort，结果使用查询时的最新有效事件。报表同时显示成功生成数、已填写最终结果数和待处理数，避免未反馈图片被误解为不通过。

- 结果填写率 = 已有最终结果的图片数 ÷ 成功生成图片数。
- 直接采纳率 = `direct_adopted` 图片数 ÷ 成功生成图片数。
- AI 返修后采纳率 = `ai_revision_adopted` 图片数 ÷ 成功生成图片数。
- 人工修改后采纳率 = `manual_edit_adopted` 图片数 ÷ 成功生成图片数。
- 完全不通过率 = `rejected` 图片数 ÷ 成功生成图片数。
- 总采纳率 = 三类采纳图片数之和 ÷ 成功生成图片数。
- 平均返修次数 = AI 返修生成次数 ÷ 有最终结果的版本链数量。
- 单张生成成本 = 有效 AI 成本 ÷ 成功输出图片数。
- 单张采纳成本 = 最终采纳版本链的有效成本 ÷ 最终采纳图片数。
- 失败调用成本 = 失败或无输出调用的有效费用之和。
- 原因占比 = 原因标签出现次数 ÷ 需要修改或不通过的图片数。

金额汇总只包含非空的 `effectiveAmount`。任何成本记录为 `pricing_missing` 时，报表必须显示成本覆盖率和“部分成本待补充”，不得把不完整总额表现为完整成本。

## API 与权限

```text
POST /api/versions/:id/outcomes
GET  /api/versions/:id/outcomes
GET  /api/analytics/generation-summary
GET  /api/analytics/reasons
GET  /api/analytics/model-comparison
GET  /api/analytics/generation-export.csv
```

汇总和导出支持日期范围、Provider、模型、图片类型/图位、任务、产品、操作人员和工作流类型筛选。管理员和指定审核角色可以查看全局统计；普通设计人员只能记录结果和查看其有权访问的任务数据。

第一阶段在系统内提供统计页面，展示效率、成本覆盖率、模型对比和高频原因。CSV 导出的过滤条件和统计口径必须与页面一致。

## 异常处理

- 数据校验失败不写入结果事件或成本变更。
- 结果事件与对应审计日志必须在同一数据库事务中提交。
- 价格缺失不阻断生成，但必须显式暴露成本不完整状态。
- Provider 调用失败不得删除已创建的成本记录。
- 重复请求命中幂等键时返回原记录，不重复追加事件或费用。
- 已删除图片保留脱敏后的结果、版本链标识和成本记录，保证历史报表稳定。
- 人工费用校正不得覆盖原始 Provider 字段，并记录校正人、原因和时间。

## 测试与验收

必须使用真实 PostgreSQL 测试数据库验证：

1. 四类最终图片结果和 `decision_reopened` 正确追加并计算当前状态。
2. AI 返修版本链能够汇总生成次数、原因和完整成本。
3. `image_generation`、`prompt_optimization` 和 `fidelity_verification` 分别创建成本记录。
4. 实际费用优先；实际费用缺失时使用操作发生时间对应的价格版本。
5. 缺少价格规则时成本为空且报表显示覆盖不完整。
6. Provider 重试、任务恢复、重复轮询和重复回调不重复计费。
7. 结果原因、备注、权限和幂等规则正确执行。
8. 日期、模型、图片类型、任务和人员筛选结果符合定义。
9. CSV 导出与相同过滤条件下的页面汇总一致。
10. 现有生成、返修、审核、保存历史和登录流程无回归。

验收时以一条包含初始生成、AI 返修、保真验证、最终采纳的完整版本链为样例，人工核算其调用次数与费用，并与接口、页面和 CSV 三处结果逐项核对。

## 实施顺序

1. 完成 PostgreSQL 单一存储、事务锁、差异写入和 collection catalog。
2. 实现结果事件与现有返修/审核流程集成。
3. 实现三类 AI 成本采集、价格规则和幂等更新。
4. 实现统计服务、接口和 CSV 导出。
5. 实现统计页面和逐图结果操作。
6. 完成真实 PostgreSQL 集成测试和完整链路验收。
