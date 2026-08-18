# Identity Creative 灰度、验收与回滚手册

本文只覆盖 `identity_creative_v1` 的业务灰度。它不替代 FRAME 的 exact-SHA 发布、备份、健康检查和应用镜像回滚手册，也不授权部署、修改生产环境或发起付费 Provider 请求。

## 永久不变量

- 保底链路固定为 `legacy_v5`，初始配置固定为 `PROMPT_PIPELINE_DEFAULT=legacy_v5` 与 `PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED=false`。
- 显式写入 Plan 的 `pipelineVersion` 始终优先于环境默认值。已启用新版时，显式 `legacy_v5` Plan 仍执行旧链路。
- 历史记录缺少 `pipelineVersion` 时只在读取视图中解释为 `legacy_v5`，不回填、不重编译、不改历史数据。
- 关闭开关后，已有新版 Plan、Prompt Item、Job、Version 和评测结果仍可读；创建、分析、规划、生图、修复、轮询和启动恢复均不得执行或改写记录。
- Provider 已接受的任务 ID 保留用于审计。回滚不会自动轮询、取消、重新提交或切换到旧版再付费。
- 任何失败都不得自动付费重试，也不得自动改用 `legacy_v5` 再生成。

## 上线顺序

### 1. 部署代码，但保持旧版默认

先按现有 FRAME exact-SHA 发布手册部署代码。生产环境仍设置：

```text
PROMPT_PIPELINE_DEFAULT=legacy_v5
PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED=false
```

先运行运行时配置检查。不要为了通过检查而填入未验证的模型或伪造凭证：

```powershell
npm.cmd run verify:config
```

关闭开关时，`creative_concept_planner` 与 `layout_planner` 的新版可选配置不会拖死 classic-only 部署。开关启用后，启动检查会要求 APIMart、已验证的 Nano Banana Pro 模型、完整的视觉分析/概念/Layout/文案角色能力、Nano 字段契约和当前版本束；不支持的值一律失败关闭。

### 2. 做离线 request 评审

```powershell
npm.cmd run verify:identity-creative-rollout
```

该命令聚合 Task 1–10 的关键 Registry、身份 IR、创意差异、Prompt 编译、Nano 请求、最终质量门、保真修复、美工输入和指标/固定评测契约。它只使用本地 fixture、Mock/注入 transport 和临时 JSON 存储。每个聚合子进程都会预加载外部网络守卫：`fetch`、`http`、`https`、`net`、`tls` 只允许 `localhost`、IPv4 `127.0.0.0/8` 与 IPv6 `::1`，本地 HTTP/PostgreSQL 请求会写入临时审计；任何其他目标都会在连接前被拒绝、追加审计并令聚合失败。最终输出示例为：

```json
{
  "providerCalls": 0,
  "providerCallScope": "rollback boundary spies + 1 child report(s)",
  "paidCalls": 0,
  "paidCallScope": "aggregated child CLI invocations carrying --paid",
  "localTestRequests": 14,
  "externalNetworkAttempts": 0,
  "guardProbeBlockedExternalAttempts": 2
}
```

`localTestRequests` 是审计得到的动态数量，随 Node transport 的内部调用层数变化，不是发布门阈值。`externalNetworkAttempts` 必须为零；`guardProbeBlockedExternalAttempts=2` 是隔离审计文件中故意触发的 `fetch` 与 `tls.connect` 外联阻断自检，不属于业务矩阵。`providerCalls` 只覆盖回滚边界的本地 spy 与明确输出该字段的子验证器，`paidCalls` 只覆盖聚合器实际启动且携带 `--paid` 的子 CLI；两个 scope 字段禁止把有限证据表述成全进程或全机器事实。

离线结果的 `measurementKind` 是 `offline_static_quality_proxy`。它只能证明 Prompt、请求体、字段绑定、身份覆盖与静态 rubric 质量，不能证明真实图片质量、真实采纳率、重试次数或成本，因此永远不能单独通过生产灰度门。

### 3. 小范围创建显式新版 Plan

保持默认值为 `legacy_v5`，仅将开关改为 `true`，并只为批准的少量测试 Plan 显式选择 `identity_creative_v1`。普通用户和未显式选择的 Plan 继续使用旧版。

每个测试 Plan 的标准美工输入仅为：至少一张产品白底身份图、可选创意参考图和可选自然语言方向。不要让美工补填结构化身份、镜头参数或 Prompt 禁止词。

### 4. 设计、产品与工程共同评审固定集

固定集 ID 为 `identity-creative-fixed-ab-v1`。每个产品必须用相同的事实快照、资产摘要、Hero/Detail/Usage 图位、宽高比、2K 分辨率和 rubric 对比两条链路。评审至少包括：

- 设计：产品身份、构图、排版层级、套图叙事差异和手部/人物质量；
- 产品：事实与文案授权、固定兜底文案为零、首次采纳/拒绝原因；
- 工程：请求快照、模型/Provider 绑定、无重试/无 fallback、成本和延迟记录完整性。

### 5. 用户显式授权后，才可做受控 paid A/B

本任务和离线验收绝不运行 paid 命令。将来只有数据所有者明确授权具体固定批次后，以下三道门必须同时满足：

1. CLI 显式包含 `--paid`；
2. CLI 显式包含 `--batch identity-creative-fixed-ab-v1`；
3. 受保护执行环境显式设置 `ALLOW_PAID_IDENTITY_CREATIVE_EVAL=true`。

环境变量本身不构成授权。授权后使用的唯一命令形状是：

```text
node server/scripts/verifyIdentityCreativeEvaluation.js --paid --batch identity-creative-fixed-ab-v1
```

执行器必须沿用 Task 10 的严格约束：全批次先编译和 preflight，任何后续 arm 配置错误都产生零快照、零网络；每个 artifact 先保存脱敏 exact-request 快照，再单次提交；OpenAI 与 APIMart 固定 Provider/模型/transport；APIMart 只 GET 轮询已接受 task ID；重定向、自动 retry、自动 fallback 和第二次 POST 全部禁止。输出缺失、损坏或不是可解码图片时按失败记录，不能伪装为成功样本。

### 6. 用真实结果审核灰度门

生产门只接受 `evidenceKind=controlled_paid_human_review` 的受控付费结果与人工复核数据，且五项必须同时成立：

| 指标 | 门槛 |
| --- | ---: |
| 必需身份锚点通过率 `anchorPass` | `>= 0.95` |
| 套图明显重复率 `repetition` | `<= 0.15` |
| 固定兜底文案率 `fallbackCopy` | `= 0` |
| 相对旧版首次采纳率提升 `adoptionLift` | `> 0` |
| 相对旧版平均重试变化 `retryDelta` | `< 0` |

缺值、`NaN`、零样本分母、只做离线 proxy、身份锚点无法判定或人工评审未完成都按未通过处理，不能四舍五入到门槛。

### 7. 审核通过后才修改默认值

保留开关为 `true`，将 `PROMPT_PIPELINE_DEFAULT` 改为 `identity_creative_v1`。修改前再次执行运行时配置和离线 rollout 检查；修改后监控错误分类、锚点通过率、重复率、首次采纳率、平均重试、平均成本与端到端延迟。`legacy_v5` 不删除，继续作为显式保底版本。

## 回滚演练

离线 dry-run 只模拟以下目标状态，不写 `.env`、不重启或部署、不操作数据库或 Job：

```text
PROMPT_PIPELINE_DEFAULT=legacy_v5
PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED=false
```

`verify:identity-creative-rollout` 会证明该模拟没有 deployment、record deletion、Job cancellation 或 Provider resubmission，并证明关闭后所有新版执行入口不改数据。

真实回滚需要单独运维授权。授权后只改 root 管理的生产环境中的这两个值，按现有 FRAME 运维流程重启应用配置并做健康检查；不要改仓库 `.env`，不要重新部署代码，不要删除或回填记录，不要取消、重置或重跑任何 Job。持续监控：

- 新建未显式版本 Plan 解析为 `legacy_v5`；
- 新版历史记录仍可读取；
- 新版 create/analyze/plan/generate/repair/poll 返回 `409 PIPELINE_DISABLED` 或由启动恢复安全跳过；
- Job、slot、task ID、已接受 upstream task ID 和审计记录保持不变；
- Provider POST、自动轮询、自动 retry 和 fallback 均为零。

关闭前已经被 Provider 接受的任务不会自动新 submit。若未来重新开启新版，必须先核对持久化 upstream task ID 与脱敏请求快照，再由有权限的操作者明确选择恢复同一任务的轮询；不能把“看不到结果”当成再次提交授权。

## 故障诊断与恢复

| 现象/错误 | 含义 | 恢复步骤 |
| --- | --- | --- |
| `PIPELINE_DISABLED` | 开关关闭或回滚生效 | 保持记录不变；新工作显式建 `legacy_v5` Plan。不要重试旧 Job。 |
| `PROMPT_PIPELINE_DEFAULT cannot be identity...` | 默认值和开关形成不安全组合 | 先改回 `legacy_v5/false`；或在完成全部灰度门后同时使用 `identity_creative_v1/true`。 |
| Prompt role configuration error / Responses adapter error | 必要角色缺 Provider、模型、profile，或 GPT-5.6 被接到不支持 Responses API 的角色 | 修正角色配置；运行 `verify:config` 和离线 rollout；不要用 Chat Completions 假装 Responses 兼容。 |
| `PROVIDER_CONTRACT_INVALID` | Nano 模型、2K、单输出、字段白名单、参考图角色/顺序或版本束错误 | 不发请求；核对 APIMart、Nano Banana Pro、`nano-banana-generation-v1`、2K 和 manifest 后重新编译新的 Plan。 |
| 最终 request quality gate 失败 | 身份锚点、关系、产品数量、镜头、禁用项、文案来源、快照或套图差异不满足 | 修正上游 IR/约束/Layout；不得在旧 Prompt 尾部堆叠说明。 |
| 保真报告失败 | 真实输出违反必需身份锚点 | 使用结构化 anchor-level repair；不得改身份、自动重试或自动切旧版付费。 |
| paid preflight 失败 | 批次、凭证、route、poll 或 exact transport 不完整 | 零提交退出；修正完整批次后重新申请授权。之前的授权不自动延续。 |
| Provider 已接受但回滚关闭 | upstream task 已存在，当前禁止轮询 | 保留 task ID 与 Job；不取消、不新 submit。恢复必须在重新授权并开启后显式进行。 |

恢复新版前，按顺序执行：修正配置 → `verify:config` → `verify:identity-creative-rollout` → 设计/产品/工程复核固定集 → 获得新的 paid 授权（如确有需要）→ 再开启显式少量 Plan。任何一步失败都停留在 `legacy_v5/false`。

## Windows 验证说明

PowerShell 应使用 `npm.cmd`。完整根命令 `npm.cmd run verify` 在本 Windows 工作树中可能通过所有前置项目检查后，停在既有 `verify:mihomo-stage-a-artifacts`：该无关部署工件验证器要求 `/usr/bin/bash`。这不是 Identity Creative 通过证据；应记录精确停止命令和错误，同时以本手册列出的离线矩阵作为本功能证据，不要修改 Mihomo 脚本来掩盖平台限制。Linux/ECS 发布前仍必须运行其原生完整验证。
