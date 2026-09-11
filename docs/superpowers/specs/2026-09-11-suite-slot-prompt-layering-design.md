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

| 字段 | 内容 | 为什么固定 |
|---|---|---|
| `palette` | 4 个色角色（主/辅/中性/点缀）+ 明度基调 | 跨图统一色感的唯一手段 |
| `lighting` | 光位 + 软硬 + 对比档 + 阴影风格 | 统一质感与氛围 |
| `materialRendering` | 材质口径（雾面/镜面/半透/丝绒） | 统一「手感」 |
| `typography` | 字体气质 + 字号层级比例 + 对齐规则（**不是字体名，是气质+比例**） | 统一版式语言但不禁字体 |
| `graphicLanguage` | 图形语言（无图形/细线描/几何色块/渐变光晕/色带） | 统一设计感 |
| `backgroundFamily` | 背景**家族** + 3–4 个**家族成员** | 见下，既统一又不单调 |
| `density` | 信息密度档（low / medium / high） | 统一呼吸感 |
| `mood` | 2–3 个情绪关键词 | 统一调性 |
| `negatives` | 这套图共同的禁令 | 一次写清，不用每张重复 |

**关键设计：背景用「家族」而不是「一个值」。**

```
backgroundFamily: "棚拍渐变"
members: ["深主色 → 透明 的径向渐变",
          "米白 → 浅灰 的线性渐变",
          "主色柔光晕 + 大量留白"]
```

6 张图各取一个成员 → 一眼看上去是同一套（同一家族、同一光、同一色板），又不会 6 张背景一模一样。这是「相同点里有微差」的正确做法。

契约来源：用户需求（概括风格定位）+ 基础资料 → 一次 LLM 抽取 → **美工可改**（可改是必要的，概括需求抽错时不能只能重跑）。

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

### L4 · 编译层（Compiler）

确定性代码，编译顺序固定：

```
主体身份(L0) → 风格契约(L1) → 图位任务与义务(L2) → 版式与机位(L3)
→ 底座/道具/背景 → 文案位 → 禁令(三集合合并)
```

- 这层保证结构稳定、可复现、可审计、可 diff。
- **取值全部来自 L3 的 AI 提名，不来自白名单。**
- 现有 `promptCompiler` / `identityCreativePromptCompiler` 的骨架保留，改的是「取值来源」。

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

**缺陷 4 已用内部分批解决（2026-09-11 实测）。** 做法：把 66 个适用字段切成 3 批 × 22，每批单独调用一次视觉契约（`MAX_PROVIDER_CALLS_PER_IMAGE = 3` 是**每次请求**的预算，脚本内多次请求互不影响），最后合并、整体过一遍 `validateAnnotationRecord`。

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

## 与现有代码的迁移关系

| 现有 | 处置 |
|---|---|
| `temuSlotSkills.SLOT_SPECS` 的 `layouts/anchors/zones` | 从「唯一合法集」降级为 **L2 的建议值 + 兜底值**；`fixedRatio` 高（≥0.8）的图位继续按白名单强校验 |
| `promptSuiteDiversity.buildSuiteDiversityBlueprint` | 确定性贪心 → **AI 提名 N 个候选 + 程序打分选 1 + 可复现种子** |
| `promptSuiteDiversity.validatePromptSuiteDiversity` | 参数重复率 → **职责/证据形态/版式语法重复率**；并允许参数偶然相同 |
| `identityCreativeHardRequirements.parseDirection` | 冲突不再 409，降级为软约束，交给 L2/L3 取舍 |
| `PRESERVE_TARGETS` 6 个封闭值 | 未识别项降级为软约束原样透传，不再抛错 |
| `validateSlotSemantics` 硬编码白名单 | 保留为 `fixedRatio ≥ 0.8` 图位的强校验，其余改为软提示 |
| `creativeIrValidator` 枚举 + `exactKeys` | 枚举改为「枚举 ∪ AI 提名（软校验）」；新增字段走白名单扩展 |
| `contactSurface` / `props` 硬编码 | 扩表 ≥20 项 + 允许 AI 提名底座；`props` 按语义角色生成，不再固定 `[0]` + `bottom_center` |
| `promptCompiler` / `identityCreativePromptCompiler` | 骨架保留，改「取值来源」；新增 L1 契约段与自由度预算段 |
| `promptPipelineRegistry` | 新增 `identity_creative_v2`，`legacy_v5` 保底不动 |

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

## 落地优先级

| 优先级 | 内容 | 解决什么 |
|---|---|---|
| **P0** | **模板提取：美工样图 → 字段方差 → pattern card**（替换占位内容；`fixedRatio` 由实测得出） | 让「固定什么」有真实依据，不再是我拍的估值 |
| P0 | L1 风格契约（一次生成、6 张共享、可改） | 风格漂移、每张各写一遍 |
| P0 | L2 图位职责卡（job / mustHave / readingOrder / fixedRatio） | 6 张目的模糊 |
| P0 | L3 版式语法库扩到 ≥16 + 自由度预算 | 死板、排版单一 |
| P1 | 底座与道具扩表 + AI 提名 | 产品底座可选项少 |
| P1 | L5 双向校验（补「必须像」） | 约束不对称 |
| P1 | 把正则冲突 409 改成软约束降级 | 无理失败 |
| P2 | 跨套多样性记忆 + 种子轮换 | 套套一个模子 |
| P2 | 背景家族成员分配器 | 背景单一 |

**建议的执行顺序**：模板提取先行。它产出的 `stablePatterns` 直接就是 L2 图位职责卡里 `mustHave / locked` 的候选，`variationAxes` 直接就是 L3 的开放维度清单 —— 先有实测数据再定 L2/L3，比先定 L2/L3 再回头改省一轮返工。
