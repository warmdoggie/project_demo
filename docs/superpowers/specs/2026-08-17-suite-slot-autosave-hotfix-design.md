# FRAME 图位增删自动保存热修设计

**日期：** 2026-08-17
**线上基线：** `949416df4a943c31bf4414861d80e7484500d7a0`

## 问题与根因

生产验收证明删除第 6 个图位会立即把数量从 6 改为 5，但刷新后恢复为 6。增加图位具有相同持久化风险。

图位选择、补充要求等表单修改通过 `input/change` 冒泡到 `app.js`，触发现有 300ms 草稿自动保存。增加和删除是 `click` 事件；其处理器只更新 Prompt 工作区的内存状态和 DOM，没有触发 `input/change`，所以修改未写入本地草稿存储。页面刷新重新载入旧的 6 图位快照。

## 最小方案

在 `app.js` 增加可测试的 `createSuiteSlotAutosaveClickHandler(schedule)`：

- 只匹配 `#temuAddSuiteSlot` 和 `[data-suite-slot-remove]`；
- 命中时调用现有 `scheduleActiveGenerationDraftAutosave` 一次；
- 无关点击不调度；
- 不自行捕获或写入草稿，不复制自动保存逻辑。

将该处理器注册为文档级 `click` 监听。点击先在 `#temuSuitePositions` 容器完成增删和重绘，再冒泡到 `document`，因此调度后的 `captureDraft()` 读取更新后的图位。

## 范围

修改：

- `app.js`：新增纯处理器、导出测试接口并注册文档 click 监听；
- `server/scripts/verifyMultiTaskWorkspaceUi.js`：覆盖删除、增加、无关点击和单次调度。

不修改：

- 图位增删算法和最少/最多数量；
- Prompt 生成、模型调用或付费 Provider；
- 数据库、OSS、权限、GitLab、Mihomo、DNS 或监听器；
- 其他表单自动保存语义。

## TDD 与验证

先增加失败测试，要求 `createSuiteSlotAutosaveClickHandler` 存在并满足：

1. 删除按钮点击调度一次；
2. 增加按钮点击调度一次；
3. 无关目标不调度；
4. 缺少 `closest` 的目标安全忽略。

最小实现后运行：

- `npm run verify:multi-task-workspace-ui`；
- `npm run verify:prompt-optimization-ui`；
- `npm run verify:workspace-coordinator`；
- `npm run verify:production-artifacts`；
- `npm run encoding:check`。

发布后在原 EYEBROW 草稿执行：删除第 6 个图位，等待自动保存，刷新并重新打开同一草稿，数量必须仍为 5。增加图位后刷新也必须保留。

## 发布边界

从已部署 `949416d…` 创建独立最小候选。新 SHA 需要新的 Git push、snapshot 安装、生产发布和私有 OSS PostgreSQL 备份授权，不能复用之前的授权。

## 验收标准

- 生产差异仅包含 `app.js` 和对应测试；
- RED/GREEN 和全部聚焦验证通过；
- 删除与增加均在刷新后持久化；
- 不产生模型请求、数据库变更或网络配置变更。
