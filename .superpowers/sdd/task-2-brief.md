# Task 2: Write the Mental Model, Architecture Map, and Tool Setup

Read the current `PROJECT_BEGINNER_TUTORIAL.md` first. Modify only that file, specifically the intro and Chapters 0–2. Do not modify business code.

## Required content

1. Explain the transition:

```text
LeetCode: one process, known input, one main computation, direct output.
FRAME: browser and Node.js are separate processes connected by HTTP; data can persist in SQLite; external Providers can fail independently.
```

Define frontend, backend, request, response, route, service, repository, Provider, state, and log in one or two beginner-friendly sentences each. State that exercises use `mock` and never expose `.env` contents.

2. Chapter 0 must use “点击按钮后页面没变化” and list at least five possible causes: handler not running, browser exception, request not sent, backend error, response not rendered. Add an exercise classifying three symptoms by likely layer.

3. Chapter 1 must include this map:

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

Include `浏览器 → HTTP → Express → service → repository/provider → response → 浏览器` and an exercise for login, database, and Provider failures.

4. Chapter 2 must give exact commands:

```powershell
npm run dev
```

Open `http://localhost:3000/`, press F12, explain Elements, Console, Sources, Network, and run:

```powershell
Invoke-RestMethod -Uri http://localhost:3000/api/health
```

Explain expected success, port conflicts, and Ctrl+C.

5. Every chapter must contain: goal, exact files/anchors, observable steps, small exercise, troubleshooting hints, completion check.

6. Do not write Appendix A yet; Task 7 owns appendices.

## Validation

```powershell
rg -n 'LeetCode|浏览器.*HTTP.*Express|npm run dev|localhost:3000/api/health|Console|Network|Sources' PROJECT_BEGINNER_TUTORIAL.md
npm run encoding:check
```

Write report to `.superpowers/sdd/task-2-report.md`, commit as `docs: teach FRAME runtime mental model`, and return status, commit hash, test summary, and concerns.
