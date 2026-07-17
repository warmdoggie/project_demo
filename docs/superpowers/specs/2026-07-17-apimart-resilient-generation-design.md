# APIMart 稳定生成与任务恢复设计

## 目标

让 FRAME 在 APIMart 图片生成过程中正确区分提交失败、状态查询失败和上游任务失败；在代理或网络暂时中断、服务重启时继续追踪已经提交的任务，避免重复生成与重复计费；在可安全重试的场景自动补齐用户要求的图片数量。

## 当前行为与问题

- 一个生成 job 按用户要求的图片数量创建相同数量的 slot。
- 每个 slot 向 Provider 请求一张图片；默认同时运行两个 slot，因此用户看到的是“两张同时生成”，不是 APIMart 单次生成两张。
- APIMart 使用 Node.js 原生 `fetch` 发起提交与状态查询。`APIMART_MAX_RETRIES` 当前只传入配置，但没有应用到 `fetch` 请求。
- APIMart 返回异步任务 ID 后，Provider 在内存中轮询。任务 ID没有及时持久化到 slot。
- 一次状态查询网络错误会终止整个 slot。上游任务可能仍在运行或已经计费，本地却不再查询。
- 服务重启会把运行中的 slot 视为中断，无法使用原 APIMart 任务 ID恢复。
- UI主要展示原始错误文本，不能明确区分代理不可用、网络异常、鉴权、限流、参数错误和 APIMart 上游失败。

## 方案选择

采用“持久化上游任务 + 保守补齐”方案。

不采用只包一层通用重试的最小方案，因为它无法处理服务重启，也无法避免已提交任务被重复提交。不引入 Redis、BullMQ 等外部任务队列，因为当前规模可通过现有 PostgreSQL slot 状态可靠恢复，引入新基础设施不符合本次范围。

## 请求数量与并发

- 每个 slot 始终只请求一张图片，即 `requestedCount: 1`。
- job 的 slot 数量等于用户要求的图片数量，当前范围为 1 至 6 张。
- `GENERATION_CONCURRENCY` 控制同时运行的 slot 数，默认保持为 2。
- `APIMART_MAX_IMAGES_PER_REQUEST` 不用于合并多个 slot，也不改变用户要求的图片数量。
- 本次不把多个 slot 合并成一次 APIMart 批量请求，以保留单张失败、单张恢复和单张补齐能力。

## Provider 生命周期

APIMart slot 分为以下阶段：

1. `queued`：等待执行。
2. `submitting`：正在向 APIMart 提交生成请求，尚未获得任务 ID。
3. `polling`：已获得并持久化 `upstreamTaskId`，正在查询原任务。
4. `waiting_recovery`：状态查询因临时网络问题暂停，仍绑定原 `upstreamTaskId`，禁止重新提交。
5. `saving`：已获得图片，正在保存本地文件及版本数据。
6. `succeeded`：图片和版本均保存成功。
7. `failed`：不可恢复错误，或安全重试额度耗尽。

状态字段继续保存在 generation job 的 slot 内。新增或规范化以下诊断字段：

- `attemptCount`：该 slot 的生成提交轮次，首次提交为 1。
- `upstreamTaskId`：APIMart 异步任务 ID。
- `providerStatus`：最后一次上游任务状态。
- `failureCategory`：规范化错误分类。
- `statusCode`：可用时保存 HTTP 状态码。
- `lastErrorMessage`：脱敏后的最后一次错误。
- `pollErrorCount`：当前上游任务连续查询失败次数。
- `nextRetryAt`：下次允许查询或提交的时间。
- `lastPolledAt`：最后一次查询时间。

## APIMart Provider 接口边界

Provider 层拆分为可独立测试的三个职责：

- `submitImageTask(input)`：构造并提交请求，返回直接图片或异步任务 ID。
- `pollImageTask(upstreamTaskId)`：只查询指定任务，不创建新任务。
- `resolveImageTask(...)`：协调查询、识别终态并返回内部 `{ outputs }` 合约。

generation runner 在获得任务 ID后立即通过 generation service 持久化，再开始轮询。恢复任务只允许调用 `pollImageTask`，不能回到 `submitImageTask`。

OpenAI、Gemini 和 mock Provider 的现有合约保持不变。本次持久化恢复能力先用于 APIMart；公共错误分类可以被其他 Provider 复用。

## 错误分类

错误统一映射为以下 `failureCategory`：

- `proxy_unavailable`：配置了本地代理，但代理端口没有监听，或明确发生代理连接拒绝。
- `network`：连接重置、TLS 建连前断开、DNS 暂时失败等网络错误。
- `timeout`：提交或查询超过配置时限。
- `rate_limit`：HTTP 429。
- `authentication`：HTTP 401、402 或 403。
- `validation`：HTTP 400 或 422。
- `upstream`：HTTP 5xx，或 APIMart 明确返回任务失败。
- `invalid_response`：成功响应不包含任务 ID、图片或可识别状态。
- `persistence`：图片下载或本地/数据库保存失败。
- `unknown`：无法归入以上类别。

错误消息必须脱敏，不记录 API Key、Authorization、完整请求体、参考图 base64 或包含敏感查询参数的 URL。

## 代理检查与用户提示

- 当代理 URL 指向 `127.0.0.1`、`localhost` 或 `::1` 时，在首次付费请求前检查代理端口是否监听。
- 本地代理未监听时不调用 APIMart，slot 标记为 `failed`、`failureCategory: proxy_unavailable`。
- UI显示：“本地网络代理未启动，请启动代理后重试。本次未向 APIMart 提交任务。”
- 对远程代理不做本地端口检查，只根据真实网络错误分类。
- TLS 建连前断开且配置了代理时，提示“代理链路或上游网络连接异常”，不把所有 TLS 错误武断归因于代理进程。

## 安全重试策略

### 尚未获得任务 ID

- 仅对 `proxy_unavailable` 以外的 `network`、`timeout`、`rate_limit` 和可恢复 `upstream` 错误重试。
- `proxy_unavailable` 立即停止，等待用户启动代理后手动重试。
- 每次 slot 最多执行 3 次提交尝试，包括首次请求。
- 默认退避为 1 秒、2 秒；如响应包含合法 `Retry-After`，优先遵守，但单次等待不超过 30 秒。
- `authentication`、`validation` 和 `invalid_response` 不自动重试。

### 已获得任务 ID

- 状态查询的网络错误不得把 slot 直接标记为 `failed`。
- 在当前进程内对同一任务 ID进行查询重试，默认最多连续 5 次，退避为 1、2、4、8、15 秒。
- 连续查询仍失败时，将 slot 标记为 `waiting_recovery` 并持久化 `nextRetryAt`，不得重新提交。
- runner 定时恢复到期的 `waiting_recovery` slot；服务启动时也扫描并恢复。
- 总追踪窗口默认 30 分钟，可通过 `APIMART_TASK_RECOVERY_WINDOW_MS` 配置。
- 超出追踪窗口仍无法确认终态时，slot 保持可恢复失败并明确提示用户，不自动创建新任务。

### APIMart 明确返回任务失败

- 只有 APIMart 明确返回失败终态，且错误属于可恢复的 `upstream` 或 `rate_limit` 时，才允许重新提交补图。
- 每个 slot 最多 3 个生成轮次，由 `APIMART_SLOT_MAX_ATTEMPTS` 配置，默认 3。
- 鉴权、参数错误、代理不可用、未知终态和无法确认是否完成的任务不得自动重新提交。
- 自动补图沿用原 slot，不增加用户要求的总数量；UI显示当前补图轮次。

## 达成目标数量

- job 的目标数量始终等于原始 `requestedCount`。
- 所有 slot 成功后，job 才进入 `succeeded`。
- 存在 `polling`、`waiting_recovery`、`queued`、`submitting` 或 `saving` slot 时，job 保持非终态。
- 所有 slot 到达终态但仍有失败时，job 为 `partial_failed` 或 `failed`，返回成功数量、缺少数量和按类别汇总的失败原因。
- 系统不会通过额外创建隐藏 slot 来超过用户要求的数量。

## 服务重启恢复

- `submitting` 且没有 `upstreamTaskId` 的 slot 在重启后标记为 `failed`，因为无法证明请求是否到达上游，禁止自动重提以规避重复计费。
- `polling` 或 `waiting_recovery` 且具有 `upstreamTaskId` 的 slot 在重启后恢复查询同一任务。
- `queued` slot 继续正常执行。
- `saving` slot 按现有中断保护标记失败；若已有可验证的下载结果，可在后续独立设计中增加保存恢复，本次不扩展。

## UI与 API 行为

生成进度区域展示阶段化文案：

- 提交中：“正在向 APIMart 提交第 N 张图片。”
- 查询中：“任务已提交，正在等待 APIMart 生成结果。”
- 等待恢复：“APIMart 任务已提交，网络暂时中断，正在恢复查询；不会重复提交。”
- 自动补图：“第 N 张生成失败，正在进行第 X/3 次安全补图。”
- 代理错误：“本地网络代理未启动，请启动代理后重试。本次未向 APIMart 提交任务。”
- 最终未补齐：“已生成 X/Y 张，仍缺少 Z 张。”并显示分类后的原因。

API返回 slot 的公开诊断字段，但不暴露代理认证信息、API Key、完整上游响应或私有图片地址。现有手动重试接口保留；对于 `waiting_recovery`，手动操作默认触发立即查询原任务，而不是重新提交。

## 配置

新增并记录以下配置：

- `GENERATION_CONCURRENCY=2`
- `APIMART_SUBMIT_MAX_ATTEMPTS=3`
- `APIMART_POLL_ERROR_RETRIES=5`
- `APIMART_TASK_RECOVERY_WINDOW_MS=1800000`
- `APIMART_SLOT_MAX_ATTEMPTS=3`

保留 `APIMART_TASK_POLL_ATTEMPTS`、`APIMART_TASK_POLL_INTERVAL_MS` 和 `APIMART_TIMEOUT_MS`。`APIMART_MAX_RETRIES` 标记为兼容配置，不再作为 APIMart `fetch` 路径的唯一重试来源，文档明确其作用范围，避免误导。

## 测试策略

所有改动采用测试先行：

1. Provider 合约测试验证提交成功后返回任务 ID、状态查询复用同一任务 ID、瞬时网络错误重试、鉴权与参数错误不重试。
2. 代理测试验证本地端口未监听时不发送 APIMart 请求并返回 `proxy_unavailable`。
3. generation runner 测试验证任务 ID先持久化再轮询、查询失败进入 `waiting_recovery`、恢复时不重复提交。
4. 重启恢复测试验证 `polling` 与 `waiting_recovery` 使用原任务 ID，`submitting` 无任务 ID时不自动重提。
5. 补图测试验证只有明确上游失败会触发新提交，最多 3 轮，成功数量不超过请求数量。
6. UI测试验证代理、恢复查询、补图和最终缺图文案。
7. 完整运行 `npm run verify` 与 `npm run verify:postgres`。
8. 真实 Provider 验证限一张图片、一次请求，并在用户明确授权可能计费后执行。

## 不在本次范围

- 引入 Redis、BullMQ 或独立 worker 服务。
- 将多个 slot 合并成 APIMart 批量请求。
- 对 OpenAI、Gemini Provider 增加持久化异步任务恢复。
- 无限重试或无限期保留运行中状态。
- 自动切换到 mock Provider。
- 在无法确认上游任务终态时自动重新提交。

## 验收标准

- APIMart 每个 slot 只提交一张图，默认最多两个 slot 并发。
- 本地代理未启动时，用户收到准确提示，且没有外部生成请求。
- 提交阶段的瞬时网络错误按配置重试，错误分类可见。
- 获取 `upstreamTaskId` 后，任何恢复路径均只查询原任务，不重复提交。
- 服务重启后能够恢复 `polling` 与 `waiting_recovery` slot。
- APIMart 明确失败时按上限自动补齐；无法安全判断时不冒险重复计费。
- job 最终结果准确报告成功数、缺少数和失败原因。
- PostgreSQL 中持久保存恢复所需字段。
- 项目全量验证与 PostgreSQL 专项验证通过。
