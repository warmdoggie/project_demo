# 产品精修提示词底层约束与项目内 Skill 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 `prompt.md` 中可泛化的美工精修习惯变成版本化、可测试的底层提示词约束，并在当前项目单图生图流程中增加可选的“产品图精修”Skill。

**Architecture:** 新增独立的产品精修规则模块和确定性编译器，作为底层提示词生成与项目内 Skill 的唯一规则源。现有单图草稿服务在启用 Skill 时先归一化精修请求、再编译固定章节；普通单图和 TEMU 套图继续保留原行为，仅共享强化后的产品身份安全政策。前端通过现有 `/api/single-prompt-drafts` 接口选择精修模式，不新增第二条生图链路。

**Tech Stack:** Node.js CommonJS、Express 5、原生浏览器 JavaScript、Markdown 项目 Skill、现有脚本式 Node 验证套件。

## Global Constraints

- `prompt.md` 只作为业务样本，不在运行时读取或解析。
- 项目内 Skill 与底层提示词生成必须共享同一个结构化规则源，不复制两套长提示词。
- 只实现 `white_background_single`、`preserve_background_single`、`white_background_batch`、`commercial_retouch_general` 四个首期模板。
- 用户明确要求优先于模板默认值，但不得隐式覆盖已确认产品事实。
- 产品形状、结构、比例、颜色、材质、Logo、包装文字和 SKU 默认锁定。
- “补齐缺损”只在有可靠参考资产确认结构时允许，否则必须标记人工审核。
- 产品自带 Logo 和包装文字不得被“无文字、无 Logo”类负面约束删除。
- 白底使用 `RGB 255,255,255`；保留背景模板不得包含背景替换指令。
- 多图任务必须显式绑定输入与输出；数量或绑定不一致时拒绝编译。
- 分辨率缺失时沿用平台默认值，不硬编码“8K”或 `2048×2048`。
- 不把 Skill 安装到 Codex 全局目录，不改造无关的精准编辑和产品标准化流程。

---

## 文件结构

- Create `server/services/productRetouchPolicy.js`：版本化任务模板、负面代码、字段默认值和归一化校验。
- Create `server/services/productRetouchPromptCompiler.js`：将结构化精修约束确定性编译为美工习惯的中文章节。
- Create `server/skills/product-image-retouching/SKILL.md`：项目内 Skill 的触发条件、决策流程和安全边界。
- Create `server/skills/product-image-retouching/index.js`：运行时 Skill 入口，调用共享规则和编译器。
- Create `server/fixtures/product-retouch-golden-set.json`：从 `prompt.md` 清洗出的黄金输入与断言。
- Create `server/scripts/verifyProductRetouchPolicy.js`：模板、优先级、冲突和多图绑定验证。
- Create `server/scripts/verifyProductRetouchPromptCompiler.js`：固定章节、保真和黄金集验证。
- Create `server/scripts/verifyProductRetouchSkill.js`：Skill 元数据与运行时入口验证。
- Create `server/scripts/verifyProductRetouchUi.js`：页面控件和请求载荷静态验证。
- Modify `server/services/singlePromptDraftService.js`：增加可选 Skill 分支并强化普通模式 system policy。
- Modify `server/agents/apimartTemuPromptAgent.js`：补充不可解除的精修安全政策，不改变 Creative IR 合同。
- Modify `server/services/promptCompiler.js`：复用共享产品锁定措辞及结构化负面文本。
- Modify `server/services/promptExecutionPackage.js`：记录精修策略版本和 Skill 版本。
- Modify `server/scripts/verifySinglePromptDraft.js`：覆盖精修模式与普通模式兼容性。
- Modify `server/scripts/verifyPromptCompiler.js`：覆盖共享保真措辞和版本来源。
- Modify `index.html`：增加精修 Skill 开关、任务模板和精修选项。
- Modify `app.js`：收集精修参数并提交到现有草稿接口。
- Modify `styles.css`：增加精修选项区的状态和响应式样式。
- Modify `package.json`：加入聚焦验证命令并接入总验证。
- Modify `README.md`：记录使用方式、字段语义和人工审核边界。

---

### Task 1：共享产品精修规则与输入归一化

**Files:**
- Create: `server/services/productRetouchPolicy.js`
- Create: `server/scripts/verifyProductRetouchPolicy.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `PRODUCT_RETOUCH_POLICY_VERSION: "product-retouch-policy-v1"`。
- Produces: `PRODUCT_RETOUCH_TASK_TYPES: readonly string[]`。
- Produces: `normalizeProductRetouchRequest(input) -> ProductRetouchConstraints`。
- Produces: `getProductRetouchTemplate(taskType) -> frozen template`。
- `ProductRetouchConstraints` 固定包含 `taskType`、`language`、`inputAssets`、`generationIntent`、`productLocks`、`allowedAdjustments`、`retouchRequirements`、`cameraLighting`、`composition`、`background`、`qualityTargets`、`negativeElements`、`imageLayout`、`requiresHumanReview`、`reviewReasons`。

- [ ] **Step 1: 编写失败验证脚本**

在 `verifyProductRetouchPolicy.js` 中断言四个模板存在且被冻结，并加入以下核心用例：

```js
const white = normalizeProductRetouchRequest({
  taskType: "white_background_single",
  inputAssets: [{ assetId: "asset_1", role: "product_identity", order: 0 }]
});
assert.equal(white.background.mode, "pure_white");
assert.equal(white.background.rgb, "255,255,255");
assert.equal(white.composition.lockToReference, true);

const preserved = normalizeProductRetouchRequest({ taskType: "preserve_background_single" });
assert.equal(preserved.background.mode, "preserve");
assert.ok(!preserved.allowedAdjustments.includes("replace_background"));
assert.equal(preserved.requiresHumanReview, true);
```

同时验证：未知任务报 `VALIDATION_ERROR`；白底与保留背景冲突时报错；批量任务没有 `assetBindings` 或绑定数量不一致时报错；`allowRecompose: true` 只解除位置、角度和尺寸占比，不解除产品身份锁。

- [ ] **Step 2: 运行并确认失败**

Run: `node server/scripts/verifyProductRetouchPolicy.js`

Expected: FAIL，提示找不到 `productRetouchPolicy`。

- [ ] **Step 3: 实现冻结模板、负面代码和归一化函数**

四个模板必须通过数据定义生成，不复制整段提示词。通用锁定字段固定为：

```js
["shape", "structure", "proportions", "color", "material", "logo", "packaging_text", "sku"]
```

`white_background_single` 增加 `position`、`angle`、`scale`、`negative_space`；`white_background_batch` 为每个绑定分别锁定这些构图字段。无产品身份资产时加入 `missing_product_identity_asset` 审核原因。请求 `repairMissingStructure: true` 但没有 `verifiedRepairAssetIds` 时，不加入允许修改项，并增加 `unverified_structure_repair`。

- [ ] **Step 4: 运行聚焦验证**

Run: `node server/scripts/verifyProductRetouchPolicy.js`

Expected: PASS，输出 `{ "ok": true }`。

- [ ] **Step 5: 提交**

```powershell
git add server/services/productRetouchPolicy.js server/scripts/verifyProductRetouchPolicy.js package.json
git commit -m "feat: add product retouch policy model"
```

---

### Task 2：确定性美工提示词编译器与黄金样本

**Files:**
- Create: `server/services/productRetouchPromptCompiler.js`
- Create: `server/fixtures/product-retouch-golden-set.json`
- Create: `server/scripts/verifyProductRetouchPromptCompiler.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: `{ productFacts, constraints }`，其中 `constraints` 来自 Task 1。
- Produces: `compileProductRetouchPrompt({ productFacts, constraints }) -> { promptText, negativePrompt, negativeInstructions, policyVersion, requiresHumanReview, reviewReasons }`。

- [ ] **Step 1: 建立最小黄金集和失败测试**

黄金集包含七项：单品白底、保留背景、多图白底、普通材质通用精修、白底/保留背景冲突、模糊包装文字、允许重新构图。每项保存结构化输入以及 `requiredText`、`forbiddenText`、`expectedReviewReasons`，不保存整段模型输出。

测试固定章节顺序：

```js
const titles = ["任务与目标", "输入参考资产", "产品事实", "产品保真锁定", "允许修改范围", "精修要求", "构图与位置", "镜头与灯光", "背景与材质", "禁止事项", "输出规格"];
for (let index = 1; index < titles.length; index += 1) {
  assert.ok(result.promptText.indexOf(`【${titles[index - 1]}】`) < result.promptText.indexOf(`【${titles[index]}】`));
}
```

断言白底包含 `RGB 255,255,255`，保留背景不包含“替换背景”，产品自带 Logo/包装文字只出现于保真语境，且输出不硬编码 `8K`。

- [ ] **Step 2: 运行并确认失败**

Run: `node server/scripts/verifyProductRetouchPromptCompiler.js`

Expected: FAIL，提示编译器模块不存在。

- [ ] **Step 3: 实现纯函数编译器**

使用 `linesSection(title, lines)` 去重并按固定顺序拼接。`negativeInstructions` 保留 `{ code, text }` 结构，`negativePrompt` 由同一数组连接而成。产品事实仅渲染用户提供且已确认的字段；`uncertainPackageText` 只进入审核原因，不进入产品事实。

- [ ] **Step 4: 运行黄金集与确定性检查**

Run: `node server/scripts/verifyProductRetouchPromptCompiler.js`

Expected: PASS；同一输入键顺序变化时 `promptText` 完全一致。

- [ ] **Step 5: 提交**

```powershell
git add server/services/productRetouchPromptCompiler.js server/fixtures/product-retouch-golden-set.json server/scripts/verifyProductRetouchPromptCompiler.js package.json
git commit -m "feat: compile structured product retouch prompts"
```

---

### Task 3：项目内产品精修 Skill

**Files:**
- Create: `server/skills/product-image-retouching/SKILL.md`
- Create: `server/skills/product-image-retouching/index.js`
- Create: `server/scripts/verifyProductRetouchSkill.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `PRODUCT_RETOUCH_SKILL_VERSION: "product-image-retouching-v1"`。
- Produces: `PRODUCT_RETOUCH_SKILL_META = { id, name, description, taskTypes, outputModes }`。
- Produces: `runProductRetouchSkill(input) -> compileProductRetouchPrompt(...) result`。

- [ ] **Step 1: 编写失败的 Skill 契约测试**

断言元数据 ID 为 `product-image-retouching`，任务类型与 Task 1 完全一致，输出模式只有 `prompt_only`、`prompt_and_generate`；运行时结果同时携带 Skill 版本和策略版本。断言 `SKILL.md` 明确包含触发意图、四步决策顺序、产品事实安全、冲突停止条件和人工审核条件。

- [ ] **Step 2: 运行并确认失败**

Run: `node server/scripts/verifyProductRetouchSkill.js`

Expected: FAIL，Skill 文件不存在。

- [ ] **Step 3: 实现项目内 Skill**

`index.js` 只做输入分派：调用 `normalizeProductRetouchRequest()`，再调用 `compileProductRetouchPrompt()`。不得在 Skill 文件中另写模板正文。`SKILL.md` 的工作流固定为：识别图数与绑定 → 选择背景任务 → 判断是否重新构图 → 收集产品事实与审核风险 → 调用共享规则编译。

- [ ] **Step 4: 运行 Skill 验证**

Run: `node server/scripts/verifyProductRetouchSkill.js`

Expected: PASS，且返回的 `policyVersion` 与 Task 1 常量一致。

- [ ] **Step 5: 提交**

```powershell
git add server/skills/product-image-retouching server/scripts/verifyProductRetouchSkill.js package.json
git commit -m "feat: add project product retouch skill"
```

---

### Task 4：接入单图提示词 API

**Files:**
- Modify: `server/services/singlePromptDraftService.js`
- Modify: `server/scripts/verifySinglePromptDraft.js`
- Modify: `server/routes/singlePromptDrafts.js`

**Interfaces:**
- Existing: `POST /api/single-prompt-drafts`。
- New optional request fields: `assistSkill: "product-image-retouching" | null`、`retouch: ProductRetouchInput`、`outputMode: "prompt_only" | "prompt_and_generate"`。
- Response adds: `assistSkill`、`skillVersion`、`policyVersion`、`negativePrompt`、`requiresHumanReview`、`reviewReasons`；普通模式保持现有字段兼容。

- [ ] **Step 1: 扩展失败测试**

在 mock provider 下提交：

```js
const retouch = await generateSinglePromptDraft({
  assistSkill: "product-image-retouching",
  retouch: { taskType: "white_background_single", inputAssets: [{ assetId: "asset_1", role: "product_identity" }] },
  productFacts: { productName: "Shimmer Tinted Lip Balm", packageText: ["LIP BALM STICK"] }
});
assert.equal(retouch.assistSkill, "product-image-retouching");
assert.match(retouch.promptText, /【产品保真锁定】/);
assert.match(retouch.promptText, /RGB 255,255,255/);
```

保留原有普通模式用例，另测未知 Skill 返回 `VALIDATION_ERROR`。

- [ ] **Step 2: 运行并确认失败**

Run: `npm run verify:single-prompt-draft`

Expected: FAIL，现有服务忽略 `assistSkill`。

- [ ] **Step 3: 实现可选 Skill 分支**

在输入安全处理之后分派。启用 Skill 时不请求创意规划模型，直接调用确定性 Skill；普通模式继续使用现有 mock/AI 分支。路由保持不变，只透传服务结果。即使 `outputMode` 为 `prompt_and_generate`，本接口也只返回已编译结果，由现有前端确认后再调用生成接口，避免绕过人工审核。

- [ ] **Step 4: 强化普通模式 system policy**

将普通模式政策提取为数组，补充：参考图身份优先、风格图不得贡献商品身份、不得补齐模糊包装文字、产品自带 Logo 不得删除。保持“只返回一段中文提示词”的响应合同。

- [ ] **Step 5: 运行测试并提交**

Run: `npm run verify:single-prompt-draft`

Expected: PASS。

```powershell
git add server/services/singlePromptDraftService.js server/scripts/verifySinglePromptDraft.js server/routes/singlePromptDrafts.js
git commit -m "feat: expose product retouch skill in prompt drafts"
```

---

### Task 5：统一套图底层保真措辞和版本来源

**Files:**
- Modify: `server/services/productRetouchPolicy.js`
- Modify: `server/agents/apimartTemuPromptAgent.js`
- Modify: `server/services/promptCompiler.js`
- Modify: `server/services/promptExecutionPackage.js`
- Modify: `server/scripts/verifyPromptCompiler.js`
- Modify: `server/scripts/verifyPromptAgentProvider.js`

**Interfaces:**
- Produces: `COMMON_PRODUCT_IDENTITY_LOCKS` 和 `NEGATIVE_TEXT_BY_CODE`，供精修编译器与现有套图编译器共同读取。
- Execution package `versions` adds `productRetouchPolicyVersion`；不改变现有键名。

- [ ] **Step 1: 先加入共享来源失败断言**

验证现有编译结果包含“产品自带 Logo 和包装文字必须保留”，但不包含“删除产品自带 Logo”；验证版本包包含精修策略版本；验证规划器 system policy 包含“不得通过创意规划解除产品身份锁”。

- [ ] **Step 2: 运行现有聚焦验证并确认失败**

Run: `npm run verify:prompt-compiler`

Run: `npm run verify:prompt-agent-provider`

Expected: 新断言 FAIL。

- [ ] **Step 3: 复用共享常量，不改变 Creative IR 合同**

只替换现有重复保真措辞和负面文本映射；不把四个精修任务加入 `temuSlotSkills.js`，不改变图位多样性算法。规划器仍只返回 Creative IR，最终文本仍由编译器生成。

- [ ] **Step 4: 运行提示词回归**

Run: `npm run verify:prompt-compiler`

Run: `npm run verify:prompt-agent-provider`

Run: `npm run verify:prompt-golden-set`

Run: `npm run verify:prompt-suite-diversity`

Expected: 全部 PASS。

- [ ] **Step 5: 提交**

```powershell
git add server/services/productRetouchPolicy.js server/agents/apimartTemuPromptAgent.js server/services/promptCompiler.js server/services/promptExecutionPackage.js server/scripts/verifyPromptCompiler.js server/scripts/verifyPromptAgentProvider.js
git commit -m "refactor: share product fidelity prompt constraints"
```

---

### Task 6：单图工作台的可选精修功能

**Files:**
- Modify: `index.html`
- Modify: `app.js`
- Modify: `styles.css`
- Create: `server/scripts/verifyProductRetouchUi.js`
- Modify: `server/scripts/verifyGenerationUi.js`
- Modify: `package.json`

**Interfaces:**
- UI IDs: `singleAssistSkill`、`singleRetouchOptions`、`singleRetouchTaskType`、`singleAllowRecompose`、`singleOrdinaryMaterial`。
- Produces: `collectSingleRetouchRequest() -> null | { assistSkill, outputMode, retouch }`。

- [ ] **Step 1: 编写失败的静态 UI 验证**

验证 HTML 中存在“普通生图 / 产品图精修”选择器和四个中文任务选项；验证 `app.js` 只在精修模式下发送 `assistSkill` 和 `retouch`；验证切回普通模式后清空精修载荷；验证返回 `reviewReasons` 时提示人工审核。

- [ ] **Step 2: 运行并确认失败**

Run: `node server/scripts/verifyProductRetouchUi.js`

Expected: FAIL，控件不存在。

- [ ] **Step 3: 增加最小 UI 与交互**

在单张需求区域加入能力选择器。精修任务为批量白底时，若当前页面无法建立多文件 `assetId` 绑定，则禁用“AI 生成提示词”并提示先把图片保存到素材库；不得使用本地文件名猜测绑定。`prompt_only` 为默认模式；用户仍需勾选现有“我已审核提示词”后才能生图。

- [ ] **Step 4: 更新请求载荷**

在现有请求体中展开：

```js
const assist = collectSingleRetouchRequest();
body: {
  productFacts,
  imageType: document.querySelector("#singleImageType").value,
  creativeDirection: document.querySelector("#singlePrompt").value.trim(),
  ...(assist || {})
}
```

显示服务返回的 `reviewReasons`，不要自动勾选审核框。

- [ ] **Step 5: 运行 UI 验证并提交**

Run: `node server/scripts/verifyProductRetouchUi.js`

Run: `npm run verify:generation-ui`

Expected: PASS。

```powershell
git add index.html app.js styles.css server/scripts/verifyProductRetouchUi.js server/scripts/verifyGenerationUi.js package.json
git commit -m "feat: add product retouch skill controls"
```

---

### Task 7：文档、完整回归与人工验收清单

**Files:**
- Modify: `README.md`
- Modify: `package.json`

**Interfaces:**
- Adds scripts: `verify:product-retouch-policy`、`verify:product-retouch-compiler`、`verify:product-retouch-skill`、`verify:product-retouch-ui`。
- `npm run verify` 顺序：策略 → 编译器 → Skill → 单图草稿 → UI → 既有提示词与生成回归。

- [ ] **Step 1: 更新操作文档**

记录四类任务、各字段含义、白底与保留背景区别、产品身份资产要求、重新构图只解除哪些锁、批量绑定要求和人工审核原因。明确 `prompt.md` 是来源材料而非运行时配置。

- [ ] **Step 2: 运行新功能聚焦验证**

```powershell
npm run verify:product-retouch-policy
npm run verify:product-retouch-compiler
npm run verify:product-retouch-skill
npm run verify:single-prompt-draft
npm run verify:product-retouch-ui
```

Expected: 全部 PASS。

- [ ] **Step 3: 运行提示词链路回归**

```powershell
npm run verify:prompt-slot-skills
npm run verify:prompt-compiler
npm run verify:prompt-agent-provider
npm run verify:prompt-golden-set
npm run verify:prompt-optimization
npm run verify:prompt-suite-generation
npm run verify:generation-ui
```

Expected: 全部 PASS。

- [ ] **Step 4: 运行完整验证**

Run: `npm run verify`

Expected: exit code 0；若失败，只修复与本功能相关的回归，不改写用户已有未提交文件。

- [ ] **Step 5: 执行真实图片人工抽检**

每个模板至少抽检一组真实产品图，逐项记录：Logo、包装文字、产品颜色、材质、结构、位置/角度、背景、接触阴影、残留瑕疵。批量模板额外检查每个输入资产与输出的一对一绑定。任何产品身份漂移均视为不通过。

- [ ] **Step 6: 提交文档与验证配置**

```powershell
git add README.md package.json
git commit -m "docs: document product retouch prompt workflow"
```

---

## 实施完成定义

- 四种模板由共享规则模块提供并有明确版本。
- 项目内 Skill 只调用共享规则，不保存第二份模板正文。
- 单图 API 和 UI 能选择产品精修模式，普通模式完全兼容。
- 套图提示词共享更严格的产品身份措辞，但图位合同和多样性不变。
- 新增聚焦验证、现有提示词回归和 `npm run verify` 全部通过。
- 真实图抽检没有产品身份、背景模式或多图绑定错误。
