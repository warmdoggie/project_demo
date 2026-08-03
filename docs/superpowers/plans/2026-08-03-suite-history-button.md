# 套图结果页“查看历史”按钮 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在“最终套图”面板右下角增加一个仅在至少一张图片成功生成后显示的“查看历史 →”按钮，并跳转到现有“保存历史”页面。

**Architecture:** 在现有套图结果面板中静态放置默认隐藏的按钮，复用全局 `data-view-target="history"` 导航。`renderSuiteJob(detail)` 是套图生成、轮询更新和重新打开任务的统一渲染入口，因此由它通过 `GenerationLifecycle.hasGeneratedVersion()` 根据是否存在未删除的生成版本同步显示状态。

**Tech Stack:** 原生 HTML、CSS、JavaScript；Node.js 项目验证脚本。

## Global Constraints

- 按钮初始隐藏且不占用布局空间。
- 当前套图未删除的成功版本数至少为 1 时显示；版本数为 0 或仅剩已删除版本时隐藏。
- 按钮文案固定为“查看历史 →”，目标页面固定为 `history`。
- 复用现有导航和历史选择/保存逻辑，不增加新路由、新依赖或新模块。
- 仅修改与本功能直接相关的行。

---

### Task 1: 增加套图历史入口并同步生成状态

**Files:**
- Modify: `server/scripts/verifyGenerationUi.js`
- Modify: `generationLifecycle.js`
- Modify: `index.html`（`#suiteArtboards` 之后）
- Modify: `app.js`（`renderSuiteJob(detail)`）
- Modify: `styles.css`（`.temu-suite-results` 区域）

**Interfaces:**
- Consumes: `renderSuiteJob(detail)` 的 `detail.versions: Array`；现有 `[data-view-target]` 点击处理器。
- Produces: `GenerationLifecycle.hasGeneratedVersion(versions): boolean`；`#temuViewHistory` 静态按钮；`.temu-suite-history-actions` 右对齐操作区。

- [ ] **Step 1: 写入失败验证**

在 `server/scripts/verifyGenerationUi.js` 的统一套图工作区断言附近加入：

```js
expect(
  /id="temuViewHistory"[^>]*data-view-target="history"[^>]*\bhidden\b/.test(html),
  "Suite history shortcut starts hidden and targets saved history"
);
expect(
  suiteRenderSection.includes("GenerationLifecycle.hasGeneratedVersion(detail.versions)"),
  "Suite history shortcut appears after the first generated version"
);
expect(styles.includes(".temu-suite-history-actions"), "Suite history shortcut has a dedicated result-panel layout");
expect(!lifecycle.hasGeneratedVersion([]), "An empty suite has no generated image history");
expect(!lifecycle.hasGeneratedVersion([{ status: "deleted" }]), "Deleted suite versions do not expose image history");
expect(lifecycle.hasGeneratedVersion([{ status: "generated" }]), "A generated suite version exposes image history");
```

把脚本末尾的用例数量从 `78` 更新为 `84`。

- [ ] **Step 2: 运行验证并确认按预期失败**

Run: `npm run verify:generation-ui`

Expected: FAIL，首个新增断言报告 `Suite history shortcut starts hidden and targets saved history`，原因是按钮尚不存在。

- [ ] **Step 3: 添加最小页面结构**

在 `index.html` 的 `#suiteArtboards` 之后、`.temu-suite-results` 结束标签之前加入：

```html
<div class="temu-suite-history-actions" hidden>
  <button type="button" class="secondary-button" id="temuViewHistory" data-view-target="history" hidden>查看历史 →</button>
</div>
```

操作区和按钮都默认隐藏，避免父容器样式在不同浏览器中覆盖按钮的隐藏状态。

- [ ] **Step 4: 同步成功结果状态**

在 `generationLifecycle.js` 中增加并导出：

```js
function hasGeneratedVersion(versions = []) {
  return versions.some((version) => version.status !== "deleted");
}
```

在 `app.js` 的 `renderSuiteJob(detail)` 开头、读取任务槽位之前加入：

```js
const historyShortcutHidden = !GenerationLifecycle.hasGeneratedVersion(detail.versions);
document.querySelector(".temu-suite-history-actions").hidden = historyShortcutHidden;
document.querySelector("#temuViewHistory").hidden = historyShortcutHidden;
```

- [ ] **Step 5: 添加右下角布局**

在 `styles.css` 的 `.temu-suite-results` 规则附近加入：

```css
.temu-suite-history-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 14px;
}

.temu-suite-history-actions[hidden] {
  display: none;
}
```

- [ ] **Step 6: 运行定向验证**

Run: `npm run verify:generation-ui && npm run verify:history-ui && npm run encoding:check`

Expected: 三个命令全部退出码为 0；生成页输出 `"ok": true, "cases": 84`。

- [ ] **Step 7: 运行完整验证**

Run: `npm run verify`

Expected: 退出码为 0，所有项目验证脚本通过。

- [ ] **Step 8: 检查改动并提交**

Run: `git diff --check && git status --short`

Expected: `git diff --check` 无输出；状态只包含 `index.html`、`app.js`、`generationLifecycle.js`、`styles.css`、`server/scripts/verifyGenerationUi.js` 和本计划文档。

```bash
git add index.html app.js generationLifecycle.js styles.css server/scripts/verifyGenerationUi.js docs/superpowers/plans/2026-08-03-suite-history-button.md
git commit -m "feat: add suite history shortcut"
```
