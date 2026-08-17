# FRAME 工作区激活与图位删除最小热修设计

**日期：** 2026-08-17
**目标环境：** FRAME 生产环境
**线上基线：** `feaee04e6b456e86996f00c8dabddd2b87448c16`
**批准的中间候选：** `5cd344a3b8b1d8b89f3251c61494a5c5dd57594a`

## 问题与证据

生产页面显示 `context.isCurrent is not a function`，同时用户观察到图位无法删除。

生产健康接口和公开静态脚本确认：

- 线上实际运行版本是 `feaee04e6b456e86996f00c8dabddd2b87448c16`；
- `workspaceCoordinator.activate` 调用 `renderWorkspace` 时只传入 `workspaceRef`、`token` 和 `signal`；
- `app.js` 在渲染完成后无条件调用 `context.isCurrent()`；
- 同一协调器的刷新路径会传入 `isCurrent()`，是可工作的对照路径；
- 线上图位删除事件处理器存在，最少保留一个图位。

因此已证明的根因是激活上下文生产者违反必需契约。图位删除是否还有独立缺陷，需要由候选 UI 回归和发布后的原流程点击验收判定，不能仅凭同时出现的症状修改删除算法。

## 方案选择

采用已经存在且满足 `main` 历史关系的中间候选 `5cd344a3b8b1d8b89f3251c61494a5c5dd57594a`。该提交自身只修改 `workspaceCoordinator.js` 和 `server/scripts/verifyWorkspaceCoordinator.js`，恢复激活上下文契约并增加回归测试。

该候选不是从当前线上 SHA 创建的独立热修：相对线上 `feaee04e6b456e86996f00c8dabddd2b87448c16`，它累计包含 16 个文件、约 2,136 行新增和 34 行删除。发布前必须完整审查这段累计差异并运行风险匹配验证。仍不直接发布当前 `main`，因为它包含更多尚未纳入本次候选的更新。

不在 `app.js` 消费端添加可选链，因为这会隐藏必需回调缺失，并失去过期工作区渲染防护。

## 代码设计

在 `workspaceCoordinator.activate` 调用 `renderWorkspace` 的上下文中恢复：

```js
isCurrent: () => !disposed && token === activeToken && !controller.signal.aborted
```

该定义与现有刷新路径保持一致。回调在当前激活仍有效时返回 `true`；发生后续激活、协调器释放或请求中止后返回 `false`。

除非回归测试证明存在第二个根因，否则不修改图位删除实现、样式、最少图位规则或草稿数据结构。

## 测试设计

在候选 SHA 的隔离工作区重新验证已经提交的回归测试，并通过临时撤销生产修复证明测试能够捕获根因：

1. 激活工作区获得的渲染上下文必须包含函数类型的 `isCurrent`；当前激活返回 `true`，后续激活后旧上下文返回 `false`。
2. 运行 Prompt 工作区 UI 验证，确认候选仍包含删除事件处理器、最少保留一个图位且相关工作区回归通过。
3. 发布后的用户验收必须在原故障流程中点击删除图位，确认界面计数和草稿状态同步；若激活异常消失后删除仍失败，则停止验收并把它作为独立缺陷重新诊断。

只有测试证明删除仍独立失败时，才重新进入根因调查并提出第二个、单独审批的修复设计。

## 验证与发布边界

候选提交至少运行：

- `npm run verify:workspace-coordinator`
- `npm run verify:prompt-optimization-ui`
- `npm run verify:multi-task-workspace-ui`
- `npm run encoding:check`
- 与生产候选和部署工件相关的本地只读验证

验证完成后记录精确候选 SHA。生产发布必须另行获得明确授权，授权需同时指明该不可变 SHA、生产环境和“发布”动作。未经该授权，不推送、不构建或替换生产容器、不重启服务，也不修改数据库、OSS、账户、Provider 或网络配置。

## 验收标准

- 新工作区激活不再出现 `context.isCurrent is not a function`；
- 旧激活上下文会在切换后失效，不能覆盖新工作区；
- 六个图位可逐个删除，界面计数和草稿捕获同步，至少保留一个图位；
- 聚焦验证全部通过且没有编码检查错误；
- 候选自身的修复提交仅包含本次根因修复和必要回归测试，且其相对线上版本的累计差异已经逐项审查；
- 未获得精确 SHA 发布授权前，生产状态保持不变。
