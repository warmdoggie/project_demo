# FRAME Creative Workflow Demo

FRAME 是一个面向公司内部图片制作流程的原型系统。当前版本用于验证“前端工作流 + 后端业务对象 + mock 生成服务 + 历史记录”的基础链路。

当前目标不是接入真实 AI，而是先把内部系统的骨架打稳：

```text
创建任务
登记素材
提交生成任务
后端生成 mock 版本
前端展示结果
历史页从后端读取记录
```

## 当前进度

已完成：

```text
前端中文 UI 原型
Express 后端服务
Task / Asset / GenerationJob / GeneratedVersion 基础对象
mock 生成 provider
历史记录接口
前端套图生成接后端
前端单张生成接后端
后端静态托管前端页面
API_BASE_URL 配置化
CORS 基础配置
生成失败状态落库
JSON 存储损坏保护
Repository 存储入口抽象
```

当前仍是 demo 阶段：

```text
没有真实 AI 生成
没有用户登录
没有权限系统
没有真实文件上传存储
没有数据库事务
```

## 技术栈

```text
Frontend: HTML / CSS / Vanilla JavaScript
Backend: Node.js / Express
Storage: db.json demo storage
Generation: mock provider
```

## 目录结构

```text
.
├─ index.html
├─ styles.css
├─ app.js
├─ package.json
├─ server/
│  ├─ index.js
│  ├─ routes/
│  ├─ services/
│  ├─ providers/
│  ├─ repositories/
│  ├─ storage/
│  │  ├─ db.json
│  │  └─ uploads/.gitkeep
│  └─ utils/
├─ BACKEND_DEVELOPMENT_PLAN.md
├─ DATA_MODEL.md
├─ DEMO_RUNBOOK.md
└─ DATABASE_MIGRATION_PREP.md
```

## 本地运行

安装依赖：

```powershell
npm install
```

启动服务：

```powershell
npm run dev
```

默认访问：

```text
http://localhost:3000/
```

如果端口被占用：

```powershell
$env:PORT=3002
npm run dev
```

然后访问：

```text
http://localhost:3002/
```

## 环境变量

参考 [.env.example](./.env.example)。

当前主要配置：

```text
PORT=3000
NODE_ENV=development
STORAGE_DRIVER=json
ALLOWED_ORIGINS=
JSON_BODY_LIMIT=1mb
```

说明：

```text
STORAGE_DRIVER 当前只支持 json
sqlite 是后续迁移目标，当前不要启用
生产环境必须配置 ALLOWED_ORIGINS
```

## 前端 API 地址配置

前端请求 API 的优先级：

```text
window.FRAME_API_BASE_URL
localStorage.frame-api-base-url
当前页面同源地址
http://localhost:3000
```

如果前端通过后端页面打开，例如：

```text
http://localhost:3000/
```

则默认会请求同源 API：

```text
http://localhost:3000/api/...
```

临时切换 API 地址：

```js
localStorage.setItem("frame-api-base-url", "http://localhost:3000")
location.reload()
```

清除配置：

```js
localStorage.removeItem("frame-api-base-url")
location.reload()
```

## 主要 API

健康检查：

```http
GET /api/health
```

任务：

```http
POST /api/tasks
GET  /api/tasks
GET  /api/tasks/:id
```

素材：

```http
POST /api/tasks/:id/assets
GET  /api/tasks/:id/assets
```

生成：

```http
POST /api/tasks/:id/generation-jobs
GET  /api/generation-jobs/:id
```

历史：

```http
GET /api/history
```

mock 图片：

```http
GET /mock/generated-1.svg
```

## Demo 测试流程

推荐手动测试：

```text
打开首页
进入 AI 套图画布
填写提示词
点击生成 6 张套图
进入生成历史，确认后端记录出现
进入 AI 单张制作
点击生成当前单张
再次进入生成历史
刷新页面，确认历史仍从后端读取
```

命令行检查：

```powershell
node --check app.js
node --check server/index.js
node --check server/services/generationService.js
Invoke-RestMethod -Uri http://localhost:3000/api/health
Invoke-RestMethod -Uri http://localhost:3000/api/history
```

## 存储说明

当前 demo 使用：

```text
server/storage/db.json
```

这个文件只适合本地 demo 和单人验证，不适合多人并发使用。

已完成的迁移准备：

```text
server/repositories/storageRepository.js
```

业务 service 已经依赖统一的 `storageRepository`，不再直接依赖 `jsonRepository`。后续切 SQLite 时，优先新增：

```text
server/repositories/sqliteRepository.js
server/storage/app.sqlite
server/storage/migrations/
```

详细迁移计划见 [DATABASE_MIGRATION_PREP.md](./DATABASE_MIGRATION_PREP.md)。

## 文档

```text
BACKEND_DEVELOPMENT_PLAN.md     后端开发计划
DATA_MODEL.md                   数据模型草案
DEMO_RUNBOOK.md                 本地 demo 运行说明
DATABASE_MIGRATION_PREP.md      数据库迁移准备
```

## 部署注意事项

公司服务器部署前至少需要处理：

```text
配置 NODE_ENV=production
配置 ALLOWED_ORIGINS
确认 PORT
确认 STORAGE_DRIVER
替换 db.json 为 SQLite 或正式数据库
规划真实文件存储
增加账号与权限
增加备份与日志
```

当前版本可以部署到单台服务器做内部演示，但不建议作为正式多人生产系统长期使用。
