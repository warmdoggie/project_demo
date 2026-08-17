# 保存历史页码分页 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让“保存历史”通过服务端页码分页访问全部可见图片，并保证筛选、勾选和全量采纳统计的口径正确。

**Architecture:** 后端新增兼容现有数组调用的 `listHistoryPage(filters, actor)`，统一在完整可读历史上先过滤、再排序和分页；路由返回 `items` 与 `pagination`。浏览器新增独立 `historyPagination.js` 负责页码归一化和页码窗口，`app.js` 负责携带筛选参数、渲染导航并在翻页时清空选择。

**Tech Stack:** Node.js 22+、Express 5、原生浏览器 JavaScript、HTML/CSS、项目现有脚本式 Node 验证器。

## Global Constraints

- 历史列表固定每页 50 张，按 `createdAt` 从新到旧排序。
- 制作方式和采纳状态必须在完整可见历史集合上过滤后再分页。
- 翻页或切换筛选时清空勾选；切换筛选回到第 1 页。
- 不修改生成图片、已采纳图片和采纳率的全量统计口径。
- 不恢复 `deleted`、`isSaved=false` 或 `sourceType=external` 的历史版本。
- 只修改分页所需代码；保留当前工作区中与本任务无关的未提交改动。

---

### Task 1: 服务端历史过滤与分页契约

**Files:**
- Create: `server/scripts/verifyHistoryPagination.js`
- Modify: `server/services/historyService.js:10-114`
- Modify: `server/routes/history.js:24-29`
- Modify: `package.json`

**Interfaces:**
- Consumes: `listHistory(filters, actor)` 的现有数组接口和 `selectionCountOf(version)`。
- Produces: `listHistoryPage(filters, actor) -> Promise<{items, pagination}>`，其中 `pagination` 为 `{page, pageSize, totalItems, totalPages}`。

- [ ] **Step 1: 写服务端失败测试**

创建 `server/scripts/verifyHistoryPagination.js`。使用 `workspaceIsolationTestHarness` 注入 126 条属于 `user_a` 的已保存版本、若干其他用户/已删除/未保存记录，并断言：

```js
const first = await historyService.listHistoryPage({ page: 1, pageSize: 50 }, actorFixtures.userA);
const second = await historyService.listHistoryPage({ page: 2, pageSize: 50 }, actorFixtures.userA);
const third = await historyService.listHistoryPage({ page: 3, pageSize: 50 }, actorFixtures.userA);

assert.deepEqual([first.items.length, second.items.length, third.items.length], [50, 50, 26]);
assert.deepEqual(first.pagination, { page: 1, pageSize: 50, totalItems: 126, totalPages: 3 });
assert.equal(new Set([...first.items, ...second.items, ...third.items].map((item) => item.versionId)).size, 126);
assert.equal(first.items[0].createdAt > third.items.at(-1).createdAt, true);
```

在同一测试中加入 `workflowType` 与 `adoption=adopted|unadopted` 的过滤前分页断言、非法页码回到第 1 页、页码 99 回到末页、空结果元数据以及 `user_b`/管理员读取范围断言。另读取 `server/routes/history.js`，断言集合路由调用 `listHistoryPage` 并返回 `pagination`。

- [ ] **Step 2: 运行测试并确认 RED**

Run: `node server/scripts/verifyHistoryPagination.js`

Expected: FAIL，错误明确指出 `historyService.listHistoryPage is not a function`。

- [ ] **Step 3: 实现最小服务端分页**

在 `historyService.js` 中增加严格的页码和采纳筛选归一化：

```js
function normalizePage(value) {
  const page = Number(value);
  return Number.isInteger(page) && page > 0 ? page : 1;
}

function normalizeAdoption(value) {
  return value === "adopted" || value === "unadopted" ? value : "all";
}
```

提取 `filteredHistory(filters, actor)`，保持权限、保存状态、现有字段构造和倒序排序不变，并在其中增加：

```js
.filter((item) => adoption === "all"
  || (item.adoptionEligible === true
    && (adoption === "adopted" ? item.hasEverBeenAdopted : !item.hasEverBeenAdopted)))
```

新增分页函数：

```js
async function listHistoryPage(filters = {}, actorInput) {
  const items = await filteredHistory(filters, actorInput);
  const pageSize = normalizeLimit(filters.pageSize ?? filters.limit);
  const totalItems = items.length;
  const totalPages = totalItems ? Math.ceil(totalItems / pageSize) : 0;
  const page = totalPages ? Math.min(normalizePage(filters.page), totalPages) : 1;
  const start = (page - 1) * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    pagination: { page, pageSize, totalItems, totalPages }
  };
}
```

让现有 `listHistory(filters, actor)` 返回 `(await listHistoryPage({...filters, pageSize: filters.limit}, actor)).items`，从而保持已有服务调用兼容。集合路由改为调用 `listHistoryPage(req.query, req.currentUser)` 并执行 `sendSuccess(res, result)`。

- [ ] **Step 4: 注册并运行服务端验证**

在 `package.json` 注册：

```json
"verify:history-pagination": "node server/scripts/verifyHistoryPagination.js"
```

并把它加入总 `verify` 中现有 history 验证组。

Run: `npm.cmd run verify:history-pagination`

Expected: PASS，输出 126 条三页、过滤、边界和权限用例全部通过。

- [ ] **Step 5: 运行相邻服务回归**

Run: `npm.cmd run verify:history-adoption-read-model && npm.cmd run verify:history-download-route && npm.cmd run verify:workspace-reads && npm.cmd run verify:sku-image-http`

Expected: 全部 exit 0，证明数组兼容接口、下载路由、权限与 SKU 历史未回归。

---

### Task 2: 可测试的浏览器页码状态

**Files:**
- Create: `historyPagination.js`
- Create: `server/scripts/verifyHistoryPaginationUi.js`
- Modify: `historySelection.js:8-33`
- Modify: `server/scripts/verifyHistorySelection.js`
- Modify: `server/index.js`
- Modify: `index.html:1448-1454`
- Modify: `package.json`

**Interfaces:**
- Consumes: 后端 `pagination` 元数据。
- Produces: `window.HistoryPagination.normalize(meta)` 与 `window.HistoryPagination.pageTokens(page, totalPages)`；`HistorySelection.createState().clear()`。

- [ ] **Step 1: 写页码与清空选择失败测试**

创建 `verifyHistoryPaginationUi.js`，直接 `require("../../historyPagination")` 并断言：

```js
assert.deepEqual(pagination.normalize({ page: 3, pageSize: 50, totalItems: 126, totalPages: 3 }), {
  page: 3, pageSize: 50, totalItems: 126, totalPages: 3
});
assert.deepEqual(pagination.pageTokens(1, 10), [1, 2, 3, "ellipsis", 10]);
assert.deepEqual(pagination.pageTokens(5, 10), [1, "ellipsis", 4, 5, 6, "ellipsis", 10]);
assert.deepEqual(pagination.pageTokens(10, 10), [1, "ellipsis", 8, 9, 10]);
```

修改 `verifyHistorySelection.js`：选中两个 ID，调用 `state.clear()`，断言 `snapshot()` 为空。测试还读取 `index.html` 与 `server/index.js`，断言新脚本在 `historySelection.js` 之前加载且由服务端暴露。

- [ ] **Step 2: 运行测试并确认 RED**

Run: `node server/scripts/verifyHistoryPaginationUi.js && npm.cmd run verify:history-selection`

Expected: 第一条命令因模块不存在失败；创建空模块后应因 `pageTokens` 缺失失败。第二条命令因 `state.clear is not a function` 失败。

- [ ] **Step 3: 实现最小浏览器辅助模块**

用现有 UMD 暴露模式创建 `historyPagination.js`，只实现元数据数字归一化和首尾/当前页附近的页码 token；不操作 DOM。给 `historySelection.createState()` 增加：

```js
clear() {
  selectedIds.clear();
}
```

在 `server/index.js` 暴露 `/historyPagination.js`，并在 `index.html` 中于 `historySelection.js` 之前加载它。

- [ ] **Step 4: 注册并运行辅助模块验证**

在 `package.json` 注册：

```json
"verify:history-pagination-ui": "node server/scripts/verifyHistoryPaginationUi.js"
```

Run: `npm.cmd run verify:history-pagination-ui && npm.cmd run verify:history-selection`

Expected: 两项全部 PASS。

---

### Task 3: 历史页页码请求与渲染

**Files:**
- Modify: `index.html:852-870`
- Modify: `app.js:3940-3972, 4508-4640`
- Modify: `styles.css:4445-4669, 10368-10460`
- Modify: `server/scripts/verifyHistoryPaginationUi.js`
- Modify: `server/scripts/verifyHistoryBatchAdoptionUi.js`
- Modify: `server/scripts/verifyHistoryUi.js`

**Interfaces:**
- Consumes: `GET /api/history?page=N&pageSize=50&workflowType=...&adoption=...` 返回的 `{items, pagination}`。
- Produces: `#historyPagination` 页码导航与翻页/筛选交互。

- [ ] **Step 1: 扩展前端失败测试**

在 `verifyHistoryPaginationUi.js` 中读取 HTML、CSS 和 `app.js`，断言：

```js
assert.match(html, /id="historyPagination"[^>]*aria-label="保存历史分页"/);
assert.match(app, /params\.set\("page", String\(historyPage\)\)/);
assert.match(app, /params\.set\("pageSize", "50"\)/);
assert.match(app, /params\.set\("workflowType", currentHistoryFilter\)/);
assert.match(app, /params\.set\("adoption", currentHistoryAdoptionFilter\)/);
assert.match(app, /aria-current="page"/);
assert.match(app, /historySelectionState\.clear\(\)/);
assert.match(styles, /\.history-pagination\s*\{/);
```

再限定筛选点击处理器调用 `renderHistory({ page: 1 })`，且 `renderHistoryRecords` 的后端路径不再调用 `HistorySelection.filterRecords`。更新既有批量采纳 UI 测试，使成功采纳仍调用当前页刷新。

- [ ] **Step 2: 运行测试并确认 RED**

Run: `npm.cmd run verify:history-pagination-ui`

Expected: FAIL，首先指出缺少 `historyPagination` 容器。

- [ ] **Step 3: 添加分页 DOM 与样式**

在历史网格与空状态之后添加：

```html
<nav class="history-pagination" id="historyPagination" aria-label="保存历史分页" hidden></nav>
```

样式覆盖按钮布局、当前页、禁用态、省略号、总记录数和移动端换行；日间主题沿用现有按钮色彩变量，不新增主题系统。

- [ ] **Step 4: 实现服务端分页请求和渲染状态**

在 `app.js` 增加 `historyPage = 1`、`historyPagination` 和 `historyPageLoading`。`loadBackendHistoryRecords` 使用 `URLSearchParams` 携带页码、固定 50、非 `all` 的制作方式和采纳状态，并返回：

```js
return {
  records: (payload.data?.items || []).map(backendHistoryItemToRecord),
  pagination: window.HistoryPagination.normalize(payload.data?.pagination)
};
```

新增 `renderHistoryPagination(meta)`，渲染上一页、`pageTokens`、下一页和 `共 ${meta.totalItems} 张`。当前页按钮设置 `aria-current="page"`；总页数小于等于 1 时隐藏导航。

`renderHistory({ page = historyPage } = {})` 只在响应仍属于当前代际和身份时提交 `historyPage`、`historyPagination` 与记录。后端记录直接渲染；只有本地缓存回退继续调用 `HistorySelection.filterRecords`。翻页失败时保留现有网格并写入 `historyDownloadFeedback`，初次失败仍允许本地缓存回退。

- [ ] **Step 5: 实现交互与选择清理**

给 `#historyPagination` 使用事件委托处理 `data-history-page`。翻页和两个筛选处理器都先执行：

```js
historySelectionState.clear();
setHistoryDownloadFeedback("");
updateHistorySelectionControls();
```

页码点击调用 `renderHistory({ page: targetPage })`；筛选点击设置新筛选值后调用 `renderHistory({ page: 1 })`。请求期间禁用分页按钮。删除与成功采纳继续调用无参数 `renderHistory()`，由后端在末页收缩时返回归一化页码。

- [ ] **Step 6: 运行前端聚焦验证**

Run: `npm.cmd run verify:history-pagination-ui && npm.cmd run verify:history-ui && npm.cmd run verify:history-batch-adoption-ui && npm.cmd run verify:generation-adoption-metrics-ui`

Expected: 全部 exit 0，分页、下载、批量采纳和统计展示验证通过。

---

### Task 4: 风险匹配回归与实际数据验收

**Files:**
- None; this task only runs verification and inspects the resulting diff.

**Interfaces:**
- Consumes: 前三项任务的最终实现。
- Produces: 可复核的自动化与本地数据验收证据。

- [ ] **Step 1: 运行完整相关验证组**

Run: `npm.cmd run verify:history-pagination && npm.cmd run verify:history-pagination-ui && npm.cmd run verify:history-selection && npm.cmd run verify:history-adoption-read-model && npm.cmd run verify:history-batch-adoption-ui && npm.cmd run verify:history-download && npm.cmd run verify:history-download-route && npm.cmd run verify:history-ui && npm.cmd run verify:generation-adoption-metrics && npm.cmd run verify:generation-adoption-metrics-ui && npm.cmd run verify:workspace-reads && npm.cmd run encoding:check`

Expected: 全部 exit 0，无未处理异常或编码错误。

- [ ] **Step 2: 用当前 PostgreSQL 数据验证分页契约**

加载 `.env` 但不输出连接串，通过服务函数请求本地管理员的第 1、2、3 页：

```js
const pages = await Promise.all([1, 2, 3].map((page) => historyService.listHistoryPage(
  { page, pageSize: 50 },
  { id: "local-user", role: "admin" }
)));
```

Expected: 当前数据返回 50、50、26 条；三页 ID 去重后为 126；第 3 页包含 2026 年 7 月旧记录。

- [ ] **Step 3: 检查变更范围**

Run: `git diff --check && git status --short && git diff -- server/services/historyService.js server/routes/history.js historyPagination.js historySelection.js app.js index.html styles.css server/scripts/verifyHistoryPagination.js server/scripts/verifyHistoryPaginationUi.js server/scripts/verifyHistorySelection.js server/scripts/verifyHistoryBatchAdoptionUi.js server/scripts/verifyHistoryUi.js package.json`

Expected: 无空白错误；每个变更行都能追溯到分页、筛选、选择清理或相应测试，不包含工作区原有无关改动。

- [ ] **Step 4: 提交实现**

只暂存本计划涉及的文件，确认 staged diff 后提交：

```bash
git add package.json app.js historyPagination.js historySelection.js index.html styles.css server/routes/history.js server/services/historyService.js server/index.js server/scripts/verifyHistoryPagination.js server/scripts/verifyHistoryPaginationUi.js server/scripts/verifyHistorySelection.js server/scripts/verifyHistoryBatchAdoptionUi.js server/scripts/verifyHistoryUi.js
git diff --cached --check
git commit -m "fix: paginate complete generation history"
```
