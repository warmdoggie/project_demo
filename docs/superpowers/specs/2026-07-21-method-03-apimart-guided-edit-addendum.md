# Method 03 APIMart Gemini 引导编辑补充设计

## 决策

用户选择使用当前 APIMart Gemini 图片模型完成首轮效果测试，不等待 `wan2.7-image` 权限。该模式定义为 `guided_edit`（多参考图引导编辑），不得标记为严格区域编辑或像素级保真。

## 行为

- 原图仍固定为 Image 1，替换参考图固定为 Image 2。
- 编辑区域、允许修改项和锁定项进入提示词，但不发送 `bbox_list` 或遮罩字段。
- 请求使用 APIMart Gemini 官方契约中的 `image_urls`、`size`、`resolution` 和 `n=1`。
- UI、版本诊断和冒烟报告显示 `guided_edit`，并提示“区域仅为语义约束”。
- 严格 `exact_edit` 门禁保持不变；Gemini 不获得 `editRegion` 能力声明。
- 不静默回退 mock，不对鉴权、余额、参数错误或未知终态重试。

## 验收

使用既有两张非敏感合成图，只发起一次请求并返回一张结果。人工检查：

1. 红苹果是否替换为绿色圆角方形罐；
2. 背景、边框和构图是否大体保持；
3. 变化是否主要集中在提示区域。

结论只可记录为 `guided_passed`、`guided_failed` 或 `manual_review_required`，不能记录为严格保真通过。

## 范围

- 不删除或放宽 `exact_edit` 的安全门禁。
- 不承诺区域外像素一致。
- 不修改主项目 `.env`，测试时使用当前已配置模型。
- 若真实请求失败，不再自动发起第二次请求。
