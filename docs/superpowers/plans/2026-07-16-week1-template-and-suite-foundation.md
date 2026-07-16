# 第一周：模板与套图数据基础 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付可版本化的管理员套图模板，以及能按 SKU 动态展开并保存模板快照的套图计划。

**Architecture:** 继续使用统一 Repository，但先保证 SQLite 更新处于同一事务。模板服务负责草稿、发布和版本不可变性；套图计划服务只消费已发布模板版本，生成独立图片规格快照。

**Tech Stack:** Node.js、Express、better-sqlite3、Vanilla JavaScript、现有脚本式测试。

## Global Constraints

- 图片规格名称和分组由管理员配置，不建立固定主副图枚举。
- 已发布模板版本不可原地修改。
- 套图计划必须保存模板版本和图片规格快照。
- API 写操作仅 admin；普通读取遵循现有鉴权策略。
- 每个任务结束运行相关 verify 和 `npm run verify`。

---

### Task 1（D1）：SQLite 原子更新与新集合

**Files:**
- Modify: `server/repositories/jsonRepository.js`
- Modify: `server/repositories/sqliteRepository.js`
- Create: `server/scripts/verifyStorageAtomicity.js`
- Create: `server/scripts/helpers/sqliteAtomicUpdateWorker.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `updateDatabase(updater: (db) => db|Promise<db>): Promise<db>`，SQLite 下从读取到写回处于一个 `BEGIN IMMEDIATE` 事务。
- Produces collections: `suiteTemplates`, `suiteTemplateVersions`, `suitePlans`, `suitePlanItems`, `promptVersions`, `imageWorkItems`, `generationAttempts`, `qualityChecks`, `providerPolicies`。

- [ ] **Step 1: 写失败测试**

```js
await Promise.all([
  runWorker({ prefix: "a", count: 10, storageDir }),
  runWorker({ prefix: "b", count: 10, storageDir })
]);
const db = await readDatabase();
expect(db.suitePlans.length === 20, "Concurrent updates must not lose records");
```

- [ ] **Step 2: 验证测试失败**

Run: `node server/scripts/verifyStorageAtomicity.js`
Expected: FAIL，出现记录数少于 20 或缺少集合。

- [ ] **Step 3: 最小实现**

将 SQLite 更新边界改为：

```js
async function updateDatabase(updater) {
  const db = getConnection();
  db.exec("BEGIN IMMEDIATE");
  try {
    const current = readDatabaseFromConnection(db);
    const next = normalizeDatabase(await updater(current));
    replaceAllRecordsOnConnection(db, next);
    db.exec("COMMIT");
    return next;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
```

- [ ] **Step 4: 验证通过并回归**

Run: `node server/scripts/verifyStorageAtomicity.js && npm run verify`
Expected: 原子更新用例通过；全量门禁通过。

- [ ] **Step 5: 提交**

```bash
git add package.json server/repositories server/scripts/verifyStorageAtomicity.js server/scripts/helpers/sqliteAtomicUpdateWorker.js
git commit -m "fix: make sqlite updates atomic"
```

### Task 2（D2）：模板草稿、发布与版本服务

**Files:**
- Create: `server/services/suiteTemplateService.js`
- Create: `server/scripts/verifySuiteTemplates.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `createTemplate(input, actorId)`, `updateDraft(id, input, actorId)`, `publishTemplate(id, actorId)`, `cloneTemplate(id, actorId)`, `deactivateTemplate(id, actorId)`, `listTemplates(filters)`, `getTemplate(id)`。
- Template spec shape: `{ key, name, group, quantityRule:{ mode:"fixed"|"per_sku", count }, purpose, requiredElements, lockedElements, referenceRoles, creativeScope, sortOrder, defaultCandidateCount }`。

- [ ] **Step 1: 写失败测试**

```js
const draft = await service.createTemplate({ name: "彩妆基础套图", specs: [validSpec] }, "admin_1");
const published = await service.publishTemplate(draft.id, "admin_1");
expect(published.version.status === "published", "Publish should create a version");
await expectReject(() => service.updateDraft(published.version.id, {}), "Published versions are immutable");
```

- [ ] **Step 2: 运行失败测试**

Run: `node server/scripts/verifySuiteTemplates.js`
Expected: FAIL with module not found。

- [ ] **Step 3: 实现服务与审计**

每个状态变化写入 `template.created`、`template.updated`、`template.published`、`template.cloned`、`template.deactivated`；校验 `per_sku` 不接受固定 count，固定规则 count 必须为 1–20。

- [ ] **Step 4: 验证服务**

Run: `npm run verify:suite-templates && npm run verify`
Expected: 草稿可改、发布版本不可变、复制产生新草稿、审计完整。

- [ ] **Step 5: 提交**

```bash
git add package.json server/services/suiteTemplateService.js server/scripts/verifySuiteTemplates.js
git commit -m "feat: add versioned suite templates"
```

### Task 3（D3）：模板 API 与权限矩阵

**Files:**
- Create: `server/routes/suiteTemplates.js`
- Modify: `server/index.js`
- Modify: `server/scripts/verifyHttpApi.js`

**Interfaces:**
- Produces endpoints: `GET /api/suite-templates`, `GET /api/suite-templates/:id`, `POST /api/suite-templates`, `PATCH /api/suite-templates/:id`, `POST /api/suite-templates/:id/publish`, `POST /api/suite-templates/:id/clone`, `POST /api/suite-templates/:id/deactivate`。

- [ ] **Step 1: 扩展 HTTP 失败测试**

```js
expect((await adminPost("/api/suite-templates", validTemplate)).status === 201, "Admin can create");
expect((await designerPost("/api/suite-templates", validTemplate)).status === 403, "Designer cannot create");
expect((await adminPost(`/api/suite-templates/${id}/publish`, {})).status === 200, "Admin can publish");
```

- [ ] **Step 2: 确认路由不存在**

Run: `npm run verify:http`
Expected: FAIL with 404 for suite template route。

- [ ] **Step 3: 实现路由**

所有写路由使用 `requireRole(["admin"])`，actorId 只取 `req.currentUser.id`；列表默认只向非管理员返回已发布模板。

- [ ] **Step 4: 验证权限和全量回归**

Run: `npm run verify:http && npm run verify`
Expected: admin 写操作通过，其他角色写操作 403，读取结构稳定。

- [ ] **Step 5: 提交**

```bash
git add server/index.js server/routes/suiteTemplates.js server/scripts/verifyHttpApi.js
git commit -m "feat: expose suite template admin api"
```

### Task 4（D4）：管理员模板后台

**Files:**
- Modify: `index.html`
- Modify: `styles.css`
- Create: `suiteTemplateAdmin.js`
- Modify: `server/scripts/verifyGenerationUi.js`

**Interfaces:**
- Consumes: Task 3 template endpoints。
- Produces: `window.FrameSuiteTemplateAdmin.mount(root)`；表单支持规格增删、拖动排序、fixed/per_sku、发布、复制和停用。

- [ ] **Step 1: 写 UI 结构失败测试**

```js
expect(index.includes('id="suiteTemplateAdmin"'), "Admin template root should exist");
expect(adminJs.includes("publishTemplate"), "Admin UI should publish a draft");
expect(adminJs.includes("quantityRule"), "Admin UI should edit dynamic quantities");
```

- [ ] **Step 2: 运行失败测试**

Run: `npm run verify:generation-ui`
Expected: FAIL，缺少模板管理根节点。

- [ ] **Step 3: 实现最小后台**

页面只向 admin 显示；每个规格卡片编辑完整 spec shape；发布前显示版本确认，已发布版本只读并提供“复制为草稿”。

- [ ] **Step 4: 验证 UI**

Run: `npm run verify:generation-ui && npm run verify:http && npm run verify`
Expected: 静态契约通过；浏览器手工演练创建→发布→复制→停用通过。

- [ ] **Step 5: 提交**

```bash
git add index.html styles.css suiteTemplateAdmin.js server/scripts/verifyGenerationUi.js
git commit -m "feat: add suite template admin workspace"
```

### Task 5（D5）：套图计划与动态 SKU 展开

**Files:**
- Create: `server/services/suitePlanService.js`
- Create: `server/routes/suitePlans.js`
- Create: `server/scripts/verifySuitePlans.js`
- Modify: `server/index.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `createSuitePlan({ templateVersionId, taskId, productSnapshot, skus }, actorId)`、`getSuitePlan(id)`。
- Plan item shape: `{ id, planId, specKey, group, sequence, skuId, purpose, requirements, lockedFacts, referenceAssetIds, status:"planned", templateSpecSnapshot }`。

- [ ] **Step 1: 写动态展开失败测试**

```js
const plan = await createSuitePlan({ templateVersionId, taskId, productSnapshot, skus: [red, nude, rose] }, actorId);
expect(plan.items.filter((item) => item.specKey === "sku").length === 3, "per_sku expands once per SKU");
expect(plan.templateVersionId === templateVersionId, "Plan retains template version");
expect(plan.items.every((item) => item.templateSpecSnapshot), "Each item retains its spec snapshot");
```

- [ ] **Step 2: 运行失败测试**

Run: `node server/scripts/verifySuitePlans.js`
Expected: FAIL with module not found。

- [ ] **Step 3: 实现服务和路由**

只接受已发布模板版本；`POST /api/suite-plans` 允许 admin/operator/designer；`GET /api/suite-plans/:id` 返回 plan、items、promptVersions 和关联任务摘要。

- [ ] **Step 4: 验证周里程碑**

Run: `npm run verify:suite-plans && npm run verify:suite-templates && npm run verify`
Expected: 固定和动态规格正确展开；模板修改不影响已创建计划。

- [ ] **Step 5: 提交**

```bash
git add package.json server/index.js server/routes/suitePlans.js server/services/suitePlanService.js server/scripts/verifySuitePlans.js
git commit -m "feat: create dynamic suite plans"
```
