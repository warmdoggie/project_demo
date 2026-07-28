# 商品库验收记录

- 日期：2026-07-28
- 状态：**NOT RUN（本地 PostgreSQL / 真实浏览器环境不可用）**
- 环境证据：`DATABASE_URL` 未设置；`docker compose ps` 无法连接 Docker engine。`npm.cmd run verify` 在 `verify:image-processing-postgres-claim` 以 `Error: DATABASE_URL is required for PostgreSQL HTTP verification` 停止（exit code 1）。

本记录不把离线自动化检查当作真实浏览器人工验收。下列每项均未在浏览器、真实 PostgreSQL 持久化和登录会话中执行；任务 ID、source ID 和 task asset ID 均未生成。

| 人工验收项 | 结果 | 未执行原因 | 已有自动化覆盖（不替代人工验收） |
| --- | --- | --- | --- |
| 新建带公开事实的系列，并建立两个包装/卖点覆盖不同的 SKU | NOT RUN | 无可启动 PostgreSQL 服务，无法建立可保留的人工验收数据 | `verify:product-card-domain`（11 cases）、`verify:product-card-service`（31 cases）和 `verify:product-card-http`（90 cases）覆盖商品卡、SKU 与事实解析/写入契约。 |
| 上传两张主图、一张角度图和一张系列详情图，并设置两个 SKU 默认主图 | NOT RUN | 同上 | `verify:product-card-http` 覆盖图片上传元数据、所有权、图片角色和默认主图的 HTTP/服务端约束。 |
| 在 TEMU 选择器选择两个 SKU，确认默认图、添加详情图，并验证 SKU 事实仍按 SKU 分组 | NOT RUN | 同上 | `verify:product-card-selection`（40 cases）覆盖 SKU 自动带入默认图、选择和事实填充；`verify:product-card-ui`（92 cases）验证 TEMU 入口、SKU/图片/冲突审核契约及详情图资产角色；HTTP 检查覆盖 suite 任务快照。 |
| 在事实字段保留手工文本，重新打开选择器，确认冲突默认保留当前内容 | NOT RUN | 同上 | `verify:product-card-selection` 明确覆盖冲突阻止确认，以及选择 `current` 后保留手工字段。 |
| 创建 TEMU 任务并记录任务 ID、来源 ID、事实快照和任务资产 ID | NOT RUN；无 ID 可记录 | 同上 | `verify:product-card-http` 覆盖 `/api/tasks/from-product-card` 的原子创建、`productCardSource`、`productFacts`、`skuFacts` 与复制资产元数据快照。 |
| 对一个 SKU 重复单图工作流 | NOT RUN | 同上 | `verify:product-card-http` 覆盖单图任务快照；`verify:product-card-ui` 验证单图选择器入口和原子创建调用链。 |
| 编辑后归档商品卡，并验证两张历史任务页仍显示原事实/图片 | NOT RUN | 同上 | `verify:product-card-http` 覆盖编辑、图片/商品卡归档后，reviewer 读取 single 与 suite 历史任务快照且事实、来源和资产不变。 |
| 以 reviewer 登录，验证可读且写入被拒绝 | NOT RUN | 同上 | `verify:product-card-http` 覆盖 reviewer 解析只读选择、读取历史任务，以及未授权/无写权限路径（401/403）。 |
| 键盘操作、Escape 关闭、焦点返回，以及小于 900px 的管理布局堆叠 | NOT RUN | 同上；离线检查不能观察真实浏览器焦点、键盘和响应式布局 | `verify:product-card-ui` 仅静态/控制器层检查 chooser 的 Escape、关闭后的焦点返回、防止过期回调夺取焦点，以及相关标记；没有真实浏览器布局或键盘结果。 |

## 自动化执行结果

```text
$ npm.cmd run verify:product-card-domain
{ "ok": true, "cases": 11 }
exit code: 0

$ npm.cmd run verify:product-card-service
{ "ok": true, "storageDir": "<temporary directory>", "cases": 31 }
exit code: 0

$ npm.cmd run verify:product-card-http
{ "ok": true, "cases": 90, "storageDir": "<temporary directory>" }
exit code: 0

$ npm.cmd run verify:product-card-selection
{ "ok": true, "cases": 40 }
exit code: 0

$ npm.cmd run verify:product-card-ui
{ "ok": true, "cases": 92 }
exit code: 0

$ npm.cmd run verify
... verify:image-processing-postgres-claim
Error: DATABASE_URL is required for PostgreSQL HTTP verification
exit code: 1
```

重新执行人工验收前，需要配置可访问的 `DATABASE_URL`、启动 PostgreSQL，并在真实浏览器中以设计师与 reviewer 两种角色逐项复测本表。
