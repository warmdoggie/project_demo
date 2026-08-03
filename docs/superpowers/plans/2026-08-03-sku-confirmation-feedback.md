# AI SKU 图资料确认反馈 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 AI SKU 图页面明确展示资料未确认、已确认和确认后被修改三种状态，并让生成按钮的可用性一眼可辨。

**Architecture:** 保留现有 `factsConfirmed` 业务开关，在 SKU controller 中增加 `factsChangedAfterConfirmation` 展示状态。默认渲染器根据这两个状态派生提示文案、状态样式和生成按钮文字；CSS 只为 SKU 确认提示及生成按钮禁用态增加作用域样式。

**Tech Stack:** 原生 JavaScript、HTML、CSS、Node.js 断言式验证脚本。

## Global Constraints

- 不修改后端路由、Prompt、生成任务、候选选择或保存历史逻辑。
- 未确认时生成按钮文字为“请先确认资料”，并显示灰色禁用态。
- 已确认时显示绿色“资料已确认，可以生成”，生成按钮文字为“生成 SKU 图”。
- 已确认后修改任一资料时显示“资料已变更，请重新确认”，并重新禁用生成按钮。
- 上传或重新分析商品图时清除旧确认状态。

---

### Task 1: 增强 SKU 资料确认反馈

**Files:**
- Modify: `server/scripts/verifySkuImageUi.js:650-765`
- Modify: `skuImageWorkspace.js:16-72,345-402`
- Modify: `styles.css:9060-9160`

**Interfaces:**
- Consumes: `createController(options)`, `controller.setField(key, value)`, `controller.confirmFacts()`, `controller.getState()`。
- Produces: controller 快照字段 `factsChangedAfterConfirmation: boolean`；DOM 状态属性 `#skuImageInputStatus[data-confirmation-state]`，值为 `unconfirmed`、`confirmed` 或 `changed`。

- [ ] **Step 1: 写失败的 controller 状态测试**

在 `verifySkuImageUi.js` 的主流程中，对确认前、确认后和确认后修改增加断言：

```js
assert.equal(controller.getState().factsChangedAfterConfirmation, false);
controller.confirmFacts();
assert.equal(controller.getState().factsConfirmed, true);
assert.equal(controller.getState().factsChangedAfterConfirmation, false);
controller.setField("colorDescription", "changed after confirmation");
assert.equal(controller.getState().factsConfirmed, false);
assert.equal(controller.getState().factsChangedAfterConfirmation, true);
```

- [ ] **Step 2: 写失败的 UI 合同测试**

在静态 UI 合同区增加这些断言：

```js
assert.ok(workspaceSource.includes('generate.textContent = state.factsConfirmed ? "生成 SKU 图" : "请先确认资料"'));
assert.ok(workspaceSource.includes('status.dataset.confirmationState = confirmationState'));
assert.ok(styles.includes('#skuImageGenerate:disabled'));
assert.ok(styles.includes('[data-confirmation-state="confirmed"]'));
assert.ok(styles.includes('[data-confirmation-state="changed"]'));
```

- [ ] **Step 3: 运行测试并确认 RED**

Run: `npm.cmd run verify:sku-image-ui`

Expected: FAIL，首先报告 `factsChangedAfterConfirmation` 为 `undefined`，证明当前实现没有区分“从未确认”和“确认后修改”。

- [ ] **Step 4: 实现最小 controller 状态变化**

在初始 state 中增加：

```js
factsChangedAfterConfirmation: false,
```

`setFiles()` 和 `prepare()` 清除该字段；`confirmFacts()` 将其设为 `false`；`setField()` 仅在修改前已经确认时将其设为 `true`：

```js
function setField(key, value) {
  update({
    facts: { ...state.facts, [key]: String(value || "").trim() },
    factsChangedAfterConfirmation: state.factsConfirmed || state.factsChangedAfterConfirmation,
    factsConfirmed: false
  });
}
```

- [ ] **Step 5: 实现最小渲染反馈**

在 `defaultRender()` 中派生状态并更新现有状态区域，不增加新接口：

```js
const confirmationState = state.factsConfirmed
  ? "confirmed"
  : state.factsChangedAfterConfirmation ? "changed" : "unconfirmed";
const status = byId("skuImageInputStatus");
if (status) status.dataset.confirmationState = confirmationState;
if (generate) {
  generate.disabled = !state.taskId || !state.assets.length || !state.factsConfirmed || ["generating", "saving"].includes(state.phase);
  generate.textContent = state.factsConfirmed ? "生成 SKU 图" : "请先确认资料";
}
```

确认状态文案优先级：上传/生成错误与进行中消息优先；空闲时已确认显示“资料已确认，可以生成”，已修改显示“资料已变更，请重新确认”，未确认且已有任务显示“请确认颜色与质地资料”。

- [ ] **Step 6: 增加作用域样式**

在 SKU 样式区增加：

```css
#skuImageGenerate:disabled {
  color: #778097;
  background: #dfe4ef;
  box-shadow: none;
  cursor: not-allowed;
  opacity: 1;
  transform: none;
}

#skuImageInputStatus[data-confirmation-state="confirmed"] { color: #277957; }
#skuImageInputStatus[data-confirmation-state="changed"] { color: #a15c18; }
```

- [ ] **Step 7: 运行定向验证并确认 GREEN**

Run: `npm.cmd run verify:sku-image-ui`

Expected: PASS，原有 111 项加新增确认反馈断言全部通过。

- [ ] **Step 8: 在本地页面验证三态交互**

启动本地服务后依次验证：上传分析后生成按钮灰色且提示先确认；确认后提示变绿且按钮可点击；修改颜色描述后提示重新确认且按钮再次变灰。

- [ ] **Step 9: 运行完整验证**

Run: `npm.cmd run verify`

Expected: exit 0，SKU、历史、生成、精修和 fidelity 验证全部通过。

- [ ] **Step 10: 提交实现**

```bash
git add server/scripts/verifySkuImageUi.js skuImageWorkspace.js styles.css
git commit -m "fix: clarify SKU confirmation state"
```
