# Task 1: Lock the Current Baseline and Create the Tutorial Skeleton

**Files:**
- Create: `PROJECT_BEGINNER_TUTORIAL.md`
- Reference: `package.json`, `server/index.js`, `index.html`, `app.js`

**Goal:** Create a learner-facing Markdown skeleton for the FRAME tutorial and record the current code/test baseline without changing business code.

## Requirements

1. Before writing, inspect current anchors with:

```powershell
git status --short
rg -n '"(dev|verify|verify:phase3|verify:phase4|verify:http|verify:async-generation)"' package.json
rg -n 'app\.use|app\.get|generationJobRoutes|revisionBatchRoutes|express\.static' server/index.js
rg -n 'generateSingle|approveSuite|data-view="suite"|data-view="single"' index.html
rg -n 'apiRequest|createBackendTask|createBackendAssets|createBackendGeneration|enqueue|poll|generation-jobs' app.js
```

Record current names; do not force source to match an older description.

2. Run the no-cost baseline:

```powershell
npm run verify
```

Record exact pass/fail status and failing script names. Never run `npm run smoke:provider-live`.

3. Create `PROJECT_BEGINNER_TUTORIAL.md` with this exact section skeleton:

```markdown
# FRAME 项目代码阅读与调试入门

## 这份教程适合谁
## 学完后你能做到什么
## 学习前的安全约定
## 第 0 章：先建立项目开发思维
## 第 1 章：建立 FRAME 的运行地图
## 第 2 章：启动项目与认识调试工具
## 第 3 章：从一次点击读懂前端 JavaScript
## 第 4 章：追踪 HTTP 请求进入 Express
## 第 5 章：理解 FRAME 的数据与 SQLite
## 第 6 章：追踪完整的图片生成链路
## 第 7 章：建立系统化调试方法
## 第 8 章：排查项目的真实验证结果
## 第 9 章：完成第一个安全小改动
## 附录 A：C++ / Python / JavaScript 对照表
## 附录 B：FRAME 调试速查表
## 附录 C：常用代码搜索锚点
```

Add a baseline note with current date, branch name, and a warning that code may evolve.

4. Verify headings:

```powershell
$headings = Select-String -Path PROJECT_BEGINNER_TUTORIAL.md -Pattern '^## '
$headings.Count
```

Expected: `16`.

## Constraints

- Chinese, beginner-friendly, no generic Web course.
- Use `mock` Provider and no paid AI calls.
- Do not modify existing business files.
- Do not include secrets or prescribe destructive Git commands.

## Report contract

Write your full report to `.superpowers/sdd/task-1-report.md`; return only `DONE`, commit hash, one-line test summary, and concerns. Commit the skeleton as `docs: scaffold FRAME beginner tutorial`.
