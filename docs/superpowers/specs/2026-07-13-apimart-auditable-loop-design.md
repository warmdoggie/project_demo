# APIMart 可审计生成闭环设计

## 目标

在不引入后台队列或多实例基础设施的前提下，为 APIMart 建立可供内部 Alpha 试用的最小可控闭环：请求发起前已有 generation job，成功、失败和超时均能落库并进入审计日志，输出下载状态可追踪，且真实联调最多消耗一次单图请求。

## 范围

本轮包含：

- 固化 APIMart 直接响应与异步任务轮询行为。
- 对配置、鉴权、限流、超时、上游失败、无效响应和下载异常进行结构化分类。
- 将 Provider、模型、上游任务 ID、耗时、输出数量和下载状态写入 generation job 与审计元数据。
- 增加不访问真实服务的隔离回归验证。
- 在全部离线验证通过后，最多执行一次无敏感素材、单图、低质量真实冒烟测试。

本轮不包含：

- 后台任务队列、跨进程恢复和自动补偿。
- 自动重试策略扩展。
- 请求去重、并发限制和成本配额；这些作为阶段 1 的下一批工作。
- 对 OpenAI 或 Gemini Provider 进行同等重构。

## 方案选择

采用“APIMart 最小可审计闭环”。继续复用现有 `openaiProvider.generateWithConfig` 的请求、轮询和下载能力，在 Provider 边界补充统一的结构化运行信息与错误信息，再由 `generationService` 负责持久化。

未选择统一 Provider 生命周期抽象，因为它会扩大到 OpenAI 和 Gemini；未选择后台队列，因为当前单机 Alpha 尚未具备队列恢复和运维基础。

## 数据流

1. `generationService` 校验输入并创建状态为 `running` 的 generation job。
2. APIMart Provider 发起请求；若返回异步任务 ID，则按配置的次数和间隔轮询。
3. Provider 返回输出及脱敏运行元数据，或抛出带分类和脱敏元数据的错误。
4. `generationService` 在同一次最终状态写入中更新 job、task、generated assets、versions 和 audit log。
5. 查询 generation job 时可读取本次调用的 Provider 结果摘要，但不能读取密钥或完整上游响应。

## Job 元数据

成功和失败 job 可包含 `providerRun`：

- `provider`: 固定为 `apimart`。
- `model`: 实际配置模型或 `provider-default`。
- `upstreamTaskId`: APIMart 返回时记录。
- `elapsedMs`: 从 Provider 调用开始到结束的耗时。
- `outputCount`: 可用输出数量。
- `storageTypes`: 去重后的 `local` / `external`。
- `downloadErrorCount`: 下载失败但保留有效外链的数量。
- `failureCategory`: 仅失败时记录。
- `providerStatus`: 可用时记录脱敏上游终态。

审计日志只复制排障所需的摘要字段，不记录 API Key、Authorization header、完整请求、完整响应或素材内容。

## 错误语义

- `configuration`: 缺少 Base URL、API Key、模型等本地配置。
- `authentication`: 上游返回 401 或 403。
- `rate_limit`: 上游返回 429。
- `timeout`: 请求中止或异步轮询超过配置上限。
- `upstream`: 上游 5xx 或明确的异步失败终态。
- `invalid_response`: 响应成功但缺少可识别任务或图片。
- `download`: 图片已生成，但下载异常且不存在可保留的有效外链。

如果下载失败但外链有效，任务仍成功，输出使用 `external` 存储并记录 `downloadError`。若最终没有任何可用图片，任务失败。

HTTP 接口继续向调用方返回 `502 PROVIDER_ERROR`，避免暴露供应商细节；结构化类别保留在 job 和审计记录中。

## 验证策略

测试先行增加六类隔离场景：

1. 直接响应图片成功。
2. 异步任务轮询后成功，并保留 upstream task ID。
3. 异步任务明确失败。
4. 异步轮询超时。
5. HTTP 429 被分类为 `rate_limit`。
6. 下载失败时保留有效外链并记录下载错误。

每个新行为先运行对应验证并确认按预期失败，再写最小实现使其通过。完成后运行 `npm run verify`。

真实冒烟测试仅在以下条件同时满足时执行：

- 全量离线验证通过。
- `AI_PROVIDER=apimart` 且运行配置有效。
- 请求数量为 1、低质量、方形图片。
- 使用通用白色瓶子提示词，不上传公司素材。
- 本轮尚未执行过其他真实 APIMart 请求。

真实调用无论成功或失败都写入临时目录的脱敏报告；失败后不自动重复计费请求。

## 验收标准

- 六类隔离场景均可重复验证，且不访问真实 APIMart。
- generation job 在成功、失败和超时时均有明确终态及 `providerRun` 摘要。
- 对应审计日志包含可排障的脱敏 Provider 摘要。
- 下载失败但外链有效时不会丢失可用结果。
- `npm run verify` 全部通过。
- 若执行真实冒烟测试，只执行一次，并报告是否返回一张可用图片以及脱敏报告位置。
