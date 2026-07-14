# 工作台任务描述收起 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在工作台任务卡片中把长描述收起为三行摘要，并允许用户按需展开全文。

**Architecture:** 任务卡片渲染函数输出描述容器和切换按钮；CSS 负责三行截断；事件委托只切换当前卡片的展开状态。根目录和 liquid-glass 入口保持同一实现。

**Tech Stack:** Vanilla JavaScript、HTML、CSS、Node.js 静态 UI 验证脚本。

## Global Constraints

- 默认最多显示三行，短描述不显示切换按钮。
- 不改变“打开任务”、状态和进度行为。
- 同步 `app.js`/`styles.css` 与 `ui-redesign-liquid-glass` 对应文件。

---

### Task 1: 任务描述折叠交互

**Files:**
- Modify: `app.js`, `styles.css`
- Modify: `ui-redesign-liquid-glass/app.js`, `ui-redesign-liquid-glass/styles.css`
- Test: `server/scripts/verifyGenerationUi.js`

**Interfaces:**
- Consumes: `renderWorkspaceTasks()` 生成的 `.task-row`。
- Produces: `.task-description`, `[data-task-description-toggle]` 与 `.is-expanded` 状态。

- [ ] **Step 1: 写入失败的静态 UI 验证**

在 `verifyGenerationUi.js` 中断言两个 JS 入口包含 `data-task-description-toggle`、`is-expanded` 和 `task-description`，两个 CSS 入口包含三行截断规则。

- [ ] **Step 2: 运行验证并确认失败**

Run: `node server/scripts/verifyGenerationUi.js`

Expected: FAIL，提示缺少任务描述折叠标记。

- [ ] **Step 3: 编写最小实现**

在任务描述 `<p>` 上输出 `task-description` 类；根据文本长度输出切换按钮。用事件委托切换任务卡片 `.is-expanded` 与按钮文案；CSS 使用 `-webkit-line-clamp: 3`，展开时解除截断。

- [ ] **Step 4: 运行 UI 验证**

Run: `node server/scripts/verifyGenerationUi.js`

Expected: PASS，包含新的描述折叠断言。

- [ ] **Step 5: 运行完整回归**

Run: `npm run verify`

Expected: 所有验证项通过。
