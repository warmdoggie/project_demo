# FRAME 项目代码阅读与调试入门

> 基线记录：2026-07-14；当前分支 `codex/generation-lifecycle-reediting`。这是一个会随代码迭代而更新的学习骨架；阅读时请以仓库当前文件和命令输出为准。

## 这份教程适合谁

面向有 C++/Python 基础、但第一次阅读 JavaScript/Node.js 项目的学习者。全程只使用 `mock` Provider，不配置付费 AI。

## 学完后你能做到什么

你将能从页面按钮追到前端函数、HTTP 路由、业务服务、存储和返回结果，并用浏览器开发者工具与终端日志定位问题。

## 学习前的安全约定

不要提交密钥；不要运行 `npm run smoke:provider-live`；不要执行破坏性 Git 命令。实验优先使用断点、日志和临时测试数据，不修改业务代码。

## 第 0 章：先建立项目开发思维

把力扣的“输入—算法—输出”转换成“事件—请求—状态—结果”。先画出一次用户操作经过的模块，再逐个阅读。

## 第 1 章：建立 FRAME 的运行地图

从 `index.html`、`app.js`、`server/index.js` 和 `server/` 目录建立地图，记录前端、后端、数据库和 Provider 的边界。

## 第 2 章：启动项目与认识调试工具

运行 `npm run dev`，打开 `http://localhost:3000/`，练习查看 Console、Network、Sources，以及启动服务的终端输出。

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
