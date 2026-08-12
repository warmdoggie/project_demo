# FRAME 当前架构

## 多任务生成边界

```text
当前浏览器 IndexedDB（按 userId 分区）
  └─ 未提交套图/单图草稿、表单状态、File/Blob

FRAME 单 Node.js 进程
  ├─ 任务侧栏摘要（3 秒）与当前详情（1 秒）
  ├─ 公平调度器：全局最多 12 个 Provider 图位请求
  └─ 同一 taskId 最多 6 个活跃 Provider 图位请求

PostgreSQL
  └─ 已提交 Task、GenerationJob、slot、版本、商品卡与历史

私有 OSS（heci-002/frame/）
  └─ 正式源图与生成图；应用鉴权后返回 300 秒签名读取地址
```

浏览器的 AbortController 只取消旧工作区的详情请求和 UI 轮询，不改变 PostgreSQL 中的排队/运行状态。服务器图片不缓存到 ECS 内存或磁盘；响应处理结束后由浏览器直接读取私有 OSS 签名地址。

调度器使用 `GENERATION_GLOBAL_CONCURRENCY=12` 和 `GENERATION_TASK_CONCURRENCY=6`，生产分别允许 `1..12` 和 `1..6`，且单任务值不得超过全局值。每个执行名额对应一个持久化图位和一张 Provider 图片请求；超出的图位保持排队。当前部署范围是单 ECS 上的单 FRAME Node.js 进程，因此进程内队列和幂等预留足够覆盖本阶段；多进程/多 ECS 需要 PostgreSQL 唯一约束与跨进程调度所有权，尚未实现。

FRAME 是面向内部图片制作流程的 Alpha 系统。当前目标是可靠完成任务创建、素材管理、图片生成、版本返修、审核和历史追溯，再进入小范围内部试用。

## 运行边界

```text
浏览器前端（index.html / app.js / styles.css）
        │
        ▼
Express API + Session + 角色权限
        │
        ├─ Task / Asset / GenerationJob / GeneratedVersion
        ├─ RevisionRequest / ReviewRecord / AuditLog
        │
        ▼
Repository：PostgreSQL（唯一运行时存储）
        │
        ▼
Generation Provider：mock / OpenAI / Gemini / APIMart
```

## 主要模块

| 模块 | 位置 | 责任 |
|------|------|------|
| 页面与交互 | `index.html`、`app.js`、`styles.css` | 需求录入、素材、生成、历史、返修和审核界面。 |
| API 入口 | `server/index.js`、`server/routes/` | 静态页面、会话、CORS、错误返回与 HTTP 路由。 |
| 业务服务 | `server/services/` | 任务、任务素材、可复用参考素材库、生成、版本、历史、认证和审计。 |
| 数据层 | `server/repositories/` | 使用 PostgreSQL 保存业务记录；JSON 仅供遗留离线验证脚本使用。 |
| Provider | `server/providers/` | 适配模型请求、响应解析、异步轮询和生成图片落盘。 |
| 上传 | `server/middleware/upload.js`、`server/storage/uploads/` | 接收并本地保存素材。 |
| 验证脚本 | `server/scripts/` | 离线契约、HTTP、Phase 3/4 与真实 Provider 最小冒烟。 |

## 认证与角色

| 角色 | 主要权限 |
|------|----------|
| `admin` | 全部数据、用户创建、审计日志。 |
| `operator` | 创建任务、查看任务、发起生成。 |
| `designer` | 上传素材、生成、返修。 |
| `reviewer` | 审核版本。 |

生产环境必须启用 `AUTH_REQUIRED=true`、配置非默认 `SESSION_SECRET` 和 `ALLOWED_ORIGINS`。启动校验会拒绝 JSON 存储和不安全配置。

## 常用命令

```powershell
npm run dev                 # 启动本地服务
npm run verify              # 全部无费用验证
npm run smoke:provider-live # 单图真实 Provider 联调，可能产生费用
npm run auth:reset-admin    # 重置管理员密码
```

## 当前限制

- 默认 Session Store 在内存中，不适合多实例部署。
- 上传文件使用本地目录，尚无共享存储、备份和恢复方案。
- 真实 Provider 已有适配和离线验证，但目标 Provider 尚缺一次稳定、可留档的端到端成功证据。
- PostgreSQL 是唯一运行时持久化层；部署时应备份 PostgreSQL 数据卷或托管数据库。

## 参考素材库

`/api/reference-assets` 管理可跨任务复用的参考图。上传只保存一份物理文件；在任务中选用时会创建任务素材记录并引用同一 URL。删除素材库记录时，如果历史任务仍引用该文件，系统保留物理文件与历史记录；否则删除本地上传文件。
