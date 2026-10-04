# FRAME Creative Workflow Demo

## 多任务生成工作区

- 套图和单图草稿按登录用户保存在当前浏览器的IndexedDB；草稿中的File/Blob 不上传，因此换电脑或浏览器配置后不会出现未提交草稿。- 一旦任务已提交，商品卡、Task、GenerationJob、生成版本和历史记录用PostgreSQL 持久化；关闭页面或切换电脑不会取消服务器工作。- 正式素材和生成图写入私有 OSS 的`frame/` 前缀，通过应用鉴权和300 秒签名URL 读取；ECS 不保存图片缓存，运行时内存只承担请求处理。- 每个任务最多同时运行6 个Provider slot，不同任务公平并行；`GENERATION_GLOBAL_CONCURRENCY=12` 控制单个 FRAME Node.js 进程的全局 Provider 并发，`GENERATION_TASK_CONCURRENCY=6` 控制单任务并发。超过上限的图位继续排队，不阻止美工创建或提交其他任务。- 侧栏摘要约每 3 秒刷新，当前任务详情约每 1 秒刷新。切换任务或关闭浏览器只停止前端轮询，不取消已经提交的服务器任务。- 首版仍是单ECS、单 Node.js 进程。跨进程调度锁和 PostgreSQL 唯一约束不在本次范围；扩为多进程或多 ECS 前必须补齐这两项。
`GENERATION_CONCURRENCY` 已停用，不要与新的全局并发变量同时配置。
FRAME 是一个面向公司内部图片制作流程的 Alpha 原型系统。当前版本已打通前端工作流、后端业务对象、登录权限、PostgreSQL 持久化、图片上传、版本审核和可切换的图片生成 Provider。
当前主链路：

```text
创建任务
登记素材
提交生成任务
后端通过 mock / APIMart / PixAI 生成版本
前端展示结果
返修或审核版本历史页从后端读取记录
```

## 三种做图方式

1. **AI 生成套图**：上传产品资料和基础需求，批量生成统一风格的候选图片。2. **手工 AI 单张制作**：参考图驱动，AI 生成背景、模特或局部素材，美工完成合成。3. **精确需求制作+ AI 辅助**：以已有 FRAME 版本或外部成稿为原稿，严格执行排版、风格、人群、模特年龄、文案位置和产品角度要求；支持指定物体替换、产品精修、背景模特/局部效果修改、人工交付、版本审核和数据反馈分支。
### 产品图标准化

参考素材库中的图片可以点击“产品图标准化”。Node.js 创建异步任务并调用私有Python `rembg` 服务，保留原图和历史版本，同时生成透明底产品图、商品Mask 和标准白底图。结果必须经过人工确认；抠图只改变Alpha，不让生成模型重新绘制产品RGB。
Windows 安装、启动、健康检查、Docker 和阿里云内网部署说明见[`services/background-removal/README.md`](services/background-removal/README.md)。
方式 03 会明确区分`source_image`、`replacement_reference`、`product_angle`、`layout_reference` 和`manual_delivery` 等素材角色。例如替换模特手中的苹果时，原稿始终是被编辑对象，运营提供的苹果图是必须精确匹配的替换参照，其他锁定区域不得变化。
### APIMart 生成稳定性
FRAME 为每个生成slot 单独请求一张图片。`GENERATION_GLOBAL_CONCURRENCY=12` 表示单进程全局最多同时处理12 个slot；`GENERATION_TASK_CONCURRENCY=6` 表示同一任务最多占 6 个Provider 槽。它不表示APIMart 单次请求生成多张，也不会改变用户要求的图片总数。当前APIMart 账号控制台显示500 RPM，但 RPM 不是固定的图片生成并发数。
APIMart 使用 Node.js 原生 `fetch` 发送请求，因此重试由项目代码负责，而不是由 OpenAI SDK 自动完成：提交阶段只有明确的 429 限流会在 `APIMART_SUBMIT_MAX_ATTEMPTS` 内按 `Retry-After` 退避；网络或超时导致提交结果未知时不会自动重提，以免产生第二个计费任务。鉴权和参数错误也不会重试。
配置本地代理时，系统会在付费请求前检查代理端口。代理未启动时会直接提示用户，并且不会向 APIMart 提交任务。拿到APIMart `upstreamTaskId` 后会先保存到数据库；之后即使代理中断或服务重启，也只查询原任务，不会重新提交和重复计费。只有APIMart 明确返回任务失败时，才会在`APIMART_SLOT_MAX_ATTEMPTS` 限制内安全补图。无法确认上游终态时不会自动重提。
恢复相关默认配置：
```env
GENERATION_GLOBAL_CONCURRENCY=12
GENERATION_TASK_CONCURRENCY=6
APIMART_SUBMIT_MAX_ATTEMPTS=3
APIMART_POLL_ERROR_RETRIES=5
APIMART_TASK_RECOVERY_WINDOW_MS=1800000
APIMART_SLOT_MAX_ATTEMPTS=3
```

### 精确编辑能力门禁

精确编辑不会退化成普通生图。Provider 必须在付费请求前声明支持精确编辑、角色化多参考图和修改区域；不支持时接口返回 `409 PROVIDER_CAPABILITY_UNSUPPORTED`，且不创建生成任务。
```env
APIMART_EXACT_EDIT_ENABLED=false
PRECISION_FIDELITY_PROVIDER=mock
```

当前严格区域契约仅放行APIMart `wan2.7-image` / `wan2.7-image-pro`，并把归一化编辑区转换为`bbox_list`。Gemini 的多参考图能力不等同于严格区域编辑，因此即使打开总开关也会被启动配置和请求前门禁拒绝。真实精准测试固定一次请求、一张输出；如需回滚，只需恢复 `APIMART_EXACT_EDIT_ENABLED=false`。`PRECISION_FIDELITY_PROVIDER=mock` 只验证流程证据，不能证明真实视觉保真。
只有完成目标模型的低成本真实验证后，才能显式设置 `APIMART_EXACT_EDIT_ENABLED=true`。Mock 用于离线流程验证，不能证明真实模型能达到“一模一样替换”的视觉质量。
## 商品库与制作工作流
商品库用于在制作前维护可复用、可审核的商品事实和图片。首个版本的操作路径是：

```text
商品库-> 新建系列 -> 添加 SKU -> 上传并分类商品图 -> 设置 SKU 默认主图
制作页面 -> 选择已有商品 -> 选择 SKU/图片 -> 审核冲突 -> 填充 -> 创建任务快照
```

在TEMU 套图或单图制作页选择商品后，可只选择需要的 SKU 和商品图。系统在填充前展示冲突；已有手工文本默认保留，确认后才会写入商品事实。创建任务时会保存所选商品、SKU、事实和图片的快照，因此其后的编辑或归档不会改写历史任务。
首个版本**不*提供商品图背景标准化、AI 图片分类、AI 事实提取或ERP/PIM 数据同步。商品卡图片与参考素材库是两个独立的集合和界面概念。
## 当前进度

已完成：

```text
前端中文 UI 原型
Express 后端服务
Task / Asset / GenerationJob / GeneratedVersion 基础对象
mock 生成 provider
APIMart / PixAI provider
历史记录接口
前端套图生成接后端前端单张生成接后端后端静态托管前端页面API_BASE_URL 配置化CORS 基础配置
生成失败状态落库JSON 存储损坏保护
Repository 存储入口抽象
PostgreSQL 持久化Session 登录、角色权限和审计日志
真实图片上传
版本返修与审核精确需求制作工作台、指定替换与局部精修原稿/AI/人工交付版本链和精确保真门禁
点击率转化率反馈与更换表达分支
```

当前仍是 Alpha 阶段，尚未完成：

```text
真实 AI 服务的稳定性与失败场景验证
持久化Session Store
对象存储、备份与多实例部署完整 API / 浏览器端到端测试
真实精确编辑模型的单图质量验证限流、CSRF、安全响应头等生产安全加固```

## 技术栈

```text
Frontend: HTML / CSS / Vanilla JavaScript
Backend: Node.js / Express
Storage: PostgreSQL
Generation: mock / APIMart / PixAI
Segmentation: Python 3.12 / FastAPI / rembg / ONNX Runtime
```

## 目录结构

```text
.
├─ index.html
├─ styles.css
├─ app.js
├─ package.json
├─ server/
│ ├─ index.js
│ ├─ routes/
│ ├─ services/
│ ├─ providers/
│ ├─ repositories/
│ ├─ storage/
│ │ └─ uploads/.gitkeep
│ └─ utils/
├─ services/
│ └─ background-removal/
├─ ARCHITECTURE.md
├─ PROJECT_ROADMAP.md
├─ PROVIDER_INTEGRATION_RUNBOOK.md
```

## 本地运行

### PostgreSQL（默认）

```powershell
npm run db:up
npm run dev
```

`npm run db:down` 只停止容器，保留 Docker 数据卷。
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

参考[.env.example](./.env.example)。
当前主要配置：
```text
PORT=3000
NODE_ENV=development
STORAGE_DRIVER=postgres
DATABASE_URL=postgresql://frame:frame_dev_password@127.0.0.1:5432/frame
AUTH_REQUIRED=false
SESSION_SECRET=change-this-session-secret
AI_PROVIDER=apimart
APIMART_EXACT_EDIT_ENABLED=false
PRECISION_FIDELITY_PROVIDER=mock
ALLOWED_ORIGINS=
BROWSER_CONNECT_ORIGINS=
JSON_BODY_LIMIT=1mb
```

说明：
```text
本地和生产运行时统一使用 PostgreSQL。`DATABASE_URL` 是必填配置；`npm run db:up` 可启动项目自带的本地 PostgreSQL 容器。生产环境必须配置 ALLOWED_ORIGINS、非默认 SESSION_SECRET，并设置 AUTH_REQUIRED=true
生图仅使用 APIMart，必须配置 `APIMART_API_KEY`、`APIMART_BASE_URL` 和 `APIMART_IMAGE_MODEL`
产品图标准化启用后，需另行启动 `services/background-removal`，并保证 Node 与Python 的服务令牌一致```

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

如果 API 与页面不同源，还必须在提供页面的 FRAME 服务中配置目标API origin；该白名单只用于浏览器CSP 出站连接，不要与入站 CORS 的`ALLOWED_ORIGINS` 混用：
```text
BROWSER_CONNECT_ORIGINS=https://frame-api.example.com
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

产品图标准化：
```http
GET  /api/image-processing/availability
POST /api/assets/:assetId/standardize
GET  /api/image-processing-jobs/:jobId
POST /api/image-processing-jobs/:jobId/confirm
```

精确制作：
```http
GET   /api/tasks/:id/precision-workspace
POST  /api/tasks/:id/precision-items
PATCH /api/precision-items/:id
POST  /api/precision-items/:id/source-versions
POST  /api/precision-items/:id/exact-edits
POST  /api/precision-items/:id/manual-versions
POST  /api/precision-items/:id/performance-feedback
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
填写提示词点击生成 6 张套图进入生成历史，确认后端记录出图进入 AI 单张制作
点击生成当前单张
再次进入生成历史
刷新页面，确认历史仍从后端读取```

命令行检查：

```powershell
node --check app.js
node --check server/index.js
node --check server/services/generationService.js
Invoke-RestMethod -Uri http://localhost:3000/api/health
Invoke-RestMethod -Uri http://localhost:3000/api/history
```

## 存储说明

当前唯一运行时存储：

```text
PostgreSQL（Docker `postgres_data` volume。```

`STORAGE_DRIVER` 必须为`postgres`，并且必须提供`DATABASE_URL`。业务运行不再支持SQLite 或JSON 文件数据库。
已完成：

```text
server/repositories/storageRepository.js
server/repositories/postgresRepository.js
```

业务 service 通过统一的`storageRepository` 使用 PostgreSQL。遗留JSON Repository 只服务于离线测试夹具，不属于可部署运行时。
建议下一步补充：

```text
server/storage/migrations/
持久化Session Store
数据库与上传文件的统一备份策略
```

当前架构与后续实施顺序见 [ARCHITECTURE.md](./ARCHITECTURE.md) 和[PROJECT_ROADMAP.md](./PROJECT_ROADMAP.md)。
## 文档

```text
ARCHITECTURE.md                  当前架构、模块边界与运行限制
PROJECT_ROADMAP.md               后期实施路线图与阶段验收标准
PROVIDER_INTEGRATION_RUNBOOK.md  Provider 联调、开发测试流程与发布门槛
OPERATIONS_RUNBOOK.md            运维、备份和恢复流程（阶段3 创建，尚未存在）
```

## 部署注意事项

公司服务器部署前至少需要处理：

```text
配置 NODE_ENV=production
配置 ALLOWED_ORIGINS
确认 PORT
确认 STORAGE_DRIVER
配置持久化Session Store
规划备份、恢复与真实文件存储
增加限流、安全响应头和监控日志```

当前版本可以部署到单台服务器做内部演示，但不建议作为正式多人生产系统长期使用。
## TEMU 彩妆 Prompt 优化

侧边栏的“TEMU Prompt 优化”工作台支持：填写产品名与锁定事实、上传产品标准图和风格参考图、从 17 个主图详情页图位中自由组合、生成逐图中文 Prompt 与英文图片广告文案，以及逐图启动生成和查看保真报告。
产品标准图用于锁定品牌、Logo、包装、色号、规格和标签文字；风格参考图只影响构图、光影与氛围。保真验证结果分为`passed`、`failed` 和`manual_review_required`。任何关键事实不清晰或综合评分低于`FIDELITY_SCORE_THRESHOLD` 的图片都不会自动通过。
本地无费用验证使用：

```text
VISUAL_ANALYZER_PROVIDER=mock
CREATIVE_PLANNER_PROVIDER=mock
COPY_AGENT_PROVIDER=mock
FIDELITY_PROVIDER=mock
```

启用真实策划和视觉验真时，需要显式配置`.env.example` 中每个生文角色的 `*_PROVIDER`、`*_MODEL`，以及对应的 `PROMPT_PROVIDER_<供应商_*` 档案。真实模型调用可能产生费用；系统不会在真实Provider 配置失败时静默回退到mock。
三个生文角色可以分别选择 APIMart、千问官方或其他 OpenAI Chat Completions 兼容供应商。供应商档案中的 API Key 只用于生文，生图仍使用`APIMART_API_KEY` 等生图配置；两条链路不会互相回退或复用。服务端再将 Creative IR、锁定事实和 17 个图位Skill 确定性编译为最终提示词。
如某个生文供应商需要代理，请填写其 `PROMPT_PROVIDER_<供应商_PROXY_URL`。供应商档案不会自动复用生图代理或生图Key。
真实 Prompt Agent 联调必须手动执行，且可能产生一次生文费用。先运行最小连通性检查：

```powershell
npm run verify:prompt-agent-live
```

连通性检查成功后，如需验证一下`hero` 图位的完整Creative IR 契约，再显式设置 `PROMPT_AGENT_LIVE_MODE=planner` 后运行同一命令。脚本只输出 Provider、请求实际模型、延迟、Token 是否返回、条目数和校验状态，不输出Key、请求正文或原始响应。该命令不属于`npm run verify`。
## 验证

### Method 03 APIMart 引导编辑联调记录（026-07-21）
Method 03 支持显式 `guided_edit`：原图与替换参考图按角色顺序发送，编辑区域仅进入提示词作为语义约束，不宣称像素级锁定或严格区域保真。严格`exact_edit` 门禁继续独立保留。
本次使用两张非敏感合成图执行了一次、仅一张输出的 APIMart Gemini 请求。上游返回模型权限错误，未生成图片，未自动重试；是否计费无法从响应确认。账号获得已配置 Gemini 图片模型权限后，才可继续视觉效果验收。
运行全部离线检查：

```powershell
npm run verify
```

该命令会执行编码检查、运行配置契约、Provider 离线契约、隔离的 HTTP/Session 集成测试、返修审核链路和认证验证，不会调用真实AI 服务或产生模型费用。
真实 Provider 最小联调（会发起一次单图请求并可能产生费用）：

```powershell
npm run smoke:provider-live
```

该命令使用通用非敏感提示词和临时存储目录，不上传公司素材，也不会输出密钥或完整供应商响应。
## 领星 Temu 经营数据

项目包含一套生产安全的领星 Temu 公共 OpenAPI 数据链路：店铺、SPU/SKC/SKU、供货价、销量、订单量、销售额，以及FRAME 主图启用历史和趋势看板。默认模式为 `disabled`；开发可使用明确标记的合成fixture；生产`live` 模式只从服务端环境变量读取领星凭证。
运行完整离线验收。
```powershell
npm.cmd run verify:commerce
```

配置、公开接口范围、指标口径和 live 上线门槛见[第一阶段验证记录](docs/verification/lingxing-temu-public-openapi-phase-one.md)。曝光、点击、访问、加购、转化和竞品表现当前不在领星公开 OpenAPI 返回范围内，界面不会伪造这些数值。
### 生图模型切换

所有生图界面支持通过 APIMart 或 PixAI 选择 `gemini-3-pro-image-preview-official`、`gpt-image-2` 和 `gpt-image-2.5-flare`，普通生图默认使用 APIMart 的 `gpt-image-2.5-flare`。顶部选择器保存用户默认模型，每个生图操作旁的选择器只覆盖本次生成；新建生成任务会持久化实际使用的允许模型。对应的 `APIMART_IMAGE_MODEL` 或 `PIXAI_IMAGE_MODEL` 作为服务端回退配置。`identity_creative_v1` 保真流程仍固定使用 APIMart 提供的 Nano Banana 模型。
新增可选模型时必须成对修改：服务端权威清单 `server/config/imageModelCatalog.js`，以及前端镜像白名单 `imageModelSelection.js` 的`REVIEWED_MODELS`（`modelsFromCatalog` 会按它过滤服务端返回，漏改会导致新模型被静默丢弃）。
模型目录与界面控制器可通过以下离线命令验证，不会调用真实Provider。
```bash
npm run verify:image-model-selection
npm run verify:image-model-selection-ui
```

### 本地错误留档

FRAME 会把 Provider、API 和浏览器未捕获错误统一写入 `errorEvents`。记录包含脱敏后的响应预览、响应SHA-256、字段名、错误指纹，以及可用的 task/job/slot/APIMart task ID；Authorization、API Key、Cookie、密码、Prompt 和图片Base64 不会写入预览。默认保留90 天，最多保留20000 条。
按关键ID 导出本地 Markdown 报告。
```bash
npm run errors:export -- --task-id task_xxx
npm run errors:export -- --job-id job_xxx
npm run errors:export -- --slot-id slot_xxx
npm run errors:export -- --upstream-task-id task_apimart_xxx
```

报告默认写入 `.local/error-reports/`，该目录已被 Git 忽略；可用`--output <path>` 指定文件。报告虽已脱敏，仍应按内部诊断资料管理。管理员也可通过 `GET /api/error-events` 使用相同字段查询。
