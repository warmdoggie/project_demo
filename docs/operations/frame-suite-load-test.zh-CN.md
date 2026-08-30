# FRAME 套图 5 小时压力测试

该工具以“完整套图”为负载单位。每条并发通道一次启动一个已确认的六图位方案，等待六个生图 Job 全部进入终态后才启动下一套。它不是按固定 RPS 轰接口，因此能测出真实套图吞吐、成功率和排队尾部。

默认模式只复用已确认 Prompt 方案生成套图。设置 `includePromptGeneration: true` 后，每次负载会把 `planIds` 当作已审核的基础信息模板，依次创建新方案、分析产品与风格、复用人工确认的观察修正、生成六条新 Prompt、确认方案，再启动六张图；报告会分别统计 Prompt 方案成功率、失败阶段、套图成功率和单图成功率。该模式复用现有任务与素材，不重复上传文件或创建商品任务。

## 安全边界

- 默认只做 dry-run 配置校验，不登录、不访问网络、不产生费用。
- 真正执行必须同时提供 `--execute`、配置中的 `executionConfirmed: true` 和环境变量 `FRAME_LOAD_TEST_ALLOW_PAID=true`。
- `maxSuiteStarts` 是硬套数/费用保护上限。即使 5 小时尚未结束，达到上限也会停止新增任务。
- 连续启动失败达到 `maxConsecutiveLaunchFailures` 时自动熔断。
- 启动请求超时、连接断开或 HTTP 5xx 的结果可能是“服务端已受理但客户端没收到响应”；工具会暂停新增任务，最多用 5 分钟通过 Plan item 与任务 Job 做只读对账。只有启动前基线中不存在、且六个图位各自唯一出现的新 Job 才能确认本次启动；否则停止新增任务。无论哪种情况都不会自动重提付费 POST。
- 轮询状态的瞬时网络错误会在排空期限内继续查询原 Job，不会重新启动付费套图。
- 报告只保存任务、图位状态和脱敏错误分类，不保存登录密码、Prompt、图片内容或 Provider 响应正文。
- 不要把账号、密码、Cookie、API Key 写进配置文件或提交到 Git。

## 准备内容

正式测试前需要：

1. 一个独立的 FRAME `operator` 测试账号。
2. 至少两个由该账号拥有、状态为 `confirmed`、各有六个图位的套图方案。并发为 2 时至少需要两个方案；可以提供 3～5 个，工具会轮换使用。
3. 已确认的模型、5 小时时间窗口、最大套数或费用上限。
4. 对 FRAME 生产写入以及 APIMart/Qwen 付费请求的明确授权。

方案 ID 可从 `GET /api/tasks/:taskId` 返回的 `promptOptimization.plan.id` 获取。实际准备生产配置时可由操作者登录后读取，无需把 Cookie 交给他人。

## 配置

复制示例文件：

```powershell
Copy-Item tools\suite-load-test\config.example.json suite-load-test.config.json
```

编辑副本中的 `planIds`、`maxSuiteStarts` 和 `executionConfirmed`。建议首次冒烟把 `durationMinutes` 设为 10、`concurrency` 设为 1、`maxSuiteStarts` 设为 2；冒烟验证后再改为 300 分钟和并发 2。

先执行 dry-run：

```powershell
npm.cmd run load:suite -- --config suite-load-test.config.json
```

输出 `mode: dry-run` 表示只完成配置校验，没有发送网络请求。

## 正式执行

只在授权和费用上限确认后，在当前 PowerShell 会话设置敏感变量：

```powershell
$env:FRAME_LOAD_TEST_EMAIL = "专用测试账号"
$env:FRAME_LOAD_TEST_PASSWORD = "账号密码"
$env:FRAME_LOAD_TEST_ALLOW_PAID = "true"
npm.cmd run load:suite -- --config suite-load-test.config.json --execute
```

运行电脑需要保持联网且不休眠。脚本会持续打印每套的启动和结束状态。提交窗口结束或达到硬上限后停止新增任务，并在 `drainMinutes` 内等待已提交任务进入终态。

## 报告口径

输出目录中会生成同名 `.json` 和 `.md` 文件：

- `suitesStarted`：实际启动的套图数，启动接口失败也计入尝试。
- `suitesSucceeded`：六个 Job 全部为 `succeeded` 的套图数。
- `suiteSuccessRate`：完整成功套数 ÷ 已进入终态套数。
- `slotSuccessRate`：成功图位数 ÷ 报告中的终态图位数。
- `suitesUnfinished`：排空窗口结束时仍未终态的套图数，不计入成功率分母，单独报告。
- `failureCategories`：例如 `rate_limit`、`timeout`、`content_policy`、`upstream`。
- `pollErrors`：查询既有 Job 时出现的脱敏错误代码和次数。

系统技术状态 `succeeded` 不等同于图片业务质量合格。业务可用成功率仍需对随机样本进行人工六图位质检。

## 中止

按 `Ctrl+C` 会停止本地脚本，但已经提交给服务端或 Provider 的任务可能继续执行并产生费用。发生 ECS、数据库、OSS 或 Provider 异常时，应先停止新增请求，再按生产运维流程进行只读诊断。
