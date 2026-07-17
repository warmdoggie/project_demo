# FRAME 当前架构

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
Repository：PostgreSQL（默认），SQLite 或 JSON（显式本地回退）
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
| 数据层 | `server/repositories/` | 用统一接口隔离 PostgreSQL、SQLite 与 JSON。 |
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
- PostgreSQL 是默认持久化层；SQLite 仅用于回退、导入来源或隔离测试，部署时应备份 PostgreSQL 数据卷或托管数据库。

## 参考素材库

`/api/reference-assets` 管理可跨任务复用的参考图。上传只保存一份物理文件；在任务中选用时会创建任务素材记录并引用同一 URL。删除素材库记录时，如果历史任务仍引用该文件，系统保留物理文件与历史记录；否则删除本地上传文件。
