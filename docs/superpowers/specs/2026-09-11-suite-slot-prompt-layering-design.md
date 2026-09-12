# 套图 6 图位提示词分层设计（单色号模式）

## 状态

- 日期：2026-09-11
- 状态：设计稿，等待评审
- 适用链路：`identity_creative_v1`（`legacy_v5` 作为运行时保底）
- 入口：`startPromptSuiteGeneration` → `openaiCompatibleTemuPromptAgent` → `promptCompiler` / `identityCreativePromptCompiler`
- 输入：基础资料（产品图 + 参考图 + 补充提示词）+ 用户需求（概括的风格定位）
- 输出：6 份「同风格、不同使命」的图像提示词

## 背景：先把「为什么丑、为什么套套雷同」钉在代码上

这不是主观感受，是当前实现可以直接读出来的结果。

### 1. 图位的合法集只有 1–2 个值（`server/services/temuSlotSkills.js`）

```
hero:              layouts: ["single_focus"]                                  ← 只有 1 种版式
core_selling_point: layouts: ["benefit_callout", "single_focus"]
multi_angle:        layouts: ["angle_grid", "radial_angles"]
```

17 个图位里，`allowedLayoutTypes` 全是 1–2 个值，`allowedProductAnchors` 1–3 个，`copyRules.safeZones` 2–3 个。**hero 永远只能 `single_focus`** —— 这就是「排版单一」的直接来源。

### 2. 变化轴只有 3 个，且都是短枚举（同文件）

```
variationAxes: ["composition.layoutType", "camera.viewAngle", "background.type"]
CAMERA_PAIRS   : 7 组（14 个组合）
BACKGROUND_PAIRS: 9 组（≈10 个组合，含 null）
```

product anchor / scale / count 不算变化轴，`props` 完全不参与变化。

### 3. 组合选择是「完全确定性的贪心」（`server/services/promptSuiteDiversity.js`）

`buildSuiteDiversityBlueprint` 枚举笛卡尔积 → 按「与已分配图位最不像」排序 → 取 `candidates[0]`。

没有随机种子、没有权重、没有 AI 判断、没有代价函数。**同一组图位配置跑一万次，结果逐字节相同**。这是「不同套都像一个模子刻出来的」的直接机制。

### 4. 「像」和「不像」的约束是不对称的

- 一致性：`suiteConsistencyAxes` 只声明了 4 个轴（`brandPalette / materialRendering / productIdentity / typographyStyle`），**没有任何校验或强制**。
- 差异性：`validatePromptSuiteDiversity` 只做一件事——两两比对 5 个维度，≥4 个相同就 `fail`。

即只有「不许太像」的惩罚，没有「必须像」的保障，也没有「每张必须各有使命」的建设性约束。结果系统只能靠拉开构图/镜头/背景三个物理参数来交差，图位的**目的差异从未被建模**。

### 5. 约束是「禁令式」而不是「锚定式」

- `identityCreativeHardRequirements.parseDirection` 用正则解析自然语言，命中冲突直接抛 409 `UNRESOLVABLE_CONSTRAINT`。用户写「多视角 + 俯拍」→ 直接失败，而不是交给模型取舍。
- `PRESERVE_TARGETS` 只有 6 个封闭值，未识别的一律抛错。
- `validateSlotSemantics` 硬编码白名单（`usage_scene` 必须 `human_interaction`、`product_detail` 必须 `macro_detail`）。
- `creativeIrValidator` 用 `exactKeys` + 枚举校验，未知值即失败。**输出丰富度上限 = 枚举表大小。**

### 6. 产品底座实际只有一个值

`creativeIrValidator` 里 `contactSurface` 枚举了 10 个值，但生成默认值被硬编码：

```js
productPresentation: { grouping: "single", occlusion: "none", contactSurface: "acrylic pedestal" },
props: [{ type: skill.propRules.allowedTypes[0], name: "acrylic pedestal", position: "bottom_center" }]
```

永远亚克力展台、永远 `bottom_center`、永远取 `allowedTypes[0]`。这就是「产品底座可选项又少」。

> 补充：`docs/superpowers/specs/2026-08-17-product-identity-creative-pipeline-design.md` 已经把方向定对了——「产品身份是不可变常量，创意表达是在明确边界内开放的变量」。本设计是它的**生文阶段落地细化**，并修掉上面 6 条仍然存在的不一致。

## 核心判断

**必须分层。但分层的重点不是「切得更细」，而是把「固定」和「自由」分开表达。**

当前把两者混在同一份 skill 里（`compositionRules` 既当固定值又当合法集），导致：该固定的地方只是一个候选值（所以会漂移），该自由的地方是一个白名单（所以会死板）。**方向恰好是反的。**

分层原则：

| | 固定什么 | 自由什么 |
|---|---|---|
| 固定 | **意图与义务**：这张图要达成什么目的、必须出现什么、不许出现什么、信息读序 | —— |
| 自由 | **表达与手法**：版式语法、机位、底座、道具、背景成员、光效微调、图形叠加 | —— |

一句话：**约束意图，放开手法；固定维度集合，放开维度取值。**

## 约束与创意的边界（设计铁律）

这条来自旧链路的一次实测事故，**它是本设计最硬的不变量，优先级高于本文档其它一切**。

### 旧链路的病历

`identityCreativeHardRequirements.parseDirection()` 用正则从用户的自然语言风格描述里解析机位。用户只要在一句话里提到两种机位（或把一种机位换两种说法说），就命中：

```js
if (views.length > 1) conflict("natural-language direction contains incompatible camera requirements", ...)
```

`conflict()` 直接抛 `409 UNRESOLVABLE_CONSTRAINT`，**整个生成请求终止**。同类还有两处：`identityCreativeConstraintResolver.js:91`、`identityCreativePromptCompiler.js:64`。

**这不是"约束冲突"，这是把「自然语言的歧义」判成了「约束不可解」。** 用户说的两件事并不矛盾，只是需要排序取一；系统却拒绝继续。现象就是「一生图就触发各种边界报错，一查也不是太大的问题」。

### 两条根本病因

| 病因 | 表现 | 后果 |
|---|---|---|
| **歧义被当成冲突** | 解析出多种可能 → 抛错，而不是排序取一 | 输入稍有模糊就整条链路失败 |
| **硬约束没有预算** | 所有"最好有"都标成 `hard` | 违反概率趋近 1，且生成器没有自由度 → 又容易失败又难看 |

### 六条铁律

1. **歧义 ≠ 冲突。** 自然语言永远会提供多种读法。解析器**排序取最佳读法 + 记录备选**后继续，绝不因为"输入不够明确"而拒绝。
2. **约束分层强度，只有 `hard` 才是"必须"。** 复用本体已有的 `constraintStrength`（`hard` / `target` / `soft` / `negative`）。`target` 允许偏离并记录，`soft` 只是偏好。
3. **越界降级，不报错。** 任何越界都必须能落到"降级 + 标注"，**作废的是候选，不是请求**。约束层永远不产生 4xx/5xx。
4. **硬约束有预算。** 每张图的**可自由裁量**硬约束上限 **6 条**；超出部分按优先级升序降级为 `target`。不可裁量的核心层（`product_fact`(600)、`platform`(500)）**永不降级**——商品事实错和平台违规不是风格取舍。
5. **候选 + 打分 > 校验 + 拒绝。** 生成 N 个候选、程序打分选 1。坏候选只是落选，永远不会让请求失败。这是 L3 的核心机制。
6. **每个阶段都必须有兜底路径。** 任何一步走到最差情况也要能产出结果（模板兜底值 + `degraded` 标记），而不是中断整条链路。

### 约束数量的实测：`8 + N`

铁律 4 的"预算"必须有量化的靶子。旧链路的硬约束实际来自两处（`constraintCompiler.createCandidates`）：

| 来源 | 条数 | 优先级 |
|---|---|---|
| `productRetouchPolicy.COMMON_PRODUCT_IDENTITY_LOCKS`：`shape / structure / proportions / color / material / logo / packaging_text / sku` | **8 条固定** | platform 500 |
| 每一条 `lockLevel === "exact"` 的商品事实 | **N 条** | product_fact 600 |

而 `promptFactRegistry.js:29` 的 `fact(factId, type, value, lockLevel = "exact")` —— **`lockLevel` 默认就是 `"exact"`**。于是硬约束数 = **8 + 事实条数**，一款唇釉（品牌/色号/容量/质地/成分/产地…）轻松到 **13–14 条**，且全部落在"永不降级"层。

**这就是"约束过多"的数学机制**：若每条硬约束的满足率是 p，n 条全满足的概率是 p^n。**p=95%、n=13 时，成功率只有约 51%**——一半的生图会失败。而且生成器要在 14 条同时成立的约束下构图，自由度被吃光，所以"效果也很差"。

值得注意的是这 14 条里存在**同义拆分**：`color` 与 `sku` 常指同一件事，`shape`/`structure`/`proportions` 也是一组。**同一件事拆成多条各自判 hard，把失败机会放大了数倍**。所以这一层的解法不是"降级"，而是：

1. **事实锁分级**：不是所有事实都需要 `exact`。logo / 色号 / 包装形态 → `exact`；容量、成分这类文字 → `target`（允许轻微偏差，不做失败条件）
2. **合并同义锁**：把指同一件事的多条锁合并成一条

### 已实现的守卫：`server/visualOntology/constraintBudget.js`

- `applyConstraintBudget(pack, {maxHardConstraints, maxProtectedHardConstraints})` → **契约是"永远返回可用的 pack"，永不抛错**
- **预算只管可自由裁量的那层**（priority < 500）：超出 `maxHardConstraints`（默认 **6**）时按优先级升序降级为 `target`，同优先级按 `code` 排序 → **同一份 pack 永远降同一批，保证可复现**
- **不可裁量的核心层单独度量**（`protectedHardCount`）并对比一个建议上限（默认 **12**）：超了就发 `CONSTRAINT_PROTECTED_CORE_LARGE` 警告，**明确提示"该合并或降级事实锁，而不是在这里降级事实"**。实测"8 平台锁 + 6 事实"=14 条就会命中这条警告——**这正是真实链路当前的状态**
- `negativeConstraints` 与 `evaluationRules` **不占硬约束预算**：禁止某事对空间的收窄远小于要求某事，评测规则根本不约束生成器
- 降级后原约束**仍然存在**（变成 `target`），不是被删掉
- 不改动入参（编译器产物是 `deepFreeze` 的）
- 回归：`npm run verify:constraint-budget`（36 用例，含对 `undefined`/字符串/`null` 条目等敌意输入的"永不抛错 + 永远返回可用 pack"用例，以及"8 平台锁 + 6 事实"的真实形状用例）

> 预算语义在实测后做过一次修正：最初把总数（含不可裁量层）当作预算对象，结果真实链路的每一份 pack 都会"超预算"报警，失去信噪比。改为"只约束可自由裁量的那层 + 单独度量核心层"后，两个数字各自都有明确含义和明确的处置方式。


### 这些抛错点怎么处置

**不是"改造"，是替代** —— 详见后面「旧链路评估：保留什么，重设什么」。

| 位置 | 现状 | 处置 |
|---|---|---|
| `identityCreativeHardRequirements.parseDirection` | 正则解析自然语言，多机位 → 409 | **废弃整条路径**，意图理解上移到 L1 |
| `identityCreativeConstraintResolver.js:91` | 不可解 → 409 | **废弃**：分层后冲突面大幅缩小，不再需要独立求解器，按优先级覆盖即可 |
| `identityCreativePromptCompiler.js:64` | 不可解 → 409 | **废弃**，由 L4 取代 |
| `temuSlotSkills.SLOT_SPECS` 的 `layouts/anchors/zones` | 白名单同时当"建议值"和"合法性判据" | **拆角色**：建议值 + 兜底值；不再是合法性判据 |
| `PRESERVE_TARGETS` 6 个封闭值 | 未识别即抛错 | 降级为软约束原样透传 |

**注意**：这几处都在新链路里**不再需要存在**，而不是"改成不抛错"。把 409 换成降级仍然是保留"必须求解"这个前提，而分层之后这个前提本身消失了。

## 五层结构

```
L0 事实层      ProductFactSheet        一套一份 · 冻结 · 全链唯一真值源
L1 风格契约层  SuiteStyleContract      一套一份 · 6 张共享 · 「相同点」的唯一载体
L2 图位职责层  SlotRoleCard            一图一份 · 目录固定 · 「目的差别」的载体
L3 表现创意层  SlotCreativePlan        一图一份 · AI 在自由度预算内提名
L4 编译层      Compiler                确定性代码 · 顺序固定 · 可复现可审计
L5 校验层      Gate                    双向：必须像 + 必须不像，失败降级重试
```

### L0 · 事实层（ProductFactSheet）

不可变常量。产品几何/比例/轮廓、部件与部件关系、颜色（色号）、材质、Logo、包装文字与位置、用户声明的「必须保留」项。

- **任何一层都不允许修改它。**
- 用户在补充提示词里写的保留要求，解析不了的**不抛错**，一律降级为「软约束」并原样带进编译层（修掉第 5 条的硬失败）。
- 六张图共享同一个引用，从机制上保证产品一致性。

### L1 · 风格契约层（SuiteStyleContract）—— 回答「怎么保证同一风格」

**这是整个设计的枢纽。** 风格不是每张图各描述一遍（那样必然漂移），而是在**套图级别抽取成一个显式对象**，6 张图共享同一个对象引用。

契约字段（这些是「可以固定的」）：

> **取值一律自由描述，不做封闭枚举。** 下面写的是每个字段**要说什么**，不是**只能选哪些值**。括号里的例子是"常见的说法"，不是合法集。理由见下面「已实现」里的 v2 重写说明。

| 字段 | 要说什么 | 为什么固定 |
|---|---|---|
| `palette` | 4 个色角色的**具体颜色**（可带色值、质感、用途）+ 明度基调 | 跨图统一色感的唯一手段。**角色固定、颜色自由**——6 张图必须就"哪个颜色扮演哪个角色"达成一致 |
| `lighting` | 光位 + 软硬 + 反差 + 阴影风格，用具体描述 | 统一质感与氛围 |
| `materialRendering` | 材质口径：雾面 / 镜面 / 半透 / 丝绒… 描述到可复现 | 统一「手感」 |
| `typography` | 字体**气质** + 字号层级关系 + 对齐规则（**不是字体名**） | 统一版式语言但不禁字体 |
| `graphicLanguage` | 图形语言：无图形 / 细线 / 几何色块 / 渐变光晕 / 肌理叠加… | 统一设计感 |
| `backgroundFamily` | 一句**家族描述** + 3–5 个**家族成员**（每个成员是具体背景） | 见下，既统一又不单调 |
| `density` | 画面疏密（疏朗留白多 / 中等 / 饱满） | 统一呼吸感 |
| `mood` | 2–3 个情绪词 | 统一调性 |
| `negatives` | **这套图特有**的禁令 | 一次写清，不用每张重复。**平台合规禁令由程序注入，不在这里** |

**关键设计：背景用「家族 + 成员」而不是「一个值」。**

```
backgroundFamily.description: "都是白底棚拍，差别只在渐变方向和光晕强弱"
backgroundFamily.members:     ["纯白无缝背景，只有柔和落地浅影",
                               "米白到浅豆沙的极浅径向渐变",
                               "暖白微光晕背景，大面积留白"]
```

6 张图各取一个成员 → 一眼看上去是同一套（同一家族、同一光、同一色板），又不会 6 张背景一模一样。这是「相同点里有微差」的正确做法。

契约来源：用户需求（概括风格定位）+ 基础资料 → 一次 LLM 抽取 → **美工可改**（可改是必要的，概括需求抽错时不能只能重跑）。

#### 已实现（2026-09-11，2026-09-12 按「风格不要限制太死板」重写）

**`server/visualOntology/suiteStyleContract.js`** —— 契约本体、校验、指纹

> **v2 重写说明**：第一版把每个风格字段都做成了 6~9 值的小枚举（从 `CREATIVE_IR_ENUMS` 复用），**结果是把风格本身锁死了**——违反了本文档自己写的「固定维度集合，放开维度取值」。而且实测证据反过来打脸：**最有价值的产出恰恰全是自由文本**（背景成员「深棕到近黑径向渐变」，结构描述「圆形金属罐身配半球形膏体」），而枚举字段（`keyLight=softbox_left`）信息量最低。小枚举还有个隐蔽害处：它把 6 张图钉在同一批词上，**这本身就是"套套一个模子"的另一个来源**。

**现在的原则：契约固定「维度集合」，取值全部自由。**

- 只做**结构校验**：字段必须存在、非空、在长度上限内、列表不重复。**不做任何值域成员校验**
- `REFERENCE_VOCABULARY`（10 组）**只作为给模型的灵感参考**，在 policy 里明确写"there is no list you must choose from"、"Be specific rather than tidy"，并在 task 里附注"仅作灵感参考，不必从其中选择"
- `palette.roles` 保留四个角色（`primary/secondary/neutral/accent`）**只因为 6 张图必须就"哪个颜色扮演哪个角色"达成一致**，而**具体是什么颜色完全自由**（可以带 hex、带质感、带用途说明）
- `backgroundFamily` 从 `{family,environment,texture}` 三个枚举改为 `{description, members[]}`：一句共享的家族描述 + 3–5 条各自不同的具体背景。**这正是实测里最有价值的那部分产出**
- **平台合规不走模型**：`PLATFORM_REQUIRED_NEGATIVES`（竞品/未证实宣称/错误 SKU）由**程序在编译期注入**，契约里不含该字段，policy 也明确要求模型"不要重复平台禁令，只写这套图特有的"。**风格让模型自由发挥，合规由代码保证**
- **指纹要诚实降级**：自由文本下指纹**只是精确匹配检测器，不再是相似度度量**。同一 brief 重跑 → 同指纹；措辞不同 → 不同指纹（已写成回归用例固定这个行为）。跨套"看起来像但措辞不同"的检测需要语义比对，属于跨套多样性工作，不在这里假装能做到。指纹仍刻意排除 `userStyleBrief`

**两条真实需求的 v2 实测（对比 v1 枚举版）**

| | v1 枚举版 | v2 自由版 |
|---|---|---|
| 耗时 / 修复 | 35s / 无 | 44s / 无 |
| 色板 primary | `brand_primary` | 「豆沙玫瑰，接近 **#B57A7A**，雾面哑光质感，用于唇釉膏体本身」 |
| 色板 accent | `warm_neutral` | 「焦糖豆沙，接近 #9E6B6B，比主色深一度，用于细节点缀或文字强调」 |
| 材质 | `["matte", "subtle_grain"]` | 「瓶身玻璃呈深琥珀色，逆光下透出蜜糖般的半透明光泽」/「金属瓶盖有细微划痕与氧化痕迹，反射暖金色光斑」/「标签纸张泛黄，纤维颗粒在侧光下隐约可见」 |
| 光线 keyLight | `softbox_left` | 「正后方偏右的强逆光，模拟老式片场钨丝灯，勾勒产品边缘金线」 |
| 阴影 | `soft_ground_shadow` | 「浓重的深棕投影，边缘略带颗粒感，**像胶片暗房冲出来的**」 |
| 字体 | `editorial_serif` | 「繁体宋体，笔画末端带钝角，像旧报纸标题」 |
| 背景成员 | 枚举 `studio_solid` + 成员 | 家族：「都是深色棚拍背景，差别在于材质肌理与光晕扩散方式」；成员：深胡桃木纹理台面 / 深棕色天鹅绒幕布 / 做旧牛皮纸背景 |
| 禁令 | `additional_product, unregistered_claim`（从词表里挑） | 「不要出现任何现代极简元素」/「不要冷色调或蓝色光」/「不要干净无瑕的数码质感」（这套图特有的） |

**结论：自由文本在每一处都更强**——带色值、带明度关系、带用途说明、带可复现的比喻（"像胶片暗房冲出来的"）。**v1 的枚举字段几乎零信息量，等于把风格压扁成 token。**

**回归测试**：`npm run verify:suite-style-contract`（56 用例，含"参考词表外的取值必须被接受"「措辞变则指纹变」等把新原则固定下来的用例）

**架构与工具性质的部分（v1/v2 相同）**

- `assignBackgroundMembers(contract, slots)`：把背景家族成员**确定性**分配到 6 个图位，相邻图位永不撞同一个背景
- 契约与其嵌套集合全部 `Object.freeze`

**`server/agents/suiteStyleContractAgent.js`** —— 一次 LLM 调用完成抽取

- 角色 `creative_concept_planner`（实测 READY，apimart/qwen3.7-plus）
- **参考词表随任务下发但明确标注"仅作灵感参考"**。注意这不是 v1 那种"必须从合法值里选"：v1 的理由是"模型看不到合法值集时宁可全部拒答"（视觉标注那条路径的教训），但那个教训的正确结论是**不要让模型去猜一个封闭集合**，而不是**把风格压进封闭集合**。v2 的做法是给足参考、放开取值
- 契约 `suite_style_contract.v2`（已注册进 `promptResponseContracts.js`），示例**演示填好的具体描述**而不是空模板或 token
- 走仓库既有的 `runPromptContract` 修复机制

**⚠️ 过程中修掉一个真实集成缺陷（要点，后续写任何新契约都必须遵守）**：`runPromptContract` 只在 `code === "VALIDATION_ERROR"` 且 `details.repairable === true` 时才重试。契约最初用的是自定义顶层错误码（如 `SUITE_STYLE_ENUM_INVALID`），**导致修复永远不会触发**——契约校验失败就直接抛错。已改为：顶层统一 `VALIDATION_ERROR` + `repairable: true`，具体原因放在 `details.contractCode`（同时带 `issues[{field, issueType}]` 供修复提示使用）。

### L2 · 图位职责层（SlotRoleCard）—— 回答「不同图位有什么不同」

图位目录里固定，**一张卡只写「目的与义务」，不写「参数」**：

| 字段 | 含义 |
|---|---|
| `job` | 这张图在详情页承担的**唯一任务**，一句话 |
| `evidenceForm` | 它用哪种**证据形态**说服人（气质 / 数字 / 情境 / 微距 / 并置 / 度量） |
| `mustHave[]` | 必须出现的信息或元素（缺一即失败） |
| `mustNot[]` | 图位级禁令 |
| `readingOrder[]` | 视线顺序 1→2→3 —— **这才是「排版差别」的真正来源** |
| `textSlot` | 文案位：区域 + 字数上限 + 层级数 |
| `productRole` | 产品角色：主角 / 配角 / 局部 / 尺度参照 |
| `fixedRatio` | 固定度 0–1，见下 |
| `drawer` | 抽屉归属，用于差异约束 |

#### 「每个图位各自可以确定的东西」= `fixedRatio`（固定度）

不同图位的价值来源不同，固定度必须不同，不能一刀切。

> 读法：`fixedRatio` 是**被锁定的比例**，`自由度 = 1 − fixedRatio`。两者是同一根 100% 条的两段，不是两个独立指标 —— 固定度 85% 就意味着自由度只有 15%。`dimensions` 固定度最高 **不等于**它最"自由"，恰好相反。

| 图位 | fixedRatio | 固定什么 | 开放的什么 |
|---|---|---|---|
| `dimensions` | **0.85** | 正交机位、干净背景、必有数字标注、无道具无模特 | 只剩色板与字体气质 |
| `specification_table` | 0.85 | 面板结构、信息层级 | 图形风格 |
| `comparison` | 0.65 | 必须并置、必须有分割依据 | 分割手法、场景、道具 |
| `core_selling_point` | 0.55 | 单一卖点、必有文案、指向视觉 | 版式语法、底座、背景 |
| `product_detail` | 0.55 | 必须是局部、必须有一个明确细节主体 | 微距角度、光、材质表现 |
| `usage_scene` | 0.35 | 必须有人体局部或环境交互 | 场景、服装、时段、镜头 |
| `hero` | **0.25** | 产品完整可见、色号可辨、只出现一件产品 | 版式、背景、道具、光、图形 |

**`dimensions` 几乎全固定是特性不是缺陷**——它的价值就是客观可核验，允许它自由发挥反而会毁掉它。而 `hero` 的价值就是创意冲击，固定度必须最低。这直接回答了「每个图位会有各自可以确定的东西，不需要变化太大」。

#### 已实现（2026-09-12）：`server/visualOntology/slotRoleCards.js`

- 6 个图位的**语义半区已作者化**（`job` / `evidenceForm` / `readingOrder` / `mustHave` / `mustNot` / `textSlot`），每个图位的 `job` 互不相同
- **数据半区不做作者化**：`locked` / `variationAxes` / `fixedRatio` 只能由 `extractSlotTemplate` 实测填入。没有样本时 `templateSource: "none"`、`fixedRatio: null`，**不猜一个比例**
- **图位词表用套图的**（`DEFAULT_TEMU_SUITE_TYPES`，业务真值 6 个），而不是本体 `supportedSlots`（只覆盖 2 个）。所以另外 4 个图位暂时没有实测统计，但**卡片照常可用、链路照常跑通**——这正是铁律 6「每个阶段都要有兜底路径」
- 校验规则里有一条关键的：**同一字段不能同时被锁定和放开**（`SLOT_ROLE_CARD_AXIS_CONFLICT`）。自相矛盾的卡片是设计错误，应当在装载时就被挡住

### L3 · 表现创意层（SlotCreativePlan）—— 回答「怎么不死板」

把「表现」拆成 **8 个正交维度**，每个维度给**区间或菜单，绝不给单一值**：

1. `layoutGrammar` 版式语法 —— 从「值枚举」升级为「语法库」，建议 ≥16 种：
   居中锚定 / 三分法 / 对角线 / 环形包围 / 网格阵列 / 出血裁切 / 画中画 / 分屏并置 / 错位叠压 / 大字压图 / 满版构图 / 负空间挤压 / 阶梯层层 / 环形轨迹 / 悬浮阵列 / 镜像对称
2. `productPlacement` 主体位置 + **占比带宽 + 一句意图**（例：`55–72%，因为要压住下半部留出上方文案`），而不是 `55–72` 这个裸区间
3. `camera` 焦段感 + 高度 + 角度 + 景深（分量,不是枚举）
4. `background` 家族成员 + 材质 + 通透度
5. `contactSurface` **产品底座/承托** —— 扩表到 ≥20 项：亚克力 / 镜面 / 石材 / 木纹 / 玻璃 / 拉丝金属 / 织物 / 水波 / 砂砾 / 纸雕 / 悬浮无底座 / 手持 / 人体部位（锁骨/掌心）/ 自然表面 / 定制道具 / 阶梯 / 丝带缠绕 / 花艺 / 晶体 / 无承托
6. `props` 道具：数量 + **语义角色**（陪衬/证据/氛围/尺度参照）+ 摆放关系
7. `lightingVariant` 光效微调（在 L1 的光位基础上做变奏，不是重来）
8. `graphicOverlay` 图文叠加：角标 / 色带 / 数字 / 箭头 / 描边框 / 无

#### 自由度预算（`freedomBudget`）—— 这是「不限制死板」的机制保证

每张图显式声明三个集合：

```
locked[]    // 必须完全按契约：色板主色、字体气质、产品身份、材质口径
free[]      // 允许 AI 自创：底座材质、道具形态、背景细节、光的微调、构图具体摆法
forbidden[] // 禁止越界：改色板主色、改包装文字、编造卖点/功效、加第二个产品
```

`free = 8 个维度 − locked − forbidden`。**LLM 只能在 `free` 里发散。**

因为 `locked / free / forbidden` 是逐图位声明的（`fixedRatio` 高 → `locked` 多、`free` 少），所以「固定框架」和「创意空间」是同一套机制的两个面，不需要两套规则打架。

#### 已实现（2026-09-12）：把「8 个维度给区间或菜单」细化为三类轴

上面的自由度预算写对了方向，但「每个维度给区间或菜单」会把风格又压回给选项。落地时细化为**三类轴，分别由不同来源决定**：

| 轴 | 来源 | 模型能不能改 |
|---|---|---|
| **锁定项 `locked`** | L2 卡片（来自美工成图实测统计） | **不能**。代码直接填入；模型若也提名了同一字段，提名被丢弃并告警 |
| **开放轴 `variations`** | L2 卡片实测出的 `variationAxes` | 模型**提名 1–3 个候选**，程序按「本套未用过 → 历史最少使用 → 模型偏好序」**确定性打分选 1** |
| **自由表达 `expressions`** | 模型自由发挥 | `layoutGrammar` / `productBase` / `props` / `graphicTreatment` 四项**自由文本，不给菜单**——这里是创意的所在 |

**`server/visualOntology/slotCreativePlan.js`** —— 一次调用产出 6 份计划

- 角色 `layout_planner`；契约 `slot_creative_plans.v1`
- **关键：开放轴必须连字段定义一起下发。** 只发裸字段 id 时，模型给出的是与字段无关的内容（把「商品面积占比」答成「标题从左上角斜向展开」），因为它根本不知道 `D03.F022` 是什么。现在复用标注链路的 `publicFieldPrompt`，把 `nameZh` / `definition` / `dataType` / `allowedValues` 一起给出
- **开放轴数量上限 6 个/图位**：实测 hero 有 12 个开放轴，全部下发会让回答变长、并让「未提名」噪音淹没信号；超出部分记入 `variationAxesOmitted`
- **提名值必须对该字段合法**：用 `validateAnnotationValuesForFields` 复用本体自己的取值规则。注意这里**不是**给风格设选项——风格在 L1 完全自由；这是**结构性轴**，下游要按字段比对，非法值只是噪音。非法提名**丢弃 + 告警**，绝不抛错

**三类降级路径（铁律 3/6 的落地）**

| 情形 | 行为 |
|---|---|
| 某图位没有提案 | 用卡片单独编译兜底计划，标 `degraded`，仍带背景成员 |
| 模型提了锁定轴 | 丢弃提名 + 告警，锁定值来自实测 |
| 模型提了不存在的轴 | 丢弃 + 告警 |
| 提名值对该字段非法 | 丢弃 + 告警，该轴保持未规划 |
| **整个调用失败** | **六个图位全部走兜底计划**，照常编译——一套没有创意提案的图是更差的图，不是失败的请求 |

**L3 实测踩到的两个真实问题（都已修）**

1. **`layout_planner` 没有自己的输出预算**，继承 `PROMPT_AGENT_MAX_TOKENS=4000`，6 份富文本计划装不下——首次实测只回来 **2/6** 个图位。这与之前视觉标注那条路径是**同一类缺陷**。已给 `layout_planner`（12000）与 `creative_concept_planner`（8000）各自声明预算。实测 `completion_tokens = 4630~4984`，**确实超过 4000**，坐实了诊断。
2. **模型把 `slotInstanceId` 当成 slotId 回填**（`suite_slot_01` 而非 `hero`），导致 6 份计划全部匹配不上。已三处同时修：task 里显式写明「slotId 必须逐字使用 slotType」、policy 补一条、**解析时同时接受两种标识**（命名失误不等于创意错误，不该因此丢掉全部计划），并输出 `returnedSlotIds` 供诊断。

### L4 · 编译层（Compiler）

确定性代码，编译顺序固定：

```
主体身份(L0) → 风格契约(L1) → 图位任务与义务(L2) → 版式与机位(L3)
→ 底座/道具/背景 → 文案位 → 禁令(三集合合并)
```

- 这层保证结构稳定、可复现、可审计、可 diff。
- **取值全部来自 L3 的 AI 提名，不来自白名单。**
- 现有 `promptCompiler` / `identityCreativePromptCompiler` 的骨架保留，改的是「取值来源」。

#### 已实现（2026-09-12）：`server/visualOntology/promptSegmentCompiler.js`

**不需要模型调用**，纯粹是编排。产出**两份东西**：给美工读的**分段文本**，以及给约束消费方的**结构化 pack**（沿用现有 8 个 section 的形状，无翻译层）。

- 固定 8 段：产品事实 / 共享风格 / 这张图的使命 / 必须与不许 / 构图与手法 / 自由表达 / 文案位 / 禁止项
- **降权顺序 ≠ 冲突优先级**（这是两个问题，混起来就会过度约束）：
  - 冲突优先级：L0 事实 > L1 本次风格 > L2 统计 > L3 提案
  - **降权顺序**（太多硬约束时先丢谁）：`product_fact 600 > platform 500 > slot_obligation 400 > style 300 > measured_lock 200 > proposal 100`
  - 区别在于：*声明的义务*比*统计出来的倾向*更该保留，而两者都比 *AI 提案* 值得保留——统计倾向和创意建议正是我们应当愿意交换的东西
- **实测锁定项默认是 `target` 而非 `hard`**：统计倾向本来就该是可交换的，否则预算面对的又是一堵墙
- 出口必过 `applyConstraintBudget`；实测 hero 的结果是 `可裁量硬约束 3 / 不可裁量核心 2 / 降级 0`
- 每段文本里的字段用 **「中文名（fieldId）」** 呈现（`画幅与方向（D03.F016） = square`）：美工要能读懂自己在改什么，而取值仍是本体 token，因为那是生图侧真正消费的东西

### L5 · 校验层（Gate）—— 把不对称约束补成双向

**同向校验（必须像）** —— 现在完全没有，新增：

- L1 契约的 6 张逐项一致性：色板角色、字体气质档、材质口径、背景**家族**（不是成员）、密度档
- L0 产品身份：色号、Logo、包装文字
- 任一不一致即失败

**异向校验（必须不像）** —— 改写现有逻辑：

- 不看「参数重复率」，看**「职责重复」**：`job` 语义、`evidenceForm`、`readingOrder` 形态、`layoutGrammar`
- **允许参数偶然相同**（两张都用居中构图完全没问题），只要版式语法与证据形态不同
- 抽屉约束：同抽屉（如 `core_selling_point` + `comparison` 都在「说服」）**最多 2 个，且必须用不同证据形态**（单点数字 vs 并置对比）

**失败处理**：降级修复 + 重试（在 `free` 内换一个版式语法），**不再直接 409**。

#### 已实现（2026-09-12）：`server/visualOntology/suiteConsistencyGate.js`

**只报告，永不拦截。** `verifySuiteConsistency()` 返回结论，从不抛错、也从不扣住一套图。校验不过是一套图**需要有人看一眼**，不是**该让请求死掉**。这一点由结构保证：整个主体包在兜底里，无论内部发生什么都会返回一份报告。

**11 项检查，分两向、分三级**

| 检查 | 方向 | 级别 |
|---|---|---|
| `suite_shape_complete`（提示词与计划一一对应） | 必须像 | critical |
| `shared_style_present_in_every_prompt` | 必须像 | critical |
| `product_identity_locked_in_every_prompt` | 必须像 | critical |
| `platform_compliance_in_every_prompt` | 必须像 | critical |
| `background_members_within_one_family` | 必须像 | critical |
| `slot_jobs_distinct` | 必须不像 | critical |
| `rationales_distinct` | 必须不像 | minor |
| `layout_grammar_distinct` | 必须不像 | major |
| `evidence_forms_distinct` | 必须不像 | major |
| `adjacent_backgrounds_distinct` | 必须不像 | major |
| `shared_variation_axes_differ` | 必须不像 | major |

- **`passed` = 没有 critical 失败。** major 失败会拉低 `score` 但不否决整套——「版式雷同」是该改，不是该停
- **`not_applicable` 独立统计、不计入分母**：没有共享开放轴时「取值是否不同」无从谈起；把它算成通过会虚高得分，算成失败会污蔑一套好图
- 比对前**归一化空白**，所以换行/空格的差别不会误报成"不同"，而"措辞不同的重复"仍会被抓到

**两处实现时的真实修正**

1. **校验层一开始没检查"提示词与计划是否配对"** —— 测试用「6 段提示词 + 1 份计划」的畸形输入跑，发现它**能通过所有其它检查**，因为缺失的值是"不存在"而不是"错误"。已补 `suite_shape_complete` 作为 critical
2. **"永不抛错"不能靠每个分支都防御到** —— 传入结构不完整的契约（`{}`）时 `styleLines()` 会抛。改为整体兜底 + 契约结构预检

**真实产物实测**：`passed: true`、`score: 100`、10 项通过、1 项不适用（当前只有 hero 有实测开放轴，没有两条图位共享同一条轴）。

**归入 L5 但尚未做的**：**对生成结果的视觉校验**。这一层是无图的结构校验——它能确认"六段决策满足双向约束"，但**看不到图**，所以无法回答"生出来的图是否真的符合提示词"。那需要出图后的视觉复核，是独立的一步。

## 跨套多样性：解决「不同套一个模子」

现有链路是确定性贪心，套与套之间没有任何记忆。新增：

1. 计算 `suiteFingerprint = hash(风格契约 + 6 图位的 layoutGrammar + 底座集合 + 背景家族成员分配)`
2. 保存最近 **N=20** 套的指纹，以及「已用过的 (图位 × 版式语法)」计数
3. 下一次生成时：
   - 把「最近用过的版式语法」作为**负样本**写进 LLM 提示（"这些近期用过了，请换"）
   - 程序侧对「近期用过」的组合**扣分**
4. 保留 `seed`，使**同一套可复现**，不同套默认换种子

这一步是「不同套不要再像一个模子」的机制保证，不是靠提示词求 AI 换。

## 生成流程（一次调用 + 确定性选优）

```
基础资料 + 用户需求
   ↓
[1] 抽取 SuiteStyleContract                     ← LLM，1 次
   ↓（美工可改）
[2] 每个图位在 SlotRoleCard.free 内提名 2–3 个候选版式语法   ← LLM，同一次调用
   ↓
[3] 程序按 抽屉占用 / 近期使用 / 与已选差异 打分，选 1        ← 确定性，可复现
   ↓
[4] 双向校验（同向一致性 + 异向职责差异）                     ← 失败则回到 [2] 换候选
   ↓
[5] 编译 6 段提示词                                        ← 确定性
```

**为什么风格契约必须一次调用产出**：风格一致性依赖同一个上下文里的整体决策；拆成 6 次调用必然漂移，这是现有链路最容易踩的坑。

**为什么选优放在程序侧**：AI 负责创意提名（丰富度），程序负责结构约束与去重（可控性、可复现）。这就是「在既定固定框架下让 AI 发挥创意」的落点。

## 默认 6 图位的具体设计（单色号）

| | hero | core_selling_point | usage_scene | product_detail | comparison | dimensions |
|---|---|---|---|---|---|---|
| 抽屉 | 记忆点 | 说服 | 场景代入 | 质感细节 | 说服 | 证据规格 |
| job | 3 秒内让人知道这是什么、什么调性 | 让**一个**卖点被记住 | 让用户代入自己的使用时刻 | 用质感说服 | 消除**一个**具体疑虑 | 让规格可核验 |
| 证据形态 | 气质（高光+色块） | 数字/短句单点 | 情境（人体局部/环境交互） | 微距局部 | 并置（A/B + 分割依据） | 度量（带数字标注） |
| 读序 | 产品→文字→氛围 | 卖点文字→产品→支撑细节 | 情境→产品 | 细节→（文字） | A→B→结论 | 产品→标注 |
| 产品角色 | 绝对主角 45–75% | 主角但让位文字 30–55% | 主角之一，可被遮挡 | 局部放大 55–90% | 双主体 25–45% | 正交客观主体 40–70% |
| mustHave | 完整轮廓可见、色号可辨 | 一句 ≤6 词卖点 + 一个指向视觉 | 人体局部或环境交互线索 | 一个明确局部（泵头/刷头/膏体/压印） | 对比轴 + 分割依据 | ≥1 条带数字标注 |
| mustNot | 第二件产品、使用动作 | ≥2 个卖点、未注册功效词 | 退化为纯摆拍 | 完整轮廓（会变成第二张 hero） | 用两个色号冒充前后、无分割依据 | 模特/道具/氛围光/透视夸张 |
| fixedRatio | **0.25** | 0.55 | 0.35 | 0.55 | 0.65 | **0.85** |

抽屉配额的用处：`core_selling_point` 与 `comparison` 同属「说服」抽屉 → 一张套图里最多 2 个，且**必须一个用「单点数字」、一个用「并置对比」**，不允许两张都是并置。

## 模板提取：用美工已有成图反推「可固定的东西」

上面 L2/L3 里的 `fixedRatio` 和「固定什么」目前是**估值**。美工手上已有大量成图，可以直接把它们变成实测值 —— 而且仓库里几乎全部构件都已存在，不需要新造。

### 已确认可直接复用的构件

| 构件 | 位置 | 作用 |
|---|---|---|
| 视觉分析通道 | `server/agents/promptVisualAnalyzer.js` → `analyzeDirect({ assets, question })` | 本地图以 `data:image/...;base64,` 形式传入即可分析，**不需要先上传素材库、不需要跑 UI** |
| 120 字段词表 | `server/visualOntology/ontologyCatalog.js`（15 域 / 120 字段） | 每个字段都带 `allowedValues`（`无 allowedValues 的字段数 = 0`）、`dataType`、`evidenceType`、`generationMapping`、`constraintStrength` |
| 标注输出契约 | `server/agents/promptResponseContracts.js` 的 `visual_annotation_v2: { values: [] }` | 已存在，专门用来承载字段取值数组 |
| 取值 → 生成约束桥 | `server/visualOntology/annotationConstraintAdapter.js` 的 `adaptAnnotationToConstraints` | 标注值直接转生成约束 |
| 约束 → 提示词段落 | `server/visualOntology/promptConstraintAdapter.js` 的 `renderVisualConstraintSections` | 把校验过的约束渲染进提示词 |
| 模式卡容器 | `server/fixtures/visual-patterns-cosmetics-v0.1.json` + `server/visualOntology/patternCatalog.js` | 形状就是 `stablePatterns[{fieldId, operator, value}]` + `variationAxes[]` + `slotScope` + `sampleRefs` + `evidenceStrength` + `knownBiases` |

**重要**：`visual-patterns-cosmetics-v0.1.json` 里 8 张模式卡的 `stablePatterns` **目前是占位内容** —— 每张都只写了「`D02.F010` = 该图位名」+「`D04.F027` = 商品数量区间」，`variationAxes` 全部固定成同两个字段 `D07.F051, D08.F059`。**容器是好的，内容是空的。**本次工作就是把它填成真实提取结果。

### 字段映射与固定度是现成的

120 个字段的 `generationMapping` 分布（实测）：

```
composition_target 28 · evaluation_rule 12 · copy_rule 11 · style_direction 10
lighting_target 9 · suite_rule 9 · identity_lock 8 · required_visual 8
background_target 7 · color_target 6 · material_target 5
negative_constraint 3 · slot_target 3 · commercial_target 1
```

`constraintStrength` 分布：`hard 13 / target 89 / soft 13 / negative 5`。

含义：**「哪些字段该固定」这件事本体已经声明过了** —— `identity_lock` / `hard` 必锁，`evaluation_rule` 不进生成，其余按样图方差决定。前面 L2 里我手工给的 `fixedRatio` 表，有了样图之后可以换成**按字段方差实测**：某字段在同图位 N 张图里取值高度一致 → 进 `stablePatterns`（固定）；取值分散 → 进 `variationAxes`（放开）。

### 提取流程

```
美工成图（按图位分好组，放一个目录）
   ↓  本地读文件 → data URL → analyzeDirect（每批 ≤12 张）
[1] 每张图标注成 120 字段取值                        ← vision model
   ↓
[2] 按图位聚合：逐字段算取值分布 / 众数 / 集中度
   ↓
[3] 判固定与可变：
     集中度 ≥ 阈值 且 constraintStrength ∈ {hard,target}  → stablePatterns
     取值分散                                              → variationAxes
     generationMapping = evaluation_rule                   → 不进生成，只做评测
   ↓
[4] 产出 pattern card（slotScope / sampleRefs / evidenceStrength / knownBiases）
   ↓
[5] 经 annotationConstraintAdapter → promptConstraintAdapter 接进 L1/L2
```

### 聚合器已实现（`server/visualOntology/slotTemplateExtractor.js`）

第 [2][3][4] 步已落地：

- **输入**：一批已通过本体校验的标注记录 + 适用性 context
- **字段过滤**：先经 `slotTemplatePolicy.selectTemplateFields()` 收窄到那 30 个可锁字段——**统计是盲的，必须先过滤**
- **逐字段统计**：enum 算众数占比；number 算最小值/最大值/相对幅度；array 算各元素在样本中的出现比例
- **判定规则**（阈值均为具名常量，便于后续按实测调参）

| 情形 | 判定 | 产出规则 |
|---|---|---|
| 覆盖 < 60%（观测样本占比） | `unobserved` | 不锁也不放开——**没测到就不猜** |
| enum 众数占比 ≥ 0.75 | `locked` | `{operator: "equals", value: 众数}` |
| number 全部相同 | `locked` | `{operator: "equals", value: 该值}` |
| number 相对幅度 ≤ 0.25 | `locked` | `{operator: "range", value: [min, max]}` |
| array 存在出现率 ≥ 0.8 的共同元素 | `locked` | `{operator: "includes", value: [共同元素]}` |
| 其余 | `variation` | 进 `variationAxes` |

- **产出**：`{card, stats, locked, variationAxes, unobserved, fixedRatio, warnings}`
- **两道安全闸**：
  1. `stablePatterns` 规则必须满足 pattern catalog 的规则契约（`equals` 需标量、`range` 需两个升序数值、`includes` 需非空标量数组）——**形状与 `constraintCompiler` 直接对接，不需要转换层**
  2. **锁定值必须是本体合法值**：把每个锁定的值反向灌进 `validateAnnotationValuesForFields` 复用本体自身的取值规则（不重复实现）。锁进一个非法值比不锁更糟
- **硬约束**：`slotTemplateExtractor` 末尾显式断言模板中不含任何 `SUITE_OWNED_FIELD_IDS`——**品牌类字段哪怕 `sampleRefs` 全部同品牌也绝不会被锁进模板**（已有回归用例覆盖）
- **样本不足保护**：< 3 张直接拒绝（「两个样本不是统计，是轶事」）；< 8 张照常产出但标记 `SLOT_TEMPLATE_PROVISIONAL_SAMPLE`

**回归测试**：`npm run verify:slot-template-extractor`（47 用例，含一致/分散/窄幅/宽幅/覆盖不足/非法锁定值/样本不足/品牌不泄漏等情形）

**真实数据首跑（4 张，临时结论）**

```
fixedRatio = 0.6        (锁定 18 / 有判定 30)      未测量 0 个字段

可锁定（跨样本一致）            放开（跨样本分散）
  画幅与方向   equals square      商品锚点      众数占比 0.5
  第一视觉焦点 equals product      商品面积占比   相对幅度 0.643
  视觉平衡    equals balanced     构图网格      众数占比 0.5
  对称性     equals asymmetric   留白结构      众数占比 0.5
  前中后景层次 equals two_layers   视觉动线      众数占比 0.5
  画面密度    equals dense        商品排列方式    众数占比 0.5
  商品朝向    equals three_quarter  承托与悬浮关系   众数占比 0.5
  商品完整度   equals full         透视强度      众数占比 0.5
  景别       equals close_up      背景类型      众数占比 0.5
  水平观察角度 equals oblique      背景复杂度     众数占比 0.5
  垂直机位    equals level        主体背景分离度   众数占比 0.5
  镜头倾斜    equals level
  焦段感     equals normal
  景深与对焦   equals product_focus
  主光方向    equals front
  高光与反射   equals controlled
  可见材质类别  includes [plastic]
  表面光泽    equals glossy
```

**这份输出本身就是对设计判断的一次校准**：我给 hero 估的 `fixedRatio` 是 **0.25**，实测是 **0.60**——差了 2.4 倍。这正是「不该由我拍脑袋定固定度」的实证。锁定的 18 项全是可信的手法项（画幅、焦点、景别、机位、主光、光泽），放开的 12 项也确实是构图变量（锚点、占比、网格、留白、动线、背景家族）。

**必须保留的保留意见**：只有 4 张、且这 4 张来自同一品牌，**部分一致性可能是品牌/摄影师特征而非图位特征**。这正是要求「每类 ≥8 张、且尽量跨品牌跨批次」的原因。

### 硬规则：哪些字段允许进模板，哪些绝对不许

**这是整个提取流程最容易犯、后果最严重的一类错误。**

统计方差这件事本身是盲的：只要某个字段在 8 张图里取值一致，它就会被判成 `locked`。如果不过滤，**品牌名、商品结构、颜色 SKU 这些"每套图各不相同的输入"会被锁进模板**，之后每一套图都会被强行塞进同一个品牌/同一个商品——而它们本该由用户在基础资料里提供。

#### 分层原则：按值的种类分，不按域方便分

- **结构 / 手法值 → 可锁**：描述一个图位**怎么构图、怎么拍**
- **观感 / 风格值 → 绝不可锁**：属于**当次套图的样子**，归 L1 风格契约（由当次用户需求决定）

#### 冲突时的优先级（总规则）

> **L0 商品事实 > L1 当次风格 > L2 图位统计 > L3 AI 创意**

L0 永远最高（产品身份不可被覆盖）；L1 高于 L2，因为 L1 是用户这次的要求、L2 是历史统计。**这条优先级让边缘判断变得不重要**：即使某个观感值被统计进了模板，L1 也能压过它。但默认仍按下面的允许集过滤，不靠覆盖兜底。

#### 允许集（hero 实测：66 个适用字段 = 30 可锁 + 36 归 L1）

| 域 | 是否进模板 | 理由 |
|---|---|---|
| **D03 构图与视觉层级**（11） | ✅ 全部可锁 | 图位的版式语言，模板的核心 |
| **D04 商品呈现方式**（5） | ✅ 全部可锁 | 主体数量/朝向/承托关系属于图位手法 |
| **D05 镜头与透视**（7） | ✅ 全部可锁 | 机位与焦段感属于图位手法 |
| **D06 光线与阴影**（5） | ⚠️ 仅 2 个 | **只锁 `主光方向`、`高光与反射`**；`光线软硬`/`明暗反差`/`补光程度` 是套图质感 → 归 L1 |
| **D07 色彩与影调**（7） | ❌ 全部归 L1 | 色值、色温、明度、饱和度都是观感值，由 L1 色板给出 |
| **D08 背景与空间环境**（4） | ⚠️ 仅 3 个 | 锁 `背景类型`/`背景复杂度`/`主体背景分离度`；`背景颜色` 是具体色值 → 归 L1 |
| **D09 材质与细节表现**（2） | ✅ 全部可锁 | 表现手法（光泽/质感强弱） |
| **D12 风格、情绪与品牌感**（6） | ❌ 全部归 L1 | 风格族/情绪/趋势感/品牌语气/价格感知/新奇度——**都是当次用户需求决定的观感值** |
| **D01 商品身份与保真**（9） | ❌ 禁止 | 品牌、商品类型、结构、外形、颜色 SKU、材质、包装文字、配件数量——**全是每套图的输入** |
| **D02 图片角色与传播目标**（6） | ❌ 禁止 | `图片角色` 就是图位本身（恒等，无信息量）；传播任务属 L2 的设计半区，不由统计决定 |
| **D14 技术质量与平台适配**（8） | ❌ 禁止 | 是质量门槛（分辨率/伪影/裁切），该当**校验下限**用，不是模板维度 |

**可锁字段清单（hero，30 个）**

```
D03 画幅与方向、第一视觉焦点、商品锚点、商品面积占比、视觉平衡、对称性、
    构图网格、留白结构、前中后景层次、视觉动线、画面密度          (11)
D04 商品实例数量、商品排列方式、商品朝向、商品完整度、承托与悬浮关系  (5)
D05 景别、水平观察角度、垂直机位、镜头倾斜、透视强度、焦段感、景深与对焦 (7)
D06 主光方向、高光与反射                                      (2)
D08 背景类型、背景复杂度、主体背景分离度                        (3)
D09 可见材质类别、表面光泽                                     (2)
```

**归 L1 的字段（36 个）** = 上表 ❌/⚠️ 部分 + D07 全部 + D12 全部 + `背景颜色` + `光线软硬/明暗反差/补光程度`。

**已落成代码**：`server/visualOntology/slotTemplatePolicy.js`

- `TEMPLATE_DOMAINS`（正向域闸）+ `SUITE_OWNED_FIELD_IDS`（17 个显式排除项，可复核）+ `NON_TEMPLATE_GENERATION_MAPPINGS`
- `isTemplateEligibleField(field)` / `selectTemplateFields(context)` / `selectSuiteOwnedFields(context)`
- **正向域闸是刻意的**：本体新增字段默认**不进**模板，必须有人明确判断它属于结构/手法
- 回归测试 `server/scripts/verifySlotTemplatePolicy.js`（`npm run verify:slot-template-policy`，45 用例）：品牌/商品类型/商品材质/包装形态一律不可锁；主导色、背景颜色、D12 全部不可锁；`光线软硬` 不可锁而 `主光方向` 可锁；D14 全部不可锁；`identity_lock` 与 `evaluation_rule` 即使出现在可锁域内也被映射判据拦下；未知域默认不可锁；hero 可锁字段数钉在 30
两条独立判据，缺一不可：

1. **域允许集**（上表）——排除按域整批不该进模板的内容
2. **`generationMapping` 判据**——`identity_lock`（8 个字段）与 `evaluation_rule`（12 个字段）一律排除；前者是每套输入，后者是评测用途

**具体到本项目的实测案例**：`D01.F002 品牌与 Logo` 在三张样图里读出了两个值（`"Leci Beauty"` / `"heci BEAUTY"`），经确认真值是 **`heci BEAUTY`**，`55.jpg` 那次是 OCR 错读。这个字段如果进了统计，模板就会把品牌锁成某一个字符串——而这批样图只是**恰好**同属一个品牌，**后续还会有别的品牌**。所以品牌类字段必须走 L0（每套图的输入），永远不参与模板固定。

顺带两个由此得出的结论：

- **① 模板提取只需标注那 30 个可锁字段，而不是 66 个**（身份/角色/质量域与归 L1 的观感域都不参与统计）→ 从 3 批降到 2 批，调用量与耗时省下约 1/3。
- **② `confidence` 对 OCR 文字类字段不可靠**。`55.jpg` 那次错读给了 0.85，正确读法给到 0.95，两者都在阈值（0.80）之上。真正兜住它的是 `reviewFlags` 对 `errorSeverity: critical` 的**无条件标记**，不是置信度。所以品牌/包装文字类字段永远需要人眼过一遍。

### 实测数据（链路已跑通）

单张 1082×656 的 PNG，本地读入后以 data URL 送入：

- provider `apimart` / model `qwen3.7-plus`，返回结构化中文报告（`summary / composition / layout / visualElements / colorAndLighting / copyAndTypography / reusablePatterns / differences / perImage`）
- 耗时 **59.3s**，**5813 tokens**（prompt 2836 / completion 2977），`finishReason: stop`
- 报告里 `perImage[].imageIndex` 与 `imageIndexes` 说明**单次调用支持多图**（上限 12），批处理能显著摊薄耗时

### 需要准备的输入

1. **图片本体**：建议放 `outputs/designer-references/<图位id>/` 下，一类图位一个子目录，文件名带来源。
2. **分组信息**：每张图属于哪个图位（`hero` / `product_detail` / `usage_scene` / `comparison` / `dimensions` / `core_selling_point`）。目录名即分组是最省事的方式。
3. **样本量**：**一类图位建议 ≥8 张**。少于 3 张算不出方差，只能当单例参考、不能当模板。
4. 可选：这批图是否已通过审核（决定 `evidenceStrength` 填 `curated_reference` 还是 `own_product`）。

### 新增工作量（其余全是复用）

| 需要新写 | 说明 |
|---|---|
| 批量标注脚本 | 目录 → data URL → `analyzeDirect`，分批复用 12 张上限，落盘 JSON |
| 一个「模板提取」输出契约 | 现有 `DIRECT_ANALYSIS_OUTPUT_CONTRACT` 的根键是固定且被校验的（中文自由文本），拿不到 fieldId 级取值。按仓库既有模式在 `CONTRACTS` 表旁加一个契约（如 `slot_template_extraction`），或在 `question` 里注入字段表并复用 `visual_annotation_v2` 的 `{ values: [] }` |
| 聚合器 | 逐字段方差/众数/集中度 → stable vs variation 判定，输出 pattern card |
| pattern 卡落盘 | 把 `visual-patterns-cosmetics-v0.1.json` 的占位内容替换为实测结果（新版本号，如 `v0.2`） |

**不新增**：视觉分析通道、字段词表、标注契约骨架、取值→约束桥、约束→提示词渲染、模式卡容器与校验（`patternCatalog.js` 已有完整 schema 校验）。

## 关于现有 15 域 / 120 字段模块的结论（`visualAnnotation`）

结论先行：**120 字段词表是有价值的资产；围绕它做的那个模块是个从未接上真实数据的试验壳，所以当初用不下去。**

代码取证：

| 事实 | 证据 |
|---|---|
| 该视图**在 UI 里没有任何入口** | 为它写好了导航项以外的全部 UI（`index.html:1341` 起 `#visualAnnotationView`，含 D01–D15 折叠面板），但全仓库搜不到 `showView("visualAnnotation")`，侧栏 9 个 `data-view` 里也没有它 → **根本点不进去** |
| 它的"预填"是**模拟器** | `visualAnnotationPrefillService.js`：`SIMULATION_MODE = "simulation"`、`SIMULATION_MODEL = "visual-analyzer-simulated"`，用 `fisherYates` 洗牌生成取值 → **不是模型看图，是随机填** |
| 看起来最真的那个预填**只能在开发环境跑** | `developmentVisualPrefillPolicy.assertDevelopmentAdmin`：要求 `NODE_ENV === "development"` **且** `actor.role === "admin"` → 生产环境永远不可用 |

所以"太麻烦"不是使用者的错觉，是这个设计本身的问题：**它把 120 个字段做成了"人工一个一个填"的表单，配一个假预填。**

### 正确的前提：不要让美工填字段，让模型填，人只看结论

120 字段不是给人逐项填的，它是**模型的输出格式**。同一个词表有三个零人力用法：

| 用法 | 输入 | 模型做什么 | 人做什么 |
|---|---|---|---|
| ① 模板提取（离线，一次性） | 美工历史成图（按图位分组） | 逐张标注 120 字段 → 聚合方差 → pattern card | 复核结论 |
| ② 生成前自动标注（在线，每套图） | 产品图 / 参考图 + 用户需求 | 标注字段 → 经 `annotationConstraintAdapter` 转生成约束 | 无 |
| ③ 生成后自检（在线，每套图） | 生成结果 | 标注同一批字段 → 与 ② 的契约比对 | **只看被标记的几项** |

### 120 字段里真正需要人看的只有个位数

`developmentVisualPrefillPolicy.reviewFlags` 已经把这套筛选逻辑写好了，可以直接复用：

```
entry.confidence < 0.80        → low_confidence
entry.state === "unknown"      → unknown
entry.state === "not_observable" → not_observable
field.errorSeverity === "critical" → critical
contract_repaired              → 契约修复过
observed 但 evidenceRegions 为空 → missing_evidence
```

即：模型的输出里，**绝大多数字段会落在"置信度够高、无需人工"**，真正需要裁决的通常只有个位数（低置信 / 未知 / 关键字段 / 缺证据）。

**这决定了那个工作台的正确形态**：不是"120 个字段的表单"，而是"**只列出被标记的那几项，让美工点确认**"。120 是机器宽度，不是人的界面宽度。

### 对现有模块的处置建议

- **不去救**那个 120 字段人工表单（包括它的假预填），短期没有价值。
- 先用脚本跑通 ①②③ 三条零人力路径，产出真实数据（即「模板提取」一节 + 本节的 ②③）。
- ②③ 跑顺之后，再把 `reviewFlags` 的输出做成一个极简确认面板 —— 那才是值得做的 UI，工作量远小于现在这个 120 字段工作台。
- 字段词表、标注契约、约束桥、审查逻辑**全部保留复用**，一行都不用改。

## ② 生成前自动标注的实测结论（链路已跑通，但有 4 处缺陷）

路线已用真实调用验证过，比预想的完整得多：**"模型看图填 120 字段"不是模拟器，是真实实现**。

### 已确认真实可用的部分

| 构件 | 位置 | 状态 |
|---|---|---|
| 字段子集筛选 | `annotationSchema.selectApplicableFields(context, catalog)` | 真实可用。`category=face, slotId=hero` → 从 120 字段筛出 **66 个适用字段**（域 D01–D09/D12/D14） |
| 模型标注适配器 | `agents/visualAnnotationModelAdapter.js` 的 `analyzeVisualAnnotation` | **真实完整**：走 `visual_analyzer` 角色、契约 `visual_annotation_v2`、带 `validateModelValues` 校验、契约自动修复、错误脱敏 |
| 真实运行器 | `services/developmentVisualPrefillRunner.js:75` 注入的正是上面这个真实适配器 | 已接线 |
| 真实路由 | `routes/developmentVisualPrefill.js`（含 `requireDevelopmentAdmin` + `requireExactConfirmation`） | 已存在，全链路只有两道门 |

> 更正前述判断：`visualAnnotationPrefillService` 的 `SIMULATION_MODE` 只是**测试替身**；真实链路在 runner + adapter 上，是完整的。

### 实测：单张 1082×656 图，`category=face, slotId=hero`，66 字段

```
第一次（默认配置）  → FAILED  code=INCOMPLETE_RESPONSE  finishReason="length"  providerLatencyMs=95778
```

### 缺陷 1（硬阻塞）：标注链路实际只有 3000 输出上限

- `openaiCompatibleVisionContract.js:91` → `max_tokens: Number(config.maxTokens || 3000)`
- 而 `getPromptRoleConfig("visual_analyzer")` **根本不返回 `maxTokens`**（实测 `undefined`）→ 永远走兜底 **3000**
- `PROMPT_AGENT_MAX_TOKENS=4000`（env 里确实配了）**只被 `openaiCompatiblePromptVisualAnalyzer.js:457` 那条路径读取**，标注链路完全没读

66 字段 × 6 键的 JSON 远超 3000 → 必然截断。
**修法**：给角色配置补 `maxTokens`（读 `PROMPT_AGENT_MAX_TOKENS` 或新增专用键）。实测传 `maxTokens: 12000` 后不再截断：**109s / 14551 tokens / 66 字段全部返回 / 校验通过**。

### 缺陷 2（硬阻塞）：契约示例是「全 unknown 空模板」，模型照着抄

```
exampleValueForField(field) → { fieldId, state: "unknown", value: null, confidence: 0, evidenceRegions: [], note: "" }
```

`contractExample` 传的是**每个字段都是 unknown 的空模板**。实测结果：**66 个字段全部 `state: "unknown"`、`value: null`、需人工复核 66/66**。

关键对照：**同一张图**走 `analyzeDirect`（另一条路径）能给出丰富的真实观察（构图/排版/色彩光线/文案字体全部填出）。所以这不是图片不合适、也不是模型看不清，**是标注路径的提示词与示例问题**。

**修法**：示例里给 1–2 个**填好的**字段（`state: "observed"` 带真实 `value`），并在 policy 里明确："能用 `allowedValues` 判断的字段必须给 `observed`；只有确实不可见才允许 `unknown`"。

### 缺陷 3（结构性）：适配器禁止分批

`assertApplicableFields` 要求传入的 `applicableFields` 与 `selectApplicableFields(context)` **深等**，传子集会报 `VISUAL_ANNOTATION_APPLICABLE_FIELDS_INVALID`（实测 4 批全部被拒）。
→ 无法用"按域分批"绕过缺陷 1，必须先修缺陷 1，或给适配器加一个显式的 `fieldIds` 子集参数。

### 缺陷 4：适用性模型只覆盖 2 个图位

`ontologyCatalog.js`：`SUPPORTED_SLOTS = ["hero", "product_detail"]`、`SUPPORTED_CATEGORIES = ["face", "brow", "eye", "lip", "skincare"]`（实测打印 `supportedSlots: hero,product_detail`）。
6 图位里的 `core_selling_point / usage_scene / comparison / dimensions` 没有适用性配置。
**修法**：扩 `supportedSlots`，并补 `applicabilityProfiles`（字段的 `applicableSlots` / `activationTags` 目前大量是 `["*"]`，等于没筛）。

### 修复后的验收标准

| 指标 | 当前实测 | 目标 |
|---|---|---|
| 66 字段调用是否截断 | 截断（3000 上限） | 不截断 |
| `observed` 比例 | **0 / 66** | ≥ 60% |
| 需人工复核比例 | 66 / 66 | ≤ 15% |
| 支持图位数 | 2 | 6 |

### 修复进展（2026-09-11）

**缺陷 1 已修** —— `server/config/promptModelRoles.js`

- `ROLE_SPECS.visual_analyzer` 新增 `maxTokensKey: "VISUAL_ANALYZER_MAX_TOKENS"` 与 `defaultMaxTokens: 16000`
- 新增 `roleMaxTokens(roleSpec, env)`：显式配置优先，非法值回退默认；未声明该能力的角色返回 `undefined`，行为不变
- `getPromptRoleConfig` 现在返回 `maxTokens`，`Number(config.maxTokens || 3000)` 不再落到 3000 兜底
- `.env.example` 补了该键与注释，说明 `PROMPT_AGENT_MAX_TOKENS` 不作用于视觉标注

实测：未配 env → 16000；`VISUAL_ANALYZER_MAX_TOKENS=20000` → 20000；填 `abc` → 回退 16000；`copy_agent` 仍为 `undefined`。

**缺陷 2 已修** —— `server/agents/visualAnnotationModelAdapter.js`

- `exampleValueForField` 从「全 `unknown` / `value:null` / `evidenceRegions:[]`」改为演示 `observed` 分支：`value` 用自述式占位符、`evidenceRegions` 给真实归一化矩形、`confidence: 0.9`
- `ANNOTATION_POLICY` 从 3 条扩到 9 条，明确：必须覆盖 `task.fields` 每个 fieldId 且顺序一致；优先 `observed`；`unknown` 只在确实不可见时用；enum 取值必须来自 `allowedValues`；**不得照抄示例占位符**；observed 需给证据矩形；confidence 要如实反映把握程度
- 新增导出 `EXAMPLE_VALUE_PLACEHOLDER` / `EXAMPLE_NOTE_PLACEHOLDER` / `EXAMPLE_EVIDENCE_REGION` 供回归测试

回归断言加在 `verifyDevelopmentVisualPrefillAdapter.js`（20 → **47 用例**）与 `verifyPromptAgentProvider.js` / `verifyRuntimeConfig.js`（未改，仍全绿）。

**缺陷 3（新发现，已修）：`allowedValues` 被重载，字段提示把约束标记当成了可选值。**

本体里 `allowedValues` 对 enum 字段装的是合法取值，但对 number / array 字段装的是**范围与基数约束**：`D03.F019 商品面积占比 → ["0_to_1"]`、`D04.F027 商品实例数量 → ["positive_integer"]`、`array` 字段的 `["color_value"]`。而 `publicFieldPrompt` 原样透传，模型于是把这些标记当取值填回来，`validateObservedValue` 要求 number 字段必须是 JSON number → `VISUAL_ANNOTATION_VALUE_TYPE_INVALID`。

修法：非 enum 字段不再暴露 `allowedValues`，改为按 `dataType` 给出 `valueShape`（如 `"JSON number between 0 and 1"`、`"JSON integer greater than 0"`、`"JSON array of one or more strings, each taken from: metal, glass, ..."`、`"free-form string"`），并在 policy 里要求严格按 `valueShape` 的 JSON 类型作答。

**缺陷 4（新发现，未修）：单次 66 字段超出传输能力。**

同一份 66 字段输入连续出现三种失败：`finishReason="length"`（3000 上限）、120s 超时、约 78s 传输中断。把字段缩到 16 个后完全正常。`MAX_PROVIDER_CALLS_PER_IMAGE = 3` 意味着内部分批最多 3 组。

**✅ 已完成的端到端验证（小批量，16 字段 = D03 构图 + D04 商品呈现）**

```
145918ms | 返回 16/16 条 | observed: 9 | not_applicable: 7 | 违规 0 条

D03.F016 画幅与方向   = "portrait"   conf 0.95
D03.F020 视觉平衡     = "balanced"   conf 0.90
D03.F021 对称性       = "asymmetric" conf 0.90
D03.F022 构图网格     = "freeform"   conf 0.90
D03.F023 留白结构     = "bottom"     conf 0.90
D03.F024 前中后景层次 = "flat"       conf 0.95
D03.F025 视觉动线     = "vertical"   conf 0.90
D03.F026 画面密度     = "balanced"   conf 0.90
商品锚点 / 商品面积占比 / 商品实例数量 / 商品排列方式 / 商品朝向 /
商品完整度 / 承托与悬浮关系  → 全部 null，confidence 0
```

三点结论：

1. **缺陷 2 的修复生效。** 修前同一路径是 66/66 `unknown`；修后模型真的在填，并且对「这张图里没有商品」的字段正确返回 `not_applicable` + confidence 0，而不是含糊地全填 `unknown`。
2. **缺陷 3 的修复生效。** 违规 0 条，两个 number 字段没有再出现类型错。
3. **单次 66 字段不可行**，必须内部分批（≤3 组）。

**⚠️ 新暴露的经济性问题（影响 ① 模板提取的可行性）**

实测约 **9 秒/字段**（16 字段 146s）。按此推算：

| 场景 | 单张耗时 | 量级 |
|---|---|---|
| 66 字段一次跑完 | ~10 分钟（3 批） | 单图就超出传输能力 |
| ① 模板提取，6 图位 × 8 张 = 48 张 | — | **约 8 小时串行** |

所以在做 ① 之前必须先解决吞吐，三个方向：换更快的视觉模型、砍掉与模板无关的字段域（身份 D01 / 角色 D02 / 技术质量 D14）、或提高并发（每张图独立，可并行）。

**缺陷 4 已修：内部分批已落进适配器。** 适配器把 66 个适用字段切成 3 批 × 22，每批单独调用一次视觉契约（`MAX_PROVIDER_CALLS_PER_IMAGE = 3` 是**每次请求**的预算，同一请求内多次调用才会撞上限，所以分批后每批各自拥有完整预算），最后合并、整体过一遍 `validateAnnotationRecord`。

- `visualAnnotationModelAdapter.js`：新增 `ANNOTATION_FIELDS_PER_BATCH = 22`、`chunkFields()`、`validateBatchModelPayload()`、`mergeBatchMeta()`；`analyzeVisualAnnotation` 内部循环批次，**对外契约不变**（调用方仍传全量 `applicableFields`，仍收到一条完整记录），仅新增返回 `batchCount`
- `annotationSchema.js`：抽出并导出 `validateAnnotationValuesForFields(values, fields)`，`validateAnnotationRecord` 改为复用它 → 批次校验与整记录校验共用同一套本体规则，不重复实现
- `mergeBatchMeta` 汇总 provider 调用次数、token 用量、时延与全部 attempts；`repaired` 改为「任一批次发生契约修复」

**回归测试抓到一个真实回归**：分批初期 `validateBatchModelPayload` 漏掉了六键严格校验（`assertModelEntryKeys` 原本只在整记录路径调用），批次可以少键或多键而直到合并后才暴露——那时已经白付了一整轮 provider 调用。已补回。

**适配器入口实测（`画板2.jpg`，1600×1600）**

```
条数 66/66 | 批数 3 | repaired false | observed 66 | 需复核 10 | 耗时 260s
provenance: 调用次数 3 | tokens {prompt 12896, completion 14168, total 27064} | 时延 260213ms
```

合并 provenance 的算术正确（调用次数 3、token 求和、时延求和）。取值抽样：`结构与部件 = "包含外包装盒、圆形罐体（含盖）和内部膏体"`、`商品面积占比 = 0.25`（JSON number ✓）、`辅助色与强调色 = ["白色","肤色"]`（JSON array ✓）、`背景类型 = "studio_solid"`。

回归用例：`verifyDevelopmentVisualPrefillAdapter.js` 47 → **59**，新增：批数、每批一次请求、每批不超上限、批次覆盖全部字段且顺序一致、每批都用同一契约、合并 provenance 的 attempts/调用次数/不泄漏原始内容、批次校验返回切片，以及**某批失败必须中止整条记录而不是返回部分结果**。

用美工风格的 4 张真实产品图（1600×1600 电商方图）实测：

| 图 | 条数 | observed | 需复核 | schema | 耗时 | 失败批 |
|---|---|---|---|---|---|---|
| `55.jpg` | 66/66 | **66** | 9 | ✓ | 245s | 0 |
| `画板 11.jpg` | 66/66 | **66** | 10 | ✓ | 249s | 0 |
| `画板 6.jpg` | 66/66 | **66** | 9 | ✓ | 304s | 0 |
| `画板2.jpg` | 66/66 | **66** | 8 | ✓ | 292s | 0 |

**合计 observed 264/264 = 100%，0 个失败批。**

**验收标准达成情况**

| 指标 | 修复前 | 目标 | 实测 |
|---|---|---|---|
| 66 字段调用是否截断 | 截断 | 不截断 | ✓（分批后 0 失败） |
| `observed` 比例 | **0 / 66** | ≥ 60% | **100%** |
| 需人工复核比例 | 100% | ≤ 15% | **12–15%**（8–10 项） |
| 支持图位数 | 2 | 6 | ✗ 仍为 2，待扩展适用性模型 |

**取值确实在读图，不是套模板。** 两张不同产品对比：66 个字段里 **25 个取值不同（38%）**。

```
结构与部件   55.jpg="圆形金属罐身配半球形膏体，膏体表面有珠光闪粉"  画板11="透明瓶身、金属盖、唇釉刷头"
外形与比例   55.jpg="圆形矮罐，宽高比接近1:1"                   画板11="细长瓶身，波浪形轮廓，高约宽的3倍"
商品面积占比  55.jpg=0.7                                      画板11=0.25
背景类型     55.jpg="scene"                                   画板11="studio_solid"
品牌语气     55.jpg="premium"                                 画板11="playful"
```

**吞吐修正**：分批后单张 **245–304s ≈ 4.5 分钟**（比按字段数线性外推的 10 分钟好很多，说明耗时并非严格线性）。48 张串行约 **3.6 小时**，8 路并发约 **27 分钟**——① 模板提取在吞吐上是可行的，关键是并发。

**缺陷 5（新发现，未修）：10 个字段的 `allowedValues` 装的是证据要求标记而非取值。**

扫描全部 120 字段，命中 10 个：

```
D01.F001 商品类型   [enum]  ["confirmed_category"]                        ← 唯一的问题是它
D01.F002 品牌与Logo [string]["verified_brand"]         D01.F004 结构与部件 [string]["verified_structure"]
D01.F005 外形与比例 [string]["verified_proportion"]    D01.F006 颜色与SKU [array] ["verified_sku"]
D01.F008 包装文字   [string]["verified_copy"]          D01.F009 数量与配件 [array] ["verified_item","verified_accessory"]
D02.F013 核心利益点 [string]["approved_benefit"]       D13.F099 数字量化   [string]["verified_number"]
D13.F101 信任信号   [array] ["verified_review","verified_certification","verified_warranty"]
```

其中 9 个是 `string` / `array`，校验时不读这些标记，所以**实测无害**（`品牌与 Logo` 正确返回了 `"Leci Beauty"`）。

**但 `D01.F001 商品类型` 是 enum 且只有一个标记** → 校验强制取值必须是 `"confirmed_category"`，模型别无选择，而它是 `identity_lock` 字段（要进生成）。实测两张图都返回了这个标记。**这是个静默缺陷：能通过校验，但永远携带不了真实商品类型。**

修法属于本体数据决策，不是代码问题：应当把这些标记从 `allowedValues` 挪到独立的 `evidenceRequirement` / `binding` 属性，并给 `D01.F001` 定义真正的取值域（或改为由已确认的商品事实派生）。

**另一条准确性提示**：`品牌与 Logo` 两张图分别读成 `"Leci Beauty"` 和 `"heci BEAUTY"`，至少有一个是 OCR 错读。该字段是 `critical`，会被 `reviewFlags` 强制列入人工确认——这正是该机制存在的意义，但也说明**品牌/包装文字类字段不能免检**。

## 旧链路评估：保留什么，重设什么

**结论：不修补，重设。但站在旧资产上重设，不是推倒。**

旧链路的三个问题是**架构性**的，打补丁只会把复杂度叠加到新层上（这也是它"越修越复杂、越复杂越容易崩"的原因）。但它有四个真资产必须继承。

### 保留（真资产）

| 资产 | 为什么留 |
|---|---|
| **L0 事实登记**（`promptFactRegistry` + `productVisualIr`，事实带 `evidenceRefs` 可溯源） | 结构化商品事实是整条链路的地基，与分层无关，不该动 |
| **优先级分层**（`constraintCompiler.PRIORITY`：`product_fact` 600 → `platform` 500 → `slot` 400 → `commercial` 300 → `pattern` 200 → `style` 100） | 排序语义本来就是对的。`constraintBudget` 直接复用这套优先级，没有另造一套 |
| **约束分区结构**（`identityLocks` / `requiredVisuals` / `compositionTargets` / `styleDirections` / `copyRules` / `negativeConstraints` / `evaluationRules` / `manualReviewTriggers`） | 职责划分清晰。尤其**把评测规则与生成约束分开**是专业做法，直接对应 L5 的位置 |
| **产物指纹与一致性校验**（`artifactDigest`、signed pack、staleness 检查） | 可复现性的思路正确，保留机制、放宽期限语义 |
| **枚举词表**（`creative_ir`） | 已被 L1 直接复用，避免平行词表 |
| **"可变轴"这个概念本身**（`temuSlotSkills` 的 `variationAxes`） | **方向是对的**——但旧版是全局硬编码 3 个轴（`composition.layoutType` / `camera.viewAngle` / `background.type`），所有图位共用一套。L2 改成**每个图位从美工成图实测得出各自的可变轴**：继承概念，升级依据 |

### 重设（架构性问题，不能打补丁）

| 问题 | 为什么打补丁没用 | 新设计怎么取代它 |
|---|---|---|
| **用正则把自然语言解析成枚举，且解析出多值即抛错**（`identityCreativeHardRequirements.parseDirection`） | 自然语言到枚举的映射本质上是模糊的，正则永远覆盖不全；"多值即 409"让脆弱性成为必然。就算改成"排序取一"，也只是在修一台本身错误的机器 | **取消这个环节。** 意图理解交给 L1 的 LLM 抽取一次完成，直接产出结构化契约。**"理解用户意图"不再是一个独立的、用正则实现的脆弱步骤** |
| **唯一合法集 + 不满足即抛错**（3 处 `UNRESOLVABLE_CONSTRAINT` + `SLOT_SPECS` 的 `layouts/anchors/zones` 白名单） | 只要约束是"二值合法"，就必然在边界上失败。把 409 改成降级，仍然保留"白名单即真理"这个错误前提 | **约束改强度分层 + 预算 + 降级**（铁律 2/3/4）。L2 的 `locked` 来自**实测统计**而不是白名单，白名单只作为建议值与兜底值 |
| **所有来源的约束在同一平面上混合后求解** | **这是旧链路需要一个复杂"约束求解器"、且它注定会失败的根因**——六个来源（平台/事实/图位/模式/商业/风格）的约束两两都可能冲突，靠一个求解器同时满足 | **分层之后冲突面本身大幅缩小**：L0 事实、L1 当次风格、L2 图位统计、L3 创意提名各管一段，且优先级已定（L0 > L1 > L2 > L3）。**"求解"退化为"按优先级覆盖"，不再需要一个会失败的求解器** |

### 一处默认值翻转（改动极小，收益很大）

```js
// promptFactRegistry.js:29
function fact(factId, type, value, lockLevel = "exact", extra = {}) { ... }
```

**把最严的选项设成了默认值**，于是每个商品事实都自动变成一条不可降级的硬约束——这就是"8 + N"里 N 的来源。

**改为默认 `target`，只有显式标记才 `exact`。** 真正需要像素级精确的（logo / 色号 / 包装形态）显式标注即可，其余事实允许轻微偏差而不是当成失败条件。**这一处翻转就能让 N 大幅收缩，且不损失任何真实需要的精度。**

### 另外两处"耦合过紧"应一并放宽

- `promptOptimizationService.js:406` `PROMPT_CONTRACT_VERSION_INCOMPATIBLE`：契约版本一变就要求用户**重新生成并确认整套 Prompt**。应改为旧产物继续可用（只是不享受新特性）或自动迁移，而不是让用户重做。
- `SLOT_SPECS` 的白名单同时扮演了"建议值"和"合法性判据"两个角色（与旧 `compositionRules` 的问题同源）。**这两个角色必须拆开**：建议值可以宽松，兜底值保证最差也能出图。

### 分层真正的价值

**不是为了"切得更细"，而是让"需要求解"的场景基本消失。**

旧链路的复杂度几乎全部来自"六个来源的约束混在一起、必须同时满足"。分层之后每一层各自收敛，剩下的只是按优先级覆盖。**这解释了为什么那条链路会越修越复杂——复杂度不是来自业务，是来自架构选择。**

### 处置表

| 现有 | 处置 | 说明 |
|---|---|---|
| `promptFactRegistry` / `productVisualIr` | **保留** | L0 地基 |
| `constraintCompiler.PRIORITY` | **保留** | 被 `constraintBudget` 复用 |
| `constraintCompiler` 的分区结构 | **保留** | L4 沿用同一 pack 形状，生图侧不用改 |
| `constraintCompiler.createCandidates` 的内容策略 | **取代** | 硬约束改由 `lockLevel` 策略决定，且必过预算 |
| `patternCatalog` 的卡片/规则契约 | **保留** | `stablePatterns` 的 `{fieldId,operator,value}` 已被 `constraintCompiler` 消费，L2 直接对接 |
| `identityCreativeHardRequirements` | **废弃** | 整个正则解析路径取消，意图理解上移到 L1 |
| `identityCreativeConstraintResolver` | **废弃** | 分层后不再需要独立求解器；冲突按优先级覆盖 |
| `identityCreativePromptCompiler` | **取代** | 由 L4 取代，但保留其"身份技术提示词由编译器拥有、不可手改"的原则 |
| `temuSlotSkills.SLOT_SPECS` 白名单 | **拆角色** | 建议值 + 兜底值；不再是合法性判据 |
| `temuSlotSkills.variationAxes` | **换依据** | 全局硬编码 3 轴 → L2 每图位实测 |
| `promptSuiteDiversity.buildSuiteDiversityBlueprint` | **取代** | 确定性贪心 → AI 提名 N 个候选 + 程序打分选 1 + 可复现种子 |
| `promptSuiteDiversity.validatePromptSuiteDiversity` | **取代** | 参数重复率 → 职责 / 证据形态 / 版式语法重复率，并允许参数偶然相同 |
| `creativeIrValidator` 枚举 | **保留** | 作为候选提名的**建议集**，越界降级不抛错 |
| `promptCompiler` / L4 编译 | **保留骨架，换取值来源** | 取值来源改为 L1/L2/L3；新增风格契约段与自由度说明段 |
| `promptPipelineRegistry` | **新增 `identity_creative_v2`** | `legacy_v5` 保底不动，可回退 |


## 数据结构（草案）

```ts
SuiteStyleContract {
  contractId, fingerprint, seed,
  userStyleBrief,
  palette: { primary, secondary, neutral, accent, brightness },
  lighting: { setup, softness, contrast, shadow },
  materialRendering, typography: { voice, scaleRatio, alignment },
  graphicLanguage,
  backgroundFamily: { family, members[] },
  density, mood[], negatives[]
}

SlotRoleCard {
  slotId, drawer, job, evidenceForm,
  mustHave[], mustNot[], readingOrder[],
  textSlot: { zone, maxWords, levels },
  productRole, fixedRatio,
  locked[], free[], forbidden[]
}

SlotCreativePlan {
  slotId,
  layoutGrammar, productPlacement { anchor, scaleBand, intent },
  camera { focalFeel, height, angle, dof },
  background { familyMember, texture, transparency },
  contactSurface { name, intent },
  props: [{ role, form, placement }],
  lightingVariant, graphicOverlay, rationale
}

CompiledPrompt { slotId, promptText, trace { contractId, planHash, gateResults } }
```

## 验收指标

| 指标 | 现状 | 目标 |
|---|---|---|
| 6 张 prompt 的版式语法去重数 | 1–2 | ≥5（6 张里允许两张同语法，但必须职责不同） |
| 套内「同向一致性」通过率 | 无校验 | 100% |
| 套内「异向职责重复」 | 无校验 | 0 |
| 跨套指纹重复率（最近 20 套） | ≈100% | ≤10% |
| 底座取值分布（最近 50 套） | 1 种 | ≥8 种 |
| 背景家族成员分布 | ≈2 种 | 家族内成员全覆盖 |
| 首次生图采纳率 | 基线 | 相对 legacy_v5 提升 |

## 非目标

- 不改产品身份锁定机制（L0 不动）。
- 不让 AI 直接产出最终提示词文本（它只产出结构化的 L1 + L3，文本由 L4 编译）。
- 不取消枚举与校验——是把它们**收窄到该固定的维度**，而不是全面放开。
- 不在本阶段改动 `legacy_v5` 的行为。
- 不让系统编造不可见的产品事实（功效/成分/认证/销量）。

## 链路已打通（2026-09-12）

**输入一段用户需求 → 输出 6 段可读提示词**，端到端实测通过：

```
用户需求："豆沙色系，温柔雾面的雾面唇釉；高级感但不冷，想让人有想试的冲动；白底棚拍为主，画面干净。"

L1 风格契约   42s   fingerprint ce7fa2f04505f0f7
               背景家族 4 个成员（纯白无缝 / 米白到浅豆沙极浅渐变 / 暖白微光晕 / 浅米杏哑光台面）
L2 图位卡     hero 有实测（fixedRatio 0.6，锁定 18，开放轴 12）；其余 5 个图位暂无样本
L3 创意计划   69s   completion_tokens 4984（>4000，正是之前装不下的证据）
               降级 false · 修复 false · 警告 0 条 · 6/6 图位全部返回正确
L4 编译       确定性，6 段提示词全部生成；hero 约束预算：可裁量硬约束 3 / 不可裁量核心 2 / 降级 0
```

**6 张的差异是真实的**（同一份风格契约之下）：

| 图位 | 版式表达 | 背景成员 |
|---|---|---|
| hero | 产品占六成压在偏右下角，标题从左上角斜向展开 | 纯白无缝背景 |
| core_selling_point | 产品局部放大占七成，卖点文字贴左下角 | 米白到浅豆沙极浅渐变 |
| usage_scene | 场景占满整幅，产品放在左下角前景，右上虚化 | 暖白微光晕背景 |
| product_detail | 产品局部放大占八成，规格文字贴右下角 | 纯白无缝背景（复用成员 1 是设计，非重复） |

**hero 的开放轴取值全部合法**：`商品锚点=center`、`商品面积占比=0.55`、`构图网格=centered`、`留白结构=surrounding`、`视觉动线=vertical`、`商品实例数量=1`。

**仍未做的**：L5 的对生成结果视觉复核（结构校验已实现）；与现有生图链路对接（模板进生成需要 `patternCatalog` 支持第二个 manifest）；"美工可改"的界面。

**L5 结构校验实测**：`passed: true`、`score: 100`、10 项通过 / 1 项不适用（当前没有两条图位共享同一条实测开放轴）。

## 落地优先级

> **重设姿态**：不修补旧链路。以下按"新链路自己缺什么"排，而不是按"旧代码哪里要改"排。已完成项标 ✅。

| 优先级 | 内容 | 解决什么 | 状态 |
|---|---|---|---|
| **P0** | **模板提取**：美工样图 → 字段方差 → pattern card（`fixedRatio` 由实测得出） | 让「固定什么」有真实依据，不再靠估值 | 引擎 ✅（等美工图定稿） |
| **P0** | **L1 风格契约**（一次抽取、6 张共享、可改） | 风格漂移、每张各写一遍 | ✅ 已实现并两个风格实测 |
| **P0** | **约束预算 + 强度分层 + 降级**（铁律 2/3/4） | 一边界就报错、约束过多导致效果差 | ✅ 守卫已实现 |
| **P0** | **`lockLevel` 默认值翻转**（`exact` → `target`） | 硬约束数 = 8 + N，成功率随 N 指数下降 | ⬜ 待你定策略 |
| **P0** | L3 表现创意：候选提名 + 程序打分（铁律 5） | 死板；同时避免"校验即拒绝" | ✅ 已实现并端到端实测 |
| **P0** | L4 编译：取值来源改为 L1/L2/L3，出口过预算 | 打通"输入需求 → 6 段提示词"闭环 | ✅ 已实现（确定性，无需模型） |
| **P0** | L2 语义半区落地（job / mustHave / readingOrder）+ 消费实测 `locked` | 6 张目的模糊 | ✅ 已实现 |
| P1 | 底座与道具扩表 + AI 提名（不再是 `[0]` + `bottom_center`） | 产品底座可选项少 | ⬜ |
| **P0** | L5 双向校验（补「必须像」） | 约束不对称 | ✅ 已实现（结构校验；视觉复核待出图） |
| P2 | 跨套多样性记忆 + 种子轮换 | 套套一个模子 | ⬜ |
| P2 | `patternCatalog` 支持第二个 manifest（设计师来源） | 模板进生成需要 | ⬜ 小改动 |
| — | ~~把正则冲突 409 改成软约束降级~~ | — | **不做**：那三处整体废弃，不做改造 |

**建议的执行顺序**：模板提取先行。它产出的 `stablePatterns` 直接就是 L2 图位职责卡里 `mustHave / locked` 的候选，`variationAxes` 直接就是 L3 的开放维度清单 —— 先有实测数据再定 L2/L3，比先定 L2/L3 再回头改省一轮返工。
