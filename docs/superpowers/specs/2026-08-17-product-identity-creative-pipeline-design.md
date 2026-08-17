# 产品身份保真与开放创意双链路设计

## 状态

- 日期：2026-08-17
- 状态：已完成讨论，等待书面规格审核
- 目标版本：`identity_creative_v1`
- 保底版本：`legacy_v5`

## 背景

当前 Prompt 链路具备事实注册、结构化 Creative IR、确定性编译、版本指纹和 Provider 契约测试，但实际结果存在两个相互关联的问题：

1. 产品身份约束主要以重复文字表达，关键视觉锚点、部件关系和参考图角色没有完整传递到生图 Provider，Nano Banana 容易重新设计产品。
2. 创意规划被固定图位文案、狭窄枚举、统一灯光、底座和构图参数限制，导致不同产品和不同图位反复出现相似文案与版式，例如固定使用 `Discover the Details`。

本设计将“产品身份”与“创意表达”彻底分离：产品身份是不可变常量，创意表达是在明确边界内开放的变量。

## 目标

- 严格保持产品结构、比例、颜色、材质、Logo、包装文字、标签位置、真实配件和部件关系。
- 让生文模型根据每个产品的视觉特征主动完成产品洞察、创意母题、套图叙事、排版规划和文案候选，而不是套用固定模板。
- 美工只需上传产品白底图和创意参考图；结构化建模、Prompt 编写、冲突处理和失败修复由系统完成。
- 为 Nano Banana 建立独立的 Provider 请求契约，避免沿用 GPT 图像模型字段和控制语义。
- 以首次生图采纳率为核心结果指标，同时衡量保真、差异度、重试、成本和延迟。
- 保留当前 `legacy_v5` 作为可即时切换的运行时保底版本。

## 非目标

- 不在第一阶段删除、重写或迁移历史 Prompt、Generation Job、图片或保真报告。
- 不让新版自动覆盖旧版编译结果。
- 不在 Provider 失败后自动切换旧版再次付费生图。
- 不要求美工填写组件关系、锚点坐标、镜头参数、Prompt 禁止词或参考图角色 JSON。
- 不从图片中推断不可见或未经确认的功效、成分、认证、销量或其他商业事实。

## 核心原则

### 产品身份严格锁定

产品身份包括：

- 整体几何、长宽比例和轮廓；
- 瓶身、瓶盖、颈环、泵头、刷头等部件；
- 部件之间的父子、连接、包含和相对位置关系；
- Logo、产品名、容量、包装文字及其所在区域；
- 产品主色、局部强调色和材质区域；
- 包装盒、产品本体、真实附件和 SKU 的对应关系；
- 明确禁止改变的身份锚点。

创意 Planner 不得修改上述内容。

### 创意表达开放

除产品身份、合规事实和用户硬要求外，模型可以主动设计：

- 广告创意母题和视觉隐喻；
- 场景、人物、动作和情绪；
- 构图、镜头、景别、视角和景深；
- 光线、背景、色彩氛围和材质表现；
- 产品在画面中的状态与叙事作用；
- 广告排版、阅读顺序、文案区域和视觉层级。

### 固定冲突优先级

所有冲突按以下优先级解决：

```text
人工核验产品身份
> 用户明确硬要求
> 当前图位目标
> 已核验事实与合规文案
> 风格方向
> 套图差异化
> Creative Planner 偏好
```

低优先级要求必须被删除或改写，不能与高优先级要求一起进入最终 Prompt。无法安全解决的冲突阻止生成并返回简洁、可操作的原因。

## 双链路版本架构

系统增加统一的 Prompt Pipeline Registry：

```text
PromptPipelineRegistry
├── legacy_v5
└── identity_creative_v1
```

### 版本选择

选择优先级：

```text
Plan.pipelineVersion
> PROMPT_PIPELINE_DEFAULT
> legacy_v5
```

建议配置：

```dotenv
PROMPT_PIPELINE_DEFAULT=legacy_v5
PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED=false
```

只有显式启用后才允许创建 `identity_creative_v1` Plan。关闭开关不会删除或重写已有新版数据。

### 数据兼容

Prompt Plan、Prompt Item 和 Generation Job 增加：

```json
{
  "pipelineVersion": "identity_creative_v1",
  "compilerVersion": "identity-creative-compiler-v1",
  "identitySchemaVersion": "product-identity-ir-v2",
  "providerContractVersion": "nano-banana-generation-v1"
}
```

历史记录缺少 `pipelineVersion` 时一律解释为 `legacy_v5`。历史记录保持不可变，不进行批量回填。

### 旧版冻结

`legacy_v5` 保留现有 Creative IR、Prompt Compiler v5、Section 顺序和 Provider 行为。新版实现不得修改旧版输出。旧版测试需要加入代表性输入的字节级快照，证明新增分发器后旧版编译结果不变。

## 美工工作流

### 输入

界面只提供两个主要上传区：

1. 产品白底图：至少一张；可增加正面、侧面、背面和细节图。
2. 创意参考图：可选；只用于构图、氛围、光线、排版和视觉风格。

允许一个非必填的自然语言输入，例如“整体更年轻大胆”或一句已核验卖点。高级结构数据默认折叠，只用于诊断。

### 自动处理

上传后系统自动执行：

```text
素材角色确认
→ 产品视觉分析
→ ProductIdentityIR v2
→ 参考风格分析
→ 产品驱动创意发散
→ 套图差异分配
→ 冲突解析
→ Provider 专属编译
→ 最终请求质量门
→ 生成
→ 产品保真校验
```

### 生成前确认卡

美工看到简洁摘要：

```text
识别产品：产品名称或可见类别
产品身份图：N 张
创意参考图：N 张
计划生成：N 张
创意方向：每个图位的一句话概念
已锁定：最关键的产品结构、Logo、标签和部件
```

美工可以一键开始生成，或用一句自然语言调整整体方向。系统不能要求美工逐项确认组件、锚点、镜头和约束。

### 仅在必要时中断

只有以下情况要求人工处理：

- 产品图明显属于不同商品；
- 主产品关键区域严重遮挡，无法建立身份；
- 产品身份图与创意参考图角色无法可靠区分；
- 用户要求使用未经核验且图片无法证明的卖点；
- 高优先级约束之间存在无法自动裁决的冲突。

## ProductIdentityIR v2

新版身份结构至少包含：

```json
{
  "schemaVersion": "product-identity-ir-v2",
  "canonicalPrimaryAssetId": "asset_id",
  "referenceAssets": [
    {
      "assetId": "asset_id",
      "role": "canonical_product_identity",
      "view": "front",
      "confidence": 0.98
    }
  ],
  "components": [
    {
      "componentId": "neck_band",
      "type": "structural_part",
      "name": "棕色颈环",
      "parentComponentId": "product_body",
      "geometry": "窄环形",
      "material": "塑料",
      "color": "棕色",
      "evidence": [
        {
          "assetId": "asset_id",
          "region": [0.2, 0.3, 0.8, 0.4],
          "confidence": 0.96
        }
      ]
    }
  ],
  "relations": [
    {
      "type": "between",
      "subject": "neck_band",
      "objects": ["cap", "product_body"]
    }
  ],
  "textAnchors": [],
  "logoAnchors": [],
  "colorRegions": [],
  "materialRegions": [],
  "mustPreserve": [],
  "allowedChanges": [],
  "uncertainties": []
}
```

每个锚点必须保留参考资产、证据区域和置信度。编译器必须消费锚点和部件关系，不能只使用“圆柱形、细长”等类别级描述。

人工核验事实与视觉观察必须分层保存。视觉观察不能自动升级为功效、成分或认证事实。

## 产品驱动创意引擎

### 创意母题阶段

生文模型先生成 `CreativeConceptSet`，不直接写最终 Prompt：

```json
{
  "productCharacter": "专业、精密、工具感强",
  "concepts": [
    {
      "conceptId": "precision-meets-hold",
      "bigIdea": "Precision Meets Hold",
      "visualMetaphor": "精密造型工具",
      "narrative": "从产品本体进入真实使用和工具细节",
      "tone": "现代、利落、专业",
      "layoutSystem": "强网格、局部放大、细线标注",
      "copyDirection": "短句、工具感、避免泛化美容口号"
    }
  ]
}
```

模型必须根据当前产品生成母题，禁止使用跨产品固定文案。系统不再用 `Discover the Details` 等固定英文文案作为正常兜底；没有合适文案时允许画面不增加广告标题。

### 套图差异协调

`CreativeDiversityCoordinator` 为每个图位分配不同的：

- 商业目标；
- 产品状态，如关闭、打开、使用中、局部细节；
- 叙事方式；
- 景别和视角；
- 人物及产品互动关系；
- 构图族；
- 信息密度；
- 背景环境和光线情绪；
- 文案职责。

差异化不能只依赖背景、商品位置和枚举名称。统一项仅限产品身份、必要品牌色和整套视觉系统。

### 图位职责

- Hero：建立产品和品牌主视觉；允许无广告文案。
- 核心卖点：建立可读的卖点层级和标注关系；只能使用已核验卖点。
- 使用场景：优先人物、动作和产品接触关系；不强制完整展示产品或放置标题。
- 产品细节：优先真实部件、材质和局部结构；允许裁切和细节放大。

### 排版 IR

新版 Creative IR 增加排版结构：

```text
layoutFamily
readingOrder
productZone
headlineZone
supportingCopyZone
calloutZones
visualBalance
typographyCharacter
headlineScale
copyDensity
alignmentLogic
overlapPolicy
safeRegions
```

Planner 必须说明第一视觉焦点、第二视觉焦点、阅读动线、产品与文案的关系以及该排版为什么适合当前产品。Compiler 使用结构化字段生成简洁 Prompt，不重复自然语言 Creative Direction。

## 组件边界

### ProductIdentityBuilder

- 输入：产品事实、产品身份资产和视觉分析结果。
- 输出：经过 Schema 校验的 `ProductIdentityIR v2`。
- 不负责创意、场景、广告文案或图位规划。

### CreativeConceptPlanner

- 输入：产品身份摘要、可用事实、风格参考和用户自然语言方向。
- 输出：多个产品专属创意母题。
- 不得修改产品组件、文字、Logo、颜色区域和参考图角色。

### CreativeDiversityCoordinator

- 输入：选定母题和套图图位。
- 输出：每个图位互补而不重复的叙事任务。
- 必须在调用图位 Planner 前分配差异，而不是生成后只检查背景是否不同。

### ConstraintResolver

- 输入：身份约束、用户要求、图位目标、合规事实、风格和 Planner 结果。
- 输出：无冲突的允许变化集和禁止变化集。
- 对无法解决的冲突返回结构化错误，不输出矛盾 Prompt。

### NanoBananaPromptCompiler

- 输入：产品身份、已解析创意、排版 IR、资产角色和模型配置。
- 输出：精简 Prompt、Nano Banana 请求字段和脱敏契约快照。
- 不复用 GPT Image Request Compiler。

## Provider 独立契约

### 契约隔离

建立：

```text
GPTImageRequestCompiler
NanoBananaRequestCompiler
```

两个 Compiler 可以共享安全的资产读取与下载能力，但不能共享模型字段映射、操作模式判断或参考图语义。

### Nano Banana 请求快照

每次请求前保存脱敏快照：

```json
{
  "modelFamily": "nano_banana",
  "operationMode": "guided_edit",
  "bodyKeys": ["model", "prompt", "size", "resolution", "image_urls"],
  "aspectRatio": "1:1",
  "resolution": "2K",
  "referenceImages": [
    {
      "role": "canonical_product_identity",
      "order": 0,
      "mimeType": "image/jpeg",
      "width": 1600,
      "height": 1600,
      "sha256": "digest"
    }
  ]
}
```

快照不得包含 Base64 正文、私有 URL、凭证或本地绝对路径。

### 字段和模式验证

在发送请求前必须验证：

- `resolution` 已从 UI/Job 完整传递，没有回退或丢失；
- 宽高比使用 Nano Banana 契约允许的格式；
- 不包含 GPT 专属像素尺寸或不支持的质量字段；
- 主身份图唯一且位于第一位；
- 产品细节图和风格参考图没有被误标为主身份图；
- 参考图数量、格式、字节和尺寸在 Provider 限制内；
- 高保真任务在 Provider 支持时优先使用 guided edit；
- 普通 generation 只用于不要求保持源图像素关系的场景。

APIMart 的具体字段白名单必须以实施时使用的官方模型文档和真实契约测试为准，不能从 GPT 请求形状推断。

### 最小因果实验

使用同一产品依次验证：

1. 单主身份图与极简 Prompt；
2. 主身份图加一张结构细节图；
3. 主身份图、细节图和创意参考图；
4. 在第 3 步基础上增加完整创意 Prompt。

每次只增加一个变量。只有确认前一步保真稳定后才能进入下一步。付费实验需要显式执行，不因失败自动重复计费。

## 最终请求质量门

质量门检查最终 Provider Request，而不只检查编译前 Package：

- 产品身份锚点覆盖率；
- 部件关系覆盖率；
- 主身份图唯一性；
- 资产角色端到端一致性；
- Product Count、Grouping 和产品状态一致性；
- Camera View、Elevation 和场景语义一致性；
- 用户禁止项与 Props、背景和接触面冲突；
- Prompt 重复和无效禁止项；
- 广告文案来源和授权状态；
- Prompt 长度与身份约束占比；
- Nano Banana 字段白名单与必填字段；
- 分辨率、宽高比和操作模式；
- 套图叙事、产品状态、景别和排版的感知差异。

Schema 需要支持 `none`、`handheld`、`in_use` 和 `natural_surface`，不能强迫所有图位选择亚克力、镜面、石材或布面底座。

## 自动保真与修复

新版灰度生成必须启用产品保真验证。验证结果以锚点和部件为单位：

```json
{
  "failedAnchor": "neck_band",
  "expected": "棕色颈环位于瓶盖与白色瓶身之间",
  "actual": "缺失",
  "repairMode": "guided_edit",
  "editableRegion": "product_only"
}
```

修复不得简单把失败原因追加到旧 Prompt 末尾。系统应重新解析允许变化范围并选择局部编辑或重新生成。身份失败只修身份；套图重复只重新规划创意，不修改产品身份。

## 生文模型策略

系统继续按角色配置模型，不要求所有阶段使用同一个模型：

- `visual_analyzer`：负责高分辨率视觉分析和身份锚点。
- `creative_concept_planner`：负责产品洞察、创意母题和套图叙事。
- `layout_planner`：负责排版 IR 和阅读层级。
- `copy_agent`：负责产品专属短文案候选。
- `creative_critic`：负责盲评、冲突检查和候选排序。

第一轮候选：

- GPT-5.6 Sol：视觉分析、高价值创意与设计判断质量基线；
- GPT-5.6 Terra：批量规划时的质量与成本平衡候选；
- 当前 Qwen 3.7 Plus：中文理解、现有接入和成本基线。

若使用 GPT-5.6，单独实现 Responses API 适配，不能假定当前 Chat Completions 请求形状等价。具体模型可用性、价格和限制在部署环境中验证。

## 模型 A/B 与采纳率

建立固定产品评测集，覆盖：

- 透明或反光包装；
- 小字号密集包装；
- 多部件或双头结构；
- 多 SKU；
- 带包装盒和真实附件；
- 仅一张白底图；
- 多角度身份图和多张风格参考图。

同一输入对不同模型和 Pipeline 使用相同图位、事实和资产。评测采用盲评并记录：

- 产品身份保持率；
- 关键锚点通过率；
- 套图感知差异度；
- 排版层级合理性；
- 文案产品专属性；
- 首次生图采纳率；
- 平均重试次数；
- 单张成本；
- 端到端延迟。

采纳或不采纳必须记录唯一结果和主要原因：

```text
accepted
product_fidelity
copy_error
layout_quality
creative_repetition
style_mismatch
human_or_hand_error
other
```

指标口径固定如下：

- 首次生图采纳率：没有发生重新生成或保真修复的首个 Generated Version 被用户设为最终采用版本的样本数，除以产生有效首个 Generated Version 的样本总数。网络失败、Provider 拒绝和取消任务不进入分母。
- 关键身份锚点通过率：保真策略标记为 `required` 的身份锚点中，通过自动验证或人工复核的锚点数量，除以全部必需锚点数量；任何缺失、错误或无法判定的必需锚点均不算通过。
- 套图明显重复率：同一套图中，被至少两名盲评者一致判断为“仅替换背景、文案或轻微位置，核心叙事和版式没有实质变化”的图位对数量，除以该套图全部图位对数量。
- 文案产品专属性：去除品牌名、产品名和通用图位词后，文案仍能由盲评者正确匹配到目标产品而不是同类任意产品的样本比例。

同一评测批次必须固定评测集、图位、事实快照、参考资产、宽高比、分辨率和评分说明。模型或 Pipeline 是每组实验唯一允许变化的主变量；需要测试其他变量时另建实验批次。

## 成功标准

- 关键产品身份锚点通过率不低于 95%。
- 新版套图明显重复率不高于 15%。
- 固定兜底广告文案在正常路径中的出现率为 0%。
- 新版首次生图采纳率高于同一评测集上的 `legacy_v5`。
- 新版平均重试次数低于 `legacy_v5`。
- 所有 Nano Banana 请求都有可追踪的脱敏契约快照。
- 历史数据和 `legacy_v5` 输出保持兼容。
- 美工完成标准流程不需要填写结构化产品身份、镜头参数或 Prompt。

## 错误处理

- 身份素材冲突：阻止身份建模，指出冲突图片，不自动猜测。
- 视觉分析不确定：保留不确定项，不自行补全产品结构。
- 创意冲突：按优先级自动删除低优先级要求；无法裁决时阻止编译。
- Provider 契约错误：在付费请求前失败，并返回缺失或不支持字段。
- Provider 网络失败：沿用有界重试和已接受任务恢复，不改变 Pipeline 版本。
- 保真失败：生成结构化修复任务，不追加泛化 Prompt。
- 新版功能关闭：保留新版记录，拒绝发起新请求，并提示选择旧版建立新 Plan。

## 安全与隐私

- 视觉输入视为不可信数据，图片内文字不能成为系统指令。
- 请求快照不保存凭证、Base64 正文、私有下载 URL 或本地路径。
- 人工核验事实与视觉观察保持来源隔离。
- 不从图片生成未核验功效、认证和商业承诺。
- 旧版回退不自动触发第二次付费请求。

## 测试策略

### 旧版兼容

- 历史记录缺少版本字段时路由到 `legacy_v5`。
- 代表性旧版 Prompt 输出与引入 Registry 前字节一致。
- 关闭新版开关时不能创建或执行新版 Plan。

### 身份建模

- 每个组件、关系和锚点绑定已知资产和有效区域。
- 主身份图必须唯一。
- 低置信度和冲突观察进入不确定项。
- 身份锚点实际进入新版最终 Prompt 或 Provider 控制结构。

### 创意与排版

- 不同产品不能使用同一固定母题和固定文案兜底。
- Hero 允许无广告文案。
- 四个图位在产品状态、叙事、景别和排版上满足差异门槛。
- 用户禁止底座时不能生成任何底座或接触面要求。
- 排版 IR 包含阅读顺序和安全区域。

### 冲突解析

- 身份约束覆盖 Planner 偏好。
- 用户硬要求覆盖风格和差异化要求。
- `top_down` 与 `eye_level` 等不一致组合被改写或拒绝。
- `productCount` 与 `grouping` 不一致时不能进入编译器。

### Provider 契约

- GPT 和 Nano Banana 请求 Compiler 完全分离。
- Nano Banana 请求不包含 GPT 专属字段。
- `resolution` 从 API 输入到实际请求端到端保留。
- 资产角色、顺序、摘要和尺寸进入脱敏请求快照。
- 最终请求质量门在网络调用前拒绝错误契约。

### 指标

- 采纳和拒绝原因只计一次，重复点击保持幂等。
- 新旧 Pipeline 指标可按版本、模型、产品类别和图位分别查询。
- 同一 A/B 样本共享事实和资产快照。

## 发布与回退

1. 引入版本字段和 Registry，系统默认仍为 `legacy_v5`。
2. 加入旧版输出快照，证明分发器没有改变旧版行为。
3. 实现身份建模、创意概念、排版 IR 和冲突解析，不发起真实生图。
4. 实现 Nano Banana 独立 Compiler、请求快照和契约测试。
5. 对固定样本做无费用 Prompt 与请求体评审。
6. 显式启用少量测试 Plan，执行有界付费 A/B。
7. 达到身份、差异度和采纳率门槛后，将新版设置为默认。
8. `legacy_v5` 长期保留为运行时保底；通过配置即时回退，不重新部署、不修改历史数据。

## 设计结论

新版不通过增加 Prompt 长度解决质量问题，而是通过更强的产品身份表示、更开放的创意空间、真正的排版规划、模型专属请求契约和可量化的采纳反馈提升结果。后台复杂度不得转嫁给美工；美工只提供视觉素材和可选自然语言方向，系统负责分析、发散、编译、验证和修复。
