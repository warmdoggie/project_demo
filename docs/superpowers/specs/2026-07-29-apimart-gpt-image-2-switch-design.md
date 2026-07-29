# APIMart `gpt-image-2` 普通生图切换设计

## 目标

将普通 APIMart 图片生成从 `gemini-3-pro-image-preview` 切换到准确模型 ID `gpt-image-2`，确保请求不会被静默改写成 `gpt-image-1`。

## 范围

- 修改本地 APIMart 主生图模型配置。
- 普通生图使用 OpenAI 风格的像素尺寸字段 `size`。
- 删除 `gpt-image-2` 到 `gpt-image-1` 的模型降级映射。
- 保留 APIMart 当前 `/images/generations` 路径、`image_urls` 参考图字段、鉴权、异步轮询和响应解析。
- 保持 `APIMART_EXACT_EDIT_ENABLED=false`；本次不为 `gpt-image-2` 声明精确区域编辑能力。

## 请求数据流

普通生成继续由 `apimartProvider` 调用共享的 OpenAI-compatible transport。`APIMART_IMAGE_MODEL` 提供模型名，`APIMART_IMAGE_SIZE_PARAMETER=size` 让现有尺寸归一化逻辑将画幅转换为 `1024x1024`、`1024x1536` 或 `1536x1024`。模型名必须原样进入 APIMart 请求和输出元数据。

## 错误与兼容性

现有鉴权、网络、限流、异步任务和无图片响应错误处理保持不变。参考图仍通过 APIMart 当前兼容字段 `image_urls` 发送；若 APIMart 后续明确要求 GPT Image 专属编辑端点或其他参考图格式，再单独设计适配，不在本次切换中猜测实现。

## 验证

先增加 APIMart provider 契约断言，并确认它在现有降级逻辑下失败。实现后验证：

- 请求模型为 `gpt-image-2`，没有降级。
- 普通生图发送 `size`，不发送 `aspect_ratio`。
- 参考图片顺序和 `image_urls` 行为保持不变。
- APIMart provider 契约测试和运行时配置测试通过。

真实模型调用可能产生费用，不纳入默认自动验证；上线前可由用户授权执行一次单图 smoke test。
