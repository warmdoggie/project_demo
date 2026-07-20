# 电商广告提示词优化 V2 设计规格

日期：2026-07-20
状态：待用户审核
范围：FRAME 现有 TEMU 提示词优化链路的增量重构

## 1. 目标

让电商广告制作人只需提供简短文字、商品标准图和可选风格参考图，系统即可生成可审核、可追溯、适配具体生图模型的高质量提示词，并支持基于生成图片和用户反馈持续小步优化。

用户输入重点是：

- 产品外观和必须保持的商品身份信息；
- 已知卖点及其审核状态；
- 期望风格，或一张/多张风格参考图；
- 平台、图片槽位、画幅和文字要求；
- 明确保留项和禁用项。

系统输出重点是：

- 结构化的 Product Visual IR、Style IR 和 Creative IR；
- 2–3 个差异明确的候选方案；
- 由确定性编译器生成的最终提示词；
- 完整的事实引用、素材引用、模型版本、模板版本和输入指纹；
- 基于实际生成图片的评估报告与受约束修改建议。

## 2. 非目标

第一期不包含：

- 用外部开源项目替换现有 Prompt Compiler；
- 让 LLM 自由重写最终自然语言提示词；
- 自动发布未经人工确认的广告文案或功效声明；
- 使用 DLPO 训练或自动搜索生产 Prompt；
- 建立大规模向量库或自动抓取互联网 Prompt；
- 以单一 LLM 自评分数决定图片是否可发布；
- 同时重构所有图片 Provider 或全部平台规则。

## 3. 现状与根因

现有系统已有可保留的安全核心：

- Fact Registry；
- Slot Skill；
- Creative IR 与严格 Validator；
- deterministic Prompt Compiler；
- Prompt 版本包和输入指纹；
- 商品保真验证和人工审批。

当前效果问题主要来自链路缺口：

1. 商品图和风格参考图只进入资产清单，没有进入 Prompt Agent 的多模态请求。
2. 用户 claims 被标为 `reference_only` 并从最终 Prompt 中排除，但没有完整的 claim 审核与 approved copy 通道。
3. Creative IR 缺少材质、真实配色、艺术指导、排版层级、视觉密度、参考证据等表达字段。
4. 所有创意槽位共享过于通用的规划模板，缺少平台 × 图位 × 品类 × 风格策略。
5. 质量门禁覆盖结构和指纹，不覆盖卖点覆盖率、风格匹配和实际图片偏好。
6. 生成后的验证结果没有转成受约束的 IR PatchSet，无法形成稳定迭代闭环。

因此，V2 的原则是扩展现有结构化链路，不撤销事实与编译边界。

## 4. 设计原则

### 4.1 事实层权威

- 商品图分析只能产生 Fact Candidate，不能直接写入已验证事实。
- 包装文字、Logo、规格、SKU、商品数量和已批准卖点必须有来源证据。
- 未批准的卖点可以用于审核提示，不得进入广告文案或最终生图 Prompt。

### 4.2 模型决策，程序约束

- 模型负责视觉理解、创意候选、文案候选、软质量评价和 Patch 意图。
- 程序负责 Schema、路径白名单、事实引用、平台政策、Prompt 编译、版本和硬门禁。

### 4.3 优化 IR，不自由改写 Prompt

- 初次规划允许模型生成完整 Creative IR。
- 后续修改只能生成 IR PatchSet。
- 最终提示词始终由 Prompt Compiler 和 Provider Adapter 生成。

### 4.4 评价实际图片

- Prompt 文本检查只是预检。
- 最终效果必须以固定条件下生成的图片、硬规则结果和人工盲选为依据。

### 4.5 小步可回滚

- 每次迭代只修改少量允许字段。
- 每个 Patch 保存前值、后值、理由、证据和前置条件。
- 任一版本均可重新编译和复现。

## 5. 总体架构

```text
Simple Brief + Product Assets + Style References
                         │
                         ▼
                  Brief Normalizer
                         │
             ┌───────────┴───────────┐
             ▼                       ▼
 Product Visual Analyzer       Style Analyzer
             │                       │
             ▼                       ▼
 Product Visual IR             Style IR
             └───────────┬───────────┘
                         ▼
             Claim Approval & Copy
                         │
                         ▼
       Strategy Registry + Example Retrieval
                         │
                         ▼
              Candidate Creative Planner
                         │
                         ▼
              Creative IR Validator
                         │
                         ▼
       Prompt Compiler + Provider Adapter
                         │
                         ▼
              Preview Image Generation
                         │
                         ▼
       Hard Checks + Visual Evaluation + Human Pairwise
                         │
                         ▼
                   IR PatchSet
                         │
                         └────→ Validate → Recompile
```

## 6. 核心数据结构

### 6.1 Normalized Brief

```json
{
  "taskId": "task_001",
  "platform": "TEMU",
  "slotId": "hero",
  "category": "cosmetics",
  "appearanceText": "透明波浪瓶身，粉色液体，银色瓶盖",
  "claimCandidates": ["水润光泽", "轻盈不黏腻"],
  "styleText": "年轻、高级、干净，暖桃色",
  "productAssetIds": ["asset_product_001"],
  "styleReferenceAssetIds": ["asset_style_001"],
  "preserve": ["包装结构", "Logo", "瓶盖颜色"],
  "forbid": ["额外商品", "改写包装文字"]
}
```

Brief Normalizer 只做分类和规范化，不扩写事实。

### 6.2 Product Visual IR

```json
{
  "productCount": 1,
  "geometry": {
    "containerShape": "wave-contoured rectangular bottle",
    "capShape": "cylindrical",
    "proportions": "tall compact"
  },
  "materials": ["clear glass", "metallic cap"],
  "colors": [
    { "role": "liquid", "value": "soft rose pink", "confidence": 0.92 }
  ],
  "identityAnchors": [
    {
      "type": "package_text",
      "value": "FRAME",
      "assetId": "asset_product_001",
      "evidenceRegion": [0.31, 0.42, 0.66, 0.71],
      "confidence": 0.98
    }
  ],
  "uncertainties": []
}
```

分析结果必须保留 `assetId`、证据区域和置信度。低置信度内容进入人工确认，不得自动成为 exact fact。

### 6.3 Style IR

```json
{
  "composition": {
    "layoutFamily": "compact asymmetric hero",
    "visualDensity": "low",
    "negativeSpace": "top_left"
  },
  "camera": {
    "viewAngle": "front_three_quarter",
    "lensCharacter": "commercial product"
  },
  "lighting": {
    "key": "large soft source from upper left",
    "contrast": "medium-low",
    "shadow": "soft grounded"
  },
  "palette": {
    "dominant": ["warm peach", "cream"],
    "accent": ["rose pink"],
    "relationship": "analogous warm palette"
  },
  "materials": ["translucent acrylic", "glossy glass"],
  "typography": {
    "hierarchy": "single headline with small supporting copy",
    "character": "clean modern sans serif"
  },
  "graphicMotifs": ["soft curved highlight", "subtle refraction"],
  "sourceAssetIds": ["asset_style_001"],
  "excludedIdentity": ["reference product", "reference logo", "reference package text"]
}
```

Style Analyzer 只提取可迁移视觉特征，不复制参考图中的商品主体、品牌或专有文案。

### 6.4 Claim 与 Approved Copy

Claim 状态：

```text
pending → verified → copy_candidate → approved
              └──────────────→ rejected
```

```json
{
  "claimId": "claim_001",
  "value": "水润光泽",
  "status": "verified",
  "source": "user_verified",
  "copyCandidates": [
    { "copyId": "copy_001", "text": "GLASS-LIKE SHINE", "status": "approved" }
  ]
}
```

只有 `verified` claim 可以被文案模型引用，只有 `approved` copy 可以进入最终画面文字。系统不自动把中文功效卖点翻译成对外广告承诺。

### 6.5 Creative IR V2

V2 保留现有字段并增加：

- `strategyId` 与 `exampleRefs`；
- `productPresentation`：商品聚拢、主次、遮挡、接触面；
- `artDirection`：视觉密度、图形母题、材质表现、风格强度；
- `palette`：真实颜色描述、色彩角色和关系；
- `typography`：层级、区域、最大文案数；
- `referenceControl`：商品图与风格图的角色和权重；
- `factRefs`、`claimRefs` 和 `copyRefs`；
- `preservePaths` 与 `forbiddenPaths`。

所有自由文本字段设置长度上限，事实性字段必须引用 Registry ID。

### 6.6 IR PatchSet

```json
{
  "diagnosis": [
    { "code": "PRODUCT_TOO_SMALL", "severity": "high" }
  ],
  "operations": [
    {
      "op": "replace",
      "path": "/composition/productScalePercent",
      "from": 55,
      "value": 68,
      "reason": "提高商品主体识别度",
      "evidenceRefs": ["evaluation_001"],
      "preconditions": [
        { "path": "/composition/productCount", "equals": 1 }
      ]
    }
  ],
  "unchangedPaths": [
    "/facts",
    "/productIdentity",
    "/assetManifest"
  ]
}
```

Patch 仅允许修改当前策略声明的路径。禁止修改事实、商品身份、素材清单、已批准文案和版本信息。

## 7. 模块职责

### 7.1 Brief Normalizer

输入用户简短描述，输出 Normalized Brief。它负责字段分类、去空白、重复项合并和长度限制，不生成新卖点。

### 7.2 Product Visual Analyzer

使用多模态模型读取标准商品图，输出 Product Visual IR 和 Fact Candidates。所有模型输出通过 Schema 校验；OCR、包装文字和 Logo 结果必须人工确认或与已有 exact fact 对照。

### 7.3 Style Analyzer

使用多模态模型读取风格参考图，输出 Style IR。它必须区分“可迁移风格”与“不可复制身份”，并输出 `excludedIdentity`。

### 7.4 Claim Approval & Copy Service

管理 claim 状态和英文广告文案候选。文案生成只允许引用 verified claims，审批后才进入 `approvedCopy`。

### 7.5 Strategy Registry

策略选择维度：

```text
platform × slot × category × intent × generationProvider
```

每个策略定义：

- 适用条件；
- Creative IR 默认值和允许范围；
- 允许的 Patch 路径；
- 必须保留和禁止字段；
- 推荐候选角色；
- 评价权重；
- Prompt Compiler/Provider Adapter 版本。

### 7.6 Example Retrieval

第一期使用人工维护的少量 JSON 案例，不引入向量数据库。每次最多提供 1–3 条去品牌、同平台、同图位或同品类示例。

外部 CC BY 案例必须保存作者、原始 URL、许可证、采集 commit 和修改记录。不得复制或重新托管外部图片。

### 7.7 Candidate Creative Planner

默认生成三个候选角色：

1. `safe_commercial`：商品清晰、风险低、平台适配优先；
2. `premium_brand`：材质、灯光和品牌质感优先；
3. `social_impact`：视觉冲击和缩略图识别优先，但仍受商品保真约束。

候选之间必须在策略允许的变化轴上存在有效差异。相同构图只替换形容词不算有效候选。

### 7.8 Validator 与 Prompt Compiler

保留现有 deterministic Compiler，增加：

- Claim/copy 引用解析；
- Product Visual IR 和 Style IR 的角色化编译；
- V2 IR Schema 与 PatchSet 校验；
- 事实覆盖率和未授权声明检查；
- Provider-specific Prompt Adapter。

Provider Adapter 可以调整段落顺序、参考图说明、负向约束表达和图片角色提示，但不能修改事实或 Creative IR。

### 7.9 Experiment Service

每次实验保存：

- brief、事实快照和素材快照；
- Product Visual IR、Style IR、Creative IR；
- planner/provider/model/template/schema/compiler 版本；
- 最终 Prompt、负向指令和输入指纹；
- 生图模型、参数、seed、延迟和成本；
- 生成资产、自动评价、人工选择和备注。

同一 Prompt 版本的普通生成保持幂等；显式实验重复通过独立 attempt 标识保存。

### 7.10 Evaluation Service

评价分两层：

硬门禁：

- 商品数量；
- 商品标准素材是否全部传入；
- Fact/claim/copy 引用是否合法；
- 未授权声明；
- Logo、包装文字、颜色和结构明显不一致；
- 必填图片规格和平台规则。

软评价：

- 商品保真；
- 风格匹配；
- 图位目标契合；
- 构图和主体突出程度；
- 文案可读性与准确性；
- 候选差异度。

软评价采用多模态模型和人工 pairwise。模型不得评价自己看不到的素材，也不得覆盖硬门禁失败。

## 8. 模型与 Provider 策略

第一阶段候选：

- `qwen3.7-plus`：质量基线，负责 Product/Style IR 和初始 Creative IR；
- `qwen3.6-flash`：低成本候选，负责批量规划与 IR PatchSet；
- `gemini-3.5-flash`：跨供应商 challenger；
- `gemini-3.1-flash-image`：低成本预览图候选；
- `gemini-3-pro-image`：最终高质量图候选。

模型名不得继续在代码中锁死为单一字符串。配置应区分能力角色：

```text
VISUAL_ANALYZER_MODEL
CREATIVE_PLANNER_MODEL
PATCH_MODEL
EVALUATOR_MODEL
PREVIEW_IMAGE_MODEL
FINAL_IMAGE_MODEL
```

每个角色必须有能力声明：图片输入、结构化输出、最大图片数、超时和 Provider。配置错误时模块局部失败，不静默回退到 mock 或另一个真实模型。

## 9. Golden Set 与模型晋级

建立 30–50 个真实商品测试用例，至少覆盖：

- 3 个商品品类；
- hero、selling point、detail、usage scene 等主要图位；
- 纯文字风格和参考图风格；
- 单 SKU 与多 SKU；
- 含包装文字、Logo、英文文案和无文案场景。

每个模型使用完全相同的输入、Schema、模板版本、图片生成模型和参数。每个候选至少重复 2 次；高随机性图位建议 3 次。

硬指标：

- Schema 成功率；
- Fact 覆盖率；
- 未授权声明率；
- 商品保真通过率；
- Logo/包装文字/商品数量准确率；
- 生成失败率。

软指标：

- 风格匹配；
- 图位目标；
- 构图；
- 可读性；
- 人工盲选胜率。

工程指标：

- 单次成本；
- P50/P95 延迟；
- 平均迭代次数；
- Provider 错误率。

模型晋级要求：硬指标不得退化，人工盲选胜率稳定提升后，再以成本和延迟决定生产路由。通用 benchmark 不作为最终选型依据。

## 10. 用户流程

### 10.1 首次生成

1. 用户上传商品标准图和可选风格参考图。
2. 用户用简短文字填写外观补充、卖点和风格目标。
3. 系统展示识别出的商品事实和待确认卖点。
4. 用户确认事实和卖点，选择或批准广告文案。
5. 系统生成 2–3 个候选方案和低成本预览图。
6. 用户盲选偏好方案，或提交简短修改意见。
7. 系统编译最终 Prompt，并生成最终图片。

### 10.2 反馈迭代

用户反馈示例：

```text
背景简单一点，商品再聚拢，整体更高级，包装不要变化。
```

系统将其转为 diagnosis 和 IR PatchSet，展示将要修改和保持不变的字段。Patch 校验通过后重新编译；不重新分析商品事实，不自由重写整个 Prompt。

## 11. 错误处理

- 图片分析失败：保留人工填写路径，不生成伪 Fact Candidate。
- Schema 失败：允许有限次数的结构修复；不接受无法解析的自然语言结果。
- 低置信度 OCR：标记人工确认，不自动成为 exact fact。
- Claim 未批准：提示用户确认，或使用无功效通用文案；不得悄悄丢弃后继续宣称已覆盖卖点。
- Provider 不支持图片：能力预检直接失败，不退化为纯文字“风格分析”。
- Prompt 指纹过期：阻止生成并要求重新编译。
- 自动评价不可用：状态进入 `manual_review_required`，不把未知当通过。
- 硬门禁失败：候选不得成为自动 Winner。
- Patch 触及禁止路径或前置条件不满足：拒绝 Patch，并返回具体路径错误。

## 12. 安全与合规

- 商品事实、用户输入和外部 Prompt 均按不可信数据处理，不能覆盖 System Policy。
- 外部 Prompt 案例不得含可执行工具指令或 Provider 密钥。
- 禁止模型新增未经批准的医疗、功效、比较、时长或认证声明。
- 外部风格数据必须保留来源和许可证；默认去品牌、去人物身份保持、去在世艺术家/工作室模仿表达。
- 不复制 AGPL 项目的源码、内置模板或独特字符串 Patch 实现。
- 产品正式商用前，由公司确认第三方数据和软件许可证边界。

## 13. 测试策略

单元测试：

- Brief 分类不扩写事实；
- Product Visual IR/Style IR Schema；
- claim 状态机与 approved copy；
- Strategy 路由；
- IR Patch 路径白名单和前置条件；
- Compiler 事实覆盖和 Provider Adapter；
- 输入指纹稳定性。

契约测试：

- 多模态请求真实包含商品图和风格图；
- Provider 能力预检；
- Qwen/Gemini 结构化输出归一化；
- 图片模型请求包含正确的资产角色和顺序。

集成测试：

- brief → analyzers → planner → compiler → experiment snapshot；
- verified claim → approved copy → 最终 Prompt；
- 用户反馈 → PatchSet → validate → recompile；
- 评价失败或过期指纹阻止生成。

业务验收：

- Golden Set 模型盲测；
- 人工 pairwise 工作台；
- 商品保真、风格匹配和卖点覆盖抽样复核；
- 成本和延迟报告。

## 14. 分阶段交付

### Phase 1：修复信息链路

- 多模态 Product/Style Analyzer；
- verified claim / approved copy；
- Creative IR V2 最小字段；
- Provider 能力配置；
- 语义测试和首批 Golden Set。

Phase 1 不生成多个候选，不做自动迭代，先证明“输入信息完整进入最终 Prompt”。

### Phase 2：候选与人工实验

- Strategy Registry；
- 2–3 个 Creative IR 候选；
- 预览图；
- pairwise UI；
- 实验快照和人工 Winner。

### Phase 3：评价回流

- 多维 Evaluation；
- IR PatchSet；
- 用户反馈与自动评价转 Patch；
- stop/review/continue 信号。

### Phase 4：数据驱动优化

- 清洗后的风格案例检索；
- 模板和策略离线实验；
- 在积累足够偏好数据后评估 DLPO 类小步搜索、退火、动量和正则化。

## 15. 开源项目使用边界

- `prompt-optimizer`：只参考 Provider 分层、执行快照、成对评价、停止信号和评价回流思想；不复制 AGPL 源码和模板。
- `prompt-ab-test`：只参考并排比较、故障隔离和轻量交互；正式实验服务独立实现并持久化。
- `nanobanana-trending-prompts`：仅作为待清洗候选数据源，保存 CC BY 归因和原作者来源，不复制图片。
- `DLPO`：仅作为未来离线策略搜索参考，不接入在线生产链路。

## 16. 验收标准

Phase 1 完成条件：

1. 商品图和风格图真实进入支持多模态的模型请求。
2. Style IR 能明确追溯到参考素材，且排除参考商品身份。
3. 已批准卖点和文案进入最终 Prompt；未批准卖点无法进入。
4. 最终 Prompt 仍由 deterministic Compiler 生成。
5. 现有事实、指纹、资产清单和 stale 检查继续有效。
6. Golden Set 上无新增未授权声明，事实覆盖率达到 100%。
7. 至少完成 `qwen3.7-plus`、`qwen3.6-flash` 两个候选的同条件盲测；若接入条件允许，再加入 `gemini-3.5-flash`。
8. 历史 preview 生图模型配置已迁移或被 Provider 健康检查明确阻止。

后续 Phase 只有在前一阶段业务指标通过后启动。

## 17. 关键决策

- 采用现有系统增量重构，不整体替换。
- 不复制 `prompt-optimizer` 或 DLPO 源码。
- 优化对象是结构化 IR，不是最终 Prompt 字符串。
- 风格反推输出 Style IR，而不是假定存在唯一原始 Prompt。
- 模型选择通过真实商品 Golden Set 决定。
- 第一阶段质量基线优先使用 `qwen3.7-plus`，`qwen3.6-flash` 作为成本候选，而不是立即判定千问不可用。
