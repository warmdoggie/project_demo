# APIMart 轻量可配置图片模型切换设计

## 目标

保持 APIMart 普通生图模型可通过服务器配置切换，并在本轮测试中将默认模型设为准确模型 ID `gpt-image-2`。模型名必须原样进入请求，不能被静默改写或限制为 Gemini/GPT 二选一。

## 范围

- 保留 `APIMART_IMAGE_MODEL` 作为任意 APIMart 图片模型的默认配置入口。
- 保留任务级 `modelConfig.model` 覆盖能力，但不增加面向用户的模型选择界面。
- 请求尺寸字段继续由独立的 `APIMART_IMAGE_SIZE_PARAMETER` 配置控制，不根据模型名称写条件分支。
- 本轮测试配置使用 `APIMART_IMAGE_MODEL=gpt-image-2` 和 `APIMART_IMAGE_SIZE_PARAMETER=size`。
- 删除 `gpt-image-2` 到 `gpt-image-1` 的模型降级映射。
- 保留 APIMart 当前 `/images/generations` 路径、`image_urls` 参考图字段、鉴权、异步轮询和响应解析。
- 保持 `APIMART_EXACT_EDIT_ENABLED=false`；本次不为 `gpt-image-2` 声明精确区域编辑能力。

## 请求数据流

普通生成继续由 `apimartProvider` 调用共享的 OpenAI-compatible transport。任务明确提供 `modelConfig.model` 时使用任务模型，否则使用 `APIMART_IMAGE_MODEL`；两种来源都原样进入 APIMart 请求和输出元数据。`APIMART_IMAGE_SIZE_PARAMETER` 决定发送 `size` 还是其他网关字段，本轮的 `size` 配置让现有尺寸归一化逻辑将画幅转换为 `1024x1024`、`1024x1536` 或 `1536x1024`。

以后测试其他模型时，只修改 `APIMART_IMAGE_MODEL` 及该模型所需的独立请求字段配置并重启服务，不修改 Provider 代码。模型配置仍由管理员维护，不暴露给普通用户。

## 错误与兼容性

现有鉴权、网络、限流、异步任务和无图片响应错误处理保持不变。参考图仍通过 APIMart 当前兼容字段 `image_urls` 发送；若 APIMart 后续明确要求 GPT Image 专属编辑端点或其他参考图格式，再单独设计适配，不在本次切换中猜测实现。

## 验证

先增加 APIMart provider 契约断言，并确认它在现有降级逻辑下失败。实现后验证：

- 默认模型为 `gpt-image-2` 时，请求模型保持为 `gpt-image-2`，没有降级。
- 任务提供其他模型名时，该名称也原样透传，证明实现不是固定的 Gemini/GPT 分支。
- 普通生图发送 `size`，不发送 `aspect_ratio`。
- 参考图片顺序和 `image_urls` 行为保持不变。
- APIMart provider 契约测试和运行时配置测试通过。

真实模型调用可能产生费用，不纳入默认自动验证；上线前可由用户授权执行一次单图 smoke test。
