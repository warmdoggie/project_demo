# 生成效果与成本统计设计

## 背景

FRAME 已能保存生成任务、图片版本、AI 返修、审核结果和审计日志，但尚未形成完整、稳定的逐图业务结果和成本口径。部分前端反馈仍是演示数据；现有“保存到历史”也不能等同于最终采纳。

第一阶段预计由 3～10 名公司内部人员使用。统计的目的不是建设独立数据仓库，而是在 PostgreSQL 中可靠记录每条图片版本链的最终去向、返修效率和全部 AI 调用费用，以便评估生成效率、模型效果和实际成本。

## 目标

- 以初始生成图片形成的 `rootVersionId` 版本链为业务结果统计单位。
- 区分过程事件、最终决定和重新处理操作。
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
- 第一阶段不把不同币种自动换算成单一币种；未来如需换算，另行保存带版本的汇率快照。

## 方案选择

采用“追加式结果事件 + 独立成本记录 + 有版本价格规则 + 固定费用分摊快照”。

结果事件只追加，不删除或覆盖，能还原图片从首次生成到返修、采纳或放弃的过程。最终决定归属于整个 root 版本链，而非孤立版本。成本记录以每次 AI 操作为单位，既保存供应商实际值，也保存系统预估值。统计服务在请求时从 PostgreSQL 聚合；当前规模不维护容易失真的汇总缓存。

## 数据集合与数据库约束

PostgreSQL collection catalog 增加：

```text
generationOutcomeEvents
generationCostRecords
providerPricingRules
```

这些集合继续存储在统一 `records` 表中，并使用事务化 Repository 读写。统计子项目依赖 PostgreSQL 并发安全改造先完成。

应用层幂等判断是主要流程，PostgreSQL 部分唯一索引是最终防线：

```sql
CREATE UNIQUE INDEX uq_outcome_idempotency
ON records ((data->>'idempotencyKey'))
WHERE collection = 'generationOutcomeEvents'
  AND data ? 'idempotencyKey';

CREATE UNIQUE INDEX uq_cost_request_idempotency
ON records (
  (data->>'provider'),
  (data->>'operationType'),
  (data->>'idempotencyKey')
)
WHERE collection = 'generationCostRecords'
  AND data ? 'provider'
  AND data ? 'operationType'
  AND data ? 'idempotencyKey';

CREATE UNIQUE INDEX uq_cost_upstream_task
ON records (
  (data->>'provider'),
  (data->>'operationType'),
  (data->>'upstreamTaskId')
)
WHERE collection = 'generationCostRecords'
  AND data ? 'provider'
  AND data ? 'operationType'
  AND data ? 'upstreamTaskId';
```

索引创建属于数据库初始化/迁移的一部分。命中唯一冲突时返回已存在的业务记录，不新增结果或费用。

## 图片结果事件

每次图片结果变化新增一条 `generationOutcomeEvents` 记录：

```text
id
eventType
taskId
jobId
slotId
rootVersionId
sourceVersionId
decisionVersionId
reopenedDecisionEventId
outcome
reasonCodes[]
note
actorId
actorNameSnapshot
productNameSnapshot
workflowTypeSnapshot
slotTypeSnapshot
imageTypeSnapshot
idempotencyKey
createdAt
```

`eventType` 只允许：

- `revision_requested`：针对具体源版本发起 AI 返修。
- `decision_set`：为整个 root 版本链设置最终决定，并指向最终决定所采用或拒绝的具体版本。
- `decision_reopened`：撤销该版本链最近一次有效最终决定，重新进入待处理状态。

`outcome` 只在 `decision_set` 中出现，并只允许：

- `direct_adopted`
- `ai_revision_adopted`
- `manual_edit_adopted`
- `rejected`

`revision_requested` 必须设置 `sourceVersionId`；`decision_set` 必须设置 `decisionVersionId`；`decision_reopened` 必须设置 `reopenedDecisionEventId`。所有事件必须设置稳定的 `rootVersionId`。

一个 root 版本链同一时刻最多只有一个有效最终决定。当前结果按 root 链的事件序列计算：`decision_set` 建立最终决定；后续 `decision_reopened` 仅撤销它明确引用的最近有效决定；重新处理后可再次追加新的 `decision_set`。过程事件不会直接计为最终采纳或拒绝。

生成版本创建时必须持久化 `rootVersionId`：初始版本使用自身 ID，返修版本继承父版本的 `rootVersionId`。读取缺少该字段的既有 PostgreSQL 记录时，可沿 `parentVersionId` 计算并一次性补写；检测到断链或循环引用时拒绝设置最终决定并返回数据完整性错误。

`idempotencyKey` 全局唯一，防止按钮重复点击、响应丢失或网络重试产生重复事件。所有事件记录当前登录用户和时间，并同步追加审计日志。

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

`revision_requested` 和最终 `rejected` 至少需要一个原因标签。直接采纳不要求原因。AI 返修后采纳和人工修改后采纳可选原因，用于说明原图需要处理的原因。选择 `other` 时必须填写 `note`。

## 用户操作流程

“保存到历史”继续表示暂存候选图，不产生采纳事件。每条 root 版本链提供明确的结果操作：

1. 直接采纳：针对初始版本写入 `decision_set/direct_adopted`。
2. AI 修改：针对当前版本写入 `revision_requested`，再调用现有返修流程。
3. AI 返修版本采纳：针对返修版本写入 `decision_set/ai_revision_adopted`。
4. 人工修改后采纳：针对当前生成版本写入 `decision_set/manual_edit_adopted`。
5. 完全不通过：针对 root 链写入 `decision_set/rejected`，并记录被拒绝的 `decisionVersionId`。
6. 重新处理：写入 `decision_reopened`，明确引用最近有效决定，再允许选择新结果。

普通设计人员可以记录自己有权访问任务的结果；管理员和审核角色按现有权限矩阵访问相关任务。分析事件属于历史事实，普通用户不可物理删除。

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
varianceStatus
allocationMethod
allocationOutputCount
allocations[]
unallocatedAmount
upstreamTaskId
idempotencyKey
productNameSnapshot
workflowTypeSnapshot
slotTypeSnapshot
imageTypeSnapshot
actorId
actorNameSnapshot
startedAt
completedAt
createdAt
updatedAt
```

`operationType` 只允许：

- `image_generation`
- `prompt_optimization`
- `fidelity_verification`

`status` 只允许：

- `created`
- `submitting`
- `submitted`
- `running`
- `succeeded`
- `failed`
- `submission_unknown`
- `cancelled`

所有金额使用固定六位小数的十进制字符串，例如 `"0.043500"`，不得使用 JavaScript 浮点数直接累计。内部计算统一转换为整数微单位并使用 `BigInt`，除法按 half-up 规则舍入到六位小数，序列化时再转换为十进制字符串。

在发起 Provider 操作前创建成本记录并提交；进入请求发送阶段前更新为 `submitting`。操作完成后补充状态、输出数量、供应商用量和实际费用。失败调用仍保留，因为供应商可能计费。API Key、Authorization Header、完整上游响应和包含敏感素材的请求体不得进入成本记录。

## Provider 提交幂等与结果未知

系统为每次逻辑 AI 操作生成稳定 `idempotencyKey`。Provider 支持请求幂等键时，必须把同一键传给 Provider，恢复和重试继续使用同一键。

如果 Provider 已可能收到请求，但应用未拿到可持久化的 `upstreamTaskId` 或确定响应，则将成本记录设为 `submission_unknown`。这种情况不得自动重新提交，除非满足至少一项：

- Provider 明确确认不存在对应任务；
- Provider 支持使用同一幂等键安全重试；
- 管理员在看到重复计费风险后明确选择重新提交。

Provider 内部的提交重试也必须遵守相同边界：只有可以证明请求尚未送达，或 Provider 支持稳定幂等键时才能自动重试。已持久化 `upstreamTaskId` 的任务只轮询原任务，不重新提交。

现有生成槽位的 `SUBMISSION_OUTCOME_UNKNOWN` 必须与成本记录的 `submission_unknown` 同步，不能出现任务禁止重试但费用记录仍显示普通失败的分叉状态。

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

`unitPrice` 使用固定六位小数的十进制字符串。第一阶段系统价格规则统一使用 USD；如果 Provider 返回其他币种的实际费用，则原币保存并按币种单独汇总，不与 USD 直接相加。

价格规则匹配必须满足：

1. 同一 Provider、模型、操作类型、尺寸和质量维度的有效期不得重叠。
2. 有效期使用左闭右开区间：`effectiveFrom <= startedAt < effectiveTo`；空 `effectiveTo` 表示持续有效。
3. 使用操作 `startedAt` 匹配，不使用完成时间。
4. 精确匹配尺寸和质量的规则优先于通用规则。
5. 多条同优先级规则同时匹配视为配置错误，不静默任选一条。
6. 匹配后把规则 ID、版本、币种、单位、单价和计算结果保存为成本快照。
7. 后续补充实际费用时只更新 `actualAmount` 和 `effectiveAmount`，保留原 `estimatedAmount` 和价格快照。

在当前统一 JSONB 表范围内，有效期不重叠由全局写事务内的应用校验保证，并在启动验证中再次扫描。若未来要求数据库级时间区间排斥约束，应将价格规则迁移为独立关系表。

成本计算规则：

1. Provider 返回实际金额时，`effectiveAmount = actualAmount`。
2. 没有实际金额但匹配价格规则时，保存 `estimatedAmount`，并令 `effectiveAmount = estimatedAmount`。
3. 找不到价格规则时，`pricingStatus = pricing_missing`，`effectiveAmount` 为空，不得按零元统计。
4. 实际金额后来补齐时更新同一成本记录，保留原预估金额用于差异核对。
5. 实际金额与预估金额的差异超过配置阈值时标记异常。

`pricingStatus` 只允许 `actual`、`estimated` 或 `pricing_missing`；`varianceStatus` 只允许 `within_threshold`、`exceeded` 或 `not_applicable`。

## 固定费用分摊快照

多输出调用完成时立即写入：

```text
allocationMethod = equal_by_successful_output
allocationOutputCount
allocations[] = [{ versionId, effectiveAmount, currency }]
unallocatedAmount
```

分摊使用完成时的成功输出数和有效金额。四舍五入造成的尾差进入 `unallocatedAmount`，不得在查询时重新分配。后续图片删除、隐藏或业务状态变化不改变历史分摊快照。

共享于多张图片的 Prompt 优化或保真验证费用，在能够明确关联输出集合时使用相同快照规则；无法合理分摊的费用保留在任务总成本和 `unallocatedAmount` 中，不强行进入单张成本。

## 历史维度快照与保留

结果事件和成本记录创建时保存报表必需维度：产品名称、工作流类型、图位类型、图片类型、操作人 ID 和显示名。当前项目没有稳定产品 ID 时不虚构 `productId`，继续保留 `taskId` 并使用 `productNameSnapshot`。

分析事件、成本记录和分摊快照属于历史事实数据。任务、图片、版本或用户被删除时不得级联物理删除这些记录；只清理不再允许保留的敏感内容。报表使用创建时维度快照，不依赖当前业务对象名称和状态。

## 统计口径

必须同时保留两个层级的数量：

- 成功输出版本数：所有成功生成的图片版本数量，用于生成效率和单次输出成本。
- 成功 root 版本链数：由每张初始生成图片建立的版本链数量，用于业务结果率。

默认时间范围按 root 初始版本的 `createdAt` 建立 cohort，结果使用查询时该 root 链的最新有效最终决定。报表同时显示成功 root 链数、已有最终决定数和待处理数。

- 结果填写率 = 有有效最终决定的 root 链数 ÷ 成功 root 链数。
- 直接采纳率 = 最终 `direct_adopted` 的 root 链数 ÷ 成功 root 链数。
- AI 返修后采纳率 = 最终 `ai_revision_adopted` 的 root 链数 ÷ 成功 root 链数。
- 人工修改后采纳率 = 最终 `manual_edit_adopted` 的 root 链数 ÷ 成功 root 链数。
- 完全不通过率 = 最终 `rejected` 的 root 链数 ÷ 成功 root 链数。
- 总采纳率 = 最终为三类采纳结果的 root 链数 ÷ 成功 root 链数。
- 平均 AI 返修次数 = `revision_requested` 数量 ÷ 有最终决定的 root 链数。
- 每条版本链平均输出版本数 = 成功输出版本数 ÷ 成功 root 链数。
- 单次成功输出成本 = 分摊到成功输出版本的有效成本 ÷ 成功输出版本数。
- 单张采纳成本 = 最终采纳 root 链的有效成本 ÷ 最终采纳 root 链数。
- 失败调用成本 = 失败、无输出或结果未知调用中已确认的有效费用之和。
- 原因占比 = 原因标签出现次数 ÷ 有修改请求或最终拒绝的 root 链数。

不同币种分别汇总，禁止直接相加。金额汇总只包含非空 `effectiveAmount`。任何成本记录为 `pricing_missing` 或 `submission_unknown` 时，报表必须显示成本覆盖率和“部分成本待确认”，不得把不完整总额表现为完整成本。

页面和 CSV 列名必须明确使用“输出版本数”或“root 版本链数”，不得模糊统称“图片数”。

## API 与权限

```text
POST /api/versions/:id/outcomes
GET  /api/versions/:id/outcomes
GET  /api/analytics/generation-summary
GET  /api/analytics/reasons
GET  /api/analytics/model-comparison
GET  /api/analytics/generation-export.csv
```

POST 接口根据动作和目标版本解析 `sourceVersionId` 或 `decisionVersionId`，并校验它们属于同一 `rootVersionId`。汇总和导出支持日期范围、Provider、模型、图片类型/图位、任务、产品、操作人员和工作流类型筛选。

管理员和指定审核角色可以查看全局统计；普通设计人员只能记录结果和查看其有权访问的任务数据。第一阶段在系统内提供统计页面，展示效率、成本覆盖率、模型对比和高频原因。CSV 导出的过滤条件和统计口径必须与页面一致。

## 异常处理

- 数据校验失败不写入结果事件或成本变更。
- 结果事件与对应审计日志必须在同一数据库事务中提交。
- 数据库唯一冲突返回已经创建的记录，不重复追加事实。
- 价格缺失不阻断生成，但必须显式暴露成本不完整状态。
- Provider 调用失败或提交结果未知不得删除已创建的成本记录。
- 已删除业务对象不删除分析事实，只按保留策略清理敏感字段。
- 人工费用校正不得覆盖原始 Provider 字段，并记录校正人、原因和时间。

## 测试与验收

必须使用真实 PostgreSQL 测试数据库验证：

1. `revision_requested`、四类最终决定和 `decision_reopened` 正确追加并按 root 链计算当前状态。
2. 一个 root 链同一时刻最多有一个有效最终决定，重新打开后可设置新决定。
3. 三次输出、一次最终采纳的版本链，其业务采纳率按 root 链为 100%，输出版本数仍为 3。
4. AI 返修版本链能够汇总生成次数、原因和完整成本。
5. 三类 AI 操作分别创建成本记录。
6. 实际费用优先；实际费用缺失时使用 `startedAt` 对应的非重叠价格版本。
7. 缺少价格规则时成本为空且报表显示覆盖不完整。
8. 结果事件和成本请求的数据库唯一索引阻止并发重复写入。
9. Provider 重试、任务恢复、重复轮询和重复回调不重复计费。
10. `submitting` 状态发生崩溃且无上游 ID 时进入 `submission_unknown`，不得自动重提。
11. 多输出调用保存不可变分摊快照；删除或隐藏版本后历史金额不变。
12. 十进制金额求和精确，不同币种分别显示。
13. 历史业务对象删除或改名后，维度快照仍能还原原报表。
14. 日期、模型、图片类型、任务和人员筛选结果符合定义。
15. CSV 导出与相同过滤条件下的页面汇总一致。
16. 现有生成、返修、审核、保存历史和登录流程无回归。

验收时以一条包含初始生成、两次 AI 返修、Prompt 优化、保真验证和最终采纳的完整 root 版本链为样例，人工核算其输出版本数、返修次数、分摊快照与费用，并与接口、页面和 CSV 三处结果逐项核对。

## 实施顺序

1. 完成 PostgreSQL 单一存储、显式事务隔离、事务锁、差异写入和 collection catalog。
2. 实现过程事件、root 版本链最终决定和数据库幂等索引。
3. 实现三类 AI 成本采集、提交结果未知状态和 Provider 幂等边界。
4. 实现精确金额、价格规则、有效期校验和固定费用分摊快照。
5. 实现统计服务、接口和 CSV 导出。
6. 实现统计页面和逐图结果操作。
7. 完成真实 PostgreSQL 集成测试和完整链路验收。
