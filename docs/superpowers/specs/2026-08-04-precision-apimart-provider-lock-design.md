# 精修 APIMart Provider 固定设计

## 目标

生产精修任务必须从创建、执行到异步恢复始终使用 APIMart。精修链路不得因为请求缺少 `modelConfig`、进程环境变化或任务恢复而回退到 Mock 占位图。

## 范围

- 仅修改 `guided_edit` 和 `exact_edit` 精修链路。
- 普通生图继续遵循现有 Provider 选择规则。
- Mock Provider 继续供显式测试和非精修离线演示使用。
- 不迁移或重写已有历史任务与产物。

## 设计

### 创建任务

`createExactEditOperation()` 忽略客户端传入的 Provider 名称，将精修任务的 `modelConfig.provider` 强制保存为 `apimart`，同时保留尺寸、质量和模型等非 Provider 配置。

### 执行与恢复

`generationProvider.resolveProviderName()` 对 `guided_edit` 和 `exact_edit` 优先读取任务已经保存的 Provider。由于新精修任务固定保存 `apimart`，首次执行和携带 `upstreamTaskId` 的恢复执行都会继续使用 APIMart，不受进程级 `AI_PROVIDER=mock` 覆盖。

普通 `generate` 操作仍优先使用现有的进程级 `AI_PROVIDER`，避免改变其他生图模块。

### 失败行为

APIMart 缺少配置、不支持所需能力或上游失败时，沿用现有明确错误与恢复机制。精修链路不得用 Mock 结果代替失败结果，也不得创建 `/mock/generated-*.svg` 产物。

## 数据流

1. 前端提交精修操作，可以不包含 `modelConfig`。
2. 精修服务创建任务并持久化 `modelConfig.provider = "apimart"`。
3. 运行器首次执行时按任务配置选择 APIMart。
4. APIMart 异步任务 ID 持久化为 `upstreamTaskId`。
5. 重试或恢复继续按同一任务配置选择 APIMart 并轮询原任务。

## 测试

- 服务测试：未传、传入 Mock 或传入其他 Provider 时，新精修任务均保存 APIMart。
- Provider 解析测试：即使进程环境为 Mock，精修执行和恢复仍解析为 APIMart。
- 回归测试：普通生图保留原有环境优先规则。
- 运行现有精修 Provider、精修领域、精修 HTTP 和异步生成测试，确认无回归。

## 成功标准

- 新精修任务的持久化 Provider 始终为 `apimart`。
- 新精修任务及其恢复执行不可能调用 Mock Provider。
- APIMart 不可用时任务明确失败或等待恢复，不显示 Mock 占位图。

