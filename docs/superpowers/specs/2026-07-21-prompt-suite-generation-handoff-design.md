# Prompt 套图生成与画布串联设计

## 目标

修复 Prompt 套图草稿错误使用无权限最终模型的问题，并将六个独立图位任务的持久化结果汇入现有 AI 套图画布。

## 已确认行为

- Prompt 仍需人工确认后才能生图。
- `draft` 或 `preview` 使用 `PREVIEW_IMAGE_MODEL`；`final`、`high` 或 `production` 使用 `FINAL_IMAGE_MODEL`；请求显式指定 `model` 时优先使用显式值。
- 六个图位继续使用六个独立 Generation Job，以支持逐图失败、重试和保真报告。
- 六图全部成功时自动进入 AI 套图画布。
- 部分成功时也自动进入画布，成功图正常显示，失败图位显示失败状态并可回到 Prompt 工作区逐图重试。
- 全部失败时留在 Prompt 工作区，显示可执行的 Provider 错误，不进入空画布。
- 刷新或从历史任务打开时，画布从后端持久化数据恢复，不依赖前端临时数组。

## 架构

### 图片模型选择

新增共享的图片角色模型解析器，APIMart 和直连 Gemini 都调用它。这样 Provider 网关差异不会改变 preview/final 的业务语义。

### 独立任务聚合

任务详情继续返回原始 jobs、versions 和 assets。前端识别带 `promptOptimizationItemId` 与 `canvasSlotId` 的任务，按 `canvasSlotId` 选择最新 Job，并按对应 Job 的 slot/version/asset 构造六个画布图位。不会创建虚拟 Generation Job，也不会复制图片记录。

### 页面切换桥接

`app.js` 暴露一个窄接口 `window.FrameSuiteWorkspace.openTask(taskId)`。Prompt 工作区在所有轮询结束后统计成功数：成功数大于零则调用该接口；成功数为零则留在当前页面。

## 错误处理

- 401/402/403 模型权限或额度错误不自动重试。
- Prompt 页面逐图显示持久化的失败原因，而不是只显示“6 个失败”。
- 聚合画布保留失败 slot 的状态文案，不把缺图误报为成功。
- 对失败图位的重新生成继续使用现有 `regenerateSlotIds` 和幂等键逻辑。

## 测试

- APIMart draft/final/explicit model 选择合同测试。
- 六个独立任务的顺序、模型配置和幂等测试。
- Prompt 页面仅在至少一张成功时调用画布桥接的 UI 测试。
- 画布按 `canvasSlotId` 聚合最新 Job，并映射正确 version/asset 的 UI 测试。
- Provider、异步生成、套图服务、Prompt UI 与生成 UI 回归测试。

## 非目标

- 不自动切换到无权限的其他最终模型。
- 不删除失败任务或历史记录。
- 不把六个独立任务迁移成一个多图 Job。
