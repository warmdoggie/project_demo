# 第二周：套图规划与逐图 Prompt Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用户只填写产品事实、参考素材和总体基调，即可得到可审阅、可轻改、可分组执行的逐图方案与 Prompt。

**Architecture:** 产品事实校验与模型创意输出分离。Prompt Agent 通过统一契约返回结构化逐图提案；服务层验证 itemId、锁定事实和模板约束后保存版本，前端按分组编辑并确认。

**Tech Stack:** Node.js、Express、APIMart OpenAI-compatible fetch、Vanilla JavaScript、mock 离线契约。

## Global Constraints

- 模型不能新增不存在的 SKU、颜色、规格、Logo 或包装事实。
- Agent 输出必须经过 JSON Schema 等价的服务端校验，不直接信任模型文本。
- 每张图片必须有独立 Prompt 和 promptVersion。
- 真实文本模型调用也属于可能计费请求，执行当轮需明确授权。
- 每日结束运行当日 verify 和 `npm run verify`。

---

### Task 6（D6）：产品事实与锁定字段

**Files:**
- Modify: `server/services/taskService.js`
- Modify: `server/services/suitePlanService.js`
- Create: `server/services/productFacts.js`
- Modify: `server/scripts/verifySuitePlans.js`

**Interfaces:**
- Produces: `normalizeProductFacts(input)` → `{ brand, productName, category, materials, texture, dimensions, claims, lockedText, skus }`。
- Produces: `buildLockedFacts(productFacts, planItem)`；返回不可由 Agent 改写的事实列表。

- [ ] **Step 1: 写失败测试**

```js
const facts = normalizeProductFacts({ productName: "唇釉", skus: [{ id:"red", color:"正红" }] });
expect(facts.skus[0].color === "正红", "SKU color is retained");
expectReject(() => normalizeProductFacts({ skus:[{ id:"red" }, { id:"red" }] }), "SKU ids must be unique");
```

- [ ] **Step 2: 运行并确认失败**

Run: `npm run verify:suite-plans`
Expected: FAIL，缺少 productFacts 模块。

- [ ] **Step 3: 实现标准化与锁定规则**

缺少 productName、重复 SKU id、空颜色/规格组合返回 `VALIDATION_ERROR`；尺寸、声明和包装文字保持原文快照。

- [ ] **Step 4: 验证**

Run: `npm run verify:suite-plans && npm run verify`
Expected: 合法事实稳定输出，冲突事实被拒绝。

- [ ] **Step 5: 提交**

```bash
git add server/services/productFacts.js server/services/taskService.js server/services/suitePlanService.js server/scripts/verifySuitePlans.js
git commit -m "feat: lock normalized product facts"
```

### Task 7（D7）：Prompt Agent 契约与 mock 实现

**Files:**
- Create: `server/agents/promptAgent.js`
- Create: `server/agents/mockPromptAgent.js`
- Create: `server/services/promptPlanningService.js`
- Create: `server/scripts/verifyPromptAgent.js`
- Modify: `package.json`

**Interfaces:**
- Agent: `planItems(input)` → `{ items:[{ itemId, objective, composition, background, lighting, requiredElements, forbiddenElements, userPrompt, negativePrompt }] }`。
- Service: `generatePlanPrompts(planId, actorId)`、`savePromptRevision(itemId, input, actorId)`、`confirmPlanPrompts(planId, actorId)`。

- [ ] **Step 1: 写失败契约测试**

```js
const result = await promptAgent.planItems(agentInput);
expect(result.items.length === plan.items.length, "Agent returns one proposal per item");
expect(new Set(result.items.map((item) => item.itemId)).size === plan.items.length, "No duplicate item ids");
expect(result.items.every((item) => item.userPrompt.includes(productName)), "Each prompt retains product identity");
```

- [ ] **Step 2: 验证失败**

Run: `node server/scripts/verifyPromptAgent.js`
Expected: FAIL with module not found。

- [ ] **Step 3: 实现 mock 与服务校验**

mock 使用模板字段确定性生成；服务拒绝未知 itemId、遗漏 item、重复 item、空 Prompt 和改写 lockedFacts 的结果，并写 `prompt.generated`/`prompt.revised`/`prompt.confirmed` 审计。

- [ ] **Step 4: 验证**

Run: `npm run verify:prompt-agent && npm run verify`
Expected: 正常、遗漏、重复、越权改写四类用例通过。

- [ ] **Step 5: 提交**

```bash
git add package.json server/agents server/services/promptPlanningService.js server/scripts/verifyPromptAgent.js
git commit -m "feat: define per-image prompt agent contract"
```

### Task 8（D8）：APIMart 文本 Agent 适配与错误契约

**Files:**
- Create: `server/agents/apimartPromptAgent.js`
- Create: `server/agents/agentProvider.js`
- Modify: `.env.example`
- Modify: `server/config/validateRuntimeConfig.js`
- Modify: `server/scripts/verifyPromptAgent.js`

**Interfaces:**
- Config: `PROMPT_AGENT_PROVIDER`, `APIMART_TEXT_MODEL`, `APIMART_TEXT_PATH`, `PROMPT_AGENT_TIMEOUT_MS`。
- Produces structured errors: `{ provider, model, statusCode, upstreamTaskId, providerStatus, failureCategory }`。

- [ ] **Step 1: 写离线请求与错误测试**

```js
expect(request.body.response_format.type === "json_object", "Agent requests JSON output");
expect(request.body.messages[1].content.includes("lockedFacts"), "Request includes immutable facts");
expect(httpError.statusCode === 429 && httpError.failureCategory === "rate_limit", "429 stays structured");
```

- [ ] **Step 2: 确认失败**

Run: `npm run verify:prompt-agent`
Expected: FAIL，APIMart agent 尚不存在。

- [ ] **Step 3: 实现适配器**

使用独立 `APIMART_TEXT_PATH`，不复用图片请求解析；对输出先提取 JSON，再交给 Task 7 服务校验。未配置真实模型时禁止静默回退 mock，开发环境需显式选择 `mock`。

- [ ] **Step 4: 离线验证**

Run: `npm run verify:prompt-agent && npm run verify:config && npm run verify`
Expected: 请求映射、异常结构、缺配置拒绝启动全部通过；不产生费用。

- [ ] **Step 5: 提交**

```bash
git add .env.example server/agents server/config/validateRuntimeConfig.js server/scripts/verifyPromptAgent.js
git commit -m "feat: add apimart prompt agent adapter"
```

### Task 9（D9）：套图确认与逐图 Prompt 编辑界面

**Files:**
- Modify: `index.html`
- Modify: `styles.css`
- Create: `suitePlanningWorkspace.js`
- Create: `server/routes/promptPlans.js`
- Modify: `server/index.js`
- Modify: `server/scripts/verifyGenerationUi.js`

**Interfaces:**
- Endpoints: `POST /api/suite-plans/:id/generate-prompts`, `PATCH /api/suite-plan-items/:id/prompt`, `POST /api/suite-plans/:id/confirm`。
- UI states: collecting → planning → review → confirmed。

- [ ] **Step 1: 写 UI/API 失败测试**

```js
expect(index.includes('id="suitePlanReview"'), "Plan review region exists");
expect(workspace.includes("savePromptRevision"), "Each item can save a prompt revision");
expect(workspace.includes("lockedFacts"), "Locked facts are shown separately");
```

- [ ] **Step 2: 运行失败测试**

Run: `npm run verify:generation-ui && npm run verify:http`
Expected: FAIL，缺少规划界面和路由。

- [ ] **Step 3: 实现界面和路由**

按 group 折叠显示图片规格；每项显示目标、参考图、锁定事实、Prompt 和负面约束；锁定事实只读；确认前必须消除空 Prompt 和未映射参考素材。

- [ ] **Step 4: 验证**

Run: `npm run verify:generation-ui && npm run verify:http && npm run verify`
Expected: 可生成方案、逐图保存、刷新恢复、最终确认。

- [ ] **Step 5: 提交**

```bash
git add index.html styles.css suitePlanningWorkspace.js server/index.js server/routes/promptPlans.js server/scripts/verifyGenerationUi.js
git commit -m "feat: review and edit per-image prompts"
```

### Task 10（D10）：分组启动与 mock 套图闭环

**Files:**
- Modify: `server/services/suitePlanService.js`
- Create: `server/services/suiteExecutionService.js`
- Create: `server/routes/suiteExecution.js`
- Modify: `server/index.js`
- Create: `server/scripts/verifySuiteExecution.js`
- Modify: `suitePlanningWorkspace.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `startGroup(planId, group, actorId)`；为该组每个 confirmed item 创建一个 requestedCount=1 的 generationJob，并关联 `suitePlanItemId`。
- Endpoint: `POST /api/suite-plans/:id/groups/:group/start`，重复提交返回已有任务。

- [ ] **Step 1: 写失败端到端测试**

```js
const started = await startGroup(plan.id, "sku", actorId);
expect(started.jobs.length === skus.length, "One job per dynamic SKU item");
const repeated = await startGroup(plan.id, "sku", actorId);
expect(repeated.jobs.map((j) => j.id).join() === started.jobs.map((j) => j.id).join(), "Start is idempotent");
```

- [ ] **Step 2: 验证失败**

Run: `node server/scripts/verifySuiteExecution.js`
Expected: FAIL with module not found。

- [ ] **Step 3: 实现分组执行**

只启动 confirmed plan；每个 generationJob 使用对应 promptVersion、referenceAssetIds、imageType 标签和幂等键 `suitePlanItemId:promptVersionId`；前端显示组级进度和单图状态。

- [ ] **Step 4: 验证第二周里程碑**

Run: `npm run verify:suite-execution && npm run verify`
Expected: 含 3 个 SKU 的套图从模板到 mock 生成完整跑通，重复点击不重复建 Job。

- [ ] **Step 5: 提交**

```bash
git add package.json suitePlanningWorkspace.js server/index.js server/routes/suiteExecution.js server/services/suiteExecutionService.js server/services/suitePlanService.js server/scripts/verifySuiteExecution.js
git commit -m "feat: execute suite plans by group"
```
