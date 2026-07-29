# 商品卡库验收记录

- 日期：2026-07-29
- 自动化状态：离线商品卡与既有前端回归已通过
- 环境验收状态：**NOT RUN**（缺少 `DATABASE_URL`，且本轮没有真实浏览器人工验收环境）

本记录严格区分可执行自动化、真实 PostgreSQL 和真实浏览器证据。自动化使用隔离的临时 JSON 存储；临时 task/source/asset ID 不作为人工验收 ID 记录。脚本不再打印无法随新增断言同步的硬编码 case 数。

## 自动化实际覆盖

| 检查 | 已执行的真实行为 |
| --- | --- |
| `verify:product-card-domain` | SKU 缺省字段继承系列值；显式空数组覆盖系列值；零 SKU 解析被拒绝；多 SKU 有效事实保持分组。 |
| `verify:product-card-service` | SKU 显式空与恢复继承；Card/SKU/Image PATCH allowlist；归档记录拒绝普通编辑；上传文件身份不可由 PATCH 重写。 |
| `verify:product-card-http` | 两个 SKU 的包装/卖点差异经 HTTP 解析并进入原子 task snapshot；普通 task 来源声明和 legacy post-task copy 被拒绝；magic bytes 决定 MIME/扩展名；缺失本地文件在最终原子写入前失败且零 task/asset 写入；`AUTH_REQUIRED=true` 时 task、task asset、reference asset、uploads 匿名读取被拒绝，reviewer 可读；`AUTH_REQUIRED=false` 本地读取仍兼容。 |
| `verify:product-card-selection` | 单 SKU 使用该 SKU 的 effective facts，显式空会与陈旧非空表单值形成可审核冲突；多 SKU 只提升共同值，差异包装/卖点进入逐 SKU 组并清除歧义公共字段；至少一个 SKU；陈旧版本、归档选择和图片版本变化阻止陈旧确认。 |
| `verify:product-card-ui` | SKU 编辑 DTO 区分继承与显式空；逐 SKU 审核 view-model 保留显式空；延迟 Promise 覆盖关闭、A→B 工作流切换、同工作流换卡；刷新后按 search/SKU/image/review 回退并保留警告；Card/SKU/upload 写成功后详情 GET 失败仍保持 committed，并且 reload 只重试 GET；TEMU registry、单图 draft 和最终单图 prompt 均收到分组 SKU facts，差异字段不会从旧表单重新进入公共生成事实。 |
| Task 6 六项回归 | `verify:product-card-selection`、`verify:product-card-ui`、`verify:product-card-http`、`verify:prompt-optimization-ui`、`verify:single-prompt-draft`、`verify:generation-ui`。 |
| 横向回归 | `verify:reference-library`、`verify:ui-v2`、`encoding:check` 已通过。 |

## 尚未执行的环境验收

以下项目仍为 **NOT RUN**，不能由适配器/HTTP 自动化替代：

1. 使用真实 PostgreSQL 创建系列、两个差异 SKU、两张主图、角度图和系列详情图。
2. 在真实浏览器中完成 TEMU 与单图选择、逐 SKU 审核、冲突选择、生成和历史任务查看。
3. 验证真实键盘操作、Escape、焦点返回、屏幕阅读器播报及小于 900px 的堆叠布局。
4. 记录持久化环境中的 task ID、source ID、task asset ID，并在编辑/归档来源卡后复核历史快照。

## 环境阻塞证据

- `npm.cmd run verify:http`：在建立 PostgreSQL HTTP 测试库前停止，错误为 `DATABASE_URL is required for PostgreSQL HTTP verification`。
- `npm.cmd run verify`：同样会在 PostgreSQL 专项步骤停止；这不是自动化通过，也不是代码失败，应在具备 `DATABASE_URL` 后重跑完整链。

在配置可访问的 `DATABASE_URL` 并具备真实浏览器后，必须逐项补做上述环境验收，不能把本记录中的离线 PASS 改写为人工验收 PASS。
