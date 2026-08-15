# Nano Banana Pro 生图模型切换设计

## 目标

将当前本地运行环境通过 APIMart 接入的默认生图模型，从 `gpt-image-2` 切换为 Nano Banana Pro 对应的可用模型 ID `gemini-3-pro-image`。

## 范围

- 保留现有 APIMart Provider 和请求链路。
- 仅修改本地 `.env` 中的 `APIMART_IMAGE_MODEL`。
- 不修改 `.env.example`、部署模板、Provider 代码或用户界面。
- 不迁移历史任务，也不改写历史图片元数据。
- 不执行可能产生费用的真实生图请求。

## 配置与数据流

生成任务继续选择 `apimart` Provider。`apimartProvider` 读取 `APIMART_IMAGE_MODEL=gemini-3-pro-image`，共享的 OpenAI-compatible transport 将该模型 ID 原样写入 APIMart 请求的 `model` 字段。接口路径、尺寸字段、参考图字段、鉴权、轮询和响应解析均保持不变。

任务若显式提供 `modelConfig.model`，仍按现有优先级覆盖环境默认模型；本次不改变这一行为。

## 错误处理与兼容性

沿用现有配置校验以及 APIMart 的鉴权、网络、限流、异步任务和无图片响应错误处理。仓库现有契约测试已覆盖 APIMart 模型名原样透传，因此无需增加模型家族分支或模型白名单。

## 验证

1. 检查 `.env` 中 `APIMART_IMAGE_MODEL` 的值为 `gemini-3-pro-image`。
2. 运行 `npm run verify:config`，确认运行时配置合法。
3. 运行 `npm run verify:providers`，确认 Provider 契约和模型名透传行为通过。
4. 检查差异，确认除本地模型配置外没有实施改动，并保留工作区已有的无关修改。

## 成功标准

- 当前本地 APIMart 默认生图请求使用 `gemini-3-pro-image`。
- 配置校验和 Provider 契约测试通过。
- 未发起计费生图请求，未影响其他环境和历史数据。
