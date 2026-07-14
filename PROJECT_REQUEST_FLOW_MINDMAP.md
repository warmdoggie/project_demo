# FRAME 项目请求链路思维导图

这张图只讲一个最典型的例子：**用户点击“生成图片”按钮后，项目如何从请求走到响应**。

## 一、总览图

```mermaid
mindmap
  root((生成图片请求))
    1 前端发起请求
      app.js
        createBackendGeneration()
        apiRequest()
      POST /api/tasks/:taskId/generation-jobs
      请求体
        prompt.userPrompt
        inputAssetIds
        modelConfig
        requestedCount
    2 Express 接收并分发
      server/index.js
        app.use("/api", generationJobRoutes)
      server/routes/generationJobs.js
        POST /tasks/:taskId/generation-jobs
        requireRole()
    3 创建任务记录
      server/services/generationService.js
        createGenerationJob()
        normalizeInput()
        createSlots()
        updateDatabase()
      server/repositories/storageRepository.js
        readDatabase()
        updateDatabase()
      任务状态
        generating
        generationJobs 新增一条记录
    4 先返回响应
      generationJobs.js
        generationRunner.enqueueGenerationJob()
        sendSuccess(res, result, 202)
      前端拿到
        job.id
        slots
        queued 状态
    5 后台异步执行
      server/services/generationRunner.js
        enqueueGenerationJob()
        runJob()
        runSlot()
      每个 slot
        markSlotRunning()
        generationProvider.generate()
        markSlotSaving()
        completeSlot()
    6 选择图片 Provider
      server/providers/generationProvider.js
        generate()
      provider 配置
        mockProvider
        openaiProvider
        geminiProvider
        apimartProvider
    7 保存生成结果
      generationService.js
        completeSlot()
      写入
        assets
        generatedVersions
        generationJobs
      任务状态更新
        succeeded
        partial_failed
        failed
    8 前端查询最终结果
      app.js
        loadBackendGeneration()
        apiRequest()
      GET /api/generation-jobs/:id
      generationJobs.js
        getGenerationJob()
      响应
        job
        versions
        assets
```

## 二、把它当成一条“接力棒”

```text
点击生成
  ↓
app.js:createBackendGeneration
  ↓ HTTP POST
server/index.js:app.use("/api", generationJobRoutes)
  ↓
routes/generationJobs.js:POST 路由处理函数
  ↓
services/generationService.js:createGenerationJob
  ↓ 写入数据库
立即返回 202 + job.id
  ↓（后台继续，不阻塞这次请求）
services/generationRunner.js:runSlot
  ↓
providers/generationProvider.js:generate
  ↓
services/generationService.js:completeSlot
  ↓ 写入 asset / version
  ↓
前端 GET /api/generation-jobs/:id
  ↓
返回最终图片信息
```

## 三、具体例子

假设当前任务 ID 是 `task_123`，用户输入提示词“生成一张白色背景的产品图”，前端大致发出：

```http
POST /api/tasks/task_123/generation-jobs
Content-Type: application/json
```

```json
{
  "prompt": { "userPrompt": "生成一张白色背景的产品图" },
  "inputAssetIds": ["asset_1"],
  "modelConfig": { "provider": "mock", "size": "1:1", "quality": "draft" },
  "requestedCount": 1,
  "imageType": "main"
}
```

### 1. 前端：组装请求

看 [app.js](C:/Users/HP/Desktop/project/app.js) 中的 `createBackendGeneration()`：

- 把输入框里的提示词放进 `prompt.userPrompt`。
- 把已上传图片的 ID 放进 `inputAssetIds`。
- 调用 `apiRequest()` 发起 POST。

### 2. 路由：决定由谁处理

看 [server/index.js](C:/Users/HP/Desktop/project/server/index.js) 中的：

```js
app.use("/api", generationJobRoutes);
```

它表示 `/api` 开头的请求交给 `generationJobs.js`。

然后看 [server/routes/generationJobs.js](C:/Users/HP/Desktop/project/server/routes/generationJobs.js) 的 POST 路由：

```js
generationService.createGenerationJob(...)
generationRunner.enqueueGenerationJob(result.job.id)
sendSuccess(res, result, 202)
```

这里最关键的是：**创建任务、排入后台、返回 202 是同一个路由函数完成的**。

### 3. Service：检查输入并创建任务

看 [server/services/generationService.js](C:/Users/HP/Desktop/project/server/services/generationService.js) 的 `createGenerationJob()`：

1. `readDatabase()` 找到 `task_123`。
2. `normalizeInput()` 检查提示词、数量、图片类型等。
3. `createSlots()` 创建一个或多个候选图位置。
4. `updateDatabase()` 保存任务，并把任务状态改为 `generating`。

如果提示词为空，会在这里抛出 `VALIDATION_ERROR`，请求不会进入后台生成。

### 4. Runner：后台真正开始生成

看 [server/services/generationRunner.js](C:/Users/HP/Desktop/project/server/services/generationRunner.js) 的 `runSlot()`：

```js
markSlotRunning()
generationProvider.generate()
markSlotSaving()
completeSlot()
```

这就是一个候选图从“排队”到“成功”的状态变化。

### 5. Provider：决定使用哪个模型

看 [server/providers/generationProvider.js](C:/Users/HP/Desktop/project/server/providers/generationProvider.js) 的 `generate()`。

本例 `provider: "mock"`，所以会转给 `mockProvider`，生成一个本地占位图。以后改成 `openai`、`gemini` 或 `apimart`，上层调用链基本不变，只替换这一层。

### 6. 保存：把结果变成项目数据

回到 `generationService.js` 的 `completeSlot()`：

- 创建一条 `asset`，代表生成出来的文件。
- 创建一条 `version`，代表这张图在任务中的版本。
- 将 slot 标记为 `succeeded`。
- 如果所有 slot 都完成，job 状态变成 `succeeded`。

### 7. 前端获取最终结果

前端调用 `app.js` 的 `loadBackendGeneration(jobId)`：

```http
GET /api/generation-jobs/job_123
```

这个请求进入 `generationJobs.js` 的 GET 路由，再调用 `generationService.getGenerationJob()`，最后返回：

```json
{
  "success": true,
  "data": {
    "job": "任务和 slot 状态",
    "versions": "生成图版本",
    "assets": "图片文件信息"
  },
  "error": null
}
```

## 四、调试时按这个顺序找

当你遇到“点击生成没有结果”时，不要一上来通读全部代码，按接力棒逐段确认：

1. 浏览器 Network：有没有发出 `POST /api/tasks/.../generation-jobs`？
2. 看 POST 响应：状态是不是 `202`？有没有 `job.id`？
3. 服务端看 `createGenerationJob()`：任务是否成功写入？
4. 服务端看 `runSlot()`：是否进入 `generationProvider.generate()`？
5. 看 Provider：是否报模型配置或网络错误？
6. 浏览器再看 GET：`job.status` 和 `slot.status` 停在哪一步？

这就是从“会写函数”转向“会读项目”的关键：**先定位请求处于哪一棒，再只读这一棒附近的文件和函数**。
