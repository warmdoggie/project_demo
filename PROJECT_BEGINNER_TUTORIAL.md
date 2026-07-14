# FRAME 椤圭洰浠ｇ爜闃呭涓庤皟璇曞叆闂?

> 基线记录：2026-07-14；当前分支 `codex/generation-lifecycle-reediting`。这是一个会随代码迭代而更新的学习骨架；阅读时请以仓库当前文件和命令输出为准。

## 杩欎唤鏁欑▼閫傚悎璋?

面向有 C++/Python 基础、但第一次阅读 JavaScript/Node.js 项目的学习者。全程只使用 `mock` Provider，不配置付费 AI。

## 瀛﹀畬鍚庝綘鑳藉仛鍒颁粈涔?

你将能从页面按钮追到前端函数、HTTP 路由、业务服务、存储和返回结果，并用浏览器开发者工具与终端日志定位问题。

## 瀛︿範鍓嶇殑瀹夊叏绾﹀畾

不要提交密钥；不要运行 `npm run smoke:provider-live`；不要执行破坏性 Git 命令。实验优先使用断点、日志和临时测试数据，不修改业务代码。

## 绗?0 绔狅細鍏堝缓绔嬮」鐩紑鍙戞€濈淮

把力扣的“输入—算法—输出”转换成“事件—请求—状态—结果”。先画出一次用户操作经过的模块，再逐个阅读。

## 绗?1 绔狅細寤虹珑 FRAME 鐨勮繍琛屽湴鍥?

从 `index.html`、`app.js`、`server/index.js` 和 `server/` 目录建立地图，记录前端、后端、数据库和 Provider 的边界。

## 绗?2 绔狅細鍚姩椤圭洰涓庤璇嗚皟璇曞伐鍏?

运行 `npm run dev`，打开 `http://localhost:3000/`，练习查看 Console、Network、Sources，以及启动服务的终端输出。

## 绗?3 绔狅細浠庝竴娆＄偣鍑昏鎳傚墠绔?JavaScript

从 `index.html` 的 `#generateSingle` 和 `#approveSuite` 出发，在 `app.js` 中寻找事件监听器、对象、数组、`async/await` 和 `try/catch`。

## 绗?4 绔狅細杩借釜 HTTP 璇锋眰杩涘叆 Express

追踪 `apiRequest` 的 `fetch`，再到 `server/index.js` 的 `app.use` 路由挂载，理解请求方法、路径、JSON 和状态码。

## 绗?5 绔狅細鐞嗚В FRAME 鐨勬暟鎹笌 SQLite

区分任务、素材、生成作业、版本和审计记录；阅读 repository/service 的调用关系，理解持久化和内存状态的差别。

## 绗?6 绔狅細杩借釜瀹屾暣鐨勫浘鐗囩敓鎴愰摼璺?

沿着 `createBackendTask`、`createBackendAssets`、`createBackendGeneration` 和轮询逻辑，追踪一次套图或单张生成从提交到完成。

## 绗?7 绔狅細寤虹珛绯荤粺鍖栬皟璇曟柟娉?

先观察，再定位，再验证，最后修复。练习设置断点、添加临时日志、检查请求响应，并用最小复现缩小范围。

## 绗?8 绔狅細鎺掓煡椤圭洰鐨勭湡瀹為獙璇佺粨鏋?

运行 `npm run verify` 并记录每个脚本的通过或失败。当前基线在 `verify:multi-upload` 处失败：脚本报告 promoted app 与 source mirror 不一致，后续章节将练习判断是代码变化还是测试不同步。

## 绗?9 绔狅細瀹屾垚绗竴涓畨鍏ㄥ皬鏀瑰姩

选择一个不涉及真实 Provider 的小改动，先写出原因假设，再修改、运行针对性检查，最后运行相关验证并记录结果。

## 闄勫綍 A锛欳++ / Python / JavaScript 瀵圭収琛?

整理 `const`、对象、数组方法、Promise、`async/await`、异常处理和模块导入的三语言对照。

## 闄勫綍 B锛欶RAME 璋冭瘀閫熸煡琛?

按“页面没反应、请求失败、后端报错、数据不对、Provider 失败”分类，列出第一观察点和下一步检查。

## 闄勫綍 C锛氬父鐢ㄤ唬鐮佹悳绱㈤敋鐐?

提供适用于本项目的 `rg` 搜索关键词、文件入口和从符号反查调用方的方法。
