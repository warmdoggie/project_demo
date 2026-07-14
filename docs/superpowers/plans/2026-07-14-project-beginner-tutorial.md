# FRAME Project Beginner Tutorial Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Create a project-specific, hands-on Chinese tutorial that teaches a C++/Python algorithm learner to read and debug the current FRAME codebase.

**Architecture:** Produce one root-level tutorial, `PROJECT_BEGINNER_TUTORIAL.md`, organized around a real browser-to-backend generation flow instead of a generic JavaScript syllabus. Build the tutorial in independently reviewable chapter groups, verify every code anchor and command against the current working tree, and use the repository's real verification behavior as the advanced debugging lab.

**Tech Stack:** Markdown, HTML, browser DevTools, vanilla JavaScript, Node.js, Express, SQLite, PowerShell, Git.

## Global Constraints

- The reader knows C++ and Python basics and has solved LeetCode problems, but has almost no JavaScript or web-development experience.
- Each chapter should take approximately 30–60 minutes.
- Default all exercises to the `mock` Provider; never require a real API key or paid AI call.
- Do not modify existing business code while authoring the tutorial.
- Explain only the JavaScript, HTTP, Express, SQLite, session, and debugging concepts needed by FRAME.
- Use stable search anchors such as function names, element IDs, route strings, and script names; use line numbers only as secondary hints.
- Clearly label any currently failing verification as an observed repository state, not as learner error.
- Do not prescribe destructive Git commands.
- Every chapter must include a goal, exact files/anchors, observable steps, a small exercise, troubleshooting hints, and a completion check.

---

## File Structure

- Create: `PROJECT_BEGINNER_TUTORIAL.md` — the complete learner-facing tutorial and all exercises.
- Reference only: `index.html`, `app.js`, `uploadFileCollection.js` — current browser UI and behavior.
- Reference only: `server/index.js`, `server/routes/`, `server/services/`, `server/repositories/`, `server/providers/` — backend request flow and boundaries.
- Reference only: `server/scripts/` and `package.json` — reproducible verification and debugging labs.
- Reference only: `ARCHITECTURE.md`, `README.md`, and `docs/superpowers/specs/2026-07-14-project-beginner-tutorial-design.md` — factual and scope checks.

## Task 1: Lock the Current Baseline and Create the Tutorial Skeleton

**Files:**
- Create: `PROJECT_BEGINNER_TUTORIAL.md`
- Reference: `package.json`
- Reference: `server/index.js`
- Reference: `index.html`
- Reference: `app.js`

**Interfaces:**
- Consumes: the current working tree and the approved tutorial design.
- Produces: a tutorial skeleton whose headings are the stable interface for all later tasks.

- [ ] **Step 1: Capture the current code anchors without changing files**

Run:

```powershell
git status --short
rg -n '"(dev|verify|verify:phase3|verify:phase4|verify:http|verify:async-generation)"' package.json
rg -n 'app\.use|app\.get|generationJobRoutes|revisionBatchRoutes|express\.static' server/index.js
rg -n 'generateSingle|approveSuite|data-view="suite"|data-view="single"' index.html
rg -n 'apiRequest|createBackendTask|createBackendAssets|createBackendGeneration|enqueue|poll|generation-jobs' app.js
```

Expected: each command prints current anchors or reveals an anchor that has changed. Record changed names in the tutorial; do not force the source code to match an older description.

- [ ] **Step 2: Run the no-cost verification baseline**

Run:

```powershell
npm run verify
```

Expected: record the exact pass/fail state and failing script names observed at authoring time. Do not run `npm run smoke:provider-live`.

- [ ] **Step 3: Create the complete heading skeleton**

Create `PROJECT_BEGINNER_TUTORIAL.md` with these exact top-level sections:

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

Under the title, add a baseline note with the current date, branch name, and a warning that code may evolve after the tutorial is written.

- [ ] **Step 4: Verify the skeleton**

Run:

```powershell
$headings = Select-String -Path PROJECT_BEGINNER_TUTORIAL.md -Pattern '^## '
$headings.Count
```

Expected: `16`.

- [ ] **Step 5: Commit the skeleton**

```powershell
git add PROJECT_BEGINNER_TUTORIAL.md
git commit -m "docs: scaffold FRAME beginner tutorial"
```

## Task 2: Write the Mental Model, Architecture Map, and Tool Setup

**Files:**
- Modify: `PROJECT_BEGINNER_TUTORIAL.md` sections before Chapter 3
- Reference: `README.md`
- Reference: `ARCHITECTURE.md`
- Reference: `server/index.js`

**Interfaces:**
- Consumes: Task 1's exact headings.
- Produces: the vocabulary and runtime map used by every later chapter.

- [ ] **Step 1: Write reader orientation and safety rules**

Include these explicit ideas:

```text
LeetCode: one process, known input, one main computation, direct output.
FRAME: browser and Node.js are separate processes connected by HTTP; data can persist in SQLite; external Providers can fail independently.
```

Define “frontend”, “backend”, “request”, “response”, “route”, “service”, “repository”, “Provider”, “state”, and “log” in one or two beginner-friendly sentences each. State that exercises use mock generation and never expose `.env` contents.

- [ ] **Step 2: Write Chapter 0 with a debugging thought experiment**

Use “点击按钮后页面没变化” to show that at least five causes are possible: click handler not running, browser exception, request not sent, backend error, or response not rendered. End with an exercise asking the learner to classify three symptoms by likely layer.

- [ ] **Step 3: Write Chapter 1 with two maps**

Include this file-responsibility map:

```text
index.html / styles.css       页面结构与外观
app.js                       页面行为与 API 调用
server/index.js              后端启动、全局中间件、路由挂载
server/routes/               HTTP 入口
server/services/             业务规则
server/repositories/         SQLite / JSON 存取边界
server/providers/            图片生成供应商适配
server/scripts/              自动验证与调试样例
```

Also include the process map `浏览器 → HTTP → Express → service → repository/provider → response → 浏览器` and an exercise that asks where to look for a login failure, database write failure, and Provider failure.

- [ ] **Step 4: Write Chapter 2 setup instructions**

Give exact PowerShell commands:

```powershell
npm run dev
```

Then instruct the learner to open `http://localhost:3000/`, press `F12`, and locate Elements, Console, Sources, and Network. Explain what each panel answers. Include a health check using the browser address bar or:

```powershell
Invoke-RestMethod -Uri http://localhost:3000/api/health
```

Explain expected success, port-conflict symptoms, and how to stop the server with `Ctrl+C`.

- [ ] **Step 5: Validate the early chapters**

Run:

```powershell
rg -n 'LeetCode|浏览器.*HTTP.*Express|npm run dev|localhost:3000/api/health|Console|Network|Sources' PROJECT_BEGINNER_TUTORIAL.md
```

Expected: every required concept appears at least once and all three DevTools panels are explained.

- [ ] **Step 6: Commit Chapters 0–2**

```powershell
git add PROJECT_BEGINNER_TUTORIAL.md
git commit -m "docs: teach FRAME runtime mental model"
```

## Task 3: Write the Frontend and HTTP Trace Chapters

**Files:**
- Modify: `PROJECT_BEGINNER_TUTORIAL.md` Chapters 3–4
- Reference: `PROJECT_BEGINNER_TUTORIAL.md` Appendix A for the later language comparison table
- Reference: `index.html`
- Reference: `app.js`
- Reference: `server/index.js`
- Reference: `server/routes/tasks.js`
- Reference: `server/routes/generationJobs.js`

**Interfaces:**
- Consumes: Task 2's vocabulary and process map.
- Produces: a verified UI-to-route trace and the minimum JavaScript knowledge needed by later chapters.

- [ ] **Step 1: Select and verify one current UI action**

Prefer the current single-image or suite-generation button. Verify its element ID, its `addEventListener` or form listener, the called frontend function, and the request route with:

```powershell
rg -n 'generateSingle|approveSuite|addEventListener|generation-jobs|createBackendGeneration' index.html app.js
```

Expected: a continuous set of anchors can be followed. If a button name changed, use the current equivalent and document that exact name.

- [ ] **Step 2: Write Chapter 3 as a code-reading walk-through**

Teach these project-specific constructs when first encountered:

```javascript
const button = document.querySelector("#generateSingle");
button.addEventListener("click", async () => {});
```

Explain `const`, strings, objects, arrays, callbacks, DOM queries, events, `async`, `await`, optional chaining, template literals, and `try/catch` only where the selected flow uses them. For each construct, add a Python or C++ comparison and one tiny prediction exercise.

- [ ] **Step 3: Add a browser breakpoint exercise**

Tell the learner to locate the selected event handler in Sources, click the line number, trigger the UI action, and inspect `event`, input values, and the call stack. Include instructions for resuming execution and removing the breakpoint.

- [ ] **Step 4: Write Chapter 4 around the exact fetch request**

Explain URL, HTTP method, JSON body, headers, status code, and response JSON using the current `apiRequest` and generation/task request. Map the request to the exact `app.use(...)` registration in `server/index.js` and `router.post(...)` declaration in the relevant route file.

- [ ] **Step 5: Add a Network-panel exercise**

Require the learner to record Request URL, Method, Status Code, Request Payload, and Response. Explain the difference between no request, `4xx`, `5xx`, and a successful response that the UI fails to render.

- [ ] **Step 6: Validate code anchors and commit**

Run:

```powershell
rg -n 'document.querySelector|addEventListener|async|await|try/catch|Request URL|Status Code|router\.post|app\.use' PROJECT_BEGINNER_TUTORIAL.md
```

Expected: all anchors and concepts appear in Chapters 3–4.

```powershell
git add PROJECT_BEGINNER_TUTORIAL.md
git commit -m "docs: teach frontend and HTTP tracing"
```

## Task 4: Write the Data Model and Complete Generation Flow Chapters

**Files:**
- Modify: `PROJECT_BEGINNER_TUTORIAL.md` Chapters 5–6
- Reference: `server/services/taskService.js`
- Reference: `server/services/assetService.js`
- Reference: `server/services/generationService.js`
- Reference: `server/services/generationRunner.js`
- Reference: `server/services/generationState.js`
- Reference: `server/repositories/storageRepository.js`
- Reference: `server/repositories/sqliteRepository.js`
- Reference: `server/providers/generationProvider.js`
- Reference: `server/providers/mockProvider.js`

**Interfaces:**
- Consumes: Task 3's request trace.
- Produces: the backend, persistence, asynchronous-generation, and Provider model used by debugging chapters.

- [ ] **Step 1: Verify the current domain object names and job states**

Run:

```powershell
rg -n 'tasks|assets|generationJobs|generationSlots|generatedVersions|revision|review|auditLogs' server/repositories server/services
rg -n 'queued|running|saving|succeeded|failed|partial_failed' server/services/generationState.js server/services/generationService.js server/services/generationRunner.js
```

Expected: record only object collections and states that exist in current code.

- [ ] **Step 2: Write Chapter 5 as a data relationship story**

Use one fictional product task to explain:

```text
Task 1 ── N Asset
Task 1 ── N GenerationJob
GenerationJob 1 ── N GenerationSlot
GenerationJob 1 ── N GeneratedVersion
GeneratedVersion 1 ── N Review / Revision relationships
```

Explain IDs, foreign-key-like fields such as `taskId`, persistence versus in-memory values, and why repository abstraction exists. Show how `storageRepository.js` selects SQLite or JSON without teaching SQL syntax not used by the exercise.

- [ ] **Step 3: Add a read-only data inspection exercise**

Use `/api/tasks`, `/api/history`, and `/api/health` where current authorization settings allow. If authentication blocks an endpoint, treat the `401` as the lesson and explain session cookies rather than recommending disabling security.

- [ ] **Step 4: Write Chapter 6 using the current asynchronous generation flow**

Trace these verified responsibilities:

```text
route creates or retries a job
generationService validates and persists job/slots
generationRunner executes queued slot work
generationProvider chooses mock/openai/gemini/apimart
slot and job state are updated
generated assets and versions are persisted
frontend polls or refreshes the result
```

Explicitly distinguish “creating a job” from “finishing image generation.” Explain why a request may return before all images are complete.

- [ ] **Step 5: Add a state-machine exercise**

Ask the learner to predict legal and illegal transitions using `generationState.js`, then run:

```powershell
npm run verify:generation-state
```

Expected: the script reports success. If it does not, instruct the learner to record the actual failure before changing code.

- [ ] **Step 6: Validate and commit**

Run:

```powershell
rg -n 'Task.*Asset|GenerationJob|GenerationSlot|GeneratedVersion|storageRepository|generationRunner|generationProvider|verify:generation-state' PROJECT_BEGINNER_TUTORIAL.md
```

Expected: all current layers and objects are named.

```powershell
git add PROJECT_BEGINNER_TUTORIAL.md
git commit -m "docs: explain FRAME data and generation flow"
```

## Task 5: Write the Systematic Debugging Chapter and Cheat Sheet

**Files:**
- Modify: `PROJECT_BEGINNER_TUTORIAL.md` Chapter 7 and Appendix B
- Reference: `server/utils/errors.js`
- Reference: `server/utils/response.js`
- Reference: `server/scripts/verifyHttpApi.js`

**Interfaces:**
- Consumes: the full request and data flow from Tasks 3–4.
- Produces: a repeatable debugging procedure used in the real verification lab.

- [ ] **Step 1: Write the six-step debugging loop**

Use this exact sequence:

```text
1. 准确描述现象
2. 确定故障层
3. 收集证据
4. 提出一个可证伪的原因假设
5. 做最小验证
6. 修复后运行回归检查
```

Contrast it with random code editing and explain why stack traces should be read from the first project-owned frame.

- [ ] **Step 2: Add a symptom-to-tool table**

Cover at least these mappings:

```text
按钮无反应 → Elements / Console / event breakpoint
请求未发送 → Network / frontend breakpoint
4xx → request payload / auth / route validation
5xx → backend terminal / stack trace
数据重启后丢失 → repository / storage configuration
生成卡住 → job and slot states / runner / Provider
测试失败 → first failing assertion and preceding setup
```

- [ ] **Step 3: Add safe experiments**

Include exercises that create harmless browser-side errors or invalid API inputs without editing source files, such as requesting a nonexistent route and observing `404`. Every exercise must include expected output and cleanup.

- [ ] **Step 4: Write Appendix B as a compact checklist**

Include browser checks, backend checks, storage checks, Provider checks, and post-fix verification commands. Include `node --check`, targeted `npm run verify:*`, and `npm run verify`, while explaining that targeted checks come before the full suite.

- [ ] **Step 5: Validate and commit**

Run:

```powershell
rg -n '准确描述现象|可证伪|Elements|Console|Network|4xx|5xx|node --check|回归' PROJECT_BEGINNER_TUTORIAL.md
```

Expected: the debugging loop and tool mappings are present.

```powershell
git add PROJECT_BEGINNER_TUTORIAL.md
git commit -m "docs: add FRAME debugging method"
```

## Task 6: Write the Real Verification Lab Against the Fresh Baseline

**Files:**
- Modify: `PROJECT_BEGINNER_TUTORIAL.md` Chapter 8
- Reference: `package.json`
- Reference: `server/scripts/verifyPhase3.js`
- Reference: `server/scripts/verifyPhase4.js`
- Reference: any script that fails in Task 1's fresh baseline

**Interfaces:**
- Consumes: Task 1's recorded baseline and Task 5's debugging loop.
- Produces: a truthful, reproducible diagnosis exercise that does not assume old failures still exist.

- [ ] **Step 1: Re-run the full suite immediately before writing the lab**

Run:

```powershell
npm run verify
```

Expected: capture the exact current result. If all checks pass, frame the lab as comparing an earlier failure with the current corrected code. If checks fail, use the first current failure.

- [ ] **Step 2: Write the lab without revealing the conclusion first**

Require the learner to:

1. Identify the first failing command.
2. Read the stack trace and open the referenced script line.
3. Describe what the test expected.
4. Inspect the function that produces the actual value.
5. Write at least two competing hypotheses.
6. Run one targeted check or minimal read-only probe per hypothesis.
7. Decide whether the evidence points to business code, test expectation, data shape, timing, or environment.

- [ ] **Step 3: Add author notes for the observed state**

Clearly label the observation date and commit. Do not state that `verifyPhase3` or `verifyPhase4` currently fails unless the fresh run proves it. Preserve earlier failures only as historical examples, marked as historical.

- [ ] **Step 4: Add a no-spoiler checkpoint and a guided answer**

Place the guided analysis after a visible divider so the learner can stop before reading it. The answer must cite exact functions and assertions from the current code, not just give a verdict.

- [ ] **Step 5: Validate and commit**

Run:

```powershell
rg -n '第一个失败|测试预期|实际结果|假设|最小验证|历史现象|观察日期' PROJECT_BEGINNER_TUTORIAL.md
```

Expected: the lab contains the full evidence-driven workflow and temporal labels.

```powershell
git add PROJECT_BEGINNER_TUTORIAL.md
git commit -m "docs: add real FRAME verification lab"
```

## Task 7: Write the First Safe Change Exercise and Appendices

**Files:**
- Modify: `PROJECT_BEGINNER_TUTORIAL.md` Chapter 9 and Appendices A/C
- Reference: `index.html` static sidebar label `PROTOTYPE · 01`

**Interfaces:**
- Consumes: all previous reading and debugging skills.
- Produces: a reversible, scoped edit exercise and standalone reference tables.

- [ ] **Step 1: Verify the selected static-copy exercise target**

Use the unique static label `PROTOTYPE · 01` in `index.html`. The exercise changes it temporarily to `LEARNING · 01`, verifies the browser result, and then changes it back. Confirm uniqueness before writing:

```powershell
rg -n 'PROTOTYPE · 01|LEARNING · 01' index.html app.js server
```

Expected before the exercise: exactly one `PROTOTYPE · 01` match in `index.html` and no `LEARNING · 01` match. If current code has renamed it, select the equivalent unique static sidebar label and record both exact before/after values in the tutorial.

- [ ] **Step 2: Write Chapter 9 using the full development loop**

Require the learner to:

```text
state the desired behavior
search for the current text or selector
predict affected files
make one small edit
run syntax and targeted checks
inspect the UI
review git diff
explain why unrelated behavior should remain unchanged
```

Provide a safe restoration path using a manually recorded before-value or a reverse edit. Do not prescribe `git reset --hard` or commands that discard unrelated user work.

- [ ] **Step 3: Finish Appendix A**

Include project examples for variables, objects/dictionaries, arrays/lists, functions, callbacks, exceptions, modules/imports, `async/await`, Promise, optional chaining, and spread syntax. State important non-equivalences rather than claiming the languages are identical.

- [ ] **Step 4: Finish Appendix C**

List stable `rg` searches for UI IDs, event listeners, API paths, route declarations, service exports, audit actions, job states, and verification scripts. Use PowerShell-compatible quoting.

- [ ] **Step 5: Validate and commit**

Run:

```powershell
rg -n 'git diff|node --check|反向修改|Promise|optional chaining|展开语法|rg -n' PROJECT_BEGINNER_TUTORIAL.md
```

Expected: the safe-change loop and all required language/search references appear.

```powershell
git add PROJECT_BEGINNER_TUTORIAL.md
git commit -m "docs: complete FRAME beginner exercises"
```

## Task 8: Final Accuracy, Safety, and Readability Verification

**Files:**
- Modify: `PROJECT_BEGINNER_TUTORIAL.md` only if verification reveals defects
- Reference: every file linked or named by the tutorial

**Interfaces:**
- Consumes: the complete tutorial.
- Produces: a verified learner-ready document with no stale anchors or unsafe instructions.

- [ ] **Step 1: Scan for placeholders and forbidden guidance**

Run:

```powershell
rg -n 'TBD|TODO|待补充|以后再写|git reset --hard|smoke:provider-live|OPENAI_API_KEY|GEMINI_API_KEY|APIMART_API_KEY' PROJECT_BEGINNER_TUTORIAL.md
```

Expected: no placeholders, destructive reset instruction, paid smoke-test instruction, or secret values. Provider variable names may be mentioned only if explicitly marked “do not display or paste”; otherwise remove them.

- [ ] **Step 2: Verify every referenced local file**

Extract backtick-wrapped repository paths manually and check each with `Test-Path`. At minimum run:

```powershell
@(
  'index.html',
  'app.js',
  'server/index.js',
  'server/routes/generationJobs.js',
  'server/services/generationService.js',
  'server/services/generationRunner.js',
  'server/services/generationState.js',
  'server/repositories/storageRepository.js',
  'server/providers/generationProvider.js',
  'package.json'
) | ForEach-Object { "$_ : $(Test-Path $_)" }
```

Expected: every line ends in `True`.

- [ ] **Step 3: Verify required chapter components**

For each Chapter 0–9, confirm it contains a goal, actions, expected observations, an exercise, troubleshooting guidance, and a completion check. Add missing labels directly rather than leaving implicit prose.

- [ ] **Step 4: Run documentation and project checks**

Run:

```powershell
git diff --check -- PROJECT_BEGINNER_TUTORIAL.md
npm run encoding:check
node --check app.js
node --check server/index.js
```

Expected: all commands exit successfully.

- [ ] **Step 5: Review links, commands, and temporal claims**

Confirm that root UI paths match what `server/index.js` currently serves, every `npm run` command exists in `package.json`, and every verification result is labeled with its observation date and commit.

- [ ] **Step 6: Commit final corrections**

```powershell
git add PROJECT_BEGINNER_TUTORIAL.md
git commit -m "docs: verify FRAME beginner tutorial"
```
