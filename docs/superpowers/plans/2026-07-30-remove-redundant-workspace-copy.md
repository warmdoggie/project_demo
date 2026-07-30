# Remove Redundant Workspace Copy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the three screenshot-marked explanatory/navigation areas without changing the remaining TEMU suite or precision workflows.

**Architecture:** This is a static presentation cleanup. Lock the removals into the existing precision UI verification, delete the exact HTML nodes, then remove only CSS selectors that exclusively styled the deleted precision item strip while retaining the version rail styles.

**Tech Stack:** Static HTML, CSS, Node.js verification scripts.

## Global Constraints

- Keep the TEMU eyebrow and “从产品事实生成可验证的电商套图 Prompt” title.
- Keep the precision “方式 03” badge and “精确需求制作 + AI 辅助” title.
- Remove the entire `#precisionItemStrip`, including the `#precisionAddItem` capability.
- Do not alter suite generation, precision uploads, exact-edit instructions, version history, or saved history.
- Remove DOM and dead CSS directly; do not hide the content with CSS.
- Preserve `.precision-version-rail` styling.

---

### Task 1: Remove the marked copy and precision item strip

**Files:**
- Modify: `server/scripts/verifyPrecisionUi.js`
- Modify: `index.html:220,675,721`
- Modify: `styles.css:8303-8309`

**Interfaces:**
- Consumes: the existing static HTML/CSS contract in `verifyPrecisionUi.js`.
- Produces: pages with the marked explanatory copy and precision item strip absent while the precision version rail remains styled.

- [ ] **Step 1: Write the failing UI assertions**

Add these assertions to `server/scripts/verifyPrecisionUi.js` before its final result output:

```js
expect(
  !html.includes("Prompt 使用中文，图片广告文案使用英文。包装、Logo、色号与标签文字进入不可改写的保真检查。"),
  "TEMU workspace removes the redundant Prompt and fidelity explanation"
);
expect(
  !html.includes("严格执行需求 · 指定素材替换 · 人工审美把关"),
  "Precision workspace removes the redundant subtitle"
);
expect(
  !html.includes('id="precisionItemStrip"') && !html.includes('id="precisionAddItem"'),
  "Precision workspace removes the item strip and add-item capability"
);
expect(!styles.includes(".precision-item-strip"), "Deleted precision item strip leaves no dead CSS");
expect(styles.includes(".precision-version-rail button"), "Precision version rail styling remains available");
```

Update the printed case count from `35` to `40`.

- [ ] **Step 2: Run the focused test and verify RED**

Run: `npm run verify:precision-ui`

Expected: FAIL at `TEMU workspace removes the redundant Prompt and fidelity explanation` because the marked content still exists.

- [ ] **Step 3: Delete the exact HTML nodes**

In `index.html`:

1. Change the TEMU hero content from:

```html
<div><p class="eyebrow">TEMU BEAUTY PROMPT STUDIO</p><h2>从产品事实生成可验证的电商套图 Prompt</h2><p>Prompt 使用中文，图片广告文案使用英文。包装、Logo、色号与标签文字进入不可改写的保真检查。</p></div>
```

to:

```html
<div><p class="eyebrow">TEMU BEAUTY PROMPT STUDIO</p><h2>从产品事实生成可验证的电商套图 Prompt</h2></div>
```

2. Delete this precision subtitle:

```html
<small>严格执行需求 · 指定素材替换 · 人工审美把关</small>
```

3. Delete the complete node:

```html
<div class="precision-item-strip" id="precisionItemStrip"><button type="button" class="active"><b>01</b><span>主图精修</span><small>准备中</small></button><button type="button" id="precisionAddItem"><b>＋</b><span>新增制作项</span></button></div>
```

- [ ] **Step 4: Remove only dead item-strip CSS**

Delete the `.precision-item-strip` declarations from `styles.css`. Replace the shared selector:

```css
.precision-item-strip button,.precision-version-rail button { border:1px solid var(--line); border-radius:12px; background:rgba(255,255,255,.35); color:var(--ink); cursor:pointer; }
```

with:

```css
.precision-version-rail button { border:1px solid var(--line); border-radius:12px; background:rgba(255,255,255,.35); color:var(--ink); cursor:pointer; }
```

Delete the remaining `.precision-item-strip button`, child, and `.active` rules. Do not change any `.precision-version-rail` declaration.

- [ ] **Step 5: Run focused and regression verification**

Run:

```powershell
npm run verify:precision-ui
npm run verify:prompt-optimization-ui
npm run verify:ui-v2
npm run encoding:check
```

Expected: all four commands exit `0`; precision UI reports `40` cases.

- [ ] **Step 6: Inspect and commit the minimal diff**

Run:

```powershell
git diff --check
git diff -- index.html styles.css server/scripts/verifyPrecisionUi.js
```

Expected: only the three marked HTML areas, item-strip CSS, and five regression assertions changed.

Commit:

```powershell
git add -- index.html styles.css server/scripts/verifyPrecisionUi.js
git commit -m "refactor: remove redundant workspace copy"
```

