# 套图大图预览与保存按钮精简实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 套图结果单击图片直接打开可缩放大图，不再请求保真报告，并移除已经多余的“保存选中图片”按钮及其前端状态代码。

**Architecture:** 复用现有 `showImageLightbox()` 和滚轮缩放，不创建新弹窗。套图点击事件按目标区分：勾选按钮继续负责选择待修改图片，图片本体直接预览；人工复核报告只保留在动态生成的“查看并确认”按钮。删除 TEMU 保存按钮及仅由该按钮使用的前端保存状态，后端版本与报告接口不改。

**Tech Stack:** 原生 HTML、CSS、JavaScript，项目现有 Node.js 字符串契约测试。

## Global Constraints

- 单击套图图片本体必须直接调用现有 `showImageLightbox(url, caption)`。
- Lightbox 保留关闭按钮、点击遮罩关闭和鼠标滚轮 1–3 倍缩放。
- 勾选按钮及多图修改流程保持不变。
- `manual_review_required` 图位的专用“查看并确认”按钮继续调用 `openFidelityReview()`。
- 删除 TEMU 结果区 `temuSaveSelectedSuite` 按钮及只为它服务的前端代码。
- 不修改后端保存、版本选择、保真报告或生成流程。
- 不改动项目中无关的未跟踪文件。

---

### Task 1: 图片点击预览与保存按钮精简

**Files:**
- Modify: `server/scripts/verifyGenerationUi.js`
- Modify: `index.html`
- Modify: `app.js`
- Modify: `styles.css`

**Interfaces:**
- Consumes: 现有 `showImageLightbox(url, caption)`、`hideImageLightbox()`、`applyImageLightboxScale()`。
- Produces: 套图结果阶段的图片本体单击只打开 Lightbox；`.slot-select` 单击继续更新 `selectedSuiteImages`；`.fidelity-review-action` 继续打开报告。
- Removes: `#temuSaveSelectedSuite`、`suiteUi.saveSelection`、`suiteSaved`、`savedSuiteVersionIds`、`selectedUnsavedSuiteArtboards()`、`updateSuiteSaveButton()`、`markSuiteArtboardSaved()` 以及保存按钮点击处理器。

- [ ] **Step 1: 写失败的 UI 契约测试**

在 `server/scripts/verifyGenerationUi.js` 取得套图点击处理器文本：

```js
const suiteClickSection = app.slice(
  app.indexOf('artboard.addEventListener("click"'),
  app.indexOf('artboard.addEventListener("dblclick"')
);
expect(suiteClickSection.includes("showImageLightbox(url, suiteArtboardTitle(artboard))"), "Single-clicking a suite image opens the zoomable lightbox");
expect(!suiteClickSection.includes("openFidelityReview"), "Single-clicking a suite image does not request a fidelity report");
expect(suiteRenderSection.includes("openFidelityReview"), "Manual-review action still opens the fidelity report");
expect(!html.includes('id="temuSaveSelectedSuite"'), "Auto-saved suite results do not expose a redundant save button");
expect(!app.includes('saveSelection: "#temuSaveSelectedSuite"'), "Suite UI config no longer references the removed save button");
expect(!app.includes("function selectedUnsavedSuiteArtboards()"), "Removed suite save state has no orphan helper");
expect(!app.includes('apiRequest("/api/versions/selection"'), "Removed suite save control has no click request");
```

保留并继续断言：

```js
expect(app.includes("imageLightboxScale"), "Image preview keeps zoom state");
expect(app.includes('document.querySelector("#imageLightboxImage")?.addEventListener("wheel"'), "Image preview keeps wheel zoom");
expect(app.includes('event.target.id === "imageLightbox"'), "Image preview keeps backdrop close");
expect(app.includes("selectedSuiteImages"), "Suite repair keeps multi-image selection");
expect(html.includes('id="temuApplySuiteRevision"'), "Suite repair action remains available");
```

- [ ] **Step 2: 运行测试并确认正确失败**

Run: `npm.cmd run verify:generation-ui`

Expected: FAIL，第一处失败说明单击结果图仍包含 `openFidelityReview()`，随后失败说明保存按钮和保存处理器仍存在。

- [ ] **Step 3: 最小修改套图单击事件**

在 `app.js` 的 `.suite-artboard` 单击处理器中保留 Prompt 阶段的图位聚焦逻辑；删除结果阶段调用 `openFidelityReview()` 的分支。非 `.slot-select` 点击统一执行：

```js
const url = artboard.dataset.imageUrl;
if (url) showImageLightbox(url, suiteArtboardTitle(artboard));
return;
```

不修改动态 `.fidelity-review-action` 的独立点击处理器，它仍调用：

```js
window.TemuPromptOptimization?.openFidelityReview?.({
  versionId: version.id,
  slotInstanceId: slot.slotInstanceId
});
```

- [ ] **Step 4: 删除保存按钮及专属状态代码**

从 `index.html` 删除：

```html
<button type="button" class="confirm-button" id="temuSaveSelectedSuite" disabled>保存选中图片</button>
```

从 `app.js` 删除全局 `suiteSaved`、`savedSuiteVersionIds`，删除 `suiteUi.saveSelection`，删除三个保存辅助函数和 `document.querySelector(suiteUi.saveSelection).addEventListener(...)` 整段处理器。删除其他函数中只调用 `updateSuiteSaveButton()` 或重置保存状态的语句；保留 `resetSuiteSelection()`、`selectedSuiteImages`、修改按钮状态更新和 `/api/revision-batches` 流程。

从 `clearGeneratedPreview()` 删除只服务于旧保存标记的 `.saved-generated-badge`、`saved-generated-preview` 和 `dataset.saved` 清理。同步删除 `styles.css` 中 `.saved-generated-badge` 与 `.suite-artboard.saved-generated-preview` 规则。

- [ ] **Step 5: 运行专项测试并确认通过**

Run: `npm.cmd run verify:generation-ui`

Expected: PASS；输出中的 case 数按新增断言更新，且无 JavaScript 语法错误。

Run: `npm.cmd run verify:prompt-optimization-ui`

Expected: PASS；人工复核工作区与多图修改入口仍存在。

- [ ] **Step 6: 运行完整验证**

```powershell
$env:STORAGE_DRIVER='postgres'
$env:DATABASE_URL='postgresql://frame:frame_dev_password@127.0.0.1:5432/frame'
npm.cmd run verify
```

Expected: PASS。不得运行真实 Provider 冒烟测试。

- [ ] **Step 7: 提交实现**

```powershell
git add app.js index.html styles.css server/scripts/verifyGenerationUi.js
git commit -m "fix: open suite images in lightbox"
```

---

## 最终自审清单

- [ ] 图片本体单击与报告入口已分离。
- [ ] 缩放和关闭操作仍使用现有 Lightbox。
- [ ] 勾选、多图修改和人工复核入口没有删除。
- [ ] 保存按钮及其专属状态、样式和请求处理器全部移除。
- [ ] 后端保存、版本与保真代码没有改动。
