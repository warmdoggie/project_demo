# 套图 6 图位提示词分层设计（多色号扩展）

## 状态

- 日期：2026-09-22
- 状态：设计稿，等待评审（含全局审视后的四道坎）
- 前置：`2026-09-11-suite-slot-prompt-layering-design.md`（单色号模式，已基本完成）
- 适用链路：`identity_creative_v1`（复用单色号分层，不新建链路）
- 输入：产品事实 + **色号族（用户输入）** + **每图位的色号集合配置（用户选）**
- 输出：6 个图位 × 色号 的生成矩阵，每个格子一份图像提示词

## 设计原则（Gelly 反复强调，硬约束）

1. **降级不拒绝**：一处碰边界就降级、报告，绝不 409 断掉整条链路。
2. **充分释放模型创意**：感知类字段用自由文本，不设封闭选项。
3. **基本维持单色号框架，只做多色号适应性修改**：conceptPlanner / slotPlanner 一个不动。

## 已定决策（Gelly，2026-09-22）

1. **输出形态 C**：单色号图为主，另含 1–2 张色号全家福（试色卡）。
2. **每图位出现的色号集合，由用户指定**（不是程序代选）。
3. **色号数据由用户输入**（不从产品图实测取色，不依赖 `productColorProfile`）。
4. **默认色号范围**（采纳建议）：hero / core_selling_point / usage_scene = `per_shade(全部)`，product_detail / comparison / dimensions = `combined(全部)`；用户可逐图位改。
5. **combined 图位排布形式**：自由文本偏好，可空；空则让模型自己决定怎么排 N 个色号。
6. **试色变换规则（swatchRule）**：每个色号一条可选自由文本，留空不生效，只透传进提示词、不做自动转换逻辑。

## 核心模型：图位模板不变，色号成为"实例化轴"

单色号下 `1 套 = 6 图位 = 6 图`，色号是冻结标量。多色号把它升维成列表，6 个图位角色一个不变，每个图位多一个"色号范围"：

| 色号范围 | 含义 | 产图数 |
|---|---|---|
| `per_shade(shades)` | 每个色号各生成一张 | = 集合大小 |
| `combined(shades)` | 一张图，同时出现所有色号 | = 1 |

- 输出总数 = Σ(per_shade 图位的色号数) + Σ(combined 图位)。
- **单色号是 N=1 退化情形**：所有图位 `per_shade([唯一色号])` → 恰好 6 张，与现有流水线逐字节一致（回归基线）。

## 架构事实（纠正：色号不在 palette，不在 concept）

读 `identityCreativePlanner` / `identityCreativeLayoutPlanner` / `identityCreativePromptCompiler` 后确认，三个概念分属不同层，**之前"L1 palette.primary = 色号"是错的**：

| 概念 | 实际位置 | 色号相关? |
|---|---|---|
| 产品色号 | `identity.components[].color` + `colorRegions[]` + `verifiedFacts.skuFacts[].color` | **是（逐色号）** |
| 风格调色板 palette | `styleIr.palette`（用户的风格参考） | 否（跨色号共享） |
| 创意概念 concept | `bigIdea / visualMetaphor / narrative / tone / layoutSystem / copyDirection` | 否（纯抽象） |
| 布局 layoutIr | `layoutFamily / readingOrder / primaryFocus / …` | 否（纯抽象） |

**结论**：conceptPlanner 和 slotPlanner 本来就色号无关，**不需要裂两半、不需要改 prompt**。多色号真正要做的是：

- **共享（跑一次）**：styleIr + conceptSet + layoutIr + diversityAssignment。
- **逐色号**：identity 的色号字段（components.color / colorRegions / skuFacts.color）。
- **逐格子编译**：该色号的 identity + 共享的 concept/layout/copy。

这正好落在 Gelly 的"维持单色号框架、只做适应性修改"上——conceptPlanner/slotPlanner 一字不动，只在 identity 色号替换和编译格子循环两处加多色号逻辑，且是纯代码层、不碰 LLM prompt。

## 全局审视发现的四道坎（必须逐个解决）

### 坎一：生成阶段的 items 数量校验会挡住多色号

`promptSuiteGenerationService.startPromptSuiteGeneration` 里有 `if (items.length !== suiteSlots.length) throw PLAN_INCOMPLETE`。单色号 6=6；多色号 12 items ≠ 6 slots → 409。

**方案（Gelly 定 B）**：多色号用自己的生成入口 `startMultishadeSuiteGeneration`，绕过单色号这道校验，**完全不碰 `promptSuiteGenerationService`**。代价是复制一段约 40 行的"读 plan → 读 items → 遍历调 startItemGeneration"调度胶水——复用 `findTaskForAccess` / `startIdentityItemGeneration` 底层，只重写调度本身。隔离边界守住，单色号文件零触碰。

### 坎二：identity 色号是"实测"的，多色号要"声明"的（最根本）

单色号 identity 的 `components[].color` 从产品图实测、带 `evidence`。多色号色号是用户声明，且产品图可能只展示一个色号。于是：色号 B 的 identity，其 color 是"实测的 A"还是"声明的 B"？更细——唇釉的**管身**（包材，色号无关）与**膏体**（色号相关）单色号不区分。

**方案（Gelly 定：程序按品类默认，用户可改）**：`identityShadeInjector` 按品类推断"色号组件"（唇釉/口红 → 膏体，粉底/粉饼 → 粉体），替换其 `color` 为声明的色号、标记 `colorSource = user_declared`；其余 component 保持实测 evidence。识别不出色号组件时降级为新增一个 `colorRegions` 项声明色号，绝不拒绝。

### 坎三：slotInstanceId 必须含色号，否则覆盖

单色号 slotInstanceId = `suite_slot_01..06`。多色号若色号 A/B 的 hero 都是 `suite_slot_01`，存库互相覆盖（本仓库出过四次的覆盖缺陷）。

**方案**：`slotType` 保持图位（hero），`slotInstanceId` = cellId（`hero:豆沙玫瑰`）。下游 diversity / 背景分配从"slotInstanceId 级"改为"slotType 级"——同一图位的 N 个色号共享同一个 diversity 与背景家族成员，只差产品色号。

### 坎四：combined 图位打破"一个产品"模型

identity 是"一个产品"结构，hero `mustHave` 写死 `exactly one product is shown`。combined 要 N 个色号并置。

**方案**：combined 图位单独建模——不是"一个 identity 换色"，而是"N 个色号各一个产品实例"的并置。需明确 combined 的 identity 形态（productCount 从 1 → N，或独立编译路径）。

## 分层改动

### L0：色号族事实（已实现，降级不拒绝）

`shadeFamilyFacts.js`：色号名缺失自动生成、色值缺失留空让模型推断、重名加后缀防覆盖、非对象跳过、空族降级单色号。全部经 `degradations[]` 报告。

### L2：每图位色号范围（已实现，降级不拒绝）

`shadeScopeConfig.js`：`per_shade | combined` 两种模式；combined 排布是自由文本、无封闭枚举；非法 mode 回退默认。

### 编译层：矩阵展开 + identity 色号替换（核心，待实现）

1. 读色号族 + shadeScope（`multishadeRepository`）→ 展开矩阵（`matrixBuilder`，cellId 防覆盖）。
2. **跑一次** conceptPlanner + slotPlanner（复用单色号 `planIdentityCreativeSuite`，产出共享的 conceptSet + layoutIr）。
3. **逐格子**：用 `identityShadeInjector` 把该格子的色号注入 identity 的"色号组件"（坎二），再编译成 promptOptimizationItem（slotInstanceId = cellId，坎三）。
4. combined 格子走独立路径（坎四）。

### L5：两个新门轴（待实现）

1. **跨色号同族一致性**：N 张主图看起来是同一家。
2. **跨色号区分度**：相邻色号可区分（尤其 combined 试色卡 N 个 swatch 不能糊成一个色）。

## 隔离策略（硬约束）

多色号靠"新增 + 注入 + 组合"实现，不改写单色号现有文件内部：

1. **pipeline 版本抽象**（`promptPipelineRegistry.js`）：注册 `multishade_v1`，四方法指向 `server/multishade/`。✅ 已做（唯一已触碰的现有文件，两行纯增量）。
2. **可注入 adapter**（`planIdentityCreativeSuite(input, adapters)`）：复用编排骨架。

**删除路径**：删 `server/multishade/` 目录 + registry 两行 + `DROP TABLE multishade_suites` + UI 独立文件 → 单色号逐字节不动。

**⚠️ 坎一带来的新触碰点**：生成阶段的 items 数量校验在 `promptSuiteGenerationService`（单色号文件）里。若多色号需展开套图位清单适配，会引入第二个现有文件触碰点。这是当前隔离边界上唯一尚未解决的点，方案待 Gelly 确认。

## 改动落点

**已完成（`server/multishade/`，单色号零改动，verify 54+17+10 cases 全过）**：

| 模块 | 文件 | 职责 |
|---|---|---|
| L0 色号族 | `shadeFamilyFacts.js` | 色号族 schema + 降级校验 |
| L2 色号范围 | `shadeScopeConfig.js` | shadeScope 默认 + 降级校验 + 自由文本排布 |
| 矩阵 | `matrixBuilder.js` | 色号族×图位 → 格子，cellId 防覆盖 |
| 映射 | `shadeFactMapper.js` | 色号族 → skuFacts |
| 编排 | `multishadeOrchestrator.js` | 矩阵 → 逐格子调注入的 compileCell |
| 存储 | `multishadeSchema.js` + `multishadeRepository.js` | 独立表 `multishade_suites` |
| 接线 | `multishadePipeline.js` | 注册 multishade_v1（compilePlanItems 待实现） |

**待实现**：

| 模块 | 文件 | 职责 | 对应坎 |
|---|---|---|---|
| identity 色号替换 | `identityShadeInjector.js` | 逐色号替换"色号组件"，来源 user_declared | 坎二 |
| compilePlanItems 实现 | `multishadePipeline.js` 内 | 矩阵展开 → 跑一次 concept/layout → 逐格子编译存 items | 坎一/三 |
| combined 图位 | 同上或独立 | N 色号并置的单独建模 | 坎四 |
| L5 门 | `multishadeGate.js` | 跨色号同族 + 区分度 | — |
| 输入 UI | `multishadeUi*.js` | 色号族录入 + 逐图位色号集合 | — |

## 已定（2026-09-22 评审结论）

1. **默认配置**：采纳建议（见"已定决策"第 4 条）。
2. **combined 图位排布形式**：自由文本，可空，空则模型发挥。
3. **swatchRule**：纳入第一版，可选自由文本、只透传、不做转换逻辑。
4. **坎一**：B 方案——多色号用自己的生成入口，不碰 `promptSuiteGenerationService`。
5. **坎二**：色号组件按品类默认（程序推断，用户可改），识别不出则降级新增 colorRegion。
