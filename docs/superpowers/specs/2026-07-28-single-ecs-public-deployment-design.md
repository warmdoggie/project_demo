# FRAME 单台阿里云 ECS 公网部署设计

## 1. 背景与目标

FRAME 当前运行在 Windows 本地开发环境中，主体为浏览器前端、Node.js/Express 后端和 PostgreSQL 数据库。公司计划将主体系统部署到中国大陆阿里云，供不超过 10 名内部美工、审核人员和管理员通过公网 HTTPS 使用。

本轮目标是交付一套可恢复、可更新、权限隔离明确的单服务器试用环境。美工只使用浏览器，不在每台电脑安装完整客户端或后端 EXE。Python 抠图服务本轮搁置，不进入部署范围。

## 2. 已确认条件

- 访问方式：公网域名 + HTTPS。
- 用户规模：不超过 10 人。
- 客户端：Chrome 或 Edge 浏览器。
- 域名：计划使用 `frame.heciai.net` 子域名；DNS 由阿里云管理。
- 服务器：公司专用阿里云 ECS，中国大陆华南 2（河源），Ubuntu 24.04，2 vCPU、8 GiB 内存，40 GiB 系统盘。
- 服务器用途：当前无其他业务，长期仍计划保持单服务器部署。
- 数据库：PostgreSQL 与主体系统部署在同一台 ECS。
- 图片存储：使用与 ECS 同地域的私有 OSS Bucket，通过环境配置注入 Bucket 名称和 Endpoint。
- OSS 安全：私有访问、OSS 完全托管 AES256 加密、阻止公共访问。
- 可用性：接受 ECS 维护、重启或故障期间系统暂时不可用；必须保证数据可以从异地备份恢复。

## 3. 范围

### 3.1 本轮包含

- Node.js/Express 主体系统的 Linux 容器化运行。
- Nginx 公网入口、HTTPS 和反向代理。
- PostgreSQL 单机持久化和数据库 Session。
- OSS 私有图片存储、短期签名访问和存储迁移边界。
- 登录、角色、上传、生成、历史、审核和审计主流程。
- 数据库备份、恢复、日志轮转、健康检查和部署回滚。
- 小范围试用后逐步开放给不超过 10 人。

### 3.2 本轮不包含

- Python `rembg` 抠图服务及其模型。
- Windows EXE 或 Electron 客户端。
- 多 ECS、高可用集群、Kubernetes 和自动横向扩容。
- 阿里云 RDS PostgreSQL。
- Redis 队列或独立 Worker 集群。
- 完整 CI/CD 平台建设。

## 4. 方案选择

采用“宿主机 Nginx + Docker 中的 Node.js 和 PostgreSQL + 阿里云 OSS”的混合单机方案。

```text
美工 Chrome / Edge
        |
        | HTTPS
        v
frame.heciai.net
        |
        v
宿主机 Nginx
        |
        | 仅服务器内部转发
        v
Docker: frame-app (Node.js / Express)
        |                         |
        | SQL                     | HTTPS / OSS 内网 Endpoint
        v                         v
Docker: frame-postgres        私有 OSS
```

选择该方案的理由：

- Nginx 和证书工具直接运行在宿主机，证书申请和续期更简单。
- Node.js 和 PostgreSQL 使用 Docker 固定运行环境，便于复制、升级和回滚。
- PostgreSQL 和 Node 端口不暴露公网。
- 图片离开 40 GiB 系统盘，进入同地域 OSS。
- 不引入当前规模不需要的 Kubernetes、Redis 或多实例复杂度。

## 5. 用户使用方式

管理员为每位员工创建独立账号并分配角色：

- `admin`：用户、配置、审计和全部业务数据。
- `operator`：创建任务和发起生成。
- `designer`：上传素材、制作、生成和返修。
- `reviewer`：审核版本和提交审核意见。

美工日常流程：

1. 使用 Chrome 或 Edge 访问 `https://frame.heciai.net`。
2. 使用个人账号登录。
3. 上传素材、创建任务、发起生成和查看历史。
4. 主管通过审核账号完成审核。

员工不接触 ECS、Linux、Docker、数据库、OSS 控制台或 AI Provider 密钥。系统升级只发生在云服务器，客户端刷新页面即可使用新版本。

## 6. 组件职责

### 6.1 DNS 和 HTTPS 域名

阿里云 DNS 为 `frame.heciai.net` 配置 A 记录，指向 ECS 公网地址。公网地址不得硬编码到应用代码或提交到仓库。域名是用户稳定入口，未来更换 ECS 时只修改 DNS。

### 6.2 Nginx

Nginx 是唯一公网应用入口，负责：

- 终止 HTTPS。
- 将 HTTP 重定向到 HTTPS。
- 将正常请求反向代理到 `127.0.0.1:3000`。
- 设置合理的请求体、上传大小和超时限制。
- 增加基础安全响应头和访问日志。
- 对登录等敏感入口实施限流。

### 6.3 Docker

Docker 管理两个长期运行容器：

- `frame-app`：Node.js 主体系统。
- `frame-postgres`：PostgreSQL 数据库。

容器镜像固定 Node.js、依赖和启动方式。镜像使用明确版本标签，不使用不可追溯的生产 `latest`。PostgreSQL 使用宿主机 `/srv/frame/postgres/` 绑定挂载保存数据，容器删除不能删除业务数据。

### 6.4 Node.js 主体

Node.js 负责：

- Session、用户认证和角色权限。
- 任务、素材、生成、版本、返修、审核和审计业务。
- AI Provider 调用与生成任务状态管理。
- 上传校验、OSS 文件写入和短期签名地址生成。
- PostgreSQL 业务记录写入和读取。
- 健康检查、错误脱敏和服务恢复。

生产环境必须正确设置 Express `trust proxy` 和安全 Cookie，使 Session 在 Nginx HTTPS 代理后正常工作。

### 6.5 PostgreSQL

PostgreSQL 保存结构化数据：

- 用户、角色和数据库 Session。
- 商品、任务、素材关联和生成作业。
- Prompt、状态、审核、返修和审计记录。
- OSS Bucket、ObjectKey、MIME、尺寸、Hash 和业务关系。

PostgreSQL 不保存图片二进制，不向公网开放 5432 端口。

### 6.6 OSS

OSS 保存实际文件：

- 商品原图和参考素材。
- AI 生成图片。
- 历史版本图片。
- PostgreSQL 压缩备份。

Bucket 保持私有。数据库不得依赖永久公开 URL；应用保存稳定的 ObjectKey，并在已登录用户有权限时生成短期签名地址。

ECS 优先使用 RAM 实例角色访问指定 Bucket 和 `frame/` 前缀，不在代码仓库或前端保存长期 AccessKey。

## 7. OSS ObjectKey 设计

### 7.1 可复用参考素材

```text
frame/reference-assets/{assetId}/source.{ext}
frame/reference-assets/{assetId}/versions/{versionId}.{ext}
```

参考素材物理文件只保存一份。PostgreSQL 记录多个任务对同一素材的引用。

### 7.2 任务与套图

```text
frame/tasks/{taskId}/sources/{assetId}.{ext}
frame/tasks/{taskId}/generations/{generationJobId}/{slotId}/{versionId}.{ext}
```

一项套图任务可以包含多张不同用途图片。`taskId` 表示同一个套图任务，`generationJobId` 表示生成批次，`slotId` 表示主图、卖点图、场景图等用途，`versionId` 表示返修版本。

生成新版本必须创建新 ObjectKey，不覆盖旧版本。

### 7.3 数据库备份

```text
frame/backups/postgres/{yyyy}/{mm}/{yyyy-mm-dd-HHmmss}.sql.gz
```

### 7.4 临时对象

```text
frame/tmp/{executionId}/{fileName}
```

临时对象设置生命周期规则，7 天后自动清理。正式素材和生成结果不设置自动过期。

## 8. 核心数据流

### 8.1 登录

```text
浏览器 -> Nginx -> Node.js -> PostgreSQL 用户与 Session -> 浏览器
```

Session 必须持久化到 PostgreSQL，默认有效期为 8 小时。Node.js 或 ECS 重启后，未过期 Session 继续有效；用户主动退出、管理员停用账号或重置密码时，对应 Session 必须失效。登录状态不依赖单个进程内存。

### 8.2 上传图片

```text
浏览器 -> Nginx 上传限制 -> Node.js 权限和文件校验
        -> OSS 写入实际图片
        -> PostgreSQL 写入业务关系和 ObjectKey
        -> 浏览器返回成功
```

只有 OSS 写入和数据库关联都完成后，图片才对业务流程可见。中途失败不得产生“数据库显示成功但 OSS 无文件”的结果。

### 8.3 AI 生成

```text
用户发起生成
-> Node.js 先将任务持久化到 PostgreSQL
-> 调用外部 AI Provider
-> 下载生成结果
-> 写入 OSS
-> 写入 PostgreSQL 版本与 ObjectKey
-> 浏览器轮询并显示结果
```

外部 Provider 状态必须先持久化，避免服务重启后重复提交和重复计费。关闭浏览器不能删除已持久化任务。

### 8.4 查看历史

```text
浏览器 -> Node.js 权限检查 -> PostgreSQL 读取任务关系
        -> 为对应 OSS ObjectKey 生成短期签名地址
        -> 浏览器显示图片
```

## 9. 安全设计

### 9.1 阿里云安全组

允许：

- 80：公网，用于跳转 HTTPS 和证书验证。
- 443：公网 HTTPS。
- 22：仅公司或管理员固定公网 IP。

禁止公网访问：

- 3000：Node.js 内部端口。
- 5432：PostgreSQL 内部端口。

### 9.2 应用安全

- 生产环境必须启用 `AUTH_REQUIRED=true`。
- 使用非默认、高熵 `SESSION_SECRET`。
- 配置精确的 `ALLOWED_ORIGINS`。
- Cookie 使用 `HttpOnly`、`Secure` 和合适的 `SameSite`。
- 登录入口限流，账号锁定策略避免暴力尝试。
- 上传检查 MIME 签名、扩展名、字节数和像素上限。
- 普通用户无法读取其他无权限任务的 OSS 对象。
- Provider、数据库和 OSS 错误不向浏览器泄露密钥、SQL、路径或堆栈。
- 登录、上传、生成、删除、审核和管理员操作写入审计日志。

### 9.3 密钥管理

生产密钥仅存在于 ECS 受限环境文件或阿里云密钥机制中，不提交到 Git。前端不得接收数据库密码、OSS长期密钥或 Provider API Key。

## 10. 单机持久化和备份

### 10.1 数据目录

建议宿主机目录：

```text
/srv/frame/
├── app/
├── postgres/
├── backups/
├── logs/
└── releases/
```

### 10.2 PostgreSQL 备份

- 每天凌晨执行一次 `pg_dump`。
- 压缩后上传到 OSS `frame/backups/postgres/`。
- 保留最近 30 天备份。
- 只有新备份上传和校验成功后才清理过期备份。
- 每月至少执行一次恢复演练，将备份恢复到隔离测试数据库。
- 备份失败必须通知管理员。

### 10.3 OSS 保护

- 私有 ACL、阻止公共访问、AES256 服务端加密。
- 应用使用不可覆盖的版本 ObjectKey。
- 开启 OSS 版本控制；非当前版本保留 30 天后自动清理。
- 临时前缀 7 天自动清理。

### 10.4 系统盘和日志

- 40 GiB 系统盘不长期保存正式图片。
- Docker 和 Nginx 日志必须轮转。
- 磁盘使用率 70% 告警，85% 高优先级告警。
- 定期清理未使用的旧镜像，但保留可回滚的近期版本。

## 11. 故障处理

- AI Provider 失败：任务记录失败原因，不删除原始素材，不自动无限重试。
- OSS 写入失败：业务记录不进入可用状态，清理可识别的孤立临时对象。
- PostgreSQL 写入失败：本次操作失败并返回安全提示。
- Node.js 崩溃：Docker `restart` 策略自动重启。
- ECS 重启：Docker 和 Nginx开机启动，恢复持久任务。
- 证书续期失败：在证书过期前告警。
- ECS 无法恢复：新建 ECS，从私有代码源或镜像重建，恢复最近 PostgreSQL 备份，继续使用原 OSS，再将域名指向新 ECS。

## 12. 部署方式

### 12.1 代码和版本来源

第一轮生产代码使用公司私有 GitLab 作为唯一发布来源，由 ECS 拉取指定 Git Tag 或 Commit 并构建版本镜像。发布版本使用不可变版本号或 Git Commit SHA 标记。公司生产配置和密钥不进入仓库。阿里云镜像仓库不在第一轮范围内，后续只有构建速度或发布治理出现实际需求时再引入。

### 12.2 ECS 初始化

1. 更新 Ubuntu 安全补丁。
2. 创建专用部署用户并使用 SSH 密钥。
3. 关闭不必要的密码登录和公网端口。
4. 安装 Docker、Nginx 和 Certbot，使用 Let's Encrypt 签发并自动续期 `frame.heciai.net` 证书。
5. 创建 `/srv/frame` 目录和最小权限。
6. 绑定只允许访问指定 OSS 前缀的 RAM 实例角色。
7. 配置日志、备份和告警。

### 12.3 首次发布

1. 构建或拉取 `frame-app` 明确版本镜像。
2. 启动 PostgreSQL 并等待健康检查。
3. 执行数据库迁移和管理员初始化。
4. 启动 Node.js 并检查 `/api/health`。
5. 配置 DNS A 记录。
6. 配置 Nginx 和 HTTPS证书。
7. 验证 OSS 写入、读取和短期签名。
8. 启用数据库备份计划。

### 12.4 后续发布和回滚

```text
本地验证 -> 推送私有版本 -> 生产数据库备份
-> 构建/拉取新镜像 -> 执行迁移 -> 启动新版本
-> 健康检查和冒烟测试 -> 完成发布
```

健康检查失败时，停止新版本并启动上一版本镜像。数据库迁移必须向前兼容或具有明确恢复步骤，不能在生产库中手工做不可追溯修改。

## 13. 上线验收

### 13.1 技术验收

- `frame.heciai.net` 仅通过有效 HTTPS 使用。
- HTTP 自动跳转 HTTPS。
- 3000 和 5432 不能从公网访问。
- 管理员、美工和审核角色权限正确。
- Session 使用 PostgreSQL，不使用默认内存 Store。
- 上传文件进入私有 OSS，数据库保存 ObjectKey。
- 套图的不同 slot 和返修版本可以正确关联和追溯。
- AI 生成结果进入 OSS，任务状态持久化。
- 重启 Node 容器和 ECS 后，业务数据与历史仍可访问。
- 每日备份成功上传 OSS，并完成一次实际恢复演练。
- Docker 和 Nginx 日志轮转生效。
- Python抠图功能不启动，入口隐藏或明确标记暂未开放。

### 13.2 试用顺序

1. 管理员单人完成部署冒烟。
2. 1 名美工和 1 名审核人员试用 2～3 天。
3. 修复阻断问题并验证备份恢复。
4. 逐步创建剩余用户，开放到不超过 10 人。

## 14. 成功标准

- 美工只使用浏览器即可登录和完成主体工作流。
- 10 人以内使用时，系统无明显资源瓶颈或任务重复提交。
- 所有正式图片存入私有 OSS，不依赖 ECS 系统盘长期保存。
- 所有业务关系、状态和审计数据存入 PostgreSQL。
- 单个 Node进程或 ECS重启不造成已持久任务和历史记录丢失。
- ECS完全损坏时，能够通过代码版本、OSS图片和PostgreSQL备份恢复系统。
- 每次发布都有可识别版本、健康检查和回滚路径。
