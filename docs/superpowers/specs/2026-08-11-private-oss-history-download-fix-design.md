# 私有 OSS 生成历史下载修复设计

## 背景与根因

生产生成图片保存为私有 OSS 对象，资产记录包含 `storageType=oss`、不可公开的 `objectKey`，以及应用内受鉴权保护的 `/api/stored-objects/...` URL。生成历史下载服务没有取得 `objectKey`，并把应用内 URL 当作旧版 `/uploads/...` 本地文件路径处理，最终返回 `400 INVALID_ASSET_PATH`。

## 目标与范围

- 恢复生成历史中单张和批量“保存到本地”能力。
- 保持工作空间读取授权、私有 OSS 和应用内鉴权边界不变。
- 不修改前端交互、文件命名、外部 HTTPS 下载或旧版本地上传行为。
- 不公开 OSS `objectKey`、签名 URL、存储凭据或桶内结构。

## 方案

历史列表继续使用现有公开响应结构，不返回 `objectKey`。只有服务端内部的 `getSavedHistoryItem` 下载查询在完成工作空间授权后，才把对应资产的 `objectKey` 交给历史下载服务。

历史下载服务在资产存在 `objectKey` 时，复用现有 `imageContentService.readImageAsset` 安全读取私有对象，并沿用历史下载的 25 MiB 上限。该读取链路已经负责对象存储访问、缺失对象分类、MIME 校验和大小限制。没有 `objectKey` 的旧版本地文件、模拟图片和受控外部 HTTPS 图片继续走原有分支，避免扩大改动范围。

## 安全与错误处理

- `objectKey` 只存在于服务端内部下载对象，不进入 `/api/history` 列表响应。
- 下载路由继续要求登录，并由 `getSavedHistoryItem` 执行任务工作空间读取授权。
- 私有对象缺失、存储不可用、MIME 不合法和体积超限沿用现有图片读取服务的错误分类。
- 不新增重定向到 OSS、公开 URL 或客户端直连 OSS。

## 测试与验收

先补充一个生产形态回归用例：资产为 `storageType=oss`，同时具有 `objectKey` 和 `/api/stored-objects/...` URL。修复前该用例必须因 `INVALID_ASSET_PATH` 失败；修复后应从对象存储返回原始图片字节、MIME 类型和安全附件文件名。

随后验证：

- 历史下载服务与下载路由测试通过。
- 历史列表响应不包含 `objectKey`。
- 私有图片消费者、工作空间隔离和生产安全相关测试通过。
- 不改动无关文件，不执行 ECS、OSS、数据库或发布操作。
