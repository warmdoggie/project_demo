# 本地 Demo 运行说明

本文档用于当前阶段的本地联调和内部演示。当前后端使用 `db.json` 作为 demo 存储，后续会先稳定 repository 层，再迁移到 SQLite，正式多人使用前再评估 Postgres / Supabase。

## 1. 安装依赖

```powershell
npm install
```

## 2. 启动后端和前端页面

当前 Express 后端会同时提供 API 和前端静态页面：

```powershell
npm run dev
```

默认访问地址：

```text
http://localhost:3000/
```

如果 `3000` 端口已被占用，可以指定端口：

```powershell
$env:PORT=3002
npm run dev
```

然后访问：

```text
http://localhost:3002/
```

可参考 [.env.example](./.env.example) 配置本地环境变量。当前 demo 默认使用：

```text
STORAGE_DRIVER=json
```

现阶段不要把它改成 `sqlite`，SQLite repository 会在后续迁移步骤中补上。

## 3. Demo 联调流程

推荐按这条链路测试：

```text
打开首页
进入 AI 套图画布
上传或选择素材
点击生成 6 张套图
进入生成历史，确认新增 6 条后端记录
回到 AI 单张制作
上传或选择参考图
点击生成当前单张
再次进入生成历史，确认新增 1 条后端记录
刷新页面，确认历史仍从后端读取
```

## 4. API 地址配置

前端默认会优先使用：

```js
window.FRAME_API_BASE_URL
```

其次读取：

```text
localStorage.frame-api-base-url
```

如果没有配置，并且页面由后端服务打开，例如 `http://localhost:3000/`，前端会使用当前页面同源地址请求 API。

临时切换 API 地址可以在浏览器控制台执行：

```js
localStorage.setItem("frame-api-base-url", "http://localhost:3000")
location.reload()
```

清除配置：

```js
localStorage.removeItem("frame-api-base-url")
location.reload()
```

## 5. 常用检查命令

语法检查：

```powershell
node --check app.js
node --check server/index.js
node --check server/services/generationService.js
```

健康检查：

```powershell
Invoke-RestMethod -Uri http://localhost:3000/api/health
```

历史记录检查：

```powershell
Invoke-RestMethod -Uri http://localhost:3000/api/history
```

## 6. 常见问题

如果页面能打开但生成失败：

```text
先确认后端是否启动，再检查 API_BASE_URL 是否指向当前后端地址。
```

如果历史页没有新增记录：

```text
确认生成接口是否成功返回 succeeded，并检查 /api/history 是否返回 items。
```

如果 mock 图片不显示：

```text
直接访问 /mock/generated-1.svg，确认后端是否返回 image/svg+xml。
```

如果中文显示异常：

```text
确认文件以 UTF-8 保存，不要用会改写编码的终端命令直接写中文内容。
```

如果多人同时使用：

```text
当前 db.json 只适合 demo，不适合多人并发。进入内部试用前应迁移到 SQLite，正式多人使用建议使用 Postgres / Supabase。
```

如果健康检查返回 `STORAGE_DRIVER_ERROR`：

```text
检查 STORAGE_DRIVER 是否为当前支持的 json。sqlite 是后续计划，当前还没有启用。
```
