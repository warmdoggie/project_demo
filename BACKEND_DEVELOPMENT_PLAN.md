# 后端开发详细计划

## 1. 目标和原则

当前项目已经有较完整的前端原型，核心页面包括需求判断、套图生成、单张制作、历史记录、工作台和审核返修。前端也已经在 `app.js` 中沉淀出一套本地工作流数据结构，包括 `tasks`、`assets`、`jobs`、`versions`、`revisions`、`reviews`。

后端第一阶段的目标不是一次性做成完整公司级系统，而是先打通一条稳定、可演示、可迁移的主链路：

```text
创建任务
-> 上传或登记素材
-> 点击生成
-> 后端创建 mock GenerationJob
-> 后端生成 mock GeneratedVersion
-> 前端展示生成结果
-> 历史页从后端读取记录
```

第一版成功标准：

- 前端创建任务后，后端真的保存 `Task`。
- 前端上传或登记素材后，后端真的保存 `Asset` 记录。
- 前端点击生成后，后端真的创建 `GenerationJob`。
- 后端生成 mock `GeneratedVersion`，并关联到任务和生成任务。
- 刷新页面后，历史记录仍能从后端读取出来。

开发原则：

- 先做最小闭环，再扩展审核、返修、权限、真实 AI 和云存储。
- 后端围绕业务对象建模，不围绕前端页面建模。
- AI 生成服务必须通过 provider 适配层接入，不能把某个模型接口写死到业务逻辑里。
- 文件存储必须通过 storage 适配层接入，不能把本地 `uploads/` 写死成最终方案。
- 历史记录从版本数据聚合生成，不单独维护一张重复的 history 表。
- 版本不可覆盖，返修和审核都保留独立记录，方便追踪、回滚和复盘。
- 第一阶段可以用 JSON 或 SQLite，但数据结构要为后续 Postgres/Supabase 迁移留余地。

## 2. 当前前端基础

当前前端已经具备以下基础：

- `DATA_MODEL.md` 已经定义了接近真实系统的数据对象。
- `app.js` 中已有 `createEmptyWorkflowData()`，结构为：

```js
{
  tasks: [],
  assets: [],
  jobs: [],
  versions: [],
  revisions: [],
  reviews: []
}
```

- 目前数据主要保存在 `localStorage` 的 `frame-workflow-data-v1`。
- 已有的本地对象可以平滑迁移到后端 API。
- 当前 `package.json` 已经安装 `express`，适合先搭轻量 Node/Express 服务。

第一阶段不建议直接大改所有前端逻辑。更稳的方式是先新增 API，再逐步替换：

```text
localStorage 读写
-> apiClient.js 封装
-> 后端 API
-> localStorage 只保留为离线 fallback 或迁移工具
```

## 3. 分阶段路线

### Phase 0：接口契约和后端边界

预计时间：0.5 天

目标：

- 明确第一阶段接口路径、请求体、返回体、错误格式。
- 确定后端目录结构。
- 确定数据对象命名和状态流。
- 不急着写完整业务代码。

产出：

- `BACKEND_DEVELOPMENT_PLAN.md`
- 第一版 API 契约
- 第一版 `storage/db.json` 结构草案

### Phase 1：本地后端最小闭环

预计时间：1-2 天

目标：

- Express 服务能启动。
- `GET /api/health` 返回正常。
- 支持创建任务、读取任务、登记素材、mock 生成、读取历史。
- 数据先落到本地 JSON 或 SQLite。

第一阶段接口只做这些：

```http
GET  /api/health

POST /api/tasks
GET  /api/tasks
GET  /api/tasks/:id

POST /api/tasks/:id/assets
GET  /api/tasks/:id/assets

POST /api/tasks/:id/generation-jobs
GET  /api/generation-jobs/:id

GET  /api/history
```

暂不做：

```http
PATCH  /api/tasks/:id
POST   /api/versions/:id/revisions
POST   /api/versions/:id/reviews
DELETE /api/history/:versionId
```

原因：

- 第一阶段目标是打通链路，不是把完整工作流全部做完。
- 返修、审核、删除涉及状态变化和数据保留策略，应该在主链路稳定后再做。
- 删除历史语义不清，后续应改成 `PATCH /api/versions/:id` 或 `DELETE /api/versions/:id`，因为真正操作的是版本，不是 history。

### Phase 2：前端从 localStorage 迁移到 API

预计时间：1-2 天

目标：

- 新增前端 API 封装，例如 `apiClient.js`。
- 将创建任务、素材登记、生成记录、历史读取逐步改为请求后端。
- 保留少量 localStorage 作为迁移或异常 fallback，避免一次性改动导致前端全断。

建议顺序：

1. 历史页先改成 `GET /api/history`。
2. 生成按钮改成 `POST /api/tasks/:id/generation-jobs`。
3. 上传素材改成 `POST /api/tasks/:id/assets`。
4. 任务创建改成 `POST /api/tasks`。
5. 最后再整理本地缓存和旧数据迁移。

### Phase 3：返修和审核

预计时间：1-2 天

目标：

- 支持对某个版本创建返修请求。
- 支持对某个版本创建审核记录。
- 版本链路保持 `V1 -> RevisionRequest -> V2`，不覆盖旧图。

新增接口：

```http
POST /api/versions/:id/revisions
POST /api/versions/:id/reviews
```

返修逻辑：

```text
找到原始 version
-> 创建 RevisionRequest
-> 创建新的 GenerationJob
-> 通过 provider 生成新结果
-> 创建新的 GeneratedVersion
-> parentVersionId 指向原 version
```

审核逻辑：

```text
找到 version
-> 创建 ReviewRecord
-> 更新 version.status
-> 视情况更新 task.status
```

### Phase 4：数据层升级、登录和多人协作基础

预计时间：3-6 天，视选型和登录范围而定

目标：

- 从 JSON 文件升级到 SQLite，解决多人同时操作时的数据覆盖风险。
- 引入清晰的 repository 层，业务逻辑不直接依赖具体数据库。
- 增加最小可用登录能力，让 `createdBy`、`assignedTo`、`reviewerId` 不再写死为占位用户。
- 增加基础权限和审计字段，为公司内部多人协作做准备。

推荐演进：

```text
本地 JSON
-> SQLite
-> Postgres / Supabase
```

JSON 适合 demo，但限制明显：

- 多人同时操作容易覆盖。
- 没有事务。
- 数据量大后查询困难。
- 不适合公司内部多人系统长期使用。

当前项目已经有 `storageRepository` 适配层，因此 Phase 4 不应该继续扩大 JSON 的使用范围，而应该优先补一个 SQLite driver。业务层继续调用同一套 repository 接口，后续迁移到 Postgres/Supabase 时主要替换 repository 和数据库 schema。

推荐拆分：

```text
Phase 4.1：SQLite repository
-> 建立 SQLite 数据库文件
-> 创建 users/tasks/assets/generation_jobs/generated_versions/revision_requests/review_records 表
-> 用事务包裹创建生成任务、创建返修、创建审核等多步写入
-> 保留 JSON driver 作为 demo fallback，不作为正式多人存储

Phase 4.2：登录和 Session
-> 增加 users 表
-> 增加 POST /api/auth/login
-> 增加 POST /api/auth/logout
-> 增加 GET /api/auth/me
-> 使用 cookie + server session，先不引入复杂 JWT

Phase 4.3：用户字段接入业务
-> 创建任务时 createdBy 来自当前登录用户
-> 审核时 reviewerId 来自当前登录用户
-> 返修和生成记录保留 createdBy / updatedBy
-> 任务可以 assignedTo 到设计师或运营

Phase 4.4：基础权限
-> admin：可以查看和操作全部数据
-> operator：可以创建任务、查看任务、发起生成
-> designer：可以登记素材、生成、返修
-> reviewer：可以审核版本

Phase 4.5：审计和并发保护
-> 关键写操作记录 actorId、action、entityType、entityId、createdAt
-> 对状态更新增加 updatedAt 检查，避免旧页面覆盖新状态
-> 对创建生成、返修、审核使用数据库事务
```

当前实现进度：

- 已新增 SQLite driver，并默认使用 `STORAGE_DRIVER=sqlite`。
- 已保留 JSON driver，可通过 `STORAGE_DRIVER=json` 回退 demo 存储。
- 已支持首次从 `server/storage/db.json` 导入 SQLite。
- 已新增 session 登录接口：`POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/auth/me`。
- 已新增管理员创建用户接口：`POST /api/auth/users`。
- 已把 `createdBy`、`reviewerId` 接入当前登录用户。
- 已接入基础角色权限：`admin`、`operator`、`designer`、`reviewer`。
- 已新增审计日志：任务、素材、生成、返修、审核、用户创建会写入 `auditLogs`。
- 已新增 `GET /api/audit-logs`，仅 admin 可查看。
- 已完成前端登录弹窗，页面可读取当前 session 并登录/退出。
- 已新增真实图片上传：`POST /api/tasks/:taskId/assets/upload` 支持 `multipart/form-data`。
- 已将前端上传素材从临时 `blob:` 登记升级为优先上传真实文件，后端返回稳定 `/uploads/...` URL。

第一版登录不建议做得太复杂。当前系统更像公司内部工作流工具，优先推荐 `express-session + bcrypt`：

```text
浏览器登录
-> 后端写入 session
-> 浏览器通过 HttpOnly cookie 保持登录
-> 后端从 req.user 判断是谁在操作
```

暂不建议一开始使用 JWT，除非明确需要移动端、开放 API 或跨多个独立服务。Session 更容易理解、退出登录更直接，也更适合当前阶段。

Phase 4 成功标准：

- 多人同时创建任务、生成版本、审核版本时，不会互相覆盖数据。
- 重启后端后，用户、任务、版本、审核、返修数据仍然存在。
- 所有写操作都能追踪到具体用户。
- 未登录用户不能创建、生成、返修、审核。
- 不同角色至少有最基本的操作边界。

### Phase 5：真实 AI、云存储和公司部署

预计时间：按实际服务接入另估

目标：

- 替换 mock provider 为真实 AI provider。
- 替换本地 uploads 为云存储或公司内部对象存储。
- 增强部署配置、日志、备份和监控。

可选 provider：

```text
mockProvider
openaiProvider
manualProvider
internalModelProvider
thirdPartyImageProvider
```

可选 storage：

```text
localStorageProvider
s3StorageProvider
ossStorageProvider
supabaseStorageProvider
internalStorageProvider
```

## 4. 建议目录结构

第一阶段不要过度拆分，避免文件太多导致开发成本变高。建议先用轻量结构：

```text
server/
  index.js
  routes/
    auth.js              # Phase 4 引入
    tasks.js
    assets.js
    generationJobs.js
    history.js
    versions.js
  services/
    authService.js       # Phase 4 引入
    taskService.js
    assetService.js
    generationService.js
    historyService.js
    versionService.js
  providers/
    generationProvider.js
    mockProvider.js
  repositories/
    jsonRepository.js
    sqliteRepository.js  # Phase 4 引入
    storageRepository.js
  storage/
    db.json
    app.sqlite           # Phase 4 引入
    uploads/
  utils/
    ids.js
    response.js
    validation.js
```

职责划分：

- `routes`：定义接口路径，做最轻的请求分发。
- `services`：写业务逻辑，例如创建任务、创建生成任务、聚合历史。
- `providers`：封装 AI 或人工生成来源。
- `repositories`：封装数据读写，后续从 JSON 换数据库时主要改这里。
- `storage`：开发期本地数据和文件。
- `utils`：通用工具，例如 ID、返回格式、校验。

后续系统变复杂后，再拆成更完整结构：

```text
controllers/
repositories/
middlewares/
config/
database/
schemas/
```

## 5. 核心数据对象

第一版数据仍沿用 `DATA_MODEL.md` 的方向，但可以适当收缩字段，避免过早复杂化。

### User

Phase 4 引入。代表一个可以登录系统、创建任务、生成图片、审核或管理数据的内部用户。

关键字段：

```ts
type User = {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  role: "admin" | "operator" | "designer" | "reviewer";
  status: "active" | "disabled";
  createdAt: string;
  updatedAt: string;
};
```

注意：

- 密码不能明文保存，只能保存 `passwordHash`。
- 第一版可以由管理员预置账号，不急着做公开注册。
- 业务表里的 `createdBy`、`assignedTo`、`reviewerId` 都应该引用 `User.id`。
- 如果公司后续已有统一登录系统，再把本地账号迁移到 SSO、企业微信、飞书或 LDAP。

### Task

代表一次制图需求。

关键字段：

```ts
type Task = {
  id: string;
  title: string;
  sku?: string;
  productName: string;
  platform: "Amazon" | "TikTok Shop" | "Temu" | "Independent" | string;
  workflowType: "suite" | "single" | "precision";
  imageTypes: string[];
  status: "draft" | "asset_uploaded" | "generating" | "generated" | "in_review" | "approved" | "rejected" | "archived";
  brief: {
    sellingPoints?: string;
    targetAudience?: string;
    visualStyle?: string;
    layoutRequirement?: "none" | "reference" | "exact";
    promptText?: string;
    notes?: string;
  };
  constraints: string[];
  createdBy?: string;
  assignedTo?: string;
  createdAt: string;
  updatedAt: string;
};
```

注意：

- `platform` 第一版可以允许 string，避免后续新增平台时频繁改后端。
- `workflowType` 可以限制，因为它是系统核心流程。
- `status` 要保留，但第一阶段只需要用到 `draft`、`asset_uploaded`、`generating`、`generated`。

### Asset

代表上传素材、生成图或人工合成图。

关键字段：

```ts
type Asset = {
  id: string;
  taskId: string;
  type: "product_white_bg" | "product_detail" | "reference_layout" | "reference_style" | "brand_guideline" | "generated_output" | "manual_composite" | string;
  storageType: "local" | "s3" | "oss" | "supabase" | "external";
  fileName: string;
  mimeType: string;
  size: number;
  url: string;
  thumbnailUrl?: string;
  width?: number;
  height?: number;
  sortOrder?: number;
  createdAt: string;
};
```

注意：

- `storageType` 必须保留，为后续迁移云存储做准备。
- 第一阶段如果文件上传太慢，可以先只保存假 URL 或前端传来的预览 URL，但接口形状必须按真实素材记录设计。

### GenerationJob

代表一次生成动作。

关键字段：

```ts
type GenerationJob = {
  id: string;
  taskId: string;
  workflowType: "suite" | "single" | "precision";
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  inputAssetIds: string[];
  prompt: {
    userPrompt: string;
    systemInstruction?: string;
    negativePrompt?: string;
    preservedElements?: string[];
    assistScopes?: string[];
  };
  modelConfig: {
    provider: "mock" | "openai" | "manual" | string;
    model?: string;
    size?: string;
    quality?: string;
    seed?: number;
  };
  requestedCount: number;
  errorMessage?: string;
  startedAt?: string;
  completedAt?: string;
  createdAt: string;
};
```

注意：

- 不要把 `requestedCount` 写死为 6 或 1。
- 套图默认可以是 6，但必须来自请求体或配置。
- provider 只存在于配置和 provider 层，业务主流程不要直接调用某个具体 AI SDK。

### GeneratedVersion

代表某次生成得到的一张图或一个候选结果。

关键字段：

```ts
type GeneratedVersion = {
  id: string;
  taskId: string;
  jobId: string;
  parentVersionId?: string;
  versionNumber: number;
  imageType: string;
  assetId: string;
  status: "generated" | "candidate" | "selected" | "revising" | "approved" | "rejected" | "deleted";
  isSelected: boolean;
  title?: string;
  promptSnapshot: object;
  createdAt: string;
};
```

注意：

- 返修必须创建新 version，不覆盖旧 version。
- `parentVersionId` 是版本链路的关键字段。
- 历史页应从 `GeneratedVersion + Task + Asset` 聚合，而不是写入独立 history 数据。

### RevisionRequest

第二阶段再实现。

```ts
type RevisionRequest = {
  id: string;
  taskId: string;
  versionId: string;
  targetScopes: string[];
  instruction: string;
  status: "pending" | "running" | "done" | "failed";
  resultVersionId?: string;
  createdBy?: string;
  createdAt: string;
  completedAt?: string;
};
```

### ReviewRecord

第二阶段再实现。

```ts
type ReviewRecord = {
  id: string;
  taskId: string;
  versionId: string;
  decision: "approve" | "minor_revision" | "redo" | "reject";
  checks: Array<{
    key: string;
    passed: boolean;
    note?: string;
  }>;
  note?: string;
  reviewerId?: string;
  createdAt: string;
};
```

## 6. 状态流设计

状态流要先定义清楚，否则后续前端按钮、审核、返修、历史筛选都会混乱。

### Task 状态

第一阶段使用：

```text
draft
asset_uploaded
generating
generated
```

后续扩展：

```text
in_review
approved
rejected
archived
```

推荐流转：

```text
draft
-> asset_uploaded
-> generating
-> generated
-> in_review
-> approved / rejected
-> archived
```

### GenerationJob 状态

```text
queued
-> running
-> succeeded / failed / cancelled
```

第一版 mock 可以同步完成，但仍要保留状态字段：

```text
创建 job: running
生成 mock versions: succeeded
异常: failed
```

### GeneratedVersion 状态

第一阶段使用：

```text
generated
candidate
```

后续扩展：

```text
selected
revising
approved
rejected
deleted
```

注意：

- 删除不建议第一阶段做。
- 如果做删除，优先软删除：`status = "deleted"`。
- history 查询默认过滤 `deleted`。

## 7. 第一阶段 API 契约

统一返回格式：

```json
{
  "success": true,
  "data": {},
  "error": null
}
```

错误返回格式：

```json
{
  "success": false,
  "data": null,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "title is required"
  }
}
```

### GET /api/health

用途：确认后端服务可访问。

返回：

```json
{
  "success": true,
  "data": {
    "status": "ok"
  },
  "error": null
}
```

### Phase 4 追加：Auth API

当系统进入 SQLite 和多人协作阶段，需要增加登录接口。第一版不开放注册，用户可以由管理员预置或用脚本初始化。

```http
POST /api/auth/login
POST /api/auth/logout
GET  /api/auth/me
```

`POST /api/auth/login`

用途：登录系统，后端写入 session，浏览器通过 HttpOnly cookie 保持登录。

请求：

```json
{
  "email": "designer@example.com",
  "password": "password"
}
```

返回：

```json
{
  "success": true,
  "data": {
    "user": {
      "id": "user_001",
      "name": "Designer",
      "email": "designer@example.com",
      "role": "designer"
    }
  },
  "error": null
}
```

`GET /api/auth/me`

用途：刷新页面后确认当前是谁登录。

未登录时返回 `401 UNAUTHORIZED`。

登录接入后，所有写接口都应该从 session 读取当前用户：

```text
POST /api/tasks                  -> task.createdBy = req.user.id
POST /api/tasks/:id/assets        -> asset.createdBy = req.user.id
POST /api/tasks/:id/generation-jobs -> job.createdBy = req.user.id
POST /api/versions/:id/revisions  -> revision.createdBy = req.user.id
POST /api/versions/:id/reviews    -> review.reviewerId = req.user.id
```

### POST /api/tasks

用途：创建制图任务。

请求：

```json
{
  "title": "雾感丝绒唇釉主图制作",
  "productName": "雾感丝绒唇釉",
  "sku": "LIP-024",
  "platform": "Amazon",
  "workflowType": "single",
  "imageTypes": ["main"],
  "brief": {
    "sellingPoints": "持久显色，雾面质感",
    "targetAudience": "年轻女性",
    "visualStyle": "clean premium",
    "layoutRequirement": "reference",
    "promptText": "生成一张干净高级的电商主图"
  },
  "constraints": ["product_shape", "product_color", "logo_text"]
}
```

返回：

```json
{
  "success": true,
  "data": {
    "task": {
      "id": "task_001",
      "status": "draft"
    }
  },
  "error": null
}
```

### GET /api/tasks

用途：读取任务列表。

可选 query：

```text
status=generated
workflowType=single
limit=20
```

返回：

```json
{
  "success": true,
  "data": {
    "tasks": []
  },
  "error": null
}
```

### GET /api/tasks/:id

用途：读取任务详情。

返回：

```json
{
  "success": true,
  "data": {
    "task": {},
    "assets": [],
    "jobs": [],
    "versions": []
  },
  "error": null
}
```

### POST /api/tasks/:id/assets

用途：给任务登记素材。

第一阶段可以先支持 JSON 方式，后续再补 `multipart/form-data`。

请求：

```json
{
  "type": "product_white_bg",
  "fileName": "lipstick.png",
  "mimeType": "image/png",
  "size": 123456,
  "url": "/uploads/lipstick.png",
  "thumbnailUrl": "/uploads/lipstick-thumb.png",
  "storageType": "local",
  "sortOrder": 0
}
```

返回：

```json
{
  "success": true,
  "data": {
    "asset": {
      "id": "asset_001",
      "taskId": "task_001"
    }
  },
  "error": null
}
```

后续文件上传增强：

- 使用 `multipart/form-data`。
- 限制文件类型：`image/png`、`image/jpeg`、`image/webp`。
- 限制单文件大小。
- 生成安全文件名，避免直接使用用户上传文件名作为路径。
- 本地开发保存到 `server/storage/uploads/`。
- 正式部署切换到对象存储。

### GET /api/tasks/:id/assets

用途：读取某个任务的素材。

返回：

```json
{
  "success": true,
  "data": {
    "assets": []
  },
  "error": null
}
```

### POST /api/tasks/:id/generation-jobs

用途：创建一次生成任务。第一阶段使用 mock provider。

请求：

```json
{
  "prompt": {
    "userPrompt": "生成一张高级电商主图",
    "negativePrompt": "低清晰度，产品变形",
    "preservedElements": ["product_shape", "product_color"],
    "assistScopes": ["background", "local_effect"]
  },
  "inputAssetIds": ["asset_001"],
  "modelConfig": {
    "provider": "mock",
    "size": "1:1",
    "quality": "draft"
  },
  "requestedCount": 3,
  "imageType": "main"
}
```

处理流程：

```text
校验 task 是否存在
校验 inputAssetIds 是否属于该 task
创建 GenerationJob，状态 running
调用 generationProvider.generate(jobInput)
mockProvider 返回若干 generated_output asset
为每个输出创建 GeneratedVersion
更新 GenerationJob 为 succeeded
更新 Task 为 generated
返回 job + versions
```

返回：

```json
{
  "success": true,
  "data": {
    "job": {
      "id": "job_001",
      "taskId": "task_001",
      "status": "succeeded"
    },
    "versions": [
      {
        "id": "ver_001",
        "taskId": "task_001",
        "jobId": "job_001",
        "assetId": "asset_generated_001",
        "status": "generated",
        "versionNumber": 1
      }
    ]
  },
  "error": null
}
```

### GET /api/generation-jobs/:id

用途：读取生成任务状态和结果。

返回：

```json
{
  "success": true,
  "data": {
    "job": {},
    "versions": []
  },
  "error": null
}
```

### GET /api/history

用途：读取生成历史。

数据来源：

```text
GeneratedVersion
+ Task
+ Asset
+ ReviewRecord 后续阶段
```

返回：

```json
{
  "success": true,
  "data": {
    "items": [
      {
        "versionId": "ver_001",
        "taskId": "task_001",
        "jobId": "job_001",
        "title": "雾感丝绒唇釉主图制作",
        "productName": "雾感丝绒唇釉",
        "workflowType": "single",
        "imageType": "main",
        "versionNumber": 1,
        "status": "generated",
        "url": "/mock/generated-1.png",
        "thumbnailUrl": "/mock/generated-1.png",
        "createdAt": "2026-07-08T00:00:00.000Z"
      }
    ]
  },
  "error": null
}
```

可选 query：

```text
workflowType=single
status=generated
limit=50
```

## 8. 初始 db.json 结构

如果第一版使用 JSON，可以从这个结构开始：

```json
{
  "tasks": [],
  "assets": [],
  "generationJobs": [],
  "generatedVersions": [],
  "revisionRequests": [],
  "reviewRecords": []
}
```

注意：

- 文件名建议使用后端语义：`generationJobs`、`generatedVersions`，前端可通过 API 转成自己需要的字段。
- 写入 JSON 时要统一通过 repository，避免多个 service 直接读写文件。
- 每次写入前读取最新文件，写入时保持完整结构。
- 第一阶段可以接受低并发限制，但文档和代码注释要说明 JSON 不是正式多人并发存储。

## 9. Provider 设计

后端业务主流程只调用统一入口：

```js
generationProvider.generate(jobInput)
```

不要在 service 里直接写：

```js
callOpenAIImageAPI()
```

推荐输入：

```js
{
  task,
  assets,
  prompt,
  modelConfig,
  requestedCount,
  imageType
}
```

推荐输出：

```js
{
  outputs: [
    {
      fileName: "mock-generated-1.png",
      mimeType: "image/png",
      size: 0,
      url: "/mock/generated-1.png",
      thumbnailUrl: "/mock/generated-1.png",
      metadata: {}
    }
  ]
}
```

后续真实 AI provider 只要遵守这个输入输出结构，就可以替换 mock provider。

## 10. Storage 设计

第一阶段：

```text
storageType: "local"
url: "/uploads/xxx.png" 或 "/mock/generated-1.png"
```

后续迁移：

```text
storageType: "s3"
url: "https://..."
```

业务逻辑中不要假设文件一定在本机。

素材记录必须保留：

- `storageType`
- `url`
- `fileName`
- `mimeType`
- `size`
- `thumbnailUrl`

正式公司内部系统还需要考虑：

- 文件访问权限。
- 内网或 VPN 访问。
- 临时签名 URL。
- 过期策略。
- 病毒扫描或文件安全检查。
- 图片 EXIF 信息清理。

## 11. 安全和稳定性要求

第一阶段虽然是 demo，也要避免形成后续难改的坏习惯。

### 请求校验

必须校验：

- 必填字段。
- `workflowType` 是否合法。
- `requestedCount` 是否在合理范围内，例如 1-12。
- `inputAssetIds` 是否属于当前 task。
- `taskId`、`jobId`、`versionId` 是否存在。

### 文件安全

后续启用真实上传时必须处理：

- 文件类型白名单。
- 文件大小限制。
- 随机文件名。
- 不允许用户控制最终保存路径。
- 不返回服务器真实磁盘路径。

### 错误处理

统一错误格式：

```text
VALIDATION_ERROR
NOT_FOUND
CONFLICT
PROVIDER_ERROR
STORAGE_ERROR
INTERNAL_ERROR
```

### CORS

开发期可以允许本地前端来源。

正式部署时：

- 只允许公司内部域名。
- 不使用 `*`。
- 配置允许的 method 和 header。

### 环境变量

后续真实部署必须使用 `.env`：

```text
PORT
NODE_ENV
DATABASE_URL
STORAGE_PROVIDER
AI_PROVIDER
OPENAI_API_KEY
UPLOAD_MAX_SIZE
ALLOWED_ORIGINS
```

不要把密钥写进代码或前端。

### 审计和追踪

公司内部系统后续至少要保留：

- `createdBy`
- `updatedBy`
- `reviewerId`
- `createdAt`
- `updatedAt`
- 关键操作日志

第一阶段可以先用占位用户，例如 `local-user`，但字段要留好。

## 12. 测试和验收

第一阶段至少手动验证：

```text
GET /api/health 返回 ok
POST /api/tasks 能创建任务
GET /api/tasks 能看到新任务
GET /api/tasks/:id 能看到任务详情
POST /api/tasks/:id/assets 能登记素材
GET /api/tasks/:id/assets 能看到素材
POST /api/tasks/:id/generation-jobs 能生成 job 和 versions
GET /api/generation-jobs/:id 能看到 job 和 versions
GET /api/history 能看到生成历史
重启后端后，历史数据仍存在
```

推荐补充轻量测试：

- service 单元测试：任务创建、生成任务、历史聚合。
- API 测试：使用 curl、Postman 或脚本验证返回结构。
- 错误测试：不存在的 task、空 prompt、非法 requestedCount。

## 13. 时间安排

如果每天有比较完整的开发时间：

```text
第 1 天：后端骨架、health、db.json、基础 repository
第 2 天：Task 和 Asset API
第 3 天：mock GenerationJob 和 GeneratedVersion
第 4 天：History API，前端历史页接入
第 5 天：前端生成链路接入，修参数和展示问题
第 6 天：联调、异常处理、接口文档补齐
第 7 天：演示流程整理，决定是否进入返修和审核阶段
```

更现实的估计：

```text
最快：2-3 天跑通粗糙链路
稳妥：5-7 天做成可演示 demo
边学边做：1-2 周更现实
```

## 14. 第一阶段不做清单

为了保持节奏，第一阶段明确不做：

- 真实 AI 生成。
- 用户登录和权限。
- 多人协作。
- 云存储。
- 复杂审核流。
- 完整返修流。
- 删除历史。
- 队列系统。
- 管理后台。
- 大规模数据筛选。

这些不是不重要，而是应该在主链路稳定后分阶段接入。

## 15. 后续扩展方向

主链路稳定后，按优先级扩展：

1. 返修和审核：补齐 `RevisionRequest` 和 `ReviewRecord`。
2. SQLite：替换 JSON，提高可靠性，并用事务解决多人同时写入的覆盖风险。
3. 登录和权限：区分运营、设计师、审核者、管理员，让 `createdBy`、`assignedTo`、`reviewerId` 绑定真实用户。
4. 审计日志：记录关键操作，满足公司内部追责和复盘。
5. 文件真实上传：从假 URL/登记素材升级到 multipart 上传。
6. AI provider：接真实图片生成服务。
7. Postgres/Supabase：当 SQLite 难以满足部署、备份、远程访问或多人规模时再迁移。
8. 内部部署：配置公司内网域名、反向代理、日志、备份和监控。
9. 任务列表和筛选：支持状态、平台、负责人、时间范围。

## 16. 最终判断

当前项目最适合的后端第一版不是“大而全”，而是做一个结构正确的闭环：

```text
Task
+ Asset
+ mock GenerationJob
+ GeneratedVersion
+ History view
```

只要这条链路跑通，后端骨架就是正确的。后续返修审核、SQLite、登录权限、真实 AI、云存储和公司部署，都可以在这个骨架上继续扩展，而不需要推翻重来。
