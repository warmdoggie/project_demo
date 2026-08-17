# FRAME 工作区静态依赖最小热修设计

**日期：** 2026-08-17
**线上基线：** `5cd344a3b8b1d8b89f3251c61494a5c5dd57594a`
**目标：** 恢复套图草稿的完整浏览器初始化，使删除图位与“智能生成套图 Prompt”交互正常工作。

## 生产症状与证据

线上已验证 `context.isCurrent is not a function` 不再出现，但同一套图草稿仍有两个交互症状：

- 点击“删除第 6 个图位”后数量仍为 6；
- “智能生成套图 Prompt”保持禁用，用户无法启动规划。

浏览器与 HTTP 证据证明：

- `index.html` 引用了 `singleOutputState.js` 与 `workspaceResultReadStore.js`；
- 两个文件都存在于精确候选 Git 树和发布镜像；
- 生产 HTTP 对两个路径均返回 404；
- `server/index.js` 的静态文件白名单未包含这两个路径；
- 浏览器因 `window.FrameSingleOutputState` 和工作区结果已读存储生产者缺失而持续报初始化错误；
- `window.FrameGenerationWorkspace` 与 `window.TemuPromptOptimization` 均未创建，证明 `app.js` 在挂载套图工作区前已经中断；
- Prompt 页面因此停留在不完整的静态投影：生成按钮被只读状态禁用，动态删除按钮视觉上可用，但工作区处理器没有形成可用交互闭环。

根因位于服务端静态路由生产者，而不是删除算法、Prompt API、数据库、OSS、身份权限或 Mihomo 网络配置。

## 方案选择

采用基于已部署 SHA 的独立最小热修：只把 `singleOutputState.js` 与 `workspaceResultReadStore.js` 加入 `server/index.js` 的现有静态文件白名单，并补充能够在修复前稳定失败的 HTTP/生产工件回归测试。

不修改删除处理器、只读权限规则、Prompt 创建逻辑或客户端可选链。它们依赖的初始化生产者恢复后应按现有契约工作。

不发布当前 `main` 的全部后续更新。新候选从已部署 SHA 创建独立分支，只包含本次静态路由修复、测试和经证据门槛允许的错误目录更新。

## 代码与数据流

`index.html` 已按依赖顺序加载：

```text
singleOutputState.js
workspaceResultReadStore.js
workspaceCoordinator.js
workspaceTaskList.js
...
app.js
```

服务端必须让每个本地 `<script src>` 路径返回对应 JavaScript 文件。修复后：

1. `singleOutputState.js` 创建 `window.FrameSingleOutputState`；
2. `workspaceResultReadStore.js` 创建工作区结果已读存储 API；
3. `app.js` 完成认证后的工作区清理与初始化；
4. `FrameGenerationWorkspace` 和 `TemuPromptOptimization` 被挂载；
5. 活动套图草稿恢复为可编辑状态；
6. 删除事件更新图位数组与计数；Prompt 按钮可以按现有校验启动规划。

不新增 API、数据库字段、依赖、配置键或网络访问。

## 测试设计

先在 `5cd344a…` 基线的隔离 worktree 中增加失败测试：

1. 真实 HTTP 静态路由测试请求 `/singleOutputState.js` 和 `/workspaceResultReadStore.js`，修复前必须因 404 失败；
2. 生产工件测试证明 `index.html` 引用的这两个必需脚本属于服务端允许的静态资源；
3. 现有工作区、Prompt UI、生成 UI 与多任务 UI 验证继续通过。

最小实现只增加两个白名单条目。修复后运行：

- 聚焦 HTTP 静态路由测试；
- `npm run verify:workspace-coordinator`；
- `npm run verify:multi-task-workspace-ui`；
- `npm run verify:prompt-optimization-ui`；
- `npm run verify:generation-ui`；
- `npm run verify:production-artifacts`；
- `npm run encoding:check`。

发布后的浏览器验收必须证明：

- 两个脚本路径返回 JavaScript 200；
- 不再出现缺失 `FrameSingleOutputState` 或结果已读存储错误；
- `FrameGenerationWorkspace` 与 `TemuPromptOptimization` 已创建；
- 原草稿从 6 个图位删除第 6 个后变为 5 个；
- 刷新后仍为 5 个图位；
- “智能生成套图 Prompt”在既有必填条件满足时可点击并产生现有规划反馈或请求，不能继续无响应。

## 发布与安全边界

新热修提交必须产生新的不可变 SHA。Git push、operations snapshot 安装、生产发布和私有 OSS PostgreSQL 备份写入仍分别需要匹配新 SHA 的明确授权；先前对 `5cd344a…` 的授权不能复用。

不得手工编辑发布状态、绕过固定 launcher、修改 GitLab、恢复生产数据库、改变 Mihomo/DNS/监听器、记录凭据或把当前主分支的其他功能带入热修。

## 验收标准

- 代码差异仅含两项静态白名单、针对根因的回归测试及合规错误证据；
- 回归测试在基线上因 404 失败，在热修后通过；
- 所有聚焦和风险匹配验证退出 0；
- 线上健康身份等于新候选 SHA；
- 删除图位和生成 Prompt 两个原始症状均通过真实登录会话验收；
- 未经新 SHA 的完整授权前，不执行新的生产变更。
