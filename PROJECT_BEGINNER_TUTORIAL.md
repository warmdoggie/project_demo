# FRAME 项目代码阅读与调试入门

> 基线记录：2026-07-14；当前分支 `codex/generation-lifecycle-reediting`。这是一个会随代码迭代而更新的学习骨架；阅读时请以仓库当前文件和命令输出为准。

## 这份教程适合谁

面向有 C++/Python 基础、但第一次阅读 JavaScript/Node.js 项目的学习者。你不需要先学完一整本 JavaScript；我们会沿着 FRAME 的真实功能边做边学。全程只使用 `mock` Provider，不配置付费 AI，也不会要求你暴露 `.env` 的内容。

## 从力扣切换到开发项目

在力扣里，通常是一个进程接收已知输入，运行一段主要计算，再直接输出答案。FRAME 是一个正在运行的系统：浏览器和 Node.js 是两个独立进程，它们通过 HTTP 交换请求和响应；数据可以持久化到 SQLite；外部 Provider 也可能独立超时或失败。

因此，读代码时不要只问“这段代码算出了什么”，还要问“谁触发了它、数据从哪里来、下一站在哪里、失败会回到哪里”。本教程把一次点击当作线索，逐层追踪。

## 本教程里的常用词

- **前端（frontend）**：运行在浏览器里的页面结构、样式和 JavaScript，例如 `index.html`、`styles.css`、`app.js`。
- **后端（backend）**：运行在 Node.js 进程里的代码，接收请求、执行规则、读写数据并返回结果。
- **请求（request）**：浏览器发给后端的一条消息，包含方法、地址、参数或 JSON 数据。
- **响应（response）**：后端返回给浏览器的消息，包含状态码和结果数据；浏览器据此更新页面。
- **路由（route）**：把“HTTP 方法 + 路径”匹配到某个处理函数的规则，例如 `GET /api/health`。
- **服务（service）**：集中实现一项业务动作的代码，例如创建生成作业、检查状态和记录失败原因。
- **仓储（repository）**：隔离存储细节的代码；上层只说“保存任务”，仓储负责 SQLite 或 JSON 的具体读写。
- **Provider**：真正提供图片生成能力的适配器。`mock` Provider 用于离线练习，不会调用收费模型。
- **状态（state）**：程序当前记住的信息，例如当前任务、上传的素材和生成中的状态。
- **日志（log）**：程序写到终端或浏览器 Console 的观察记录，用来确认代码走到了哪里以及发生了什么。

## 学习前的安全约定

不要提交密钥、不要复制或展示 `.env` 内容；不要运行 `npm run smoke:provider-live`；不要执行破坏性 Git 命令。练习优先使用断点、日志和临时测试数据，不修改业务代码。

## 第 0 章：先建立项目开发思维

### 本章目标

学会把“页面没变化”拆成一条可检查的链路，而不是马上猜某一行代码错了。

### 阅读文件与定位锚点

- `index.html`：寻找按钮或表单元素的 `id`，例如 `#generateSingle`。
- `app.js`：搜索 `addEventListener`、`fetch`、`render` 和 `console`。
- `server/index.js`：先只看服务启动和路由挂载位置。

### 可观察步骤

1. 打开页面，记下你点击的按钮和页面当前状态。
2. 点击后如果页面没有变化，先打开浏览器 Console，看有没有红色异常。
3. 再打开 Network，确认是否出现请求；没有请求通常说明事件处理器没有运行或浏览器先报错了。
4. 若有请求，查看状态码和响应；`4xx/5xx` 表示后端拒绝或出错。
5. 若响应成功，回到 `app.js` 检查响应后的渲染函数是否执行。

“点击后页面没有变化”至少有五类原因：事件处理器没有运行、浏览器 JavaScript 异常、请求根本没有发出、后端处理出错、响应已成功但结果没有渲染到页面。它们分别对应不同的观察点。

### 小练习：先分类，再验证

把下面三个症状分别归入最可能的层，并写出第一项验证动作：

1. Console 显示 `Cannot read properties of null`。
2. Network 中完全没有 `/api/...` 请求。
3. Network 显示 `POST` 返回 `500`。

参考方向：1 是浏览器代码/DOM，2 是事件处理器或前端异常，3 是后端路由或服务。分类只是猜测，必须用 Console、Network 和终端日志验证。

### 排查提示

一次只验证一个假设；先记录现象和状态码，再打开更多文件。不要因为按钮没反应就直接重写事件处理器。

### 完成本章的检查

你能说出“无请求、请求失败、响应未渲染”分别应该看哪里，并画出“浏览器 → HTTP → Node.js → 浏览器”的箭头。

## 第 1 章：建立 FRAME 的运行地图

### 本章目标

知道每类文件负责什么，能从一个符号判断下一步应该跳到前端、路由、服务、仓储还是 Provider。

### 阅读文件与定位锚点

先浏览这些入口，不要求一次读完：

```text
index.html / styles.css       页面结构与外观
app.js                        页面行为与 API 调用
server/index.js               后端启动、全局中间件、路由挂载
server/routes/                HTTP 接口
server/services/              业务规则
server/repositories/          SQLite / JSON 存取边界
server/providers/             图片生成供应商适配
server/scripts/               自动验证与调试样例
```

一条请求的地图是：

```text
浏览器 → HTTP → Express → service → repository/provider → response → 浏览器
```

### 可观察步骤

1. 在 `index.html` 找到一个按钮或输入框，记下它的 `id`。
2. 在 `app.js` 搜索这个 `id`，找到监听器或调用它的函数。
3. 从该函数里的 `fetch` 路径跳到 `server/routes/` 搜索相同的 `/api/...` 路径。
4. 路由通常只负责接收参数和调用 service；继续跳到 `server/services/`。
5. service 再调用 repository 保存数据，或调用 Provider 生成图片。
6. 最后沿响应返回 `app.js`，找到页面渲染位置。

### 小练习：故障层级判断

分别假设三种故障，并写出你会先看的文件：登录总是返回 `401`、数据库文件写入失败、`mock` 生成作业一直失败。参考答案依次是登录路由/中间件、repository 与文件权限、Provider 和生成 service；实际调试时仍要以响应和日志为证据。

### 排查提示

同名函数可能有多个版本，优先从当前被调用的入口反向搜索。路由不是全部业务逻辑，看到 `router.post(...)` 后继续跟进它调用的 service。

### 完成本章的检查

你能用自己的话解释上面的目录表，并能从任意一个 `/api/...` 路径找到它的路由和后续 service。

## 第 2 章：启动项目与认识调试工具

### 本章目标

启动本地 FRAME，确认前后端都在工作，并知道浏览器四个常用面板分别回答什么问题。

### 阅读文件与定位锚点

- `package.json`：查看 `dev` 脚本实际启动什么。
- `server/index.js`：确认端口和健康检查路由。
- 浏览器页面：确认地址为 `http://localhost:3000/`。

### 可观察步骤

1. 在项目根目录打开终端，运行：

   ```powershell
   npm run dev
   ```

2. 打开 `http://localhost:3000/`，确认能看到 FRAME 页面。
3. 按 `F12` 打开开发者工具：
   - **Elements**：查看当前 HTML 和样式，适合确认元素是否存在、是否被隐藏。
   - **Console**：查看 JavaScript 异常，也可以临时输入表达式观察变量。
   - **Sources**：打开源码并设置断点，适合逐行观察函数执行。
   - **Network**：查看每个 HTTP 请求、状态码、请求体和响应，是追踪前后端边界的关键面板。
4. 在另一个 PowerShell 窗口运行健康检查：

   ```powershell
   Invoke-RestMethod -Uri http://localhost:3000/api/health
   ```

   如果服务正常，应看到 JSON 形式的健康结果。PowerShell 报连接失败通常表示服务没有启动或端口不对；若 `npm run dev` 提示端口已被占用，先确认是否已有一个 FRAME 进程在运行。回到运行服务的终端按 `Ctrl+C` 可以停止它。

### 小练习

打开 Network 后刷新页面，找到文档请求和健康检查请求（如果你从浏览器访问它）。记录它们的请求方法、状态码和响应类型，再在 Console 输入一个简单表达式，例如 `location.href`。

### 排查提示

先确认终端仍在运行且没有红色错误，再检查 URL 是否正好是 `localhost:3000`。浏览器页面能打开但 API 失败时，分别检查 Network 状态码和终端日志，不要只看页面提示。

### 完成本章的检查

你能启动并停止服务；能用 `Invoke-RestMethod` 得到 `/api/health` 的成功响应；能说出 Elements、Console、Sources、Network 各自适合观察什么。

## 第 3 章：从一次点击读懂前端 JavaScript

从 `index.html` 的 `#generateSingle` 和 `#approveSuite` 出发，在 `app.js` 中寻找事件监听器、对象、数组、`async/await` 和 `try/catch`。

## 第 4 章：追踪 HTTP 请求进入 Express

追踪 `apiRequest` 的 `fetch`，再到 `server/index.js` 的 `app.use` 路由挂载，理解请求方法、路径、JSON 和状态码。

## 第 5 章：理解 FRAME 的数据与 SQLite

区分任务、素材、生成作业、版本和审计记录；阅读 repository/service 的调用关系，理解持久化和内存状态的差别。

## 第 6 章：追踪完整的图片生成链路

沿着 `createBackendTask`、`createBackendAssets`、`createBackendGeneration` 和轮询逻辑，追踪一次套图或单张生成从提交到完成。

## 第 7 章：建立系统化调试方法

先观察，再定位，再验证，最后修复。练习设置断点、添加临时日志、检查请求响应，并用最小复现缩小范围。

## 第 8 章：排查项目的真实验证结果

运行 `npm run verify` 并记录每个脚本的通过或失败。当前基线在 `verify:multi-upload` 处失败：脚本报告 promoted app 与 source mirror 不一致，后续章节将练习判断是代码变化还是测试不同步。

## 第 9 章：完成第一个安全小改动

选择一个不涉及真实 Provider 的小改动，先写出原因假设，再修改、运行针对性检查，最后运行相关验证并记录结果。

## 附录 A：C++ / Python / JavaScript 对照表

整理 `const`、对象、数组方法、Promise、`async/await`、异常处理和模块导入的三语言对照。

## 附录 B：FRAME 调试速查表

按“页面没反应、请求失败、后端报错、数据不对、Provider 失败”分类，列出第一观察点和下一步检查。

## 附录 C：常用代码搜索锚点

提供适用于本项目的 `rg` 搜索关键词、文件入口和从符号反查调用方的方法。
