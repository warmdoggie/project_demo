# FRAME 用户工作空间严格隔离设计

日期：2026-08-03  
状态：对话设计已确认，待书面规格审核

## 1. 背景

当前系统已经具备登录、PostgreSQL session、角色校验和 `createdBy` 审计字段，但尚未形成对象级工作空间隔离。任务列表、任务详情、生成历史、生成任务、素材、版本和私有图片等读取路径仍可能返回全局数据；多个修改接口只校验角色，没有校验目标对象是否属于当前用户。

本设计在不改变单 ECS、单应用实例、PostgreSQL-only、私有 OSS 和现有前端业务字段的前提下，增加集中式所有权校验。目标是防止用户之间看到、修改、删除或覆盖彼此的数据。

## 2. 已确认决策

- 不需要任务分配或跨用户审核。
- 普通用户只能访问自己创建的工作空间。
- 任务、上传素材、生成历史和个人参考素材库全部隔离，不共享。
- 管理员可以查看全部用户的业务数据，但只能修改或删除管理员自己创建的数据。
- 旧数据的 `createdBy` 能精确匹配现有账号 ID 时，自动归属该账号；无法匹配的数据进入管理员只读隔离区。
- 采用集中式服务端所有权校验，不采用分散的路由过滤，也不在本轮引入 PostgreSQL RLS 重构。

## 3. 目标与非目标

### 3.1 目标

1. 每个普通用户只能列出、读取和操作自己的任务及其全部子资源。
2. 用户不能通过猜测任务、素材、生成任务、版本或图片 ID 访问他人数据。
3. 管理员可全局只读查看和管理账号，但不能修改、删除、重试或重新生成他人的业务内容。
4. 所有权规则集中维护，新增接口能够复用同一策略。
5. 旧数据迁移可 dry-run、可检查、可重复执行、失败关闭且不删除业务数据或图片。
6. 并发用户操作仍使用现有安全写入机制，但不会跨工作空间覆盖记录。

### 3.2 非目标

- 不实现共享工作空间、团队空间、任务转移、任务分配或跨用户审核。
- 不允许普通用户共享参考素材。
- 不增加第二应用实例、RDS、Redis、SQLite、JSON 运行时数据库、Kubernetes 或其他基础设施。
- 不改变 Python/rembg 搁置决定。
- 不在设计或开发阶段操作真实数据库、OSS、ECS、DNS、证书、现有图片或真实用户。

## 4. 数据归属模型

### 4.1 根资源

任务新增不可变字段：

```text
task.ownerUserId = 当前登录用户 ID
```

个人参考素材新增不可变字段：

```text
referenceAsset.ownerUserId = 当前登录用户 ID
```

任何未来不依附任务的个人工作空间根资源也必须记录 `ownerUserId`。所有者只能由服务端从已认证 session 写入，浏览器传入的 `ownerUserId` 或 `createdBy` 不能决定授权。

### 4.2 子资源

任务下列子资源通过 `taskId` 继承任务所有者，不重复保存可漂移的所有权：

- 上传素材与生成结果素材；
- generation job、slot 和生成版本；
- 历史记录与版本修订；
- Prompt 优化计划、计划项、单任务草稿和套图生成记录；
- 精修工作区、反馈、精确编辑和 fidelity/verification 结果；
- 任务相关的私有对象与签名读取入口。

`createdBy`、`reviewerId`、`actorId` 等字段继续作为审计信息，但不参与所有权判断，也不能改变归属。

### 4.3 旧数据隔离状态

无法安全归属的根资源使用明确的管理员隔离状态：

```text
ownerUserId = null
ownershipState = legacy-unowned
```

普通用户看不到这类数据。管理员只能读取和检查，不能通过普通业务接口修改或删除。孤儿子记录通过父资源解析失败时同样 fail closed，不猜测归属。

## 5. 集中式访问策略

新增一个职责单一的工作空间访问服务，集中提供以下语义：

```text
canReadOwner(actor, ownerUserId)
canWriteOwner(actor, ownerUserId)
requireTaskRead(actor, taskId)
requireTaskWrite(actor, taskId)
requireReferenceRead(actor, referenceId)
requireReferenceWrite(actor, referenceId)
filterReadableTasks(actor, tasks)
filterReadableReferences(actor, referenceAssets)
```

权限矩阵：

| 身份 | 读取自己的数据 | 修改自己的数据 | 读取他人数据 | 修改他人数据 | 读取 legacy-unowned |
| --- | --- | --- | --- | --- | --- |
| 普通用户 | 允许 | 受现有角色能力限制后允许 | 拒绝 | 拒绝 | 拒绝 |
| 管理员 | 允许 | 允许 | 允许 | 拒绝 | 允许 |
| 后台生成执行器 | 仅处理已持久化任务 | 仅写回同一任务 | 不提供交互式读取 | 不允许改变归属 | 拒绝 |

所有权校验与现有角色校验同时生效：所有权允许不代表角色自动拥有某项业务能力。例如现有 reviewer 角色若不能创建任务，本设计不会扩大其能力。

管理员管理账号的接口不受业务内容只读限制影响；管理员仍可创建、禁用用户、重置密码和读取审计日志。

## 6. API 与数据流

### 6.1 创建

1. 身份中间件从 PostgreSQL session 加载当前用户。
2. 路由忽略请求体中用于冒充身份的 `createdBy`、`ownerUserId` 或同类字段。
3. 服务端把当前用户 ID 写入新任务或个人参考素材的 `ownerUserId`。
4. 子资源创建前调用 `requireTaskWrite`，并继续写入原有审计 actor。

### 6.2 列表与历史

- 普通用户的任务、生成历史、个人素材库和参考素材库查询在服务层按所有者过滤。
- 管理员列表可读取全部记录，并返回必要的所有者展示信息。
- 过滤必须在分页/limit 之前完成，避免他人数据占用结果窗口或通过数量推断数据。
- 前端不得传入任意 owner 过滤器扩大结果范围；管理员专用过滤由服务端角色校验控制。

### 6.3 详情和修改

- 通过 task ID 访问任务详情时先执行 `requireTaskRead`，再加载素材、生成任务、版本和 Prompt 信息。
- 通过 asset/job/version/item ID 访问时先解析所属任务，再执行对应 read/write 校验。
- 普通用户访问他人对象统一返回 404 `NOT_FOUND`，避免泄露对象是否存在。
- 管理员读取他人对象成功；管理员尝试修改、删除、重试或重新生成他人对象时返回 403 `READ_ONLY_ADMIN_ACCESS`。
- owner 缺失、父任务缺失或关系冲突时 fail closed，不返回部分数据。

### 6.4 私有图片

- `/api/stored-objects/assets/:id` 先解析 asset -> task -> owner，再决定是否签发 OSS 短期 URL。
- `/api/stored-objects/reference-assets/:id` 直接校验参考素材所有者。
- 未授权请求不能获得签名地址。
- 保留现有最长 300 秒的 OSS 签名 URL。签名 URL 被主动复制后，在过期前可能独立访问；本轮不改为应用代理字节流。

### 6.5 后台任务

generation runner 可以在进程重启后扫描和处理所有待执行 job，但 job 必须已经绑定现有任务。结果只能写回该任务，不能接受运行时 owner 覆盖。HTTP 重试入口仍需 `requireTaskWrite`。

### 6.6 前端与健康接口

- 普通用户界面只展示自己的任务、历史和两类素材库。
- 管理员查看他人内容时显示所有者和“只读”状态，并隐藏或禁用修改、删除、重试、重新生成等按钮。
- 前端限制只用于体验；服务端授权始终是最终边界。
- 公共 `/api/health` 不再返回全局用户、任务、素材或生成数量，只保留健康状态、不可变版本和必要的非敏感运行信息。

## 7. 旧数据迁移

新增独立所有权回填 CLI：

```text
--dry-run
--apply --checkpoint <absolute-path>
```

迁移规则：

1. 读取用户 ID 集合，但不修改账号。
2. 任务的 `createdBy` 只有在精确等于现有用户 ID 时才回填 `ownerUserId`；不根据姓名或邮箱猜测。
3. 个人参考素材使用相同精确匹配规则。
4. 子记录通过 taskId 继承，不写重复 owner；不存在父任务的记录计为孤儿并隔离。
5. 无匹配根资源写为 `legacy-unowned`。
6. 已有有效 `ownerUserId` 的记录保持不变；重复运行不得改变结果。
7. 不删除任务、记录、本地文件或 OSS 对象，不改变业务 ID 和 ObjectKey。
8. checkpoint 记录每个根资源的原状态、目标所有者、处理状态和异常原因。

正式执行顺序：

```text
数据库备份 -> 维护窗口/停止 app 写入 -> dry-run -> 对账数量
-> apply + checkpoint -> 完整性查询 -> A/B/管理员访问抽查 -> 重启 app
```

出现无法确定的混合状态、checkpoint 冲突或关系损坏时停止并保留证据，不部分猜测或覆盖。真实数据库 dry-run/apply 必须另行获得明确授权。

## 8. 错误处理与安全边界

- 未登录：401 `UNAUTHORIZED`。
- 普通用户访问他人或隔离数据：404 `NOT_FOUND`。
- 管理员修改他人数据：403 `READ_ONLY_ADMIN_ACCESS`。
- 所有权或父关系损坏：409 `OWNERSHIP_INCONSISTENT`，仅在管理员诊断路径中暴露安全摘要；普通用户仍得到 404。
- 客户端提交 owner/createdBy 不影响授权，并记录被忽略或拒绝的安全审计事件。
- 用户被禁用后数据不转移、不删除；管理员仍可只读查看。
- 普通 API 不提供所有权转移功能。

## 9. 测试策略

### 9.1 权限矩阵

使用用户 A、用户 B 和管理员三种独立 session，覆盖：

- A/B 的任务列表、详情、历史、个人素材库和参考素材库互不可见；
- A 猜测 B 的 task/asset/job/version/reference/object ID 时均无法读取；
- A 不能修改、删除、重试或重新生成 B 的内容；
- 管理员可读取 A/B，但不能执行任何业务写操作；
- 管理员仍能管理账号和读取审计日志；
- legacy-unowned 仅管理员可读。

### 9.2 入口覆盖

覆盖任务、上传、参考素材、generation job、slot retry、历史、版本选择/修订/评审、Prompt 优化、套图、精修、fidelity、图片签名跳转和删除流程。测试必须从真实 HTTP/服务入口验证结果，不能只 grep 源码。

### 9.3 并发与回归

- A/B 同时创建、生成和修改各自任务，最终记录及 ObjectKey 不交叉。
- 一方删除自己的记录不会影响另一方引用或图片。
- 后台 runner 重启后仍按原任务归属写回。
- 原有 session、OSS、上传、生成、备份和部署安全 verifier 保持通过。

### 9.4 迁移验证

覆盖有效 createdBy、未知 createdBy、缺失 createdBy、孤儿子记录、已有 owner、重复运行、checkpoint 恢复、混合状态 fail-closed 和不删除图片。开发阶段只使用隔离 fixture；真实 PostgreSQL 验证需显式授权。

## 10. 上线与验收影响

该功能会产生新的候选 Git SHA，因此原 Task 15 候选仍不能直接用于上线。完成实现、独立评审和安全本地验证后，需要重新执行：

1. 精确 SHA Docker 构建与无密钥检查；
2. 授权的一次性 PostgreSQL 所有权迁移验证；
3. ECS 上 A/B/管理员三账号隔离验收；
4. 私有 OSS 图片越权和短期签名测试；
5. 备份、恢复及 2-3 天试用。

在上述真实验收完成前，Task 15 继续保持 `NOT GRANTED / UNASSIGNED / NOT RUN / OPEN`，不得宣称 deployment-ready。

## 11. 保持不变的部署约束

- 单台阿里云 ECS，长期容器仍只有 `frame-app` 和 `frame-postgres`。
- PostgreSQL 是唯一运行时数据库。
- 私有 OSS bucket 仍为 `heci-002`，ObjectKey 仍位于 `frame/` 前缀。
- 正式域名仍为 `frame.heciai.net`，浏览器使用，不制作 EXE。
- Python/rembg 继续搁置，生产保持 `BACKGROUND_REMOVAL_ENABLED=false`。
- 不修改或提交 `a.md`、`baozhen.md`、`prompt.md`。
