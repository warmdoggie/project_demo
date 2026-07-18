# TEMU Prompt Compiler 设计

**日期：** 2026-07-18  
**状态：** 已获用户口头确认，待书面设计复核

## 目标

将现有 TEMU 提示词优化功能从通用 mock/自然语言润色升级为可审计、可测试、可扩展的电商 Prompt Compiler。系统使用 APIMart `qwen3.6-flash` 生成结构化创意计划，再由服务端把计划、图位模板和锁定商品事实编译为面向 `gemini-3-pro-image-preview` 的最终中文生图 Prompt。

本阶段必须实现以下结果：

- 生图与提示词优化使用相互独立的 APIMart Key 和模型配置。
- 提示词优化失败时不得静默回退 mock。
- 17 个现有 TEMU 图位具有独立、可复用的 Skill/Template 规则。
- 商品事实、平台规则、图位规则和模型创意彼此分层。
- 服务端而非模型负责注入资产 ID、锁定事实和固定平台约束。
- 每次真实提示词调用可显示 Provider、模型、耗时、Token 用量和模板版本。
- 在不进行第二次模型调用的前提下，用确定性质量门禁拦截明显低质量结果。

## 非目标

本阶段不实现以下能力：

- 不训练或微调自有语言模型、图像模型、LoRA 或 Adapter。
- 不引入新的视觉理解模型。
- 不让 `qwen3.6-flash` 直接分析产品图或风格参考图；在未验证该模型支持视觉输入前按纯文本模型使用。
- 不实现两次模型调用的“生成后模型审查”。
- 不实现 OCR、主体分割、背景回贴或图片局部修复的新算法。
- 不实现跨任务品牌资产库、CTR/CVR 排序或偏好学习。

## 总体架构

数据流分为六层：

1. **商品事实层**：复用 `productFacts`，保存品牌、包装文字、SKU、色号、规格、卖点和标准图资产 ID。
2. **Constraint Pack 层**：把平台、市场、画幅、锁定模式、文案规则、禁用声明和图位布局规则组合成结构化输入。
3. **TEMU Slot Skill 层**：为每个图位提供目标、构图槽位、镜头、光线、背景、产品占比、文案安全区和禁止项要求。
4. **Qwen Creative Planner 层**：`qwen3.6-flash` 只返回结构化创意计划，不负责复制系统事实或资产 ID。
5. **Prompt Compiler 层**：服务端将创意计划、Constraint Pack 和锁定事实确定性编译为最终中文 Prompt 与负向 Prompt。
6. **Quality Gate 层**：在持久化前检查完整度、事实安全、文案合规、构图可执行性和跨图位差异度。

## Provider 与配置隔离

生图继续使用现有变量：

- `AI_PROVIDER=apimart`
- `APIMART_BASE_URL`
- `APIMART_API_KEY`
- `APIMART_IMAGE_MODEL=gemini-3-pro-image-preview`

提示词优化使用独立变量：

- `PROMPT_AGENT_PROVIDER=apimart`
- `PROMPT_AGENT_BASE_URL=https://api.apimart.ai/v1`
- `PROMPT_AGENT_API_KEY=<独立生文 Key>`
- `PROMPT_AGENT_MODEL=qwen3.6-flash`
- `PROMPT_AGENT_PATH=/chat/completions`
- `PROMPT_AGENT_TIMEOUT_MS=120000`
- `PROMPT_AGENT_TEMPERATURE=0.3`
- `PROMPT_TEMPLATE_VERSION=temu-compiler-v1`

实现规则：

- `PROMPT_AGENT_API_KEY` 不得自动回退到 `APIMART_API_KEY`。
- 选择 `apimart` 时缺少任一必填项，服务启动或调用必须返回明确配置错误。
- 远端认证、余额、参数、限流或上游错误不得触发 mock。
- 日志、响应和持久化数据不得包含 API Key、Authorization Header、图片 Base64 或完整私有请求体。

## Constraint Pack

每个图位在调用模型前生成如下内部结构：

```json
{
  "platform": "TEMU",
  "market": "US",
  "sceneType": "hero",
  "aspectRatio": "1:1",
  "productLockMode": "strict",
  "requiredFacts": ["brand", "package text", "registered SKU"],
  "forbiddenClaims": ["unregistered efficacy", "competitor comparison"],
  "layout": {
    "productZone": "center 60%",
    "headlineZone": "top-left",
    "safeMargin": "8%"
  },
  "copy": {
    "language": "en-US",
    "maxWords": 8,
    "preservePackagingText": true
  }
}
```

第一版默认 `market=US`、`aspectRatio=1:1`。这两个值应保留在内部接口中，后续可以无破坏地暴露为 UI 参数。

## TEMU Slot Skill Catalog

现有 17 个图位继续使用原 ID，并增加以下结构化字段：

- `sceneType`
- `compositionRequirements`
- `cameraRequirements`
- `lightingRequirements`
- `backgroundRequirements`
- `productScaleRange`
- `copySafeZone`
- `propRules`
- `negativeElements`
- `copyMaxWords`

图位规则必须体现下列差异：

- `hero`：单一视觉焦点、明确产品占比、首屏标题安全区。
- `usage_scene`：真实使用动作、人与产品交互、避免纯静物复用。
- `multi_angle`：多个指定视角、统一尺度和间距、不得复制同一角度。
- `ambient_scene`：氛围、材质和色彩关系优先，但产品仍为清晰主体。
- `model`：遵守登记的模特信息，明确手部、面部和产品交互要求。
- `core_selling_point`：仅使用登记卖点，限制卖点数量和信息层级。
- `product_detail`：特写部位、材质、刷头、开盖或局部细节可执行。
- `comparison`：左右变量和对照条件明确，不得新增效果声明。
- `dimensions` 与 `specification_table`：数值来自登记事实，模型不得计算或改写。
- `accessories`：只展示登记配件和购买权益。
- `craft`：只展示登记工艺，不编造生产过程。
- `sku_series`：展示登记 SKU，保证排列和标签映射清晰。
- `ingredients`：只展示登记成分，禁止医疗或功效推断。
- `usage_advice`：只展示登记用法和注意事项。
- `after_sales`：只展示登记售后承诺。
- `purchase_guide`：生成合规购买引导，不编造价格、折扣或库存。

## Qwen 输入输出契约

`qwen3.6-flash` 按纯文本 Chat Completions 调用。请求不包含图片内容块；只包含产品事实摘要、Constraint Pack、图位规则、视觉风格文字和严格 JSON 输出契约。

模型每个图位只返回创意字段：

```json
{
  "items": [
    {
      "slotId": "hero",
      "objective": "string",
      "creativeDirection": "string",
      "composition": "string",
      "camera": "string",
      "lighting": "string",
      "background": "string",
      "props": ["string"],
      "productPlacement": "string",
      "copyPlacement": "string",
      "englishAdCopy": "ASCII English copy",
      "negativeElements": ["string"]
    }
  ]
}
```

模型不得返回或决定：

- `lockedFacts`
- `standardAssetIds`
- `styleReferenceAssetIds`
- Provider 或模型元数据
- 最终 Prompt 版本号

这些字段全部由服务端注入，消除模型复制错误和无效 Token 消耗。

## Prompt Compiler

Prompt Compiler 是纯函数。输入为产品事实、图位 Skill、Constraint Pack 和单个创意计划；输出为：

- `chinesePrompt`
- `negativePrompt`
- `englishAdCopy`
- 结构化创意字段的持久化副本

最终中文 Prompt 使用固定章节顺序：

1. 任务与平台
2. 产品和锁定事实
3. 构图与产品位置
4. 镜头与视角
5. 光线与材质
6. 背景、色彩与道具
7. 英文广告文案及安全区
8. 禁止修改和禁止生成项

Compiler 必须去重重复事实，不能让同一品牌、SKU 或包装文字在多个章节重复堆叠。

## 质量门禁

持久化前执行以下确定性检查：

1. **图位覆盖**：每个已选图位恰好一个结果，不能重复或缺失。
2. **字段完整**：构图、镜头、光线、背景、产品位置和文案位置均为非空字符串。
3. **商品事实安全**：最终 Prompt 包含全部必需锁定事实；不能出现未登记 SKU、色号、规格或功效。
4. **英文文案**：只允许 ASCII 英文；单词数不超过图位 `copyMaxWords`。
5. **构图可执行性**：结果必须描述产品位置或占比，并包含文案安全区。
6. **跨图位差异度**：同一方案内 `composition + camera + background` 的规范化文本不能完全相同；若高度相似则拒绝整批结果并说明冲突图位。
7. **资产来源**：服务端始终注入当前方案的标准图和风格参考图 ID。

第一版质量失败直接向用户返回可理解的校验原因，不自动发起第二次付费模型调用。

## 持久化与可观测性

方案生成结果新增 `agentRun` 元数据：

```json
{
  "provider": "apimart",
  "model": "qwen3.6-flash",
  "promptTemplateVersion": "temu-compiler-v1",
  "durationMs": 1234,
  "usage": {
    "promptTokens": 0,
    "completionTokens": 0,
    "totalTokens": 0
  },
  "generatedAt": "ISO-8601"
}
```

Provider 层返回 `{ items, meta }`。服务层负责把 `meta` 保存到方案中，并随 `/api/prompt-optimizations/:id` 与生成响应返回。

前端工作台在方案状态区域显示：

- `APIMart · qwen3.6-flash`
- 模板版本
- 生成耗时
- Token 总量

mock 仍仅用于离线测试和显式本地演示；若使用 mock，界面必须明确显示 `Mock`。

## 错误处理

- `400/422`：显示模型请求或响应契约错误，不重试。
- `401/403`：显示提示词 API Key 无效或无权限，不重试。
- `402`：显示余额不足，不重试。
- `429`：返回限流分类；本阶段不在 Prompt Agent 内自动重试，避免重复计费。
- `5xx` 或网络超时：返回上游/传输分类，不回退 mock。
- 无效 JSON：返回 `invalid_response`，不保存部分方案。
- 质量门禁失败：返回 `VALIDATION_ERROR` 及具体图位和缺失字段，不保存部分方案。

## 安全与成本

- `.env` 不进入版本控制。
- 任何测试输出不得打印密钥、Authorization Header 或图片内容。
- 离线测试使用注入式 `fetchImpl`，不产生外部费用。
- 真实验证限制为一个商品、一个图位、一次请求。
- 真实验证必须记录 Provider、模型、耗时、Token 和净结果数量，但不得记录私有完整请求体。

## 测试策略

实施采用测试驱动开发：每项生产行为先增加失败测试并确认失败，再写最小实现。

必须覆盖：

- 提示词 Key 不回退到生图 Key。
- `qwen3.6-flash` 请求使用纯文本 `messages`，不包含 `image_url`。
- 请求包含 Constraint Pack、图位 Skill 和 JSON 契约。
- Provider 正确解析 `items`、模型名、耗时和 Token 用量。
- Compiler 按固定章节输出并去重锁定事实。
- 17 个图位均有完整 Skill 定义。
- 不同图位模板生成可区分的构图约束。
- 缺字段、未知事实、文案超长和图位同质化被拒绝。
- Provider 错误不会回退 mock。
- 前端显示 Provider、模型、模板版本、耗时与 Token。
- 现有 Prompt 保存、确认、生成和保真验证流程保持可用。

离线变更完成后运行完整 `npm run verify`。完整验证通过且独立 Key 已由用户写入本地 `.env` 后，才允许进行一次最小真实调用。

## 验收标准

- 当前 mock 生成的“仅替换图位名称”模式不再出现在真实 Provider 路径中。
- 任选五个不同图位，输出在构图、镜头或背景中至少有一个明确差异。
- 用户能在工作台确认结果来自 `APIMart · qwen3.6-flash`。
- 生图与提示词优化任一 Key 配置错误时，不影响另一 Provider 的配置选择。
- 所有相关验证和完整回归测试通过。
- 一次真实单图位调用能返回可编译、通过质量门禁的方案，或返回明确、可诊断且无秘密泄露的错误。

